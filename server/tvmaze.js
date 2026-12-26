// TVmaze（剧集元数据，免费、无需 API key）
// 使用 Node.js 原生 https 模块，绕过 undici fetch（避免 IPv6/proxy 兼容问题）
// 与 curl 使用相同的系统网络栈，连通性一致
import https from 'node:https'

const BASE_HOST = 'api.tvmaze.com'
const IMG_HOST = 'static.tvmaze.com'
const UA = 'Lumenframe/1.0 (movie & tv metadata app; https://github.com/lumenframe)'

// 返回 Buffer（图片）或 string→JSON（API）
function httpsGet(pathname, host = BASE_HOST) {
  return new Promise((resolve, reject) => {
    const req = https.get({
      host,
      path: pathname,
      port: 443,
      family: 4, // 强制 IPv4
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      timeout: 15000,
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const buf = Buffer.concat(chunks)
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          buf,
          json: () => JSON.parse(buf.toString('utf8')),
          text: () => buf.toString('utf8'),
          headers: res.headers,
        })
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('tvmaze timeout')))
  })
}

async function tvmaze(pathname) {
  const r = await httpsGet(pathname)
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`tvmaze ${r.status}`)
  return r.json()
}

// TVmaze 剧情/简介是 HTML 片段（<p>、<b>…），去标签 + 还原常见实体
export function stripHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim()
}

function networkName(s) {
  return s.network?.name || s.webChannel?.name || null
}

function bestImage(s) {
  return s.image?.original || s.image?.medium || null
}

// 搜索结果里的剧集条目形状（TVmaze 原始 show 对象 → 前端载荷）。
// 单独导出是因为中文本地化（tvmeta.js）要先把原始对象里的 externals 取走，
// 再拿这个形状去叠加 —— 拆开写两边都不用重复一遍字段映射。
export function showSummary(s) {
  return {
    kind: 'tv',
    id: s.id,
    title: s.name,
    year: (s.premiered || '').slice(0, 4),
    rating: s.rating?.average ?? null,
    overview: stripHtml(s.summary),
    genres: s.genres || [],
    tvPoster: bestImage(s),
  }
}

// 剧集搜索：/search/shows?q=（原始条目，含 externals，供 tvmeta 用）
export async function searchShowsRaw(q) {
  const data = await tvmaze(`/search/shows?q=${encodeURIComponent(q)}`)
  return data || []
}

export async function searchShows(q) {
  return (await searchShowsRaw(q)).map(({ show: s }) => showSummary(s))
}

// 剧集详情：内嵌 cast / seasons / episodes（一次性拿全，服务端有缓存）
export async function getShow(id) {
  const emb = ['cast', 'crew', 'seasons', 'episodes'].map((e) => `embed[]=${e}`).join('&')
  const s = await tvmaze(`/shows/${id}?${emb}`)
  if (!s) return null

  const embedded = s._embedded || {}
  // 卡片演职信息用：主创 / 导演 / 编剧 / 制片 / 摄影 / 配乐 / 剪辑（带 TVmaze 头像）
  const rawCrew = embedded.crew || []
  const keyCrewSpecs = [
    { role: 'creator', types: ['Creator'], limit: 2 },
    { role: 'director', types: ['Director'], limit: 2 },
    { role: 'writer', types: ['Writer', 'Screenplay', 'Story'], limit: 2 },
    { role: 'producer', types: ['Executive Producer', 'Producer'], limit: 2 },
    { role: 'cinematography', types: ['Director of Photography', 'Cinematography'], limit: 1 },
    { role: 'music', types: ['Composer', 'Original Music Composer', 'Music'], limit: 1 },
    { role: 'editor', types: ['Editor', 'Film Editing'], limit: 1 },
  ]
  // 同一人多重身份合并进 roles（如 Creator + Writer），只占一格、不丢身份
  const keyCrew = []
  const crewIndexById = new Map()
  for (const spec of keyCrewSpecs) {
    let taken = 0
    for (const c of rawCrew) {
      if (taken >= spec.limit) break
      const p = c.person
      if (!p?.id || !p.name || !spec.types.includes(c.type)) continue
      const existingIdx = crewIndexById.get(p.id)
      if (existingIdx != null) {
        const entry = keyCrew[existingIdx]
        if (!entry.roles.includes(spec.role)) entry.roles.push(spec.role)
        continue
      }
      crewIndexById.set(p.id, keyCrew.length)
      keyCrew.push({
        id: p.id, name: p.name, role: spec.role, roles: [spec.role], job: c.type,
        image: p.image?.medium || p.image?.original || null,
      })
      taken += 1
    }
  }

  const rawSeasons = embedded.seasons || []
  const episodes = (embedded.episodes || []).filter((e) => e.season >= 1)

  const countBySeason = new Map()
  for (const e of episodes) {
    countBySeason.set(e.season, (countBySeason.get(e.season) || 0) + 1)
  }
  const seasons = rawSeasons
    .filter((x) => x.number >= 1)
    .map((x) => ({
      number: x.number,
      episodeCount: countBySeason.get(x.number) ?? x.episodeOrder ?? 0,
      premiered: x.premiereDate || null,
      ended: x.endDate || null,
      image: x.image?.original || x.image?.medium || null,
      summary: stripHtml(x.summary),
      network: x.network?.name || x.webChannel?.name || null,
    }))
    .sort((a, b) => a.number - b.number)

  const startYear = (s.premiered || '').slice(0, 4)
  const endYear = (s.ended || '').slice(0, 4)
  const running = s.status === 'Running'
  const yearRange = startYear
    ? `${startYear}–${endYear && endYear !== startYear ? endYear : running ? '' : startYear}`
    : ''

  return {
    kind: 'tv',
    id: s.id,
    title: s.name,
    original_title: null,
    year: startYear,
    yearRange,
    rating: s.rating?.average ?? null,
    ratingSource: 'TVmaze',
    runtime: s.averageRuntime || s.runtime || null,
    genres: s.genres || [],
    status: s.status || null,
    network: networkName(s),
    overview: stripHtml(s.summary),
    tvPoster: bestImage(s),
    // 外部 id 是剧集中文元数据（tvmeta.js）的入口：IMDb 优先、TheTVDB 兜底。
    // 少了这两条就只能按片名去 TMDB 猜，同名剧集会挑错。
    imdb_id: s.externals?.imdb || null,
    tvdb_id: s.externals?.thetvdb || null,
    tvmaze_url: s.url || `https://www.tvmaze.com/shows/${s.id}`,
    seasonsCount: seasons.length,
    episodesCount: episodes.length,
    seasons,
    credits: {
      director: null,
      writers: [],
      dop: null,
      keyCrew,
      cast: (embedded.cast || []).map((c) => ({
        id: c.person?.id,
        name: c.person?.name,
        character: c.character?.name || null,
        // 头像（TVmaze person.image 原始地址，前端走 /api/tv/image 代理）
        image: c.person?.image?.medium || c.person?.image?.original || null,
      })),
    },
  }
}

// 外部 id 反查剧集 id（TMDB external_ids → TVmaze）。
// 优先 thetvdb，其次 imdb；都缺或都未命中返回 null。
// 返回值只有 id 与外部 id 有关，与语言无关，调用方放心缓存。
//
// /lookup/shows 命中时不返回 200，而是 **301 → /shows/{id}**（实测），
// 且 httpsGet 不跟随重定向 —— 所以直接从 Location 里抠 id，省一次回程；
// 未命中则是普通 404。
export async function lookupShowId({ imdb, tvdb } = {}) {
  for (const query of [
    tvdb ? `thetvdb=${encodeURIComponent(tvdb)}` : null,
    imdb ? `imdb=${encodeURIComponent(imdb)}` : null,
  ].filter(Boolean)) {
    try {
      const r = await httpsGet(`/lookup/shows?${query}`)
      if (r.ok) {
        const hit = r.json()
        if (hit?.id) return hit.id
      } else if ([301, 302, 303, 307, 308].includes(r.status)) {
        const m = String(r.headers.location || '').match(/\/shows\/(\d+)/)
        if (m) return Number(m[1])
      }
    } catch { /* 单条查询失败（超时等）落到下一个 key 或返回 null */ }
  }
  return null
}

export async function getEpisodes(id) {
  const data = await tvmaze(`/shows/${id}/episodes`)
  if (!data) return []
  return data
    .filter((e) => e.season >= 1)
    .map((e) => ({
      season: e.season,
      number: e.number,
      name: e.name || `Episode ${e.number}`,
      airdate: e.airdate || null,
      runtime: e.runtime || null,
      summary: stripHtml(e.summary),
      image: e.image?.original || e.image?.medium || null,
    }))
}

// 校验并代理 static.tvmaze.com 图片
export function parseTvImageUrl(raw) {
  let u
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.host !== IMG_HOST) return null
  if (!u.pathname.startsWith('/uploads/')) return null
  if (!/\.(jpg|jpeg|png|webp)$/i.test(u.pathname)) return null
  return u
}

export async function fetchTvImage(u) {
  const url = new URL(u)
  const r = await httpsGet(url.pathname + url.search, url.host)
  if (!r.ok) throw new Error(`tvmaze image ${r.status}`)
  return {
    buf: r.buf, // 原始 Buffer，不做 string 转换
    contentType: r.headers['content-type'] || 'image/jpeg',
  }
}
