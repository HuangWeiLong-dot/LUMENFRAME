import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { posterFor, posterUrl, tvImageUrl } from '../api'
import { drawImageCover, wrapText } from './canvas-utils'
import { SCORE10_COLORS, metacriticTier, tomatometerTier, popcornTier, myRatingTier } from '../ratingStyle'
import { WORD_W, WORD_H, WORD_BASELINE, ANTON_SOURCE } from '../wordmark'

// 分享卡片：默认 2:3 竖版（传统海报比例），Canvas 直接绘制，预览与导出同源。
// 版式（参考旧 Card Studio 评分卡）：
//   - 选中的海报 / 剧照铺满整张卡作为背景（加暗角与上下渐变压住文字）
//   - 顶部居中：片名
//   - 下半区：聚合媒体评分，IMDb → TMDB → Metacritic → 番茄 → 爆米花 竖向逐行排开，
//     每行自带官方图标、来源名、分档配色分数与对应分制的细刻度条（不合成总分）
//   - 底部居中：年份
// 自建五维评分系统暂不上卡；卡片不带任何站点水印 / 标语。
export const SHARE_CARD = { w: 1000, h: 1500, ratio: '2:3' }
// 字标海报是横版页眉同款：16:9 横幅（不套 2:3），透明底 PNG，只留镂空字标 + 片名 + 年份。
const HEADER_CARD = { w: 1920, h: 1080 }
// 卡片比例选项：默认比例 / 1024×1220 比例。
// 1024:1220 ≈ 256:305；这里只取这个宽高比，不把分辨率固定成 1024×1220：
// 保持长边 1500 的分辨率，宽度按比例取 1500×1024/1220≈1259（所有卡片统一 1259×1500）。
export const SHARE_RATIO_DEFAULT = 'default'
export const SHARE_RATIO_1024_1220 = '1024x1220'
const CARD_1024_1220 = { w: 1259, h: 1500, ratio: '1024:1220' }
function cardSizeFor(variant, ratio) {
  if (ratio === SHARE_RATIO_1024_1220) return CARD_1024_1220
  return variant === 'header' ? HEADER_CARD : SHARE_CARD
}
// 可切换的分享卡片样式：评分卡（默认）→ 剧照一句话 → 接触印样 → 演职信息 → 观影手记 → 字标海报（固定最后）
const BASE_VARIANTS = ['rating', 'mood', 'sheet', 'credits', 'note']
export const SHARE_VARIANTS = [...BASE_VARIANTS, 'header']

const PAPER = '#f2eee4'
const INK = '#141310'
const FONT = '"Jost Variable", "Noto Sans SC Variable", sans-serif'

const paper = (a) => `rgba(242,238,228,${a})`

// 解码后的图片按 URL 缓存：切换卡面图 / 重绘时复用同一批 Image，不再重复解码。
// 单张加载超时按失败处理（Film Stills 代理偶发挂起，不能一直把卡面压在 busy 状态）。
const IMG_TIMEOUT = 10000
const imgCache = new Map()
function loadImage(src) {
  if (!src) return Promise.resolve(null)
  const hit = imgCache.get(src)
  if (hit) return hit
  const promise = new Promise((resolve) => {
    const img = new Image()
    let settled = false
    let timer = 0
    const finish = (val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // 失败不留在缓存里：网络抖动 / 服务重启后再次选中还能重新拉取
      if (!val) imgCache.delete(src)
      resolve(val)
    }
    timer = setTimeout(() => finish(null), IMG_TIMEOUT)
    img.crossOrigin = 'anonymous'
    img.onload = () => finish(img)
    img.onerror = () => finish(null)
    img.src = src
  })
  imgCache.set(src, promise)
  return promise
}

// 卡面图候选源（按优先级）：选中的剧照来自 FilmGrab 代理时不能直接拿去画卡面 ——
//   • 代理对 TMDB 来源的全尺寸原图经常 502（实测约一半失败），而右栏网格里它的缩略图/后端都是通的。
//     这类地址改走自家后端 /api/image（同源、带缓存、稳定），直接拿 original 原图。
//   • 其余来源（Flim / FilmGrab 等）保留原图，但失败时退回同一张图的缩略图变体（网格已经加载过，必定可用），
//     而不是一下跳到默认海报 —— 那会让用户以为选中的剧照没生效。
export function cardImageCandidates(src) {
  if (!src) return []
  const out = []
  let proxy = null
  try {
    const u = new URL(src, window.location.origin)
    if (/\/filmgrab\/proxy$/.test(u.pathname)) proxy = u
  } catch { /* 不是合法 URL，按普通地址处理 */ }
  if (proxy) {
    const upstream = proxy.searchParams.get('url') || ''
    const m = /^https?:\/\/image\.tmdb\.org\/t\/p\/(original|w\d+|h\d+|face)\/([\w-]+\.(?:jpe?g|png|webp))$/i.exec(upstream)
    if (m) {
      // FilmGrab 代理里的 TMDB 原图地址：改走自家后端，不再碰这个不稳定的代理
      out.push(posterUrl(`/${m[2]}`, m[1]))
      out.push(posterUrl(`/${m[2]}`, 'w1280'))
    } else {
      out.push(src)
    }
    out.push(`${src}${src.includes('?') ? '&' : '?'}s=thumb`)
  } else {
    out.push(src)
  }
  return [...new Set(out.filter(Boolean))]
}

function measureTracked(ctx, text, spacing) {
  let w = 0
  for (const ch of [...String(text)]) w += ctx.measureText(ch).width + spacing
  return Math.max(0, w - spacing)
}

// Canvas 无原生字距（cross-browser）：逐字绘制。调用前 textBaseline / textAlign 需按预期设好。
function drawTracked(ctx, text, x, y, spacing) {
  let cx = x
  for (const ch of [...String(text)]) {
    ctx.fillText(ch, cx, y)
    cx += ctx.measureText(ch).width + spacing
  }
  return cx - spacing - x
}

// 卡面背景：选中图片 cover 铺满，叠轻微整体压暗；
// 顶部（片名）/ 底部（评分 + 年份）压暗用多停靠点 + 平滑曲线渐隐，
// 避免少量停靠点的陡跳变在画面上留下肉眼可见的横向分界线（Mach band）。
function drawCardBackground(ctx, img, w, h) {
  ctx.fillStyle = INK
  ctx.fillRect(0, 0, w, h)
  if (img) {
    drawImageCover(ctx, img, 0, 0, w, h)
    ctx.fillStyle = 'rgba(20,19,16,0.16)'
    ctx.fillRect(0, 0, w, h)
  }

  // 顶部渐隐：从 0.88 平滑衰减到 0
  const topH = 700
  let g = ctx.createLinearGradient(0, 0, 0, topH)
  const TOP_STEPS = 18
  for (let i = 0; i <= TOP_STEPS; i++) {
    const t = i / TOP_STEPS
    const a = 0.88 * Math.pow(1 - t, 1.8)
    g.addColorStop(t, `rgba(14,13,11,${a.toFixed(4)})`)
  }
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, topH)

  // 底部渐隐：smoothstep 曲线从 0 缓慢升到 0.94
  const botStart = h - 940
  g = ctx.createLinearGradient(0, botStart, 0, h)
  const BOT_STEPS = 24
  for (let i = 0; i <= BOT_STEPS; i++) {
    const t = i / BOT_STEPS
    const s = t * t * (3 - 2 * t)
    const a = 0.94 * Math.pow(s, 0.75)
    g.addColorStop(t, `rgba(14,13,11,${a.toFixed(4)})`)
  }
  ctx.fillStyle = g
  ctx.fillRect(0, botStart, w, h - botStart)
}

// 顶部片名：安静地展示——小字号、轻字重、克制阴影；按行数自动缩字号，最多 3 行
function drawTopTitle(ctx, text, cx, y, maxWidth, { maxLines = 3 } = {}) {
  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'center'
  ctx.fillStyle = paper(0.88)
  ctx.shadowColor = 'rgba(0,0,0,0.4)'
  ctx.shadowBlur = 10
  ctx.shadowOffsetY = 2
  let size = 20
  let lines = [text]
  for (const s of [32, 29, 26, 23, 20]) {
    ctx.font = `500 ${s}px ${FONT}`
    const fit = wrapText(ctx, text, maxWidth, s, 1.16, 0, false)
    if (fit.lines.length <= maxLines) {
      size = s
      lines = fit.lines.length ? fit.lines : [text]
      break
    }
    if (s === 20) {
      const cut = wrapText(ctx, text, maxWidth, s, 1.16, maxLines, true)
      lines = cut.lines.length ? cut.lines : [text]
    }
  }
  ctx.font = `500 ${size}px ${FONT}`
  let cy = y
  for (const line of lines) {
    ctx.fillText(line, cx, cy)
    cy += Math.round(size * 1.2)
  }
  ctx.restore()
  return cy
}

// 底部年份：小而安静，居中、宽字距
function drawBottomYear(ctx, text, cx, y, { size = 16, spacing = 5 } = {}) {
  const label = String(text || '').toUpperCase()
  if (!label) return
  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.fillStyle = paper(0.62)
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 10
  ctx.shadowOffsetY = 2
  ctx.font = `500 ${size}px ${FONT}`
  const tw = measureTracked(ctx, label, spacing)
  drawTracked(ctx, label, cx - tw / 2, y, spacing)
  ctx.restore()
}

// 聚合媒体评分：竖向逐行，图标 + 来源名居左，分档配色分数居右（无刻度条）。
// 行与行之间的间距由上部统一算好（space-between：等分剩余空间），这里只画单行块。
const PRESS_ITEM_H = 148
function drawPressItem(ctx, x, y, w, it, { iconSize = 96 } = {}) {
  ctx.save()
  const mid = y + iconSize / 2
  if (it.icon) ctx.drawImage(it.icon, x, mid - iconSize / 2, iconSize, iconSize)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = paper(0.92)
  ctx.shadowColor = 'rgba(0,0,0,0.35)'
  ctx.shadowBlur = 8
  ctx.font = `600 40px ${FONT}`
  drawTracked(ctx, String(it.label).toUpperCase(), x + iconSize + 26, mid + 2, 4)

  // 右侧分数：数值大号 + 分制小号，同一分档色
  const right = x + w
  ctx.textAlign = 'right'
  ctx.font = `600 30px ${FONT}`
  const unitW = it.unit ? ctx.measureText(it.unit).width : 0
  ctx.font = `600 92px ${FONT}`
  ctx.fillStyle = it.color
  ctx.fillText(it.valueText, right - unitW - 8, mid + 4)
  if (it.unit) {
    ctx.font = `600 30px ${FONT}`
    ctx.fillText(it.unit, right, mid + 26)
  }
  ctx.restore()
}

function buildPressItems(movie, ratings, myRating, t, includeMyRating = true) {
  const items = []
  const imdb = Number(ratings?.imdb)
  if (ratings?.imdb != null && Number.isFinite(imdb) && imdb > 0) {
    items.push({
      label: 'IMDb', icon: '/icons/imdb.svg', valueText: imdb.toFixed(1), value: imdb, max: 10,
      unit: '/10', color: SCORE10_COLORS.imdb,
    })
  }
  if (typeof movie?.rating === 'number' && Number.isFinite(movie.rating) && movie.rating > 0) {
    const tvMaze = movie.ratingSource === 'TVmaze'
    items.push({
      label: tvMaze ? 'TVmaze' : 'TMDB', icon: tvMaze ? null : '/icons/tmdb.svg',
      valueText: movie.rating.toFixed(1), value: movie.rating, max: 10, unit: '/10',
      color: tvMaze ? SCORE10_COLORS.tvmaze : SCORE10_COLORS.tmdb,
    })
  }
  const mc = Number(ratings?.metacritic)
  if (ratings?.metacritic != null && Number.isFinite(mc)) {
    const tier = metacriticTier(mc)
    items.push({
      label: 'Metacritic', icon: tier.icon,
      valueText: String(Math.round(mc)), value: mc, max: 100, unit: '/100',
      color: tier.color,
    })
  }
  const rt = Number(ratings?.rotten_tomatoes)
  if (ratings?.rotten_tomatoes != null && Number.isFinite(rt)) {
    const tier = tomatometerTier(rt)
    items.push({
      label: 'Tomatometer', icon: tier.icon,
      valueText: String(Math.round(rt)), value: rt, max: 100, unit: '%',
      color: tier.color,
    })
  }
  const pop = Number(ratings?.popcornmeter)
  if (ratings?.popcornmeter != null && Number.isFinite(pop)) {
    const tier = popcornTier(pop)
    items.push({
      label: 'Popcornmeter', icon: tier.icon,
      valueText: String(Math.round(pop)), value: pop, max: 100, unit: '%',
      color: tier.color,
    })
  }
  if (includeMyRating && Number.isInteger(myRating) && myRating >= 0 && myRating <= 10) {
    const tier = myRatingTier(myRating)
    items.push({
      label: t('share.rating.title'), icon: tier.icon,
      valueText: String(myRating), value: myRating, max: 10, unit: '/10',
      color: tier.color,
    })
  }
  return items
}

let antonReady = null
function ensureAntonFont() {
  if (!antonReady) {
    try {
      const face = new FontFace('LF Anton', `url(${ANTON_SOURCE}) format('woff2')`)
      antonReady = face.load().then((f) => { document.fonts.add(f) }).catch(() => null)
    } catch {
      antonReady = Promise.resolve(null)
    }
  }
  return antonReady
}

// 演职人员头像地址：电影用 TMDB profile_path（图片代理），剧集用 TVmaze 原始地址（代理）
function personPhoto(p) {
  if (!p) return null
  if (p.profile_path) return posterUrl(p.profile_path, 'w185')
  if (p.image) return tvImageUrl(p.image)
  return null
}

// 通用：按宽度约束逐级缩小字号/字距，让单行 tracked 文本不溢出
function fitTracked(ctx, text, maxWidth, startSize, startSpacing, weight = 500, minSize = 16) {
  let size = startSize
  let spacing = startSpacing
  const minSpacing = minSize < 16 ? 1 : 2
  ctx.font = `${weight} ${size}px ${FONT}`
  while (size > minSize && measureTracked(ctx, text, spacing) > maxWidth) {
    size -= 2
    spacing = Math.max(minSpacing, spacing - 0.5)
    ctx.font = `${weight} ${size}px ${FONT}`
  }
  return { size, spacing }
}

// 主创职位标签：同一人有多重身份（如导演兼编剧）时用 · 连起来，按当前语言翻译并转大写
function crewRoleLabel(p, t) {
  const list = Array.isArray(p.roles) && p.roles.length ? p.roles : (p.role ? [p.role] : [])
  return list.map((r) => String(t(`share.credit.${r}`) || r).toUpperCase()).join(' · ')
}

function drawCenteredTracked(ctx, text, cx, y, { size, spacing, weight = 500, color = paper(0.8) }) {
  ctx.font = `${weight} ${size}px ${FONT}`
  const tw = measureTracked(ctx, text, spacing)
  ctx.fillStyle = color
  drawTracked(ctx, text, cx - tw / 2, y, spacing)
}

// 字标海报卡：复刻「下拉揭示页眉」——深墨底 + 巨幅 LUMENFRAME 镂空字，选中图从字里透出，
// 下方居中片名 · 年份（宽字距小字），卡片无任何水印/标语。
// 字形用注册后的 Anton 直接 fillText + destination-in 合成（与页眉同字体、同字宽比例）。
function drawHeaderCard(ctx, { w, h, bgImg, title, year }) {
  // 纯黑实底：导出后不再是透明背景（避免在白色聊天/相册底上看不清），画布尺寸与比例保持原样
  ctx.save()
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, w, h)
  ctx.restore()

  const mw = w - 96
  const scale = mw / WORD_W
  const mh = Math.round(WORD_H * scale)
  const titleText = String(title || '').toUpperCase()
  const yearText = String(year || '').toUpperCase()
  const titleSize = Math.round(w * 0.036)
  const yearSize = Math.round(w * 0.024)

  // 字标 + 片名 + 年份作为一个整体在横幅里垂直居中
  const gap1 = Math.round(mh * 0.42)
  const titleH = titleText ? Math.round(titleSize * 1.5) : 0
  const yearGap = yearText ? Math.round(yearSize * 0.25) : 0
  const yearH = yearText ? Math.round(yearSize * 1.5) : 0
  const total = mh + (titleText ? gap1 + titleH : 0) + (yearText ? yearGap + yearH : 0)
  const my = Math.max(24, Math.round((h - total) / 2))

  if (bgImg) {
    const off = document.createElement('canvas')
    off.width = mw
    off.height = mh
    const octx = off.getContext('2d')
    if (octx) {
      drawImageCover(octx, bgImg, 0, 0, mw, mh)
      octx.globalCompositeOperation = 'destination-in'
      octx.fillStyle = '#ffffff'
      octx.textBaseline = 'alphabetic'
      octx.textAlign = 'left'
      octx.font = `400 ${200 * scale}px "LF Anton", "Anton", sans-serif`
      if ('letterSpacing' in octx) octx.letterSpacing = `${1 * scale}px`
      octx.fillText('LUMENFRAME', 0, WORD_BASELINE * scale)
      ctx.drawImage(off, Math.round((w - mw) / 2), my)
    }
  } else {
    // 没有任何可用图片时退化为实色字标：绝不能让字标整块消失
    ctx.save()
    ctx.fillStyle = paper(0.92)
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    ctx.font = `400 ${200 * scale}px "LF Anton", "Anton", sans-serif`
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${1 * scale}px`
    ctx.fillText('LUMENFRAME', Math.round((w - mw) / 2), my + WORD_BASELINE * scale)
    ctx.restore()
  }

  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.shadowColor = 'rgba(0,0,0,0.5)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 2
  const maxW = w - 140
  let cy = my + mh + gap1
  if (titleText) {
    const f = fitTracked(ctx, titleText, maxW, titleSize, 14, 500)
    drawCenteredTracked(ctx, titleText, w / 2, cy, { ...f, color: paper(0.86) })
    cy += titleH
  }
  if (yearText) {
    cy += yearGap
    const f = fitTracked(ctx, yearText, maxW, yearSize, 12, 500)
    drawCenteredTracked(ctx, yearText, w / 2, cy, { ...f, color: paper(0.6) })
  }
  ctx.restore()
}

// 演职人员方形头像（缺图时纸白底 + 首字母），带细描边
function drawPersonTile(ctx, img, x, y, size, name) {
  ctx.save()
  if (img) {
    drawImageCover(ctx, img, x, y, size, size)
  } else {
    ctx.fillStyle = paper(0.1)
    ctx.fillRect(x, y, size, size)
    ctx.fillStyle = paper(0.45)
    ctx.font = `500 ${Math.round(size * 0.4)}px ${FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText((name || '?').trim().slice(0, 1).toUpperCase(), x + size / 2, y + size / 2 + 2)
  }
  ctx.strokeStyle = paper(0.16)
  ctx.lineWidth = 2
  ctx.strokeRect(x + 1, y + 1, size - 2, size - 2)
  ctx.restore()
}

function drawSectionHead(ctx, text, x, y, w) {
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = paper(0.5)
  ctx.font = `600 22px ${FONT}`
  const tw = drawTracked(ctx, String(text).toUpperCase(), x, y, 5)
  ctx.strokeStyle = paper(0.14)
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x + tw + 22, y)
  ctx.lineTo(x + w, y)
  ctx.stroke()
  ctx.restore()
}

// 末尾「无头像人员」文字区的排版参数与测量（只有职位 + 姓名，不画头像/占位块）
const NOTE_ROLE_SIZE = 18
const NOTE_NAME_SIZE = 24
const NOTE_LINE_H = 42
const NOTE_ITEM_GAP = 38

function noteItemWidth(ctx, it) {
  let w = 0
  if (it.role) {
    ctx.font = `600 ${NOTE_ROLE_SIZE}px ${FONT}`
    w += measureTracked(ctx, it.role, 3) + 12
  }
  ctx.font = `500 ${NOTE_NAME_SIZE}px ${FONT}`
  w += measureTracked(ctx, it.name, 0.3)
  return w
}

function layoutNoteLines(ctx, items, maxW) {
  const lines = []
  let cur = []
  let cx = 0
  for (const it of items) {
    const w = noteItemWidth(ctx, it)
    if (cur.length && cx + NOTE_ITEM_GAP + w > maxW) {
      lines.push(cur)
      cur = []
      cx = 0
    }
    const x = cur.length ? cx + NOTE_ITEM_GAP : 0
    cur.push({ it, x, w })
    cx = x + w
  }
  if (cur.length) lines.push(cur)
  return lines
}

function drawNoteLines(ctx, lines, x, y) {
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  lines.forEach((line, li) => {
    const cy = y + li * NOTE_LINE_H + NOTE_LINE_H / 2
    for (const { it, x: dx } of line) {
      let tx = x + dx
      if (it.role) {
        ctx.font = `600 ${NOTE_ROLE_SIZE}px ${FONT}`
        ctx.fillStyle = paper(0.42)
        const rw = measureTracked(ctx, it.role, 3)
        drawTracked(ctx, it.role, tx, cy, 3)
        tx += rw + 12
      }
      ctx.font = `500 ${NOTE_NAME_SIZE}px ${FONT}`
      ctx.fillStyle = paper(0.82)
      drawTracked(ctx, it.name, tx, cy, 0.3)
    }
    // 条目之间的圆点分隔
    ctx.fillStyle = paper(0.26)
    for (const { x: dx } of line) {
      if (dx <= 0) continue
      ctx.beginPath()
      ctx.arc(x + dx - NOTE_ITEM_GAP / 2, cy, 2.5, 0, Math.PI * 2)
      ctx.fill()
    }
  })
  ctx.restore()
}

// 分区内的「无头像人员」文字区：不加分隔线，直接流式排布（职位 姓名 · 姓名…）
const NOTE_TOP_PAD = 14
function drawCreditsNote(ctx, lines, px, top) {
  drawNoteLines(ctx, lines, px, top + NOTE_TOP_PAD)
}

// 演职信息卡：顶部片名 → 主创网格（两列头像）→ 无头像主创文字区
// → 主要演员（5 列方形头像 + 姓名）→ 无头像演员文字区 → 底部年份。
// 无头像的人按所属分区就近放在各自网格下方（主创的跟主创、演员的跟演员），不混排。
// 深墨底叠极淡的海报底纹；同一职位可有多个（如两位导演）。
function drawCreditsCard(ctx, { movie, w, h, bgImg, photoMap, t }) {
  ctx.fillStyle = INK
  ctx.fillRect(0, 0, w, h)
  if (bgImg) {
    drawImageCover(ctx, bgImg, 0, 0, w, h)
    ctx.fillStyle = 'rgba(14,13,11,0.975)'
    ctx.fillRect(0, 0, w, h)
  }

  const px = 76
  const pw = w - px * 2
  const top = 64
  const title = movie.title || movie.name || ''
  const titleEnd = drawTopTitle(ctx, title, w / 2, top, w - 140, { maxLines: 2 })

  // 底部年份（与评分卡同位置同字号）；年份上方留出净空，文字区不压到年份
  const yearText = movie.kind === 'tv' ? (movie.yearRange || movie.year || '') : (movie.year || '')
  const yearTop = h - 56
  drawBottomYear(ctx, yearText, w / 2, yearTop)
  const contentBottom = yearText ? yearTop - 36 : h - 64

  const imgOf = (p) => {
    const s = personPhoto(p)
    return s ? photoMap.get(s) || null : null
  }
  // 有头像的进网格（保持原番位/职位顺序），没有头像的按分区就近排到各自网格下方；
  // 候选池与加载头像的范围一致：主创全部（至多 10）、番位前 10 的主演。
  const crewWith = []
  const crewNo = []
  const castWith = []
  const castNo = []
  for (const p of (movie.credits?.keyCrew || []).slice(0, 10)) (imgOf(p) ? crewWith : crewNo).push(p)
  for (const p of (movie.credits?.cast || []).slice(0, 10)) (imgOf(p) ? castWith : castNo).push(p)
  const crew = crewWith
  const cast = castWith

  // 两组无头像文字区各自成块：主创带职位前缀，演员只列姓名
  const crewNoteLines = crewNo.length
    ? layoutNoteLines(ctx, crewNo.slice(0, 8).map((p) => ({
        role: crewRoleLabel(p, t),
        name: p.name,
      })), pw)
    : []
  const castNoteLines = castNo.length
    ? layoutNoteLines(ctx, castNo.slice(0, 8).map((p) => ({ role: '', name: p.name })), pw)
    : []
  // 文字区块高：顶部留白 NOTE_TOP_PAD + 每行行高（无分隔线）
  const crewNoteH = crewNoteLines.length ? NOTE_TOP_PAD + crewNoteLines.length * NOTE_LINE_H : 0
  const castNoteH = castNoteLines.length ? NOTE_TOP_PAD + castNoteLines.length * NOTE_LINE_H : 0

  // 主要演员区固定高度（5 列网格）：用来反推主创区可用行高，让整张卡填满不露大片空白
  const castCols = 5
  const castGapX = 20
  const castGapY = 32
  const castCellW = Math.floor((pw - castGapX * (castCols - 1)) / castCols)
  const castRowH = castCellW + 66
  const castRows = Math.ceil(cast.length / castCols)
  const castHeadH = cast.length ? 46 : 0
  const castH = castRows ? castRows * castRowH + (castRows - 1) * castGapY : 0
  const castBlockH = castHeadH + castH + castNoteH

  const crewCols = crew.length > 1 ? 2 : 1
  const crewGapX = 28
  const crewCellW = (pw - crewGapX * (crewCols - 1)) / crewCols
  const crewRows = Math.ceil(crew.length / crewCols)
  const crewHeadGap = 44
  const minGap = 44
  const gapsMin = (crew.length ? crewHeadGap : 0) + (castBlockH ? minGap : 0)
  const crewRowH = crewRows
    ? Math.max(104, Math.min(150, Math.floor(((contentBottom - titleEnd - crewNoteH - castBlockH - gapsMin) / crewRows))))
    : 0
  const crewH = crewRows * crewRowH
  const crewBlockH = crewH + crewNoteH

  // 剩余纵向空间平分到「片名→主创」「主创→演员」两段间距，演员区底部贴着年份上方净空
  let gapA = 0
  let gapB = 0
  if (crew.length || crewNoteLines.length) {
    const free = Math.max(0, contentBottom - titleEnd - crewBlockH - castBlockH)
    if (crew.length) {
      gapA = Math.max(36, Math.min(140, Math.round(free * 0.45)))
      gapB = castBlockH ? Math.max(36, free - gapA) : 0
    } else {
      gapA = crewHeadGap
      gapB = castBlockH ? Math.max(minGap, free - gapA) : 0
    }
  }

  const crewY = titleEnd + gapA
  if (crew.length) {
    const avatar = 90
    const textOffset = avatar + 24
    const textW = crewCellW - textOffset
    crew.forEach((p, i) => {
      const col = i % crewCols
      const row = Math.floor(i / crewCols)
      const x = px + col * (crewCellW + crewGapX)
      const y = crewY + row * crewRowH
      const imgTop = y + Math.round((crewRowH - avatar) / 2)
      drawPersonTile(ctx, imgOf(p), x, imgTop, avatar, p.name)
      const tx = x + textOffset
      const midY = y + crewRowH / 2
      ctx.save()
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      // 职位小字（同一职位允许多位；一人多职如导演兼编剧合并显示为 DIRECTOR · WRITER）
      const roleText = crewRoleLabel(p, t)
      const rf = fitTracked(ctx, roleText, textW, 20, 3.5, 600, 13)
      ctx.fillStyle = paper(0.46)
      ctx.font = `600 ${rf.size}px ${FONT}`
      drawTracked(ctx, roleText, tx, midY - 23, rf.spacing)
      // 姓名（超长自动缩字号，不溢出到右列）
      const nf = fitTracked(ctx, p.name, textW, 34, 0.4, 500)
      ctx.fillStyle = paper(0.92)
      ctx.font = `500 ${nf.size}px ${FONT}`
      drawTracked(ctx, p.name, tx, midY + 17, nf.spacing)
      ctx.restore()
    })
  }
  // 无头像主创：紧跟在主创网格下方（主要演员区上方）
  if (crewNoteLines.length) {
    drawCreditsNote(ctx, crewNoteLines, px, crew.length ? crewY + crewH : crewY)
  }

  if (cast.length || castNoteLines.length) {
    let y
    if (crew.length || crewNoteLines.length) y = crewY + crewBlockH + gapB
    else y = Math.max(titleEnd + crewHeadGap, contentBottom - castBlockH)

    let gridY = y
    if (cast.length) {
      drawSectionHead(ctx, t('share.credits.cast'), px, y + 12, pw)
      gridY = y + castHeadH
      const avatar = castCellW
      cast.forEach((p, i) => {
        const col = i % castCols
        const row = Math.floor(i / castCols)
        const x = px + col * (castCellW + castGapX)
        const yy = gridY + row * (castRowH + castGapY)
        drawPersonTile(ctx, imgOf(p), x, yy, avatar, p.name)
        ctx.save()
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillStyle = paper(0.86)
        ctx.font = `500 22px ${FONT}`
        const wrapped = wrapText(ctx, p.name, castCellW, 22, 1.25, 2, true)
        const lines = wrapped?.lines?.length ? wrapped.lines : [p.name]
        let ny = yy + avatar + 13
        for (const line of lines) {
          ctx.fillText(line, x + castCellW / 2, ny)
          ny += 27
        }
        ctx.restore()
      })
    }
    // 无头像演员：紧跟演员网格下方
    if (castNoteLines.length) {
      drawCreditsNote(ctx, castNoteLines, px, cast.length ? gridY + castH : y)
    }
  }
}

// 氛围卡的一句话：优先官方 tagline（后端透传 TMDB），没有就取简介首句（太短再顺带第二句）
function firstSentenceOf(text) {
  const s = String(text || '').trim()
  if (!s) return ''
  const m = /^(.{12,220}?[.!?。！？])(?:\s|$)/.exec(s)
  return (m ? m[1] : s).trim()
}
function moodLineOf(movie) {
  const tag = String(movie?.tagline || '').trim()
  if (tag) return tag
  const ov = String(movie?.overview || '').trim()
  if (!ov) return ''
  let line = firstSentenceOf(ov)
  if (line.length < 60) {
    const rest = ov.slice(line.length).trim()
    if (rest) {
      const two = `${line} ${firstSentenceOf(rest)}`
      if (two.length <= 220) line = two
    }
  }
  return line
}

// 氛围卡：剧照满铺整张卡，左上角片名 + 年份，左下角一句话（tagline / 简介首句）。
// 不放评分、不放来源 logo——这张卡只负责气质，一眼像电影日记里的一页。
function drawMoodCard(ctx, { w, h, bgImg, line, title, year }) {
  ctx.fillStyle = INK
  ctx.fillRect(0, 0, w, h)
  if (bgImg) drawImageCover(ctx, bgImg, 0, 0, w, h)

  // 轻压暗 + 上下多停靠点平滑渐隐（与评分卡同一套曲线，避免横向分界线）
  ctx.fillStyle = 'rgba(14,13,11,0.14)'
  ctx.fillRect(0, 0, w, h)
  let g = ctx.createLinearGradient(0, 0, 0, 440)
  const TOP_N = 18
  for (let i = 0; i <= TOP_N; i++) {
    const t = i / TOP_N
    g.addColorStop(t, `rgba(14,13,11,${(0.62 * Math.pow(1 - t, 1.7)).toFixed(4)})`)
  }
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, 440)

  const botStart = h - 940
  g = ctx.createLinearGradient(0, botStart, 0, h)
  const BOT_N = 24
  for (let i = 0; i <= BOT_N; i++) {
    const t = i / BOT_N
    const s = t * t * (3 - 2 * t)
    g.addColorStop(t, `rgba(14,13,11,${(0.9 * Math.pow(s, 0.78)).toFixed(4)})`)
  }
  ctx.fillStyle = g
  ctx.fillRect(0, botStart, w, h - botStart)

  const px = 84
  const maxW = w - px * 2
  const titleText = String(title || '').toUpperCase()
  const yearText = String(year || '').toUpperCase()

  // 顶部左对齐：片名（宽字距小字）+ 年份
  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 14
  ctx.shadowOffsetY = 2
  let topY = 76
  if (titleText) {
    const f = fitTracked(ctx, titleText, maxW, 34, 12, 500)
    ctx.fillStyle = paper(0.88)
    ctx.font = `500 ${f.size}px ${FONT}`
    drawTracked(ctx, titleText, px, topY, f.spacing)
    topY += Math.round(f.size * 1.5) + 6
  }
  if (yearText) {
    const f = fitTracked(ctx, yearText, maxW, 21, 8, 500)
    ctx.fillStyle = paper(0.58)
    ctx.font = `500 ${f.size}px ${FONT}`
    drawTracked(ctx, yearText, px, topY, f.spacing)
  }
  ctx.restore()

  if (!line) return
  // 底部一句话：字号克制（最大 44）、轻字重、低一点的不透明度——只做氛围，不抢画面。
  // 从大到小试字号，最多 4 行，不与底边贴死（留 96px）
  let chosen = null
  for (const size of [44, 40, 36, 32, 29, 26, 24]) {
    ctx.font = `400 ${size}px ${FONT}`
    const m = wrapText(ctx, line, maxW, size, 1.46, 4, true)
    if (!m.lines.length) continue
    const truncated = m.lines[m.lines.length - 1].endsWith('…')
    chosen = { size, ...m }
    if (!truncated && m.lines.length <= 4) break
  }
  if (!chosen) return
  const { size, lines, lineHeight } = chosen
  const y0 = h - 96 - lines.length * lineHeight

  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.shadowColor = 'rgba(0,0,0,0.4)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 2
  ctx.fillStyle = paper(0.82)
  ctx.font = `400 ${size}px ${FONT}`
  let cy = y0
  for (const l of lines) {
    ctx.fillText(l, px, cy)
    cy += lineHeight
  }
  ctx.restore()
}

// 接触印样卡：不显示片名 / 年份 / 编号，画面全部留给照片。
// 画布固定 2:3 竖幅：
// - 海报类竖图（aspect ≤ 0.95）永远保持自己的原始比例（2:3），任何情况下都不裁切；
// - 横图（16:9 剧照 / 背景图）按情况自适应，必要时在格子里居中 cover 裁切；
// - 行间距固定 SHEET_GAP，行内铺满内框宽度；能铺满内框高度时四边外边距统一为 SHEET_PAD，
//   只有纯海报且数学上无法同时满足「不裁海报 + 四边等距」时，才整体等比居中（仍不裁海报）。
const SHEET_PAD = 26
const SHEET_GAP = 14
const POSTER_MAX_ASPECT = 0.95

export const SHEET_WEIGHT_MIN = 0.5
export const SHEET_WEIGHT_MAX = 3.5
const weightOf = (f) => Math.max(SHEET_WEIGHT_MIN, Math.min(SHEET_WEIGHT_MAX, Number(f?.weight) || 1))

function computeSheetLayout(frames, w, h) {
  const list = (frames || []).filter((f) => f && f.img)
  const tiles = []
  if (!list.length) return tiles
  const pad = SHEET_PAD
  const gap = SHEET_GAP
  const W = w - pad * 2
  const H = h - pad * 2
  const aspectOf = (f) => (f.aspect > 0 ? f.aspect : 16 / 9)
  const isPoster = (f) => aspectOf(f) <= POSTER_MAX_ASPECT
  const hasWeights = list.some((f) => weightOf(f) !== 1)
  // 权重为 1 的海报仍锁 2:3 不裁切；被手动改过权重的海报/横图一起进入弹性分配（cover 填充各自盒子）
  const isFixedPoster = (f) => isPoster(f) && weightOf(f) === 1

  // 单张：保持原始比例（海报 2:3 不裁切）居中放大到最大
  if (list.length === 1) {
    const f = list[0]
    const a = aspectOf(f)
    let tw = W
    let th = tw / a
    if (th > H) { th = H; tw = th * a }
    tiles.push({ f, x: (w - tw) / 2, y: (h - th) / 2, w: tw, h: th, slotIndex: f.index })
    return tiles
  }

  // 把 N 张按顺序均分到 R 行（每行张数最多差 1）
  const splitRows = (R) => {
    const base = Math.floor(list.length / R)
    const extra = list.length % R
    const rows = []
    let idx = 0
    for (let r = 0; r < R; r++) {
      const size = base + (r < extra ? 1 : 0)
      rows.push(list.slice(idx, idx + size))
      idx += size
    }
    return rows
  }

  // 有自定义大小时的补充候选分行：保序最优 DP，使每行权重和尽量接近总权重/R（大块自然与更少的小块同行）
  const splitRowsByWeight = (R) => {
    const N = list.length
    if (R > N || R < 1) return null
    const ws = list.map((f) => weightOf(f))
    const pw = [0]
    for (const w of ws) pw.push(pw[pw.length - 1] + w)
    const target = (pw[N] / R) || 1
    const maxPerRow = Math.max(2, Math.ceil(N / R) * 2)
    const segCost = (j, i) => {
      const rw = pw[i] - pw[j]
      const over = i - j - maxPerRow
      return Math.pow((rw - target) / target, 2) + (over > 0 ? over * 0.35 : 0)
    }
    const dp = Array.from({ length: R + 1 }, () => new Array(N + 1).fill(Infinity))
    const par = Array.from({ length: R + 1 }, () => new Array(N + 1).fill(-1))
    dp[0][0] = 0
    for (let r = 1; r <= R; r++) {
      for (let i = r; i <= N - (R - r); i++) {
        for (let j = r - 1; j < i; j++) {
          if (dp[r - 1][j] === Infinity) continue
          const c = dp[r - 1][j] + segCost(j, i)
          if (c < dp[r][i] - 1e-9) { dp[r][i] = c; par[r][i] = j }
        }
      }
    }
    if (dp[R][N] === Infinity) return null
    const rows = new Array(R)
    let i = N
    for (let r = R; r >= 1; r--) {
      const j = par[r][i]
      rows[r - 1] = list.slice(j, i)
      i = j
    }
    return rows
  }

  let best = null
  let fallback = null
  for (let R = 1; R <= list.length; R++) {
    const partitions = [splitRows(R)]
    if (hasWeights) {
      const wp = splitRowsByWeight(R)
      if (wp) {
        const keyOf = (rows) => rows.map((r) => r.map((f) => f.index).join(',')).join('|')
        if (keyOf(wp) !== keyOf(partitions[0])) partitions.push(wp)
      }
    }

    for (const part of partitions) {
      const infos = part.map((chunk) => {
        const n = chunk.length
        let fixedSumA = 0
        let flexSumA = 0      // 加权后的横向分配权重和（决定行内谁分多宽）
        let flexSumANat = 0   // 未加权的自然宽高比和（决定行的自然高度，不随权重塌缩）
        let sumWt = 0
        let nX = 0
        chunk.forEach((f) => {
          const a = aspectOf(f)
          const w = weightOf(f)
          sumWt += w
          if (isFixedPoster(f)) fixedSumA += a
          else { flexSumA += a * w; flexSumANat += a; nX += 1 }
        })
        const naturalH = (W - (n - 1) * gap) / (fixedSumA + flexSumANat)
        // 行高权重：块被调大时所在行分到更多高度（平均权重越大行越高），1 时与原版完全一致
        const effNat = naturalH * Math.pow(sumWt / n, 0.55)
        return { chunk, n, fixedSumA, flexSumA, sumWt, nX, naturalH, effNat }
      })
      const anyFlex = infos.some((i) => i.nX > 0)

      if (anyFlex) {
        // 纯海报行：行高由「海报按 2:3 铺满整行」唯一确定（不裁切）
        const sumFixed = infos.reduce((s, i) => s + (i.nX === 0 ? i.naturalH : 0), 0)
        const flexInfos = infos.filter((i) => i.nX > 0)
        const sumEff = flexInfos.reduce((s, i) => s + i.effNat, 0)
        // 含横图的行：按 effNat（自然行高 × 行平均权重系数）分配剩余高度
        const Hf = H - (R - 1) * gap - sumFixed
        if (Hf <= 0 || sumEff <= 0) continue
        let cost = 0
        let minLog = Infinity
        let maxLog = -Infinity
        let valid = true
        const heights = new Map()
        for (const i of flexInfos) {
          const hr = (Hf * i.effNat) / sumEff
          const availX = W - (i.n - 1) * gap - hr * i.fixedSumA
          if (hr <= 0 || availX <= 0) { valid = false; break }
          const kX = availX / i.flexSumA
          const logRatio = Math.log(hr / kX)
          cost += i.nX * Math.abs(logRatio)
          // 防止某一块权重过大把同行其它块压成细条：太窄/太矮的格子给平滑罚分
          for (const f of i.chunk) {
            if (isFixedPoster(f)) continue
            const twK = kX * aspectOf(f) * weightOf(f)
            if (twK < 160) cost += (160 - Math.max(0, twK)) / 40
            if (hr < 120) cost += (120 - hr) / 40
            if (twK < 40) { valid = false; break }
          }
          if (!valid) break
          if (logRatio < minLog) minLog = logRatio
          if (logRatio > maxLog) maxLog = logRatio
          heights.set(i, hr)
        }
        if (!valid) continue
        cost += 4 * (maxLog - minLog)
        if (!best || cost < best.cost - 1e-6) best = { cost, type: 'mixed', infos, heights }
      } else {
        // 全部是未改权重的海报：每行按 2:3 铺满宽度得到自然行高；剩余高度放进行间距
        const sumH = infos.reduce((s, i) => s + i.naturalH, 0) + (R - 1) * gap
        const extra = H - sumH
        if (R >= 2 && extra >= -0.5) {
          const gapY = gap + Math.max(0, extra) / (R - 1)
          if (gapY <= 140) {
            const cost = 0.001 * gapY
            if (!best || cost < best.cost) best = { cost, type: 'posters', infos, gapY }
          }
        }
        const scale = Math.min(1, H / Math.max(1, sumH))
        const blockH = sumH * scale
        const score = Math.abs(blockH - H) / H + Math.abs(W * scale - W) / W
        if (!fallback || score < fallback.score) {
          fallback = { score, infos, scale, blockH }
        }
      }
    }
  }

  if (!best) {
    if (!fallback) return tiles
    const { infos, scale, blockH } = fallback
    const g = gap * scale
    const x0 = (w - W * scale) / 2
    let y = (h - blockH) / 2
    infos.forEach((info) => {
      const hr = info.naturalH * scale
      let x = x0
      info.chunk.forEach((f) => {
        const tw = hr * aspectOf(f)
        tiles.push({ f, x, y, w: tw, h: hr, slotIndex: f.index })
        x += tw + g
      })
      y += hr + g
    })
    return tiles
  }

  if (best.type === 'posters') {
    let y = pad
    best.infos.forEach((info) => {
      const hr = info.naturalH
      let x = pad
      info.chunk.forEach((f) => {
        const tw = hr * aspectOf(f)
        tiles.push({ f, x, y, w: tw, h: hr, slotIndex: f.index })
        x += tw + gap
      })
      y += hr + best.gapY
    })
    return tiles
  }

  let y = pad
  best.infos.forEach((info) => {
    const hr = info.nX === 0 ? info.naturalH : best.heights.get(info)
    let x = pad
    if (info.nX === 0) {
      info.chunk.forEach((f) => {
        const tw = hr * aspectOf(f)
        tiles.push({ f, x, y, w: tw, h: hr, slotIndex: f.index })
        x += tw + gap
      })
    } else {
      const availX = W - (info.n - 1) * gap - hr * info.fixedSumA
      info.chunk.forEach((f) => {
        const tw = isFixedPoster(f) ? hr * aspectOf(f) : (availX * aspectOf(f) * weightOf(f)) / info.flexSumA
        tiles.push({ f, x, y, w: tw, h: hr, slotIndex: f.index })
        x += tw + gap
      })
    }
    y += hr + gap
  })
  return tiles
}

function drawSheetCard(ctx, { w, h, frames, onLayout }) {
  ctx.fillStyle = INK
  ctx.fillRect(0, 0, w, h)

  const tiles = computeSheetLayout(frames, w, h)
  tiles.forEach((t) => {
    // 相框：先铺一层纸白微光底，再按真实比例 cover 绘制
    ctx.fillStyle = paper(0.06)
    ctx.fillRect(t.x, t.y, t.w, t.h)
    drawImageCover(ctx, t.f.img, t.x, t.y, t.w, t.h)
    ctx.strokeStyle = paper(0.1)
    ctx.lineWidth = 2
    ctx.strokeRect(t.x + 1, t.y + 1, t.w - 2, t.h - 2)
  })
  if (onLayout) {
    onLayout(tiles.map((t) => ({
      x: t.x, y: t.y, w: t.w, h: t.h,
      slotIndex: t.slotIndex,
      src: t.f.src || null,
    })))
  }
}

// 观影手记卡：选中的卡面图 / 海报铺满做背景（压暗 + 顶部与底部渐隐 + 中部柔光暗角保证文字可读），
// 顶部片名；中部个人评分（分档色星标 + 大号数字 + /10）；下方一句手记短评（居中断行）；
// 底部观看日期与年份。手记与日期只保存在本机。没有背景图时退回墨底 + 极淡暖色光晕。
function drawNoteCard(ctx, { w, h, bgImg, title, yearText, note, dateText, dateLabel, ratingLabel, rating, tier, ratingIcon }) {
  ctx.fillStyle = INK
  ctx.fillRect(0, 0, w, h)

  if (bgImg) {
    drawImageCover(ctx, bgImg, 0, 0, w, h)
    // 整体压暗，保留画面细节但不抢文字
    ctx.fillStyle = 'rgba(14,13,11,0.34)'
    ctx.fillRect(0, 0, w, h)

    // 顶部渐隐（片名区域）
    let g = ctx.createLinearGradient(0, 0, 0, 560)
    const TOP_N = 20
    for (let i = 0; i <= TOP_N; i++) {
      const t = i / TOP_N
      g.addColorStop(t, `rgba(14,13,11,${(0.86 * Math.pow(1 - t, 1.8)).toFixed(4)})`)
    }
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, 560)

    // 底部渐隐（手记 + 日期 + 年份区域）
    const botStart = h - 860
    g = ctx.createLinearGradient(0, botStart, 0, h)
    const BOT_N = 26
    for (let i = 0; i <= BOT_N; i++) {
      const t = i / BOT_N
      const s = t * t * (3 - 2 * t)
      g.addColorStop(t, `rgba(14,13,11,${(0.94 * Math.pow(s, 0.75)).toFixed(4)})`)
    }
    ctx.fillStyle = g
    ctx.fillRect(0, botStart, w, h - botStart)

    // 中部柔光暗角：评分数字后面压一层圆形的暗影，边缘自然过渡
    const cy = h * 0.46
    const vg = ctx.createRadialGradient(w / 2, cy, 30, w / 2, cy, h * 0.42)
    const VG_N = 16
    for (let i = 0; i <= VG_N; i++) {
      const t = i / VG_N
      const s = t * t * (3 - 2 * t)
      vg.addColorStop(t, `rgba(14,13,11,${(0.46 * (1 - s)).toFixed(4)})`)
    }
    ctx.fillStyle = vg
    ctx.fillRect(0, 0, w, h)
  } else {
    // 极淡暖色光晕，避免大面积纯色显得死板
    const glow = ctx.createRadialGradient(w / 2, h * 0.34, 40, w / 2, h * 0.34, h * 0.6)
    glow.addColorStop(0, 'rgba(242,238,228,0.06)')
    glow.addColorStop(1, 'rgba(242,238,228,0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, w, h)
  }

  const titleEnd = drawTopTitle(ctx, title, w / 2, 48, w - 160)
  const yearTop = h - 56
  drawBottomYear(ctx, yearText, w / 2, yearTop)

  const rated = Number.isInteger(rating) && rating >= 0 && rating <= 10
  const accent = rated && tier ? tier.color : paper(0.3)

  const midTop = Math.max(titleEnd + 110, 320)
  const shift = rated && ratingIcon ? 116 : 0
  if (rated && ratingIcon) {
    const iconSize = 88
    ctx.save()
    ctx.shadowColor = 'rgba(0,0,0,0.45)'
    ctx.shadowBlur = 18
    ctx.shadowOffsetY = 3
    ctx.drawImage(ratingIcon, Math.round((w - iconSize) / 2), midTop, iconSize, iconSize)
    ctx.restore()
  }

  // 小标签：MY RATING
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const labelText = String(ratingLabel || '').toUpperCase()
  const lf = fitTracked(ctx, labelText, w - 240, 19, 8, 600)
  ctx.font = `600 ${lf.size}px ${FONT}`
  ctx.fillStyle = paper(0.62)
  ctx.shadowColor = 'rgba(0,0,0,0.5)'
  ctx.shadowBlur = 14
  ctx.shadowOffsetY = 2
  const lw = measureTracked(ctx, labelText, lf.spacing)
  drawTracked(ctx, labelText, Math.round((w - lw) / 2), midTop + shift, lf.spacing)

  // 大号分数 + /10（未评分时用小一号的破折号，避免一条巨大的灰块）
  const numText = rated ? String(rating) : '—'
  const numSize = rated ? 300 : 150
  ctx.font = `500 ${numSize}px ${FONT}`
  const numW = ctx.measureText(numText).width
  const unitSize = 38
  ctx.font = `400 ${unitSize}px ${FONT}`
  const unitW = rated ? ctx.measureText('/10').width : 0
  const gap = rated ? 18 : 0
  const totalW = numW + gap + unitW
  const numX = Math.round((w - totalW) / 2)
  const baseline = midTop + shift + (rated ? 296 : 214)
  ctx.textBaseline = 'alphabetic'
  ctx.font = `500 ${numSize}px ${FONT}`
  ctx.shadowColor = 'rgba(0,0,0,0.5)'
  ctx.shadowBlur = 28
  ctx.shadowOffsetY = 4
  ctx.fillStyle = accent
  ctx.fillText(numText, numX, baseline)
  if (rated) {
    ctx.shadowBlur = 14
    ctx.font = `400 ${unitSize}px ${FONT}`
    ctx.fillStyle = paper(0.62)
    ctx.fillText('/10', numX + numW + gap, baseline)
  }
  ctx.restore()

  // 手记短评（上限 400 字）：短句大字号居中；长文自动逐级缩字号、放开行数，
  // 在日期上方整块区域内完整排下，不截省略号；超过 5 行长段落改为左对齐居中栏，长文更易读。
  const noteText = String(note || '').trim()
  const noteTop = baseline + 72
  const dateY = h - 148
  if (noteText) {
    const nMaxW = w - 200
    const availTop = noteTop
    const availBottom = dateY - 48
    const availH = availBottom - availTop
    let chosen = null
    for (const size of [46, 42, 38, 34, 30, 28, 26, 24, 22, 20, 18, 16]) {
      ctx.font = `400 ${size}px ${FONT}`
      const lhRatio = size >= 30 ? 1.5 : 1.42
      const lineH = size * lhRatio
      const maxLines = Math.max(3, Math.floor(availH / lineH))
      const m = wrapText(ctx, noteText, nMaxW, size, lhRatio, maxLines, true)
      if (!m.lines.length) continue
      const truncated = m.lines[m.lines.length - 1].endsWith('…')
      chosen = { size, ...m }
      if (!truncated && m.height <= availH) break
    }
    if (chosen) {
      const blockH = chosen.lines.length * chosen.lineHeight
      let ny = Math.round(availTop + Math.max(0, (availBottom - availTop - blockH) * (chosen.lines.length > 5 ? 0.42 : 0.3)))
      ctx.save()
      ctx.textBaseline = 'top'
      ctx.fillStyle = paper(0.9)
      ctx.shadowColor = 'rgba(0,0,0,0.55)'
      ctx.shadowBlur = 16
      ctx.shadowOffsetY = 2
      ctx.font = `400 ${chosen.size}px ${FONT}`
      const longPara = chosen.lines.length > 5
      const colW = Math.min(nMaxW, Math.max(...chosen.lines.map((l) => ctx.measureText(l).width)))
      ctx.textAlign = longPara ? 'left' : 'center'
      const tx = longPara ? Math.round((w - colW) / 2) : w / 2
      for (const l of chosen.lines) {
        ctx.fillText(l, tx, ny)
        ny += chosen.lineHeight
      }
      ctx.restore()
    }
  }

  // 观看日期（在年份上方）
  if (dateText) {
    ctx.save()
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    const dt = `${String(dateLabel || '').toUpperCase()} ${dateText}`.trim()
    const df = fitTracked(ctx, dt, w - 240, 20, 6, 500)
    ctx.font = `500 ${df.size}px ${FONT}`
    ctx.fillStyle = paper(0.62)
    ctx.shadowColor = 'rgba(0,0,0,0.5)'
    ctx.shadowBlur = 10
    ctx.shadowOffsetY = 2
    const dw = measureTracked(ctx, dt, df.spacing)
    drawTracked(ctx, dt, Math.round((w - dw) / 2), dateY, df.spacing)
    ctx.restore()
  }
}

// 评分卡：选中图铺满 + 压暗渐变 + 片名 / 聚合媒体评分 / 个人评分 / 年份
function drawRatingCard(ctx, { movie, w, h, bgImg, title, yearText, pressItems }) {
  drawCardBackground(ctx, bgImg, w, h)

  // 顶部片名（安静展示，贴近上边缘）
  const titleEnd = drawTopTitle(ctx, title, w / 2, 36, w - 160)

  // 底部年份（贴近下边缘）
  const yearTop = h - 56
  drawBottomYear(ctx, yearText, w / 2, yearTop)

  // 聚合媒体评分 + 个人评分：紧接片名下方起排，首行上方零留白，行间 gap 等分剩余空间
  if (pressItems.length) {
    const n = pressItems.length
    const px = 72
    const pw = w - px * 2
    const zoneTop = titleEnd + 64
    const zoneBottom = yearTop - 64
    const zoneH = zoneBottom - zoneTop
    const startY = zoneTop
    let pitch = 0
    if (n > 1) {
      const gap = Math.min(300, (zoneH - n * PRESS_ITEM_H) / (n - 1))
      pitch = PRESS_ITEM_H + gap
    }
    pressItems.forEach((it, i) => drawPressItem(ctx, px, Math.round(startY + i * pitch), pw, it))
  }
}

// 卡面状态与 Canvas 绘制（详情页分享模式：左栏预览 + 导出）
// variant: 'rating' 评分卡 | 'mood' 剧照一句话 | 'sheet' 接触印样 | 'credits' 演职信息 | 'note' 观影手记 | 'header' 字标海报
export function useShareCard({ movie, ratings, posterSrc, cardImage, myRating = null, variant = 'rating', ratio = SHARE_RATIO_DEFAULT, active = true, backdrops = [], sheetDeck = null, journal = null, showMyRating = true }) {
  const { t } = useI18n()
  const canvasRef = useRef(null)
  const renderSeq = useRef(0)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  // 画质自愈计数：首选原图第一次失败、稍后重试成功时 +1，触发一次重绘把卡面升级成原图
  const [healRev, setHealRev] = useState(0)
  const healRef = useRef('')
  // 接触印样当前画面的格子布局（画布坐标）：预览里直接拖拽排序时的命中检测用
  const sheetLayoutRef = useRef([])
  // 同一份布局的 React state 版本：让预览里的选中框与缩放手柄随每次重排响应式更新
  const [sheetTiles, setSheetTiles] = useState([])

  const render = useCallback(async () => {
    const canvas = canvasRef.current
    if (!canvas || !movie) return
    const seq = ++renderSeq.current
    const { w, h } = cardSizeFor(variant, ratio)
    setBusy(true)

    // 先等字体与所需图片就绪，再改 canvas 尺寸（改尺寸会清屏）：
    // 切换 ON CARD / 卡片样式期间保留旧卡面并压暗，图片到位后一次性替换，不会先闪一帧黑屏。
    await document.fonts.ready
    const fallbackSrc = posterSrc || posterFor(movie, 'w780')
    const title = movie.title || movie.name || ''
    const yearText = movie.kind === 'tv' ? (movie.yearRange || movie.year || '') : (movie.year || '')

    // 影片自带剧照（后端的 TMDB backdrops，w780 足够印样格子用）：接触印样 / 氛围卡的数据来源
    const stillSrcs = (Array.isArray(backdrops) ? backdrops : [])
      .map((b) => (b?.file_path ? posterUrl(b.file_path, 'w780') : null))
      .filter(Boolean)
    const baseCandidates = cardImage ? cardImageCandidates(cardImage) : []
    // 氛围卡没选卡面图时，默认用第一张剧照；其余卡片仍以海报兜底
    const candidates = baseCandidates.length
      ? baseCandidates
      : (variant === 'mood' && stillSrcs[0] ? [stillSrcs[0]] : [])

    // 卡面图解析：按候选顺序逐个尝试（首选原图 → 缩略图变体 → 默认海报）。
    // 只要选中的剧照还有任何一个源能拿到，就绝不会显示成别的图。
    const resolveBg = async () => {
      for (const c of candidates) {
        const img = await loadImage(c)
        if (seq !== renderSeq.current) return { img: null, src: null }
        if (img) return { img, src: c }
      }
      const fb = await loadImage(fallbackSrc)
      return { img: fb, src: fb ? fallbackSrc : null }
    }

    // 接触印样：按左侧编辑器的槽位顺序解析每格（可混合 Still / Poster / Backdrop，可拖动排序）。
    // 没有传 deck 时退回默认：选中卡面图 → 影片剧照 → 海报，去重后至多 6 格。
    const frameResolvers = []
    if (variant === 'sheet') {
      const deckSlots = Array.isArray(sheetDeck?.slots) ? sheetDeck.slots.slice(0, sheetDeck?.count || 6) : []
      if (deckSlots.length) {
        deckSlots.forEach((slot, index) => {
          let cand = []
          if (slot.source === 'card') cand = baseCandidates.length ? baseCandidates : [fallbackSrc]
          else if (slot.source === 'poster') cand = [fallbackSrc]
          else if (slot.source === 'image' && slot.src) cand = cardImageCandidates(slot.src)
          else if (slot.source === 'backdrop' && slot.path) cand = [posterUrl(slot.path, 'w780')]
          cand = cand.filter(Boolean)
          frameResolvers.push(async () => {
            for (const c of cand) {
              const img = await loadImage(c)
              if (img) return { img, aspect: img.naturalWidth / img.naturalHeight, index, src: c, weight: slot.weight || 1 }
            }
            return null
          })
        })
      } else {
        const seenFrames = new Set()
        let idx = 0
        const pushFrame = (cand) => {
          const first = cand && cand[0]
          if (!first || seenFrames.has(first) || idx >= 6) return
          seenFrames.add(first)
          const myIdx = idx++
          frameResolvers.push(async () => {
            for (const c of cand) {
              const img = await loadImage(c)
              if (img) return { img, aspect: img.naturalWidth / img.naturalHeight, index: myIdx, src: c }
            }
            return null
          })
        }
        if (baseCandidates.length) pushFrame(baseCandidates)
        for (const s of stillSrcs) pushFrame([s])
        pushFrame([fallbackSrc])
      }
    }

    const pressItems = variant === 'rating' ? buildPressItems(movie, ratings, myRating, t, showMyRating) : []
    const crew = variant === 'credits' ? (movie.credits?.keyCrew || []).slice(0, 10) : []
    const cast = variant === 'credits' ? (movie.credits?.cast || []).slice(0, 10) : []
    const noteTier = variant === 'note' && Number.isInteger(myRating) ? myRatingTier(myRating) : null
    const iconSources = [...new Set([
      ...pressItems.map((it) => it.icon),
      ...(noteTier ? [noteTier.icon] : []),
    ].filter(Boolean))]
    const photoSources = variant === 'credits'
      ? [...new Set([...crew, ...cast].map(personPhoto).filter(Boolean))]
      : []
    const needMask = variant === 'header'

    const [{ img: bgImg, src: usedSrc }, icons, photos, , frameImgs] = await Promise.all([
      resolveBg(),
      Promise.all(iconSources.map((s) => loadImage(s))),
      Promise.all(photoSources.map((s) => loadImage(s))),
      needMask ? ensureAntonFont() : Promise.resolve(null),
      Promise.all(frameResolvers.map((fn) => fn())),
    ])
    if (seq !== renderSeq.current || canvasRef.current !== canvas) return
    const iconMap = new Map(iconSources.map((s, i) => [s, icons[i]]))
    pressItems.forEach((it) => { it.icon = iconMap.get(it.icon) || null })
    const photoMap = new Map(photoSources.map((s, i) => [s, photos[i]]))
    const frames = (frameImgs || []).filter(Boolean)
    const moodLine = variant === 'mood' ? moodLineOf(movie) : ''
    const noteIcon = noteTier ? iconMap.get(noteTier.icon) || null : null

    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) { setBusy(false); return }

    if (variant === 'header') {
      drawHeaderCard(ctx, { w, h, bgImg, title, year: yearText })
    } else if (variant === 'credits') {
      drawCreditsCard(ctx, { movie, w, h, bgImg, photoMap, t })
    } else if (variant === 'mood') {
      drawMoodCard(ctx, { w, h, bgImg, line: moodLine, title, year: yearText })
    } else if (variant === 'sheet') {
      drawSheetCard(ctx, {
        w,
        h,
        frames,
        onLayout: (tiles) => { sheetLayoutRef.current = tiles; setSheetTiles(tiles) },
      })
    } else if (variant === 'note') {
      const journalNote = String(journal?.note || '').trim()
      const journalDate = journal?.date ? String(journal.date).replace(/-/g, '.') : ''
      drawNoteCard(ctx, {
        w,
        h,
        bgImg,
        title,
        yearText,
        note: journalNote,
        dateText: journalDate,
        dateLabel: t('share.note.watched'),
        ratingLabel: t('share.rating.title'),
        rating: myRating,
        tier: noteTier,
        ratingIcon: noteIcon,
      })
    } else {
      drawRatingCard(ctx, { movie, w, h, bgImg, title, yearText, pressItems })
    }
    setBusy(false)

    // 画质自愈：当前画的是缩略图 / 默认海报而非首选原图时，几秒后在后台重试一次首选源；
    // 拿到后重绘升级为原图（每次选择只试一次，不会反复请求）。
    const preferred = candidates[0]
    if (preferred && usedSrc && usedSrc !== preferred) {
      const key = `${cardImage}|${variant}|${ratio}`
      if (healRef.current !== key) {
        healRef.current = key
        setTimeout(async () => {
          const img = await loadImage(preferred)
          if (img && seq === renderSeq.current) setHealRev((r) => r + 1)
        }, 3500)
      }
    }
  }, [movie, ratings, posterSrc, cardImage, myRating, variant, ratio, t, backdrops, sheetDeck, journal?.note, journal?.date, showMyRating])

  useEffect(() => {
    if (!active) return
    render()
  }, [active, render, healRev])

  useEffect(() => {
    if (!status) return undefined
    const timer = setTimeout(() => setStatus(''), 2200)
    return () => clearTimeout(timer)
  }, [status])

  const getBlob = () => new Promise((resolve) => canvasRef.current?.toBlob(resolve, 'image/png'))

  const download = useCallback(async () => {
    const blob = await getBlob()
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(movie?.title || movie?.name || 'lumenframe').replace(/[\\/:*?"<>|]/g, '')} - Lumenframe.png`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }, [movie])

  const copyImage = useCallback(async () => {
    const blob = await getBlob()
    if (!blob) return
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      setStatus(t('share.copied'))
    } catch {
      setStatus(t('share.copyFailed'))
    }
  }, [t])

  return { canvasRef, status, busy, download, copyImage, sheetLayoutRef, sheetTiles }
}

// 分享模式左栏左侧：实时预览（裸露卡片本身，不加底板/遮罩；预览与导出同一块 canvas）
// 左右箭头按实际情况出现：第一张只有向右箭头，最后一张只有向左箭头，中间两张都有。
function NavArrow({ dir }) {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {dir === 'left' ? <polyline points="15 18 9 12 15 6" /> : <polyline points="9 18 15 12 9 6" />}
    </svg>
  )
}

export function SharePreview({ share, variantIndex = 0, variantCount = 1, onPrev, onNext, deck = null, ratio = SHARE_RATIO_DEFAULT }) {
  const { t } = useI18n()
  const variantKey = SHARE_VARIANTS[variantIndex] || SHARE_VARIANTS[0]
  // 字标海报默认是横版横幅（非 2:3）：按宽度铺满展示；切到 1024×1220 比例后与服务端一致按竖版展示
  const isWide = variantKey === 'header' && ratio !== SHARE_RATIO_1024_1220
  const isSheet = variantKey === 'sheet'
  const arrowCls = 'absolute top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center border border-paper/20 bg-ink/40 text-paper/60 transition hover:border-paper hover:bg-paper/10 hover:text-paper'

  // 接触印样：拖动格子内部 = 排序；单击格子 = 选中（打开替换 + 大小面板）；拖选中格右下角手柄 = 单独缩放该格、其余自适应
  const [drag, setDrag] = useState(null)
  const dragRef = useRef(null)
  const [hoverHandle, setHoverHandle] = useState(false)
  const [box, setBox] = useState(null)
  const wrapRef = useRef(null)
  const rafRef = useRef(0)
  const pendingWeightRef = useRef(null)

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
  }, [])

  // 精确测量画布内实际绘制区域相对外层定位盒的偏移与缩放（兼容 max-w-full / object-contain）
  useEffect(() => {
    const canvas = share.canvasRef.current
    if (!canvas) return undefined
    const measure = () => {
      const wrap = wrapRef.current
      if (!wrap || !canvas.width || !canvas.height) return
      const rect = canvas.getBoundingClientRect()
      const wrect = wrap.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const s = Math.min(rect.width / canvas.width, rect.height / canvas.height)
      const left = rect.left - wrect.left + (rect.width - canvas.width * s) / 2
      const top = rect.top - wrect.top + (rect.height - canvas.height * s) / 2
      setBox((prev) => (prev && Math.abs(prev.s - s) < 1e-4 && Math.abs(prev.left - left) < 0.2 && Math.abs(prev.top - top) < 0.2
        ? prev
        : { s, left, top }))
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(canvas)
    if (wrapRef.current) ro?.observe(wrapRef.current)
    window.addEventListener('resize', measure)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [variantKey, ratio, share.canvasRef])

  const tiles = (share.sheetTiles?.length ? share.sheetTiles : (share.sheetLayoutRef?.current || []))

  const canvasPoint = (clientX, clientY) => {
    const canvas = share.canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const scale = box ? box.s : rect.width / canvas.width
    const ox = box && wrapRef.current ? box.left : 0
    const oy = box && wrapRef.current ? box.top : 0
    const originLeft = rect.left + ox
    const originTop = rect.top + oy
    return {
      x: (clientX - originLeft) / scale,
      y: (clientY - originTop) / scale,
      cssX: clientX - rect.left,
      cssY: clientY - rect.top,
      ox,
      oy,
      scale,
    }
  }
  const tileAt = (pt) => {
    for (const tile of tiles) {
      if (pt.x >= tile.x && pt.x <= tile.x + tile.w && pt.y >= tile.y && pt.y <= tile.y + tile.h) return tile
    }
    // 拖到格子之间的缝隙 / 边缘：取最近的格子作为落点
    let best = null
    let bestD = Infinity
    for (const tile of tiles) {
      const dx = Math.max(tile.x - pt.x, 0, pt.x - (tile.x + tile.w))
      const dy = Math.max(tile.y - pt.y, 0, pt.y - (tile.y + tile.h))
      const d = dx * dx + dy * dy
      if (d < bestD) { bestD = d; best = tile }
    }
    return best
  }

  const selectedTile = isSheet && deck && deck.picking != null
    ? tiles.find((t) => t.slotIndex === deck.picking) || null
    : null
  const HANDLE_R_CSS = 17
  const nearHandle = (pt, t, touch = false) => {
    const r = (touch ? HANDLE_R_CSS + 8 : HANDLE_R_CSS) / (pt.scale || 1)
    return Math.abs(pt.x - (t.x + t.w)) <= r && Math.abs(pt.y - (t.y + t.h)) <= r
  }
  const slotWeight = (idx) => deck?.slots?.[idx]?.weight || 1

  const scheduleWeight = (idx, w) => {
    pendingWeightRef.current = { idx, w }
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      const p = pendingWeightRef.current
      pendingWeightRef.current = null
      if (p) deck?.setSlotWeight?.(p.idx, p.w)
    })
  }

  const onPointerDown = (e) => {
    if (!isSheet || !deck) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const pt = canvasPoint(e.clientX, e.clientY)
    if (!pt) return
    // 优先命中当前选中格的右下角缩放手柄
    const hitSel = selectedTile && nearHandle(pt, selectedTile, e.pointerType === 'touch') ? selectedTile : null
    const tile = hitSel || tileAt(pt)
    if (!tile) return
    e.preventDefault()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 无指针捕获时仍可用 */ }
    let state
    if (hitSel) {
      const sw = slotWeight(hitSel.slotIndex)
      state = {
        mode: 'resize',
        fromSlot: hitSel.slotIndex,
        overSlot: hitSel.slotIndex,
        startX: e.clientX,
        startY: e.clientY,
        startPtX: pt.x,
        startPtY: pt.y,
        origW: hitSel.w,
        origH: hitSel.h,
        startWeight: sw,
        liveWeight: sw,
        moved: true,
        tile: hitSel,
        pt,
      }
    } else {
      state = {
        mode: 'reorder',
        fromSlot: tile.slotIndex,
        overSlot: tile.slotIndex,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        tile,
        pt,
      }
    }
    dragRef.current = state
    setDrag({ ...state })
  }
  const onPointerMove = (e) => {
    const cur = dragRef.current
    const pt = canvasPoint(e.clientX, e.clientY)
    if (!pt) return
    if (!cur) {
      if (isSheet && selectedTile) {
        const nh = nearHandle(pt, selectedTile)
        if (nh !== hoverHandle) setHoverHandle(nh)
      } else if (hoverHandle) {
        setHoverHandle(false)
      }
      return
    }
    if (cur.mode === 'resize') {
      // 用水平/垂直缩放比的几何平均，斜拉右下角时大小变化最直观；其余格子随之自适应重排
      const fx = (cur.origW + (pt.x - cur.startPtX)) / cur.origW
      const fy = (cur.origH + (pt.y - cur.startPtY)) / cur.origH
      const factor = Math.sqrt(Math.max(0.04, fx * fy))
      const nextW = Math.round(Math.max(SHEET_WEIGHT_MIN, Math.min(SHEET_WEIGHT_MAX, cur.startWeight * factor)) * 100) / 100
      cur.liveWeight = nextW
      cur.pt = pt
      scheduleWeight(cur.fromSlot, nextW)
      setDrag({ ...cur })
      return
    }
    if (Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) > 5) cur.moved = true
    const tile = tileAt(pt)
    if (tile) cur.overSlot = tile.slotIndex
    cur.pt = pt
    setDrag({ ...cur })
  }
  const finishDrag = (e, cancelled = false) => {
    const cur = dragRef.current
    dragRef.current = null
    setDrag(null)
    setHoverHandle(false)
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0 }
    if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) {
      try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    }
    if (!cur) return
    if (cur.mode === 'resize') {
      if (!cancelled) deck?.setSlotWeight?.(cur.fromSlot, cur.liveWeight)
      pendingWeightRef.current = null
      return
    }
    pendingWeightRef.current = null
    if (cancelled) return
    if (!cur.moved) {
      deck?.setPicking?.((p) => (p === cur.fromSlot ? null : cur.fromSlot))
      return
    }
    if (cur.fromSlot !== cur.overSlot) deck?.reorderSlots?.(cur.fromSlot, cur.overSlot)
  }

  // 拖动时的覆盖层：目标格描边 + 跟随指针的缩小拖影（坐标都在画布自身盒模型内）
  const ox = drag?.pt?.ox || 0
  const oy = drag?.pt?.oy || 0
  let overRect = null
  if (drag?.pt && isSheet && drag.mode !== 'resize') {
    const tgt = tiles.find((tile) => tile.slotIndex === drag.overSlot)
    if (tgt) {
      overRect = {
        left: ox + tgt.x * drag.pt.scale,
        top: oy + tgt.y * drag.pt.scale,
        width: tgt.w * drag.pt.scale,
        height: tgt.h * drag.pt.scale,
      }
    }
  }
  const ghost = drag?.mode !== 'resize' && drag?.moved && drag.tile?.src && drag.pt
    ? {
        src: drag.tile.src,
        width: drag.tile.w * drag.pt.scale * 0.82,
        height: drag.tile.h * drag.pt.scale * 0.82,
        left: drag.pt.cssX - (drag.tile.w * drag.pt.scale * 0.82) / 2,
        top: drag.pt.cssY - (drag.tile.h * drag.pt.scale * 0.82) / 2,
      }
    : null

  // 选中格高亮框 + 右下角缩放手柄（缩放过程中跟随最新排布实时更新位置）
  const liveSel = drag?.mode === 'resize'
    ? tiles.find((t) => t.slotIndex === drag.fromSlot) || selectedTile
    : selectedTile
  const selCss = liveSel && box
    ? { left: box.left + liveSel.x * box.s, top: box.top + liveSel.y * box.s, width: liveSel.w * box.s, height: liveSel.h * box.s }
    : null
  const dispWeight = drag?.mode === 'resize' ? drag.liveWeight : (liveSel ? slotWeight(liveSel.slotIndex) : 1)
  const showWeightTag = liveSel && (Math.abs(dispWeight - 1) > 0.001 || drag?.mode === 'resize')

  return (
    <div className="flex w-full flex-col">
      <div className="flex h-5 w-full items-center justify-between">
        <span className="text-[10px] uppercase tracking-[0.3em] text-paper/45">{t('share.preview')}</span>
        <span className="text-[10px] tabular-nums uppercase tracking-[0.18em] text-paper/35">
          {t(`share.variant.${variantKey}`)} · {variantIndex + 1}/{variantCount}
        </span>
      </div>
      {/* 切换箭头固定在展示区域的最左 / 最右边缘，卡片居中、箭头不贴卡 */}
      <div className="relative mt-4 flex w-full items-center justify-center px-12">
        {variantIndex > 0 && (
          <button
            type="button"
            onClick={onPrev}
            aria-label={t('share.prevCard')}
            title={t('share.prevCard')}
            className={`${arrowCls} left-0`}
          >
            <NavArrow dir="left" />
          </button>
        )}
        <div ref={wrapRef} className="relative inline-flex max-w-full">
          <canvas
            ref={share.canvasRef}
            aria-label={t('share.preview')}
            onPointerDown={isSheet ? onPointerDown : undefined}
            onPointerMove={isSheet ? onPointerMove : undefined}
            onPointerUp={isSheet ? finishDrag : undefined}
            onPointerCancel={isSheet ? (e) => finishDrag(e, true) : undefined}
            onPointerLeave={() => { if (!dragRef.current && hoverHandle) setHoverHandle(false) }}
            style={{ opacity: share.busy && !drag ? 0.5 : 1 }}
            className={`block max-w-full transition-opacity duration-200 ${
              isWide
                ? 'h-auto w-full'
                : 'h-[40svh] w-auto object-contain lg:h-[50svh]'
            } ${isSheet ? 'touch-none select-none' : ''} ${
              isSheet
                ? (drag?.mode === 'resize' || hoverHandle ? 'cursor-nwse-resize' : drag?.moved ? 'cursor-grabbing' : 'cursor-grab')
                : ''
            }`}
          />
          {selCss && (
            <div
              className="pointer-events-none absolute z-20 border border-paper/90 shadow-[0_0_0_1px_rgba(20,19,16,0.65)]"
              style={{ left: selCss.left, top: selCss.top, width: selCss.width, height: selCss.height }}
            >
              {showWeightTag && (
                <span className="absolute -top-5 left-0 bg-paper px-1.5 py-0.5 text-[10px] font-medium tabular-nums leading-none text-ink">
                  {Number(dispWeight.toFixed(2))}×
                </span>
              )}
              <span
                className={`absolute -bottom-2 -right-2 block h-3.5 w-3.5 border-2 bg-paper transition ${
                  drag?.mode === 'resize' || hoverHandle ? 'scale-125 border-ink' : 'border-ink/85'
                }`}
              />
            </div>
          )}
          {overRect && (
            <div
              className={`pointer-events-none absolute z-20 border-2 ${
                drag.overSlot === drag.fromSlot ? 'border-paper/40' : 'border-paper'
              }`}
              style={{ left: overRect.left, top: overRect.top, width: overRect.width, height: overRect.height }}
            />
          )}
          {ghost && (
            <img
              src={ghost.src}
              alt=""
              draggable={false}
              className="pointer-events-none absolute z-30 object-cover opacity-85 shadow-[0_18px_40px_rgba(0,0,0,0.55)]"
              style={{ left: ghost.left, top: ghost.top, width: ghost.width, height: ghost.height }}
            />
          )}
        </div>
        {variantIndex < variantCount - 1 && (
          <button
            type="button"
            onClick={onNext}
            aria-label={t('share.nextCard')}
            title={t('share.nextCard')}
            className={`${arrowCls} right-0`}
          >
            <NavArrow dir="right" />
          </button>
        )}
      </div>
    </div>
  )
}

// 分享模式左栏下方：个人评分（简单的 0–10 整数评级，按影片保存在本机）
const RATING_STORAGE_KEY = 'lumenframe:my-rating:v1'
const RATING_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

function readSavedRatings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RATING_STORAGE_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function useMyRating(movie) {
  const filmKey = movie ? `${movie.kind || 'movie'}-${movie.id}` : null
  const [score, setScore] = useState(null)

  useEffect(() => {
    if (!filmKey) {
      setScore(null)
      return
    }
    const saved = readSavedRatings()[filmKey]
    setScore(Number.isInteger(saved) && saved >= 0 && saved <= 10 ? saved : null)
  }, [filmKey])

  const pick = useCallback((n) => {
    setScore((cur) => {
      const next = cur === n ? null : n
      if (filmKey) {
        try {
          const all = readSavedRatings()
          if (next == null) delete all[filmKey]
          else all[filmKey] = next
          localStorage.setItem(RATING_STORAGE_KEY, JSON.stringify(all))
        } catch {
          /* 本地存储不可用时仅保留本页状态 */
        }
      }
      return next
    })
  }, [filmKey])

  return { score, pick }
}

// 评分卡是否展示「我的评分」一行：全局偏好，默认展示，存本机
const SHOW_MY_RATING_KEY = 'lumenframe:share-show-my-rating:v1'
export function useShowMyRating() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(SHOW_MY_RATING_KEY) !== '0'
    } catch {
      return true
    }
  })
  const toggle = useCallback(() => {
    setOn((cur) => {
      const next = !cur
      try {
        localStorage.setItem(SHOW_MY_RATING_KEY, next ? '1' : '0')
      } catch {
        /* 本地存储不可用时仅保留本页状态 */
      }
      return next
    })
  }, [])
  return { on, toggle }
}

// 分享卡片比例偏好：默认比例 / 1024×1220 比例，全局记住在本机
const SHARE_RATIO_KEY = 'lumenframe:share-ratio:v1'
export function useShareRatio() {
  const [ratio, setRatio] = useState(() => {
    try {
      return localStorage.getItem(SHARE_RATIO_KEY) === SHARE_RATIO_1024_1220 ? SHARE_RATIO_1024_1220 : SHARE_RATIO_DEFAULT
    } catch {
      return SHARE_RATIO_DEFAULT
    }
  })
  const set = useCallback((next) => {
    const v = next === SHARE_RATIO_1024_1220 ? SHARE_RATIO_1024_1220 : SHARE_RATIO_DEFAULT
    setRatio(v)
    try {
      localStorage.setItem(SHARE_RATIO_KEY, v)
    } catch {
      /* 本地存储不可用时仅保留本页状态 */
    }
  }, [])
  return { ratio, set }
}

// 分享模式左栏：卡片比例选择（默认比例 / 1024×1220 比例 / 重置为默认）
export function ShareRatio({ ratio, onChange, variant = 'rating' }) {
  const { t } = useI18n()
  const custom = ratio === SHARE_RATIO_1024_1220
  const ratioText = custom ? '1024 : 1220' : (variant === 'header' ? '16 : 9' : '2 : 3')
  const optCls = (on) => `border px-3 py-1.5 text-[10px] uppercase tracking-[0.16em] transition ${
    on ? 'border-paper bg-paper text-ink' : 'border-paper/20 text-paper/60 hover:border-paper/60 hover:text-paper'
  }`
  return (
    <aside className="w-full min-w-0" aria-label={t('share.ratio')}>
      <div className="flex items-center justify-between border-b border-paper/15 pb-2">
        <span className="text-[10px] uppercase tracking-[0.3em] text-paper/45">{t('share.ratio')}</span>
        <span className="text-[10px] uppercase tracking-[0.16em] text-paper/35">{ratioText}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={!custom}
          onClick={() => onChange(SHARE_RATIO_DEFAULT)}
          className={optCls(!custom)}
        >
          {t('share.ratio.default')}
        </button>
        <button
          type="button"
          aria-pressed={custom}
          onClick={() => onChange(SHARE_RATIO_1024_1220)}
          className={optCls(custom)}
        >
          1024 × 1220
        </button>
        {custom && (
          <button
            type="button"
            onClick={() => onChange(SHARE_RATIO_DEFAULT)}
            className="ml-auto text-[10px] tracking-[0.08em] text-paper/45 underline-offset-4 transition hover:text-paper hover:underline"
          >
            {t('share.ratio.reset')}
          </button>
        )}
      </div>
    </aside>
  )
}

export function ShareRating({ rating, showOnCard = true, onToggleShow }) {
  const { t } = useI18n()
  const { score, pick } = rating
  const rated = score != null
  return (
    <aside className="w-full min-w-0" aria-label={t('share.rating.title')}>
      <div className="flex items-center justify-between border-b border-paper/15 pb-2">
        <span className="text-[10px] uppercase tracking-[0.3em] text-paper/45">{t('share.rating.title')}</span>
        <span className="text-[10px] uppercase tracking-[0.16em] text-paper/35">
          {rated ? `${score} / 10` : t('share.rating.unrated')}
        </span>
      </div>

      <div className="mt-4 flex items-end justify-between gap-4">
        <div className="flex items-baseline gap-2">
          <span
            className={`text-[56px] font-medium leading-none tabular-nums ${rated ? '' : 'text-paper/25'}`}
            style={rated ? { color: myRatingTier(score).color } : undefined}
          >
            {rated ? score : '\u2014'}
          </span>
          <span className="text-[12px] tracking-[0.16em] text-paper/40">/ 10</span>
        </div>
        {rated && (
          <button
            type="button"
            onClick={() => pick(score)}
            className="border border-paper/20 px-2.5 py-1 text-[10px] uppercase tracking-[0.16em] text-paper/60 transition hover:border-paper hover:text-paper"
          >
            {t('share.rating.reset')}
          </button>
        )}
      </div>

      <div role="group" aria-label={t('share.rating.title')} className="mt-4 grid grid-cols-11 gap-1">
        {RATING_VALUES.map((n) => {
          const on = score === n
          return (
            <button
              key={n}
              type="button"
              aria-pressed={on}
              onClick={() => pick(n)}
              className={`h-10 border text-[13px] tabular-nums transition ${
                on
                  ? 'border-paper bg-paper font-medium text-ink'
                  : 'border-paper/15 text-paper/60 hover:border-paper/60 hover:text-paper'
              }`}
            >
              {n}
            </button>
          )
        })}
      </div>
      <p className="mt-2 text-[10px] tracking-[0.08em] text-paper/35">{t('share.rating.hint')}</p>

      {/* 是否把个人评分作为一行并入评分卡的媒体聚合评分区（关闭后卡片只排媒体评分，间距自动重新均分） */}
      <div className="mt-4 flex items-center justify-between border-t border-paper/10 pt-3">
        <span className="text-[10px] uppercase tracking-[0.22em] text-paper/45">{t('share.rating.showOnCard')}</span>
        <button
          type="button"
          role="switch"
          aria-checked={showOnCard}
          aria-label={t('share.rating.showOnCard')}
          disabled={!rated}
          onClick={onToggleShow}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center border transition ${
            showOnCard && rated ? 'border-paper bg-paper' : 'border-paper/25 bg-transparent'
          } ${rated ? '' : 'cursor-not-allowed opacity-35'}`}
        >
          <span
            className={`absolute top-1/2 h-3 w-3 -translate-y-1/2 transition-all ${
              showOnCard && rated ? 'left-[19px] bg-ink' : 'left-[4px] bg-paper/50'
            }`}
          />
        </button>
      </div>
    </aside>
  )
}

// 观影手记（一句话短评 + 观看日期）：按影片存在本机
const JOURNAL_STORAGE_KEY = 'lumenframe:my-journal:v1'
function readSavedJournal() {
  try {
    const parsed = JSON.parse(localStorage.getItem(JOURNAL_STORAGE_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function useMyJournal(movie) {
  const filmKey = movie ? `${movie.kind || 'movie'}-${movie.id}` : null
  const [entry, setEntry] = useState({ note: '', date: '' })

  useEffect(() => {
    if (!filmKey) {
      setEntry({ note: '', date: '' })
      return
    }
    const saved = readSavedJournal()[filmKey]
    setEntry({
      note: typeof saved?.note === 'string' ? saved.note : '',
      date: typeof saved?.date === 'string' ? saved.date : '',
    })
  }, [filmKey])

  const save = useCallback((patch) => {
    setEntry((cur) => {
      const next = { ...cur, ...patch }
      if (filmKey) {
        try {
          const all = readSavedJournal()
          if (!next.note && !next.date) delete all[filmKey]
          else all[filmKey] = next
          localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(all))
        } catch {
          /* 本地存储不可用时仅保留本页状态 */
        }
      }
      return next
    })
  }, [filmKey])

  const setNote = useCallback((note) => save({ note: String(note || '').slice(0, 400) }), [save])
  const setDate = useCallback((date) => save({ date: String(date || '') }), [save])

  return { note: entry.note, date: entry.date, setNote, setDate }
}

export function ShareJournal({ journal }) {
  const { t } = useI18n()
  const { note, date, setNote, setDate } = journal
  return (
    <aside className="w-full min-w-0" aria-label={t('share.note.title')}>
      <div className="flex items-center justify-between border-b border-paper/15 pb-2">
        <span className="text-[10px] uppercase tracking-[0.3em] text-paper/45">{t('share.note.title')}</span>
        <span className="text-[10px] uppercase tracking-[0.16em] text-paper/35">{t('share.note.hint')}</span>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-[10px] uppercase tracking-[0.22em] text-paper/45">{t('share.note.date')}</span>
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="border border-paper/15 bg-transparent px-2 py-1.5 text-[12px] tabular-nums tracking-[0.08em] text-paper/85 outline-none transition focus:border-paper/60 [color-scheme:dark]"
        />
      </div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t('share.note.placeholder')}
        maxLength={400}
        rows={4}
        className="mt-3 max-h-64 min-h-24 w-full resize-y border border-paper/15 bg-transparent px-3 py-2.5 text-[13px] leading-relaxed text-paper/90 outline-none transition placeholder:text-paper/30 focus:border-paper/60"
      />
      <div className="mt-1 flex justify-end text-[10px] tabular-nums text-paper/30">
        {note.length} / 400
      </div>
    </aside>
  )
}

// 接触印样槽位编辑：可选展示张数（上限 20）、每格可替换（Still / Poster / Backdrop）；
// 排序不在下方操作，改为直接在预览的画布上拖动格子。
export const SHEET_MAX_FRAMES = 20
let slotIdSeq = 0
const newSlotId = () => `slot-${++slotIdSeq}`

export function useSheetDeck({ movie, cardImage, backdrops = [] }) {
  const options = useMemo(() => {
    const list = []
    if (cardImage) list.push({ key: 'card', source: 'card', path: null })
    for (const b of Array.isArray(backdrops) ? backdrops : []) {
      if (b?.file_path) list.push({ key: `bd:${b.file_path}`, source: 'backdrop', path: b.file_path })
    }
    list.push({ key: 'poster', source: 'poster', path: null })
    return list
  }, [cardImage, backdrops])

  const optionsRef = useRef(options)
  optionsRef.current = options
  const movieKey = movie ? `${movie.kind || 'movie'}-${movie.id}` : ''
  const optionsSig = options.map((o) => o.key).join('|')
  const [slots, setSlots] = useState([])
  const [count, setCount] = useState(4)
  const initedFor = useRef('')
  // 用户是否手动改过槽位：没改过时，剧照列表异步到达后自动补全默认槽位；改过就不再覆盖
  const touchedRef = useRef(false)
  const touched = () => { touchedRef.current = true }

  useEffect(() => {
    if (!movieKey) return
    if (initedFor.current !== movieKey) {
      initedFor.current = movieKey
      touchedRef.current = false
    } else if (touchedRef.current) {
      return
    }
    const base = optionsRef.current.slice(0, SHEET_MAX_FRAMES).map((o) => ({ ...o, id: newSlotId() }))
    setSlots(base)
    setCount(Math.min(4, base.length) || 1)
  }, [movieKey, optionsSig])

  useEffect(() => {
    if (slots.length && count > slots.length) setCount(slots.length)
  }, [slots.length, count])

  // 中途从右栏选了新的剧照 / 海报（ON CARD）：若槽位里还没有 Still 格，自动插到第一格
  const lastCardRef = useRef(cardImage)
  useEffect(() => {
    if (lastCardRef.current === cardImage) return
    lastCardRef.current = cardImage
    if (!cardImage) return
    setSlots((prev) => {
      if (!prev.length || prev.some((s) => s.source === 'card')) return prev
      return [{ key: 'card', source: 'card', path: null, id: newSlotId() }, ...prev].slice(0, SHEET_MAX_FRAMES)
    })
  }, [cardImage])

  const [picking, setPicking] = useState(null)

  const chooseCount = useCallback((n) => {
    touched()
    const cap = Math.min(SHEET_MAX_FRAMES, Math.max(1, optionsRef.current.length))
    const target = Math.max(1, Math.min(cap, n))
    setSlots((prev) => {
      if (prev.length >= target) return prev
      const used = new Set(prev.map((s) => s.key))
      const extra = optionsRef.current
        .filter((o) => !used.has(o.key))
        .slice(0, target - prev.length)
        .map((o) => ({ ...o, id: newSlotId() }))
      return [...prev, ...extra]
    })
    setCount(target)
  }, [])

  const replaceSlot = useCallback((index, option) => {
    touched()
    setSlots((prev) => prev.map((s, i) => (i === index ? { ...option, id: s.id, weight: s.weight || 1 } : s)))
  }, [])

  const removeSlot = useCallback((index) => {
    touched()
    setPicking((p) => (p === index ? null : p != null && p > index ? p - 1 : p))
    setSlots((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev))
  }, [])

  const reorderSlots = useCallback((from, to) => {
    touched()
    setSlots((prev) => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }, [])

  const setSlotWeight = useCallback((index, weight) => {
    touched()
    const wt = Math.round(Math.max(SHEET_WEIGHT_MIN, Math.min(SHEET_WEIGHT_MAX, Number(weight) || 1)) * 100) / 100
    setSlots((prev) => prev.map((s, i) => (i === index ? { ...s, weight: wt } : s)))
  }, [])

  const resetWeights = useCallback(() => {
    touched()
    setSlots((prev) => prev.map((s) => ({ ...s, weight: 1 })))
  }, [])

  const visible = useMemo(() => slots.slice(0, count), [slots, count])
  const maxCount = Math.min(SHEET_MAX_FRAMES, Math.max(1, options.length))

  return useMemo(() => ({
    slots: visible,
    count,
    maxCount,
    options,
    picking,
    setPicking,
    chooseCount,
    replaceSlot,
    removeSlot,
    reorderSlots,
    setSlotWeight,
    resetWeights,
  }), [visible, count, maxCount, options, picking, chooseCount, replaceSlot, removeSlot, reorderSlots, setSlotWeight, resetWeights])
}

export function ShareSheetDeck({ deck, cardImage, posterSrc }) {
  const { t } = useI18n()
  if (!deck) return null
  const picking = deck.picking
  const setPicking = deck.setPicking

  const slots = deck.slots || []
  const srcOf = (s, size = 'w342') => {
    if (!s) return null
    if (s.source === 'card') return cardImage || null
    if (s.source === 'poster') return posterSrc || null
    if (s.source === 'image') return s.src || null
    if (s.source === 'backdrop' && s.path) return posterUrl(s.path, size)
    return null
  }
  const sourceLabel = (s) => t(`share.sheet.source.${s.source === 'card' ? 'still' : s.source}`)
  const countList = Array.from({ length: deck.maxCount }, (_, i) => i + 1)
  const fmtW = (w) => `${Number((Number(w) || 1).toFixed(2))}×`
  const activeSlot = picking != null ? slots[picking] : null
  const activeW = activeSlot ? (activeSlot.weight || 1) : 1
  const hasCustomW = slots.some((s) => (s.weight || 1) !== 1)

  return (
    <aside className="w-full min-w-0" aria-label={t('share.sheet.title')}>
      <div className="flex items-center justify-between border-b border-paper/15 pb-2">
        <span className="text-[10px] uppercase tracking-[0.3em] text-paper/45">{t('share.sheet.title')}</span>
        <span className="text-[10px] uppercase tracking-[0.16em] text-paper/35">
          {deck.count} / {deck.maxCount}
        </span>
      </div>

      <div className="mt-3 flex items-start gap-3">
        <span className="shrink-0 pt-1.5 text-[10px] uppercase tracking-[0.22em] text-paper/45">{t('share.sheet.count')}</span>
        <div role="group" aria-label={t('share.sheet.count')} className="flex max-h-[84px] flex-1 flex-wrap gap-1 overflow-y-auto">
          {countList.map((n) => {
            const on = deck.count === n
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                onClick={() => { deck.chooseCount(n); setPicking(null) }}
                className={`h-7 min-w-7 border px-1.5 text-[11px] tabular-nums transition ${
                  on
                    ? 'border-paper bg-paper font-medium text-ink'
                    : 'border-paper/15 text-paper/60 hover:border-paper/60 hover:text-paper'
                }`}
              >
                {n}
              </button>
            )
          })}
        </div>
      </div>
      <p className={`mt-2 text-[10px] leading-relaxed tracking-[0.06em] ${picking != null ? 'text-paper/70' : 'text-paper/35'}`}>
        {picking != null
          ? `${t('share.sheet.pickRight')} · ${String(picking + 1).padStart(2, '0')}`
          : t('share.sheet.tip')}
      </p>

      {activeSlot && (
        <div className="mt-2.5 border border-paper/15 bg-paper/[0.03] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-[0.22em] text-paper/50">
              {t('share.sheet.size')} · {String(picking + 1).padStart(2, '0')}
            </span>
            <span className="text-[11px] tabular-nums text-paper">{fmtW(activeW)}</span>
          </div>
          <input
            type="range"
            min={SHEET_WEIGHT_MIN}
            max={SHEET_WEIGHT_MAX}
            step="0.05"
            value={activeW}
            aria-label={t('share.sheet.size')}
            onChange={(e) => deck.setSlotWeight(picking, Number(e.target.value))}
            style={{ accentColor: '#f2eee4' }}
            className="mt-2 h-1.5 w-full cursor-pointer"
          />
          <div className="mt-2 flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              {[0.5, 1, 1.5, 2, 3].map((p) => {
                const on = Math.abs(activeW - p) < 0.026
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={on}
                    onClick={() => deck.setSlotWeight(picking, p)}
                    className={`h-6 border px-2 text-[10px] tabular-nums transition ${
                      on
                        ? 'border-paper bg-paper text-ink'
                        : 'border-paper/20 text-paper/65 hover:border-paper/60 hover:text-paper'
                    }`}
                  >
                    {p}×
                  </button>
                )
              })}
            </div>
            {hasCustomW && (
              <button
                type="button"
                onClick={deck.resetWeights}
                className="text-[10px] tracking-[0.08em] text-paper/45 underline-offset-4 transition hover:text-paper hover:underline"
              >
                {t('share.sheet.resetSize')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="lf-scroll-y mt-3 grid max-h-[54svh] grid-cols-4 gap-2 overflow-y-auto pr-1">
        {slots.map((s, i) => {
          const src = srcOf(s)
          const isPicking = picking === i
          return (
            <div
              key={s.id}
              className={`group relative border transition ${
                isPicking ? 'border-paper' : 'border-paper/15 hover:border-paper/50'
              }`}
            >
              <button
                type="button"
                onClick={() => setPicking(isPicking ? null : i)}
                aria-label={`${t('share.sheet.pick')} ${i + 1}`}
                aria-pressed={isPicking}
                className="block w-full"
              >
                <span className={`block w-full overflow-hidden bg-paper/5 ${s.source === 'poster' ? 'aspect-[2/3]' : 'aspect-video'}`}>
                  {src ? (
                    <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-[10px] text-paper/30">—</span>
                  )}
                </span>
              </button>
              <span className="pointer-events-none absolute left-1.5 top-1.5 bg-ink/75 px-1 py-0.5 text-[9px] tabular-nums tracking-[0.12em] text-paper/85">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className="pointer-events-none absolute bottom-1.5 left-1.5 bg-ink/75 px-1 py-0.5 text-[8px] uppercase tracking-[0.14em] text-paper/65">
                {sourceLabel(s)}
              </span>
              {(s.weight || 1) !== 1 && (
                <span className="pointer-events-none absolute bottom-1.5 right-1.5 bg-paper px-1 py-0.5 text-[9px] font-medium tabular-nums leading-none text-ink">
                  {fmtW(s.weight || 1)}
                </span>
              )}
              {slots.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    if (picking === i) setPicking(null)
                    deck.removeSlot(i)
                  }}
                  aria-label={t('share.sheet.remove')}
                  title={t('share.sheet.remove')}
                  className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center bg-ink/75 text-[11px] leading-none text-paper/70 transition hover:bg-paper hover:text-ink"
                >
                  ×
                </button>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

// 分享模式左栏右侧下方：卡面图状态 + 导出
export function ShareActions({ share, cardImage, onClearCardImage }) {
  const { t } = useI18n()
  const { status, download, copyImage } = share
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex items-center justify-between gap-3 border-t border-paper/10 pt-4">
        <span className="shrink-0 text-[10px] uppercase tracking-[0.24em] text-paper/45">{t('share.cardImage')}</span>
        {cardImage ? (
          <button
            type="button"
            onClick={onClearCardImage}
            className="shrink-0 border border-paper/25 px-2.5 py-1 text-[10px] uppercase tracking-[0.16em] text-paper/80 transition hover:border-paper hover:text-paper"
          >
            {t('share.useDefaultPoster')}
          </button>
        ) : (
          <span className="text-right text-[11px] leading-snug text-paper/50">{t('share.cardImageHint')}</span>
        )}
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          onClick={download}
          className="flex-1 border border-paper/25 px-4 py-2.5 text-[12px] uppercase tracking-[0.2em] text-paper transition hover:border-paper hover:bg-paper/10"
        >
          {t('share.download')}
        </button>
        <button
          type="button"
          onClick={copyImage}
          className="flex-1 border border-paper/25 px-4 py-2.5 text-[12px] uppercase tracking-[0.2em] text-paper transition hover:border-paper hover:bg-paper/10"
        >
          {t('share.copy')}
        </button>
      </div>
      {status && <p className="text-[11px] tracking-[0.14em] text-paper/65">{status}</p>}
      <p className="text-[10px] tracking-[0.12em] text-paper/35">{t('share.exitHint')}</p>
    </div>
  )
}
