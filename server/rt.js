// Rotten Tomatoes 评分抓取（无公开 API，走服务端渲染页面内嵌 JSON）
// 电影页 HTML 中 <script id="media-scorecard-json" type="application/json">
// 同时包含：
//   criticsScore.scorePercent  → Tomatometer（媒体/影评人分，如 "88%"）
//   audienceScore.scorePercent → Popcornmeter（观众分，2025 年取代旧 Audience Score）
// 片名 → RT slug 通过搜索页 /search?search= 解析；抓不到返回 null，不伪造。

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

async function fetchText(url, ms = 15000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    })
    return res.status === 200 ? await res.text() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

// 片名 → RT 风格 slug："Spider-Man: Brand New Day" → "spider_man_brand_new_day"
function rtSlug(title) {
  return String(title)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/['’!:?,.&()–-]/g, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

// 搜索页中按出现顺序提取去重的 /m/<slug> 列表
async function searchSlugs(title) {
  const html = await fetchText(
    `https://www.rottentomatoes.com/search?search=${encodeURIComponent(title)}`
  )
  if (!html) return []
  const seen = new Set()
  const out = []
  for (const m of html.matchAll(/\/m\/([a-z0-9_]+)/g)) {
    const s = m[1]
    if (!seen.has(s)) { seen.add(s); out.push(s) }
  }
  return out
}

// 从电影页 HTML 解析评分与年份
function parsePage(html) {
  const m = html.match(
    /<script[^>]*id="media-scorecard-json"[^>]*>([\s\S]*?)<\/script>/
  )
  if (!m) return null
  let j
  try { j = JSON.parse(m[1]) } catch { return null }

  // RT 已将 media-scorecard-json 里的分数字段从 score 改为 scorePercent（"88%"），
  // 兼容旧字段 score 作兜底；去掉百分号后转数字。
  const toNum = (v) => {
    if (v == null || v === '') return null
    const n = Number(String(v).replace('%', '').trim())
    return Number.isFinite(n) && n > 0 ? n : null
  }
  const critics = toNum(j.criticsScore?.scorePercent ?? j.criticsScore?.score)
  // 未上映/暂无观众分的影片 hideAudienceScore=true
  const audience = j.hideAudienceScore ? null : toNum(j.audienceScore?.scorePercent ?? j.audienceScore?.score)

  // 年份优先取 releaseYear / releaseDate（真正上映年份，如 Titanic 1997）；
  // dateCreated 有时是重制/发行日期（如 Titanic 页面 dateCreated=2012），仅作兜底，
  // 避免误判把正确页面淘汰、转而命中同前缀的无关页面。
  const yearMatch =
    html.match(/"releaseYear"\s*:\s*"?(\d{4})/) ||
    html.match(/"releaseDate"\s*:\s*"[A-Za-z]{3}\s+\d{1,2},\s*(\d{4})/) ||
    html.match(/"dateCreated"\s*:\s*"(\d{4})/)
  const year = yearMatch ? Number(yearMatch[1]) : null

  // 页面片名：<title> 形如 "Obsession (2025) | Rotten Tomatoes"（拿不到则为空）
  const titleMatch = html.match(/<title>([^<]*)<\/title>/i)
  const title = titleMatch
    ? titleMatch[1].split('|')[0].replace(/\s*\(\d{4}\)\s*$/, '').trim()
    : ''

  return { critics, audience, year, title }
}

// 片名归一化：只保留字母数字并转小写，忽略标点/重音差异，用于片名比对
function normTitle(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim()
}

// 主入口：返回 { critics, audience }（缺失为 null），全部失败返回 null
export async function getRtScores(title, year) {
  const base = rtSlug(title)
  if (!base) return null
  const wantedYear = String(year)
  const wantedNum = Number(year)
  const wantedTitle = normTitle(title)
  const slugs = await searchSlugs(title).catch(() => [])

  // 候选 slug 优先级：
  // 1) base_年份（RT 对同名/重拍的标准消歧后缀）
  // 2) base（无后缀，再用页面年份校验）
  // 3) 搜索结果中其他以 base 开头且年份匹配的 slug
  // 4) 搜索结果中以 base 开头但不带年份后缀的 slug
  // 5) 年份与目标相差 ±1 的 slug（RT 的年份后缀有时和 TMDB 差一年：
  //    电影节首映年 vs 公映年，如 Obsession 在 TMDB 是 2026、RT 页面是 obsession_2025）。
  //    这类「容差命中」额外要求页面片名与目标片名一致，避免同名不同片张冠李戴。
  const cands = []
  const push = (s, loose = false) => {
    if (s && !cands.some((c) => c.slug === s)) cands.push({ slug: s, loose })
  }
  push(`${base}_${wantedYear}`)
  push(base)
  for (const s of slugs) {
    if (s.startsWith(`${base}_`) && s.endsWith(`_${wantedYear}`)) push(s)
  }
  for (const s of slugs) {
    if (s.startsWith(`${base}_`) && !/_\d{4}$/.test(s)) push(s)
  }
  const near = []
  for (const s of [`${base}_${wantedNum - 1}`, `${base}_${wantedNum + 1}`, ...slugs]) {
    const m = /_(\d{4})$/.exec(s)
    if (!m || !s.startsWith(`${base}_`)) continue
    if (Math.abs(Number(m[1]) - wantedNum) !== 1) continue
    if (!near.includes(s)) near.push(s)
  }
  for (const s of near) push(s, true)
  // 搜索失败时上面的直连候选仍然有效

  for (const { slug, loose } of cands) {
    const html = await fetchText(`https://www.rottentomatoes.com/m/${slug}`)
    if (!html) continue
    const p = parsePage(html)
    if (!p) continue
    if (p.year && Math.abs(p.year - wantedNum) > 1) continue
    if (loose && p.year !== wantedNum && normTitle(p.title) !== wantedTitle) continue
    if (p.critics == null && p.audience == null) continue
    return { critics: p.critics, audience: p.audience }
  }
  return null
}
