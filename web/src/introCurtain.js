import { WORD_MASK_STYLE } from './wordmark'
import { prefersReducedMotion } from './posterFlight'
import { posterUrl } from './api'

// 幕布（入场开场 + 影片切换）：与「下拉揭示页眉」同一套 Anton 镂空字标。
// 字标的 font-size 全程与页眉完全一致（同一条 clamp），所以转场里只做位移与淡出，
// 大小从不改变 —— 页眉里的字标、滑到正中的字标、被上浮页面推走的字标始终是同一个。
//
// 入场（playIntro）：整屏墨黑、正中 LUMENFRAME 停留。停留期间字身被「随机剧照 / 海报」
//   快速硬切闪填（像快速翻片），临近收尾时落定到主页将展示的那张横版剧照 →
//   cover 转场：页面自画面最下方整屏升上来盖住幕布，字标被向上推走（只位移 + 淡出，不缩放）。
// 换片（playTitleCurtain）：连续、无停顿的 cover 转场（不用海报共享元素）：
//   同一帧起：当前页整体下沉（0 → 100vh）露出身后幕布；字标同步从页眉位置滑向画面正中；
//   滑动途中字内画面由「当前页画面」交叉淡换成目标影片画面；
//   字标滑到正中那一帧立刻：幕后同步换页 → 新页面自下方整屏升上来覆盖幕布，字标被向上推走并淡出。
const GLIDE_MS = 1060      // 与下沉同时开始：字标从页眉位置滑到画面正中；下沉动画 1000ms 走完时它刚好到正中
const SWAP_AT = 560        // 滑动途中开始换字内画面（CSS 里 520ms 淡换完，正好在滑到正中前后）
const RISE_MS = 1040       // 新页面自下方升上来覆盖幕布（cover transition）
const INTRO_COVER_MS = 1040
const LIFT_Y = '-22vh'     // 字标被上浮页面推走时的上移距离（只有位移，没有缩放）
const INTRO_SETTLE_MS = 480 // 落定到主页剧照后停留这么久（定格）再上浮盖幕
// 开场闪切：从第一张随机图上屏算起的总时长。节奏是「阶梯式减速」——
// 起步飞快（60ms 上下切一张），越往后间隔越长，最后慢到半秒一张，再定格到主页剧照。
const INTRO_FLICK_MS = 1400
// 每一档的 [进度区间, 间隔下限, 间隔抖动]：进度 = 已闪时长 / INTRO_FLICK_MS
const FLICK_TIERS = [
  { until: 0.28, min: 55, jitter: 30 },  // 0–28% 飞快：55–85ms 一张
  { until: 0.50, min: 100, jitter: 45 }, // 28–50% 稍慢：100–145ms
  { until: 0.68, min: 165, jitter: 60 }, // 50–68% 更慢：165–225ms
  { until: 0.84, min: 260, jitter: 70 }, // 68–84% 慢下来：260–330ms
  { until: 1.00, min: 390, jitter: 90 }, // 84–100% 收尾：390–480ms，随后定格
]
// 开场停留时长是弹性的：名义 hold 到了之后，若整段减速闪切还没走完就顺延。
// 冷缓存下首批随机图要 1s 上下才到（首页 hero 那批 w1280 大图把连接占满了），
// 硬按名义时间收尾的话闪切只剩一闪、甚至一帧都没有，看起来就只有最后一帧。
const INTRO_EXTRA_MAX_MS = 1700 // 等图最多多等这么久（开场停留硬上限 = hold + 1700）
const NO_POOL_GRACE_MS = 900    // 一张图都没等到时最多再多等这么久

function make(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}

function makeFill() {
  const img = document.createElement('img')
  img.className = 'lf-curtain-fill'
  img.alt = ''
  img.setAttribute('aria-hidden', 'true')
  img.decoding = 'async'
  return img
}

function buildCurtain({ intro = false, fromSrc = '', toSrc = '', title = '', year = '' } = {}) {
  const root = make('div', intro ? 'lf-curtain lf-curtain--intro' : 'lf-curtain lf-curtain--film')
  const wrap = make('div', 'lf-curtain-wordwrap')
  const word = make('div', 'lf-curtain-word')
  Object.assign(word.style, WORD_MASK_STYLE)

  let from = null
  if (fromSrc) {
    from = makeFill()
    from.src = fromSrc
    from.classList.add('lf-curtain-fill--from', 'is-on')
    // 起始填充图落画即撤掉纸白底色（遮罩 + 底色叠着时，位移动画会让边缘栅格化错开闪白线）
    const clearBg = () => { word.style.background = 'none' }
    if (from.complete && from.naturalWidth > 0) clearBg()
    else from.addEventListener('load', clearBg, { once: true })
    word.appendChild(from)
  }

  const to = makeFill()
  to.classList.add('lf-curtain-fill--to')
  if (toSrc) to.src = toSrc
  word.appendChild(to)

  // 预载进度的「亮面」：外层按进度从左到右裁开，里面两张图轮换做交叉淡换
  const shotWrap = make('div', 'lf-curtain-shots')
  const shotA = makeFill()
  shotA.classList.add('lf-curtain-shot')
  const shotB = makeFill()
  shotB.classList.add('lf-curtain-shot')
  shotWrap.appendChild(shotA)
  shotWrap.appendChild(shotB)
  word.appendChild(shotWrap)

  // 预载等待时的流光（只在 loading 态显示，扫过字内已填亮的照片，不让进度到 100% 后画面停死）
  const sheen = make('div', 'lf-curtain-sheen')
  word.appendChild(sheen)

  wrap.appendChild(word)
  let caption = null
  const label = [title, year].filter(Boolean).join(' · ')
  if (label) {
    caption = make('p', 'lf-curtain-caption', label)
    wrap.appendChild(caption)
  }
  root.appendChild(wrap)
  return { root, wrap, word, from, to, shotWrap, shots: [shotA, shotB], caption }
}

// ---- 页面层（.lf-pull-layer）的 cover / sink 控制 ----
// 两个动画都只改 transform（GPU 合成层），动画结束后必须把 class 摘掉，
// 否则 fill:both 会把 transform 钉死，盖掉下拉揭示用的 --lf-pull。
let layerTimer = 0

function getLayer() {
  return document.querySelector('.lf-pull-layer')
}

function layerOffsetY() {
  const layer = getLayer()
  if (!layer) return 0
  const t = getComputedStyle(layer).transform
  if (!t || t === 'none') return 0
  try {
    return new DOMMatrixReadOnly(t).m42 || 0
  } catch {
    return 0
  }
}

// anim 的 class 在 holdMs 后摘除（必须晚于动画时长；下沉动画要一直挂到换页那一帧由 cover 接棒）
function setLayerAnim(anim, holdMs) {
  const layer = getLayer()
  if (!layer) return
  clearTimeout(layerTimer)
  layer.classList.remove('lf-page-sink', 'lf-page-cover')
  void layer.offsetWidth // 无动画状态先刷一次样式，再加 class：动画才能从自身起始帧重新开始
  if (!anim) return
  layer.classList.add(anim)
  layerTimer = setTimeout(() => {
    layer.classList.remove(anim)
    layer.style.removeProperty('--lf-sink-from')
  }, holdMs)
}

function clearLayer() {
  clearTimeout(layerTimer)
  const layer = getLayer()
  if (!layer) return
  layer.classList.remove('lf-page-sink', 'lf-page-cover')
  layer.style.removeProperty('--lf-sink-from')
}

// 幕布退到页面层下方（z-5），升上来的页面从下层把它整个盖住；字标被向上推走并淡出（不缩放）
function liftCurtain(c) {
  c.root.classList.add('lf-curtain--cover')
  c.wrap.style.transform = `translate3d(0, ${LIFT_Y}, 0)`
  c.wrap.style.opacity = '0'
}

// 读取当前页「下拉揭示页眉」里那块镂空大字的中心与填充图；不在页顶或没有页眉时返回 null
function measurePullHeader() {
  if (window.scrollY > 1) return null
  const word = document.querySelector('[data-lf-pull-word]')
  if (!word) return null
  const rect = word.getBoundingClientRect()
  if (rect.width < 10 || rect.height < 10) return null
  const img = word.querySelector('img[src]')
  return {
    cx: rect.left + rect.width / 2,
    cy: rect.top + rect.height / 2,
    src: img?.currentSrc || img?.getAttribute('src') || '',
  }
}

function shuffle(list) {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

// 开场闪切用的图池：本周热门的横版剧照（still）与竖版海报混排、随机顺序。
// 闪切都是一闪而过的硬切，统一取 w500（每张几十 KB）：既够清晰，又不会在开场
// 这 2 秒里把首屏带宽吃光（主页真正的 Hero 剧照仍然单独按 w1280 加载）。
function introStillPool(items = [], limit = 10) {
  const stills = []
  const posters = []
  for (const m of items) {
    if (!m) continue
    if (m.backdrop_path) stills.push(posterUrl(m.backdrop_path, 'w500'))
    if (m.poster_path) posters.push(posterUrl(m.poster_path, 'w500'))
  }
  // 剧照略多一些，海报穿插其间 —— 闪起来就是「still / 海报」乱翻的感觉
  return shuffle([...stills, ...posters.slice(0, Math.ceil(stills.length * 0.75))]).slice(0, limit)
}

// 进场开场：正中字标停留。停留期间字内随机剧照 / 海报快速硬切闪填（像快速翻片），
// 收尾前落定到主页将展示的那张剧照，随后 cover 转场（页面自下方升上来盖住幕布，字标被向上推走）。
// - stillItems(): 返回热门列表（首屏数据可能晚到，内部轮询取用）
// - finalStill(): 返回落定用的画面（主页 Hero 当前剧照），拿不到就停在最后一张随机图上
// 停留时长弹性：名义 hold 到了而闪切还没看够（时长 / 张数）就顺延，确保闪切真的被看到。
export function playIntro({ hold = 2100, cover = INTRO_COVER_MS, onDone, stillItems, finalStill } = {}) {
  if (typeof document === 'undefined' || prefersReducedMotion()) {
    onDone?.()
    return { cancel() {} }
  }

  document.querySelectorAll('.lf-curtain').forEach((n) => n.remove())
  const c = buildCurtain({ intro: true })
  c.to.decoding = 'sync' // 硬切：换图后同步解码上屏，不被异步解码拖到下一帧
  document.body.appendChild(c.root)
  const html = document.documentElement
  html.classList.add('lf-curtain-lock')

  const t0 = performance.now()
  const NOMINAL_SETTLE = Math.max(0, hold - INTRO_SETTLE_MS)
  const HOLD_CAP = hold + INTRO_EXTRA_MAX_MS

  let cancelled = false
  let removed = false
  const timers = []
  const later = (fn, ms) => {
    const id = setTimeout(() => { if (!cancelled) fn() }, ms)
    timers.push(id)
    return id
  }
  // 闪切用的状态：loaded = 已解码完成的候选图；currentSrc = 字内当前那张
  let loaded = []
  let currentSrc = ''
  let flickTimer = 0
  let settleTimer = 0
  let flicking = false
  let flickStartAt = 0  // 第一张随机图真正上屏的时刻（减速节奏的起点）
  let settled = false
  let poolStarted = false
  let finalSrc = ''
  let finalReady = false
  let bgCleared = false
  const preloads = []
  let pollTimer = 0

  const applyFill = (src) => {
    if (!src || src === currentSrc) return false
    currentSrc = src
    c.to.src = src
    c.to.classList.add('is-on')
    // 填充图真正落画后撤掉纸白底色：遮罩 + 底色叠着时，字标做位移动画会让两者栅格化
    // 错开半像素，字的上下边缘会闪出纸白细线。图加载失败时保留底色兜底。
    if (!bgCleared) {
      bgCleared = true
      const clearBg = () => { c.word.style.background = 'none' }
      if (c.to.complete && c.to.naturalWidth > 0) clearBg()
      else c.to.addEventListener('load', clearBg, { once: true })
    }
    return true
  }

  const flickInterval = (progress) => {
    const tier = FLICK_TIERS.find((t) => progress < t.until) || FLICK_TIERS[FLICK_TIERS.length - 1]
    return tier.min + Math.random() * tier.jitter
  }

  const startFlicker = () => {
    if (flicking || cancelled || settled) return
    flicking = true
    const step = () => {
      if (cancelled || settled || !flicking) return
      const now = performance.now()
      const progress = flickStartAt ? (now - flickStartAt) / INTRO_FLICK_MS : 0
      if (progress >= 1) return // 减速闪切已走完：停在最后一帧，等收尾定时落定
      if (loaded.length) {
        let next = loaded[(Math.random() * loaded.length) | 0]
        for (let g = 0; g < 4 && next === currentSrc && loaded.length > 1; g++) {
          next = loaded[(Math.random() * loaded.length) | 0]
        }
        if (applyFill(next) && !flickStartAt) flickStartAt = now
      }
      // 间隔按当前进度取档：越往后越长（阶梯式减速）
      const p2 = flickStartAt ? (performance.now() - flickStartAt) / INTRO_FLICK_MS : 0
      flickTimer = setTimeout(step, flickInterval(p2))
    }
    step()
  }

  const startPool = () => {
    if (poolStarted || cancelled) return
    // 优先用 <head> 内联脚本抢跑的图池（解析期就发起了请求，冷缓存下也在首页那批
    // w1280 大图之前排上队）；没有时（内联脚本未注入 / 减弱动效被跳过）再按热门列表现拼
    const urls = Array.isArray(window.__lfIntroPool) && window.__lfIntroPool.length
      ? window.__lfIntroPool
      : introStillPool(stillItems?.() || [], window.innerWidth < 768 ? 8 : 10)
    if (!urls.length) return
    poolStarted = true
    urls.forEach((src) => {
      const img = new Image()
      img.fetchPriority = 'high'
      // 先解码再入池：切到它时同帧就能上屏，不会轮到下一帧才显示
      const ready = () => {
        if (cancelled || loaded.includes(src)) return
        loaded.push(src)
        if (!flicking && !settled) startFlicker()
      }
      img.onload = () => {
        if (img.decode) img.decode().then(ready, ready)
        else ready()
      }
      img.src = src
      preloads.push(img)
    })
  }

  // 目标画面（主页 Hero 剧照）单独提前加载：到了就标记就绪，落定时直接硬切过去
  const requestFinal = () => {
    const src = finalStill?.() || ''
    if (!src || src === finalSrc) return
    finalSrc = src
    finalReady = false
    const img = new Image()
    img.onload = () => {
      if (cancelled || finalSrc !== src) return
      finalReady = true
      if (settled) applyFill(finalSrc)
    }
    img.src = src
    preloads.push(img)
  }

  // 首屏数据 / 主页主推通常晚到一点：轮询补上（图池与落定图都齐了就停）
  const poll = () => {
    if (cancelled) return
    startPool()
    requestFinal()
    if (poolStarted && finalSrc) { pollTimer = 0; return }
    pollTimer = setTimeout(poll, 100)
  }
  poll()

  const cleanup = () => {
    clearTimeout(flickTimer)
    clearTimeout(pollTimer)
    clearTimeout(settleTimer)
    timers.forEach(clearTimeout)
    clearLayer()
    if (!removed) {
      removed = true
      c.root.remove()
    }
    html.classList.remove('lf-curtain-lock')
  }

  // 收尾：停止闪切，落定到主页剧照 → 停留 INTRO_SETTLE_MS 后 cover 转场
  const doSettle = () => {
    if (settled || cancelled) return
    settled = true
    flicking = false
    clearTimeout(flickTimer)
    clearTimeout(settleTimer)
    settleTimer = 0
    // 落定图已解码就立刻硬切过去；还在路上先保留最后一帧随机图，等它 onload 再换
    if (finalReady && finalSrc) applyFill(finalSrc)
    else requestFinal()
    later(() => {
      c.wrap.style.animation = 'none'
      setLayerAnim('lf-page-cover', cover)
      liftCurtain(c)
      html.classList.remove('lf-curtain-lock')
      later(() => {
        cleanup()
        onDone?.()
      }, cover + 100)
    }, INTRO_SETTLE_MS)
  }

  // 弹性收尾：名义收尾点到了先看减速闪切走完没有（从第一张随机图上屏算满 INTRO_FLICK_MS）；
  // 没走完就每 50ms 复查直到走完或撞上硬上限；一张图都没等到时最多多等 NO_POOL_GRACE_MS
  const checkSettle = () => {
    if (cancelled || settled) return
    const t = performance.now() - t0
    if (t < NOMINAL_SETTLE) {
      settleTimer = setTimeout(checkSettle, NOMINAL_SETTLE - t + 8)
      return
    }
    const now = performance.now()
    const flickDone = flickStartAt > 0 && now - flickStartAt >= INTRO_FLICK_MS
    const mayWait = flickStartAt > 0 ? t < HOLD_CAP : t < hold + NO_POOL_GRACE_MS
    if (!flickDone && mayWait) {
      if (!poolStarted) startPool()
      settleTimer = setTimeout(checkSettle, 50)
      return
    }
    doSettle()
  }
  settleTimer = setTimeout(checkSettle, NOMINAL_SETTLE + 8)

  return {
    cancel() {
      cancelled = true
      cleanup()
    },
  }
}

let activeTitle = null

// 换片幕布：当前页整体下沉 + 字标滑向正中（同一帧开始）→ 字内画面换成目标影片 →
// 幕布后换页 → 新页面自下方升上来覆盖幕布，字标被向上推走并淡出。全程字标大小不变。
// hold：字标滑到正中后不立刻换页，而是留在正中当「预载进度条」—— 字内画面先压暗成字影，
//   已拉回来的剧照由 setProgress(pct, src) 从左到右把字填亮、并随新图到达交叉淡换；
//   外部在预载完成（或失败）后调 finish()，才换页并让新页面升上来盖住幕布。
export function playTitleCurtain({ fromSrc = '', toSrc = '', title = '', year = '', onSwap, hold = false } = {}) {
  if (typeof document === 'undefined' || prefersReducedMotion()) {
    onSwap?.()
    return { cancel() {}, setProgress() {}, finish() {} }
  }

  if (activeTitle) activeTitle.cancel()
  document.querySelectorAll('.lf-curtain--film').forEach((n) => n.remove())

  const header = measurePullHeader()
  const c = buildCurtain({
    fromSrc: (header && header.src) || fromSrc,
    toSrc,
    title,
    year,
  })
  const html = document.documentElement
  const layer = getLayer()
  const vw = window.innerWidth
  const vh = window.innerHeight

  // 起始位置：字标与页眉那块镂空大字同心（尺寸本来就相同，只位移、不缩放）；
  // 没有页眉（不在页顶 / 深链直达人物页等）时从画面上方的页眉位开始。
  const startX = header ? header.cx - vw / 2 : 0
  const startY = header
    ? header.cy - vh / 2
    : Math.min(230, Math.max(120, vh * 0.22)) - vh / 2
  c.root.classList.add('lf-curtain--behind')
  if (header) c.root.classList.add('lf-curtain--from-header')
  c.wrap.style.transform = `translate3d(${startX}px, ${startY}px, 0)`
  document.body.appendChild(c.root)
  html.classList.add('lf-curtain-lock')

  let cancelled = false
  let cleanedUp = false
  let swapped = false
  const timers = []
  const later = (fn, ms) => {
    const id = setTimeout(() => { if (!cancelled) fn() }, ms)
    timers.push(id)
    return id
  }

  const cleanup = () => {
    if (cleanedUp) return
    cleanedUp = true
    cancelled = true
    timers.forEach(clearTimeout)
    c.root.remove()
    html.classList.remove('lf-curtain-lock')
    clearLayer()
    if (activeTitle === api) activeTitle = null
  }

  // 字内画面交叉淡换：目标画面加载完成且已到换图时刻才淡入；加载慢也不卡住后续节奏
  let toLoaded = false
  let swapGate = false
  let toOn = false
  let loadingMode = false
  const tryReveal = () => {
    if (toOn || cancelled || swapped || !toLoaded || !swapGate) return
    toOn = true
    // 目标填充图已就绪：撤掉纸白底色，避免位移动画里遮罩与底色错开闪白边
    // （已进入预载态时底色要留作字影的淡纸色，不能清掉）
    if (!loadingMode) c.word.style.background = 'none'
    requestAnimationFrame(() => { if (!cancelled) c.to.classList.add('is-on') })
  }
  if (toSrc) {
    c.to.addEventListener('load', () => { toLoaded = true; tryReveal() })
    if (c.to.complete && c.to.naturalWidth > 0) toLoaded = true
  }

  // ---- 预载进度（hold 模式）：字标停在正中当进度条 ----
  // 亮面 = 外层按进度从左到右裁开的两张图（轮换交叉淡换，新图垫上层淡入盖住旧图）
  let latestPct = 0
  let latestShot = ''
  let shotSrc = ''
  let shotFront = -1
  const shotHideTimers = [0, 0]

  const setClip = (pct, instant) => {
    const p = Math.max(0, Math.min(100, pct))
    if (instant) c.shotWrap.style.transition = 'none'
    const clip = `inset(0 ${(100 - p).toFixed(2)}% 0 0)`
    c.shotWrap.style.clipPath = clip
    c.shotWrap.style.webkitClipPath = clip
    if (instant) {
      void c.shotWrap.offsetWidth
      c.shotWrap.style.transition = ''
    }
  }
  const showShot = (src, instant) => {
    if (!src || src === shotSrc) return
    shotSrc = src
    const prevIdx = shotFront
    const nextIdx = prevIdx === 0 ? 1 : 0
    const next = c.shots[nextIdx]
    next.src = src
    next.style.zIndex = '2'
    clearTimeout(shotHideTimers[nextIdx])
    if (prevIdx >= 0) {
      const prev = c.shots[prevIdx]
      prev.style.zIndex = '1'
      clearTimeout(shotHideTimers[prevIdx])
      shotHideTimers[prevIdx] = later(() => { prev.style.opacity = '0' }, instant ? 0 : 660)
    }
    if (instant) {
      next.style.transition = 'none'
      next.style.opacity = '1'
      void next.offsetWidth
      next.style.transition = ''
    } else {
      requestAnimationFrame(() => { next.style.opacity = '1' })
    }
    shotFront = nextIdx
  }
  const applyProgress = (pct, shot, instant) => {
    if (Number.isFinite(pct)) latestPct = pct
    if (shot) latestShot = shot
    if (!loadingMode || cancelled || swapped) return
    setClip(latestPct, instant)
    showShot(latestShot || toSrc, instant)
  }

  // 字标滑到正中：不换页，转为进度条 ——
  // 旧页面画面与目标剧照都压暗成字影（16%），亮面从 0 起被已拉回的剧照一张张填满
  const enterLoading = () => {
    if (loadingMode || cancelled || swapped) return
    loadingMode = true
    c.root.classList.add('lf-curtain--loading')
    if (c.from) {
      c.from.style.transition = 'none'
      c.from.style.opacity = '0.16'
    }
    c.to.style.opacity = '0.16'
    c.word.style.background = 'rgba(242, 238, 228, 0.10)'
    applyProgress(latestPct, latestShot, true)
  }

  // 同一帧开始：页面从当前位移整体下沉，字标从页眉位滑向画面正中 —— 中间没有任何等待
  if (layer) layer.style.setProperty('--lf-sink-from', `${layerOffsetY()}px`)
  void c.root.offsetWidth // 固化起始位置（页眉位）作为过渡起点
  c.wrap.style.transform = 'translate3d(0, 0, 0)'
  // 下沉动画（1000ms）与滑动几乎同时收尾。hold 模式下页面要停在 100vh 等预载完成：
  // 把「摘 class」的定时器拉长到 finish 那一刻由 cover 接棒，避免中途摘掉 class 页面弹回
  setLayerAnim('lf-page-sink', hold ? 10 * 60 * 1000 : GLIDE_MS)
  requestAnimationFrame(() => { c.root.classList.remove('lf-curtain--from-header') })

  later(() => {
    swapGate = true
    tryReveal()
    if (c.caption) c.caption.classList.add('is-on')
  }, SWAP_AT)

  const doFinish = () => {
    if (swapped || cancelled) return
    swapped = true
    // 字标刚好滑到正中：幕布后同步换页（此刻页面停在画面下方 100vh 处，看不见）
    onSwap?.()
    // 新页面从 100vh 处直接接棒上浮（lf-page-sink 终态 = lf-page-cover 起态，无缝），覆盖幕布
    setLayerAnim('lf-page-cover', RISE_MS)
    liftCurtain(c)
    html.classList.remove('lf-curtain-lock')
    later(cleanup, RISE_MS + 80)
  }

  let reachedCenter = false
  let holdReleased = false
  later(() => {
    reachedCenter = true
    if (hold && !holdReleased) enterLoading()
    else doFinish()
  }, GLIDE_MS)

  const api = {
    // 预载进度：pct 驱动字内亮面从左到右填满，shot 是刚拉回（已在缓存）的新图
    setProgress(pct, shot) {
      if (cancelled || swapped) return
      applyProgress(Number.isFinite(pct) ? pct : latestPct, shot || '', false)
    },
    // 预载完成 / 失败：结束进度显示。字标还没滑到正中时先记下，到正中那一帧立刻换页
    finish() {
      if (cancelled || swapped) return
      holdReleased = true
      if (!reachedCenter) return
      doFinish()
    },
    cancel() {
      cleanup()
    },
  }
  activeTitle = api
  return api
}

// 幕布预载途中被浏览器后退 / 新跳转打断时由外部收尾：撤掉锁屏幕布与页面下沉状态
export function cancelTitleCurtain() {
  activeTitle?.cancel()
}
