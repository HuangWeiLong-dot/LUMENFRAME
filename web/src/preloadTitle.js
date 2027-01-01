// 影片详情页「独立预载页」的资源预热器。
// 点击影片后先进入预载页，把详情接口、评分/规格/图片清单、以及首屏和回廊入口要用的图片
// 全部提前拉好，再切入详情页 —— 杜绝「到了详情页才一张张转圈加载」的割裂感。
// 所有请求都走全局 8 槽图片队列（imageQueue），避免预热把图片代理打满。

import { apiUrl, apiUrlWithLang, posterUrl, posterFor, tvImageUrl } from './api'
import { acquireSlot } from './imageQueue'

const DETAIL_TIMEOUT = 9000
const SECONDARY_TIMEOUT = 3500
const IMAGE_CONCURRENCY = 6
// TVmaze 的 image 是完整 URL，不能当 TMDB path 传给 /api/image
const isTmdbPath = (p) => !!p && !/^https?:\/\//i.test(p)

async function fetchJson(url, timeout = 12000) {
  try {
    const res = await Promise.race([
      fetch(url),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), timeout)),
    ])
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

// 预载图片到浏览器 HTTP 缓存：DETAIL 里的 <img> 和回廊 WebGL 的 fetch 都能直接命中，
// 且 crossOrigin 与页面一致，Canvas 导出不会被污染。
function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) return resolve()
    const img = new Image()
    img.decoding = 'async'
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve()
    img.onerror = () => resolve()
    img.src = src
  })
}

async function warmImages(urls, onEach) {
  const list = [...new Set(urls.filter(Boolean))]
  if (!list.length) return
  let cursor = 0
  const worker = async () => {
    while (cursor < list.length) {
      const i = cursor++
      const release = await acquireSlot()
      try {
        await loadImage(list[i])
      } finally {
        release()
      }
      onEach?.(list[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, list.length) }, worker))
}

/**
 * 返回 { data, ratings, specs, backdrops, posters, reviews, awards, tvExtras, posterSrc, error }
 * onProgress({ pct, stage, shot }) 用于驱动预载进度：pct 是总进度，
 * shot 是刚拉回来（已在缓存里）的那张图的地址，供进度条把照片一张张填进字标。
 */
export async function runTitlePreload({ kind, id, seed = null, onProgress }) {
  let lastPct = -1
  const report = (pct, stage, shot) => {
    const n = Math.min(100, Math.max(0, Math.round(pct)))
    if (n === lastPct && stage === report.stage && !shot) return
    lastPct = n
    report.stage = stage
    onProgress?.({ pct: n, stage, shot: shot || null })
  }

  report(6, 'detail')
  const endpoint = kind === 'tv' ? `/api/tv/${id}` : `/api/movie/${id}`
  let data
  try {
    const res = await Promise.race([
      fetch(apiUrlWithLang(endpoint)),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), DETAIL_TIMEOUT)),
    ])
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error || `Failed to load ${kind === 'tv' ? 'show' : 'movie'}`)
    }
    data = await res.json()
  } catch (err) {
    return { error: err.message || 'Failed to load' }
  }
  report(28, 'assets')

  const out = {
    data: { ...data, kind, backdrop_path: data.backdrop_path || seed?.backdrop_path || null },
    ratings: null,
    specs: null,
    backdrops: [],
    posters: [],
    reviews: [],
    awards: [],
    tvExtras: null,
    posterSrc: seed?.posterSrc || posterFor(data, 'w780') || null,
    error: null,
  }

  // 元数据接口全部并行，谁先回来进度就先走；某个接口挂掉不影响整页进入
  const jobs = []
  const addJob = (url, apply) => {
    jobs.push(fetchJson(url).then((json) => {
      if (json) apply(json)
    }))
  }
  if (kind === 'movie') {
    if (data.imdb_id) {
      const title = encodeURIComponent(data.title_en || data.title)
      addJob(`/api/ratings/${data.imdb_id}?title=${title}&year=${data.year}`, (j) => { out.ratings = j })
      addJob(`/api/specs/${data.imdb_id}?title=${title}&year=${data.year}`, (j) => { out.specs = j })
    }
    addJob(apiUrlWithLang(`/api/movie/${id}/images`), (j) => {
      out.backdrops = j.backdrops || []
      out.posters = j.posters || []
    })
    addJob(apiUrlWithLang(`/api/movie/${id}/reviews`), (j) => {
      out.reviews = Array.isArray(j.reviews) ? j.reviews : []
    })
    addJob(apiUrlWithLang(`/api/movie/${id}/awards`), (j) => {
      out.awards = Array.isArray(j.groups) ? j.groups : []
    })
  } else {
    addJob(apiUrlWithLang(`/api/tv/${id}/extras`), (j) => {
      out.tvExtras = j
      out.backdrops = j.backdrops || []
      out.posters = j.posters || []
    })
  }

  let metaDone = 0
  const metaTrack = jobs.map((p) => p.then(() => {
    metaDone++
    report(28 + (jobs.length ? (metaDone / jobs.length) * 32 : 32), 'assets')
  }))
  // 超时后直接带着已拿到的结果进详情页，不让慢接口把用户困在预载页
  await Promise.race([
    Promise.allSettled(metaTrack),
    new Promise((r) => setTimeout(r, SECONDARY_TIMEOUT)),
  ])
  report(62, 'images')

  // 预热首屏大图 + 回廊入口首批预览图（w1280 / w780，不拉几 MB 的原图）
  // 横版剧照排在最前：字标进度条里最先亮起来的就是这张，海报靠后兜底
  const imageUrls = [
    isTmdbPath(data.backdrop_path) ? posterUrl(data.backdrop_path, 'w1280') : null,
    ...out.backdrops.slice(0, 5).map((b) => (isTmdbPath(b?.file_path) ? posterUrl(b.file_path, 'w1280') : null)),
    out.posterSrc,
    kind === 'tv' && data.image ? tvImageUrl(data.image) : null,
    ...out.posters.slice(0, 3).map((p) => (isTmdbPath(p?.file_path) ? posterUrl(p.file_path, 'w780') : null)),
  ]
  const total = [...new Set(imageUrls.filter(Boolean))].length
  let done = 0
  await Promise.race([
    warmImages(imageUrls, (url) => {
      done++
      if (total) report(62 + (done / total) * 36, 'images', url)
    }),
    new Promise((r) => setTimeout(r, SECONDARY_TIMEOUT)),
  ])
  report(100, 'ready')
  return out
}
