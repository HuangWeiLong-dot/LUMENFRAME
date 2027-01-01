import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ANTON_SOURCE, WORD_BASELINE, WORD_H, WORD_TOP, WORD_W } from '../wordmark'
import { useTrending } from '../hooks/useTrending'
import { useI18n } from '../i18n'
import { apiUrlWithLang, posterFor, posterUrl } from '../api'
import { BASE_PATH } from '../spaUrl'
import { getPendingHomePoster, shouldSuppressPosterFade } from '../posterFlight'
import { useCoverflowMotion, wrapOffset } from '../useCoverflowMotion'
import { createRollGL } from '../rollGl'
import { getCorridorGrainUrl } from '../grain'
import SearchBox from './SearchBox'

// 本周热门里参与轮播的影片数（趋势榜返回 20 部，随机顺序）
const FEATURED_COUNT = 20
const FEATURED_INTERVAL = 8000
const POSTER_INTERVAL = 4200

// 海报堆叠（层级式 coverflow）：中心一张最大最前，两侧按距离逐级缩小、后退、压暗。
// STEP_PCT：相邻两张海报的水平位移（按海报自身宽度的百分比）；SCALES / OPACITIES 按 |距离| 取值。
// |d| >= 5 的海报完全隐藏（opacity 0）。因为总数 20 是偶数，循环时「绕回」发生在 +10 ↔ -9 之间，
// 两端都处于隐藏区，所以看不见任何横穿整排的飞行动画，也就不需要为绕回做特殊处理。
const STACK_STEP_PCT = 53
const STACK_SCALES = [1, 0.82, 0.66, 0.52, 0.4, 0.3]
const STACK_OPACITIES = [1, 0.92, 0.8, 0.62, 0.4, 0]
// 堆叠里最多同时挂载海报图片的距离（再远的隐藏海报不加载，滚近时再按需加载）
const STACK_IMG_RANGE = 5
// 背景剧照挂载范围：覆盖所有可见（可点击）海报，这样点任意一张转到中心时背景早已加载好、能正常交叉淡入
const BACKDROP_RANGE = 4

// 滚动大字里填充的影片片段：都是公版电影（从 archive.org 截取 12 秒、压成 800px 无声循环），
// 放在 web/public/videos，走站内静态资源 —— 不依赖 YouTube（国内/机房 IP 会被拦或弹验证）。
const MARQUEE_CLIPS = [
  `${BASE_PATH}videos/general.mp4`, // 《将军号》The General (1926, Buster Keaton)
  `${BASE_PATH}videos/camera.mp4`, // 《持摄影机的人》Man with a Movie Camera (1929, Dziga Vertov)
  `${BASE_PATH}videos/nosferatu.mp4`, // 《诺斯费拉图》Nosferatu (1922, F. W. Murnau)
]
// 滚动字标的字号 clamp 与 MarqueeWord 内联样式保持一致（rem 以根字号为准）
const MARQUEE_FONT = 'clamp(5rem, min(13vw, 10.5vh), 15rem)'

// 每半条轨道需要几个字标：轨道是「两组相同的半轨」，整条位移 -50% 无缝循环，
// 所以半轨宽度必须 ≥ 视口宽，否则循环到后半段时右侧会空出一截。
// 字标宽度 = WORD_W/200 em（与 wordmark.js 的排版尺寸一致），按当前视口的字号现算。
function marqueeWordsPerHalf() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const fs = Math.max(5 * rem, Math.min((13 * window.innerWidth) / 100, (10.5 * window.innerHeight) / 100, 15 * rem))
  const wordW = fs * (WORD_W / 200)
  // 向上取整：半轨宽度 ≥ 视口宽，位移 -50% 时第二组刚好铺满整个画面
  return Math.max(2, Math.ceil(window.innerWidth / wordW))
}

function shuffle(list) {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

// 跨卸载保留首页海报堆的顺序与当前中心序号：
// 从详情页 Back / Esc 回来时，首页中心仍是进来前那张海报（图已解码、无闪烁），
// 反向引导转场才能精确飞回原位置，而不是飞向一张随机重排后尚未加载的新海报。
let savedShowcase = null
let savedShowcaseKey = null
let savedFeatIdx = 0

// 循环队列里的「有符号距离」：中心为 0，右侧为正、左侧为负，范围落在 (-N/2, N/2]，
// 这样从最后一张切回第一张时所有海报都只平移一格，不会整排倒着飞回去。
function signedOffset(i, center, total) {
  let d = ((i - center) % total + total) % total
  if (d > total / 2) d -= total
  return d
}

// 按距离对小数位置做分段线性插值（连续 coverflow 位置下缩放 / 透明度无级过渡）
function lerpTable(table, x) {
  const last = table.length - 1
  if (x >= last) return table[last]
  if (x <= 0) return table[0]
  const i = Math.floor(x)
  return table[i] + (table[i + 1] - table[i]) * (x - i)
}

// 大画幅海报：卡片本身就是一张完整大圆角海报（无黑色衬底/外框），沿用回廊圆角半径与画面效果
const TREND_POSTER_ASPECT = 2 / 3
const TREND_STEP_RATIO = 0.78 // 相邻海报中心间距（占海报宽比例，轻微叠压突出中心）

// 滚动大字里的一个「LUMENFRAME」：字身里是流动的影片片段。
// 不用 CSS mask + <video> 的做法 —— 页面整体做位移（下拉揭示 / 换片下沉上浮 / 开场 cover）时，
// 合成层里的 <video> 会绕过父级 mask 漏出视频边缘，字标上下就闪出两道亮边；
// 改成把视频帧逐帧画进 canvas，再用字形遮罩 destination-in 抠出字（像素本身已抠好，不可能再漏）。
const MARQUEE_PAPER = '#f2eee4'

let marqueeMask = null     // 字形遮罩位图（白色字形 + 透明底），全局只画一次
let marqueeMaskLoading = null
let marqueeMaskFailed = false

function loadGlyphMask() {
  if (marqueeMask || marqueeMaskLoading) return marqueeMaskLoading
  marqueeMaskLoading = (async () => {
    try {
      const scale = 2
      const c = document.createElement('canvas')
      c.width = Math.round(WORD_W * scale)
      c.height = Math.round(WORD_H * scale)
      const ctx = c.getContext('2d')
      const face = new FontFace('LFMarqueeMask', `url(${ANTON_SOURCE})`)
      await face.load()
      document.fonts.add(face)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      ctx.translate(0, -WORD_TOP) // SVG viewBox 的 y 从 WORD_TOP 起，平移到 canvas 顶部
      ctx.font = '200px LFMarqueeMask, Anton, sans-serif'
      if ('letterSpacing' in ctx) ctx.letterSpacing = '1px'
      ctx.textBaseline = 'alphabetic'
      ctx.fillStyle = '#fff'
      ctx.fillText('LUMENFRAME', 0, WORD_BASELINE)
      marqueeMask = c
      return c
    } catch {
      marqueeMaskFailed = true
      return null
    }
  })()
  return marqueeMaskLoading
}

// 所有滚动字标共用一个 ~30fps 的绘制循环（视频是老电影，30fps 已足够顺滑，也不跟滚动动画抢帧）
const marqueePainters = new Set()
let marqueeRaf = 0
let marqueeLastPaint = 0

function tickMarquee(now) {
  marqueeRaf = 0
  if (!marqueePainters.size || marqueeMaskFailed) return
  if (!marqueeMask) {
    loadGlyphMask()
    marqueeRaf = requestAnimationFrame(tickMarquee)
    return
  }
  if (now - marqueeLastPaint >= 30) {
    marqueeLastPaint = now
    for (const paint of marqueePainters) paint(marqueeMask)
  }
  marqueeRaf = requestAnimationFrame(tickMarquee)
}

function ensureMarqueeLoop() {
  if (!marqueeRaf) marqueeRaf = requestAnimationFrame(tickMarquee)
}

// 把视频帧按 object-fit: cover 铺满字标 canvas，再用字形遮罩抠字；视频还没出画时铺纸白字形兜底
function drawMarqueeWord(canvas, video, mask) {
  const w = canvas.width, h = canvas.height
  if (!w || !h) return
  const ctx = canvas.getContext('2d')
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)
  if (video && video.readyState >= 2 && video.videoWidth > 0) {
    const vw = video.videoWidth, vh = video.videoHeight
    const s = Math.max(w / vw, h / vh)
    const sw = w / s, sh = h / s
    ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, h)
  } else {
    ctx.fillStyle = MARQUEE_PAPER
    ctx.fillRect(0, 0, w, h)
  }
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(mask, 0, 0, w, h)
  ctx.globalCompositeOperation = 'source-over'
}

function MarqueeWord({ clip, index }) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const videoRef = useRef(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!wrap || !canvas) return
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const r = wrap.getBoundingClientRect()
      const w = Math.max(1, Math.round(r.width * dpr))
      const h = Math.max(1, Math.round(r.height * dpr))
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
    }
    fit()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null
    ro?.observe(wrap)
    const paint = (mask) => drawMarqueeWord(canvas, video, mask)
    marqueePainters.add(paint)
    ensureMarqueeLoop()
    return () => {
      marqueePainters.delete(paint)
      ro?.disconnect()
    }
  }, [])

  return (
    <span
      ref={wrapRef}
      aria-hidden="true"
      className="relative block shrink-0 overflow-hidden"
      style={{
        width: `${WORD_W / 200}em`,
        height: `${WORD_H / 200}em`,
        fontSize: MARQUEE_FONT,
      }}
    >
      <canvas ref={canvasRef} className="pointer-events-none block h-full w-full" />
      <video
        ref={videoRef}
        key={index}
        className="hero-word-video pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
        src={clip}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        tabIndex={-1}
        // 同一片段被多个字标复用；离屏的重复实例偶发不自动起播，这里在可播时主动补一次 play()
        onCanPlay={(e) => { const v = e.currentTarget; if (v.paused) v.play().catch(() => {}) }}
      />
    </span>
  )
}

// 首页主视觉：参考 Shakey Graves 的「巨幅滚动字 + 影像背景 + 居中主推」结构。
// - 背景：热门影片的 TMDB backdrop 随机顺序缓慢交叉淡入 + 极慢推近（Ken Burns）
// - 上方：顶栏字标正下方是搜索条；再往下是巨幅「LUMENFRAME」横向滚动字，
//   字身用 SVG 字形遮罩裁出三段公版电影片段（视频在字里流动）
// - 中间：本周热门海报堆叠（层级式 coverflow）。20 部热门随机排序，中心最大最前、两侧逐级后退；
//   鼠标滚轮 / 触屏滑动 / 点击两侧海报都能把它转到中心（无限循环），背景与片名跟着切换；
//   点击海报本身只做「转到中心」，不跳详情 —— 只有点「查看影片」才进详情页
// - 底部：整站页脚（版权行）收在首屏最下方
export default function HomeHero({ onOpenTitle, onOpenPerson, onCenterChange }) {
  const { t, lang } = useI18n()
  const trending = useTrending()
  // 本周热门随机排序，背景与主推始终对应同一部片；
  // 只要热门列表没变就复用上次的顺序，保证详情页返回时中心海报不跳片
  const showcaseKey = trending.map((m) => m.id).join(',')
  const showcase = useMemo(
    () => (savedShowcaseKey === showcaseKey && savedShowcase
      ? savedShowcase
      : (savedShowcaseKey = showcaseKey, savedShowcase = shuffle(trending.filter((m) => m.poster_path).slice(0, FEATURED_COUNT)))),
    [trending, showcaseKey]
  )

  const [featIdx, setFeatIdx] = useState(savedFeatIdx)
  // 从详情返回时由共享元素转场接管海报落地，不再播放入场淡入（否则落地瞬间会从 0 闪一下）
  const [noPosterFade] = useState(() => shouldSuppressPosterFade())
  useEffect(() => { savedFeatIdx = featIdx }, [featIdx])
  const [paused, setPaused] = useState(false)
  // 手动切换（滚轮 / 点击）时自增，用来重置自动轮播计时
  const [navTick, setNavTick] = useState(0)
  const total = showcase.length
  const center = total > 0 ? featIdx % total : 0
  const featured = total > 0 ? showcase[center] : null

  // 把当前居中主推交给隐藏式抽拉页眉，让页眉里的镂空大字跟着主页轮播换海报
  useEffect(() => {
    onCenterChange?.(featured ? {
      // 横版剧照宽 1280，与页眉巨幅镂空字标接近 1:1，填充清晰且不另发请求（与 Hero 背景同 URL）
      backdrop: featured.backdrop_path ? posterUrl(featured.backdrop_path, 'w1280') : null,
      poster: posterUrl(featured.poster_path, 'w780'),
      title: featured.title || featured.name || '',
      year: featured.year || '',
    } : null)
  }, [featured?.id, onCenterChange])

  // 主推自动轮播（悬停暂停；任何手动切换后重新计时）
  useEffect(() => {
    if (paused || total < 2) return
    const timer = setInterval(() => setFeatIdx((i) => (i + 1) % total), FEATURED_INTERVAL)
    return () => clearInterval(timer)
  }, [paused, total, navTick])

  // 把某张海报转到中心（无限循环）
  const centerOn = useCallback(
    (i) => {
      if (total < 1) return
      setFeatIdx(((i % total) + total) % total)
      setNavTick((n) => n + 1)
    },
    [total]
  )

  // 相对中心前进 / 后退一格
  const step = useCallback(
    (dir) => {
      if (total < 2) return
      setFeatIdx((i) => (i + dir + total) % total)
      setNavTick((n) => n + 1)
    },
    [total]
  )

  // ---- 当前主推影片的多张海报轮换 ----
  // posters 用 { id, list } 记录所属影片，换片当帧就能判断「列表是不是这部片的」，
  // 不会出现新片中心海报闪一下旧片海报的情况。
  // 返回首页时首帧就沿用飞回来的那张海报，避免与详情页海报不同图而在落地瞬间换图闪烁
  const mainPoster = featured
    ? (getPendingHomePoster(featured.id) || posterFor(featured, 'w780'))
    : null
  const featuredId = featured ? featured.id : null
  const [posters, setPosters] = useState({ id: null, list: [] })
  const [posterIdx, setPosterIdx] = useState(0)

  // 换片时先回到官方主海报，再异步拉该片的备选海报（TMDB /images，按投票数排序）
  useEffect(() => {
    if (!featured) return
    const main = getPendingHomePoster(featured.id) || posterFor(featured, 'w780')
    setPosters({ id: featured.id, list: main ? [main] : [] })
    setPosterIdx(0)
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(apiUrlWithLang(`/api/movie/${featured.id}/images`))
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (cancelled) return
        const extra = (data.posters || [])
          .map((p) => p.file_path)
          .filter((fp) => fp && fp !== featured.poster_path)
          .slice(0, 7)
          .map((fp) => posterUrl(fp, 'w780'))
        if (extra.length) setPosters({ id: featured.id, list: [...(main ? [main] : []), ...extra] })
      } catch { /* 拿不到备选海报就只展示主海报 */ }
    })()
    return () => { cancelled = true }
  }, [featured])

  const posterList = posters.id === featuredId && posters.list.length > 0
    ? posters.list
    : (mainPoster ? [mainPoster] : [])

  // 同一部片的多张海报轮换（悬停暂停）
  useEffect(() => {
    if (paused || posters.id !== featuredId || posters.list.length < 2) return
    const timer = setInterval(() => setPosterIdx((i) => (i + 1) % posters.list.length), POSTER_INTERVAL)
    return () => clearInterval(timer)
  }, [paused, posters, featuredId])

  // 预加载下一张海报，切过去时不闪黑
  useEffect(() => {
    if (posters.id !== featuredId || posters.list.length < 2) return
    const next = posters.list[(posterIdx + 1) % posters.list.length]
    if (!next) return
    const img = new Image()
    img.src = next
  }, [posterIdx, posters, featuredId])

  const poster = posterList[posterIdx % posterList.length] || mainPoster

  // ---- 回廊同款渲染与运动：DOM 画框（.lf-roll-sheetstage + .lf-roll-poster）+ WebGL 画面层 ----
  // 画面（圆角 SDF、桶形畸变、FilmGrain、降饱和对比、横向 motion blur + 重影拖尾）全部由
  // 回廊同一个 createRollGL 渲染；DOM <img> 仅作纹理未就绪时的兜底（data-gl="1" 时隐藏，同回廊）。
  const cardEls = useRef([])
  const glCanvasRef = useRef(null)
  const glRef = useRef(null)
  const geomRef = useRef(null)
  const showcaseRef = useRef(showcase)
  showcaseRef.current = showcase
  const centerRef = useRef(center)
  centerRef.current = center
  const centerPosterRef = useRef(poster)
  centerPosterRef.current = poster
  const reducedMotionRef = useRef(false)
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return undefined
    const sync = () => { reducedMotionRef.current = mq.matches }
    sync()
    mq.addEventListener?.('change', sync)
    return () => mq.removeEventListener?.('change', sync)
  }, [])

  const renderCardsFrame = useCallback((pos, vel, ts = performance.now()) => {
    const n = total
    const geom = geomRef.current
    const glw = glRef.current
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const quads = []
    const drawnEls = new Set()

    for (let i = 0; i < n; i++) {
      const el = cardEls.current[i]
      const d = wrapOffset(i - pos, n)
      const abs = Math.abs(d)
      const scale = lerpTable(STACK_SCALES, abs)
      const op = lerpTable(STACK_OPACITIES, abs)

      if (el) {
        el.style.transform = `translate(-50%, -50%) translate3d(${(d * (geom ? geom.stepPx : 280)).toFixed(2)}px, 0, 0) scale(${scale.toFixed(4)})`
        el.style.opacity = op.toFixed(4)
        el.style.zIndex = String(Math.round(200 - abs * 10))
        el.style.pointerEvents = abs >= 4.6 ? 'none' : 'auto'
      }

      if (!glw || !geom || abs >= 5) continue
      const m = showcaseRef.current[i]
      const baseSrc = m ? posterFor(m, 'w500') : null
      const wantSrc = i === centerRef.current ? (centerPosterRef.current || baseSrc) : baseSrc
      if (!wantSrc) continue
      // 切到中心的那一瞬高清图/备选海报可能还没进纹理缓存：先退回已预热的 w500 侧边图，
      // 绝不让这一帧没有 quad（否则 canvas 留空、DOM 兜底又被隐藏 → 海报闪一下）
      let tx = glw.tex(wantSrc)
      if ((!tx || !tx.ready) && baseSrc && baseSrc !== wantSrc) {
        const fb = glw.tex(baseSrc)
        if (fb && fb.ready) tx = fb
      }
      if (tx && tx.ready) {
        const cx = geom.W / 2 + d * geom.stepPx
        const w = geom.cardW * scale
        const h = geom.cardH * scale
        quads.push({
          abs,
          tex: tx,
          rect: { x: cx - w / 2, y: geom.H / 2 - h / 2, w, h, r: 14 * scale },
          dy: 0,
          mode: 1, // 海报模式：回廊同款双尺度 FilmGrain + 0.84 饱和 / 1.07 对比 + 圆角 SDF，无黑底无暗角
          pan: -d * 0.018,
          zoom: 1.08,
        })
        drawnEls.add(el)
      }
    }

    for (let i = 0; i < n; i++) {
      const el = cardEls.current[i]
      if (!el) continue
      const want = drawnEls.has(el) ? '1' : ''
      if ((el.dataset.gl || '') !== want) el.dataset.gl = want
    }
    // 远端先画、中心最后画（重叠处中心在上）
    quads.sort((a, b) => b.abs - a.abs)

    glw?.draw(quads, {
      time: ts / 1000,
      speed: reducedMotionRef.current ? 0 : vel,
      dpr,
      dir: [1, 0], // 横向运动轴：触发水平 motion blur + 身后两道衰减重影
    })
  }, [total])

  const handleDragSettle = useCallback((idx) => {
    setFeatIdx(idx)
    setNavTick((n) => n + 1)
  }, [])

  const { stageRef, posRef } = useCoverflowMotion(total, center, renderCardsFrame, handleDragSettle)

  // 舞台几何测量：在首帧绘制前量好尺寸并摆好卡片（layout effect，不会先闪一帧默认位置）；
  // 帧循环里纯数学推算零布局读取
  useLayoutEffect(() => {
    const stage = stageRef.current
    const canvas = glCanvasRef.current
    if (!stage || !canvas) return undefined
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const measure = () => {
      const W = stage.clientWidth || 1200
      const H = stage.clientHeight || 480
      const cardH = H
      const cardW = cardH * TREND_POSTER_ASPECT
      geomRef.current = { W, H, cardW, cardH, stepPx: cardW * TREND_STEP_RATIO }
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      renderCardsFrame(posRef.current, 0)
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(stage)
    window.addEventListener('resize', measure)
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure) }
  }, [total, stageRef, posRef, renderCardsFrame])

  // WebGL 初始化与纹理预热（首屏稳定后建上下文，分批上传 20 张海报纹理）
  useEffect(() => {
    const canvas = glCanvasRef.current
    if (!canvas || total < 1) return undefined
    let cancelled = false
    const timers = []
    const id = setTimeout(() => {
      if (cancelled || glRef.current) return
      glRef.current = createRollGL(canvas)
      const glw = glRef.current
      if (glw) {
        for (let i = 0; i < showcase.length; i++) {
          const t = setTimeout(() => {
            if (cancelled) return
            const m = showcaseRef.current[i]
            const s = posterFor(m, 'w500')
            if (s) glw.tex(s)
          }, i * 45)
          timers.push(t)
        }
      }
    }, 320)
    timers.push(id)
    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
      if (glRef.current) { glRef.current.dispose(); glRef.current = null }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total > 0])

  // 中心影片的备选海报列表更新后也预热进 WebGL，轮换海报时不闪
  useEffect(() => {
    const glw = glRef.current
    if (!glw || !posterList.length) return
    posterList.forEach((s) => glw.tex(s))
  }, [posterList, total])

  // 切到中心时不再用 React 帧立即把卡片摆到终点（那会在动画起跑前闪一下目标位置）：
  // 位置完全交给 useCoverflowMotion 的 rAF 缓动和 renderCardsFrame 逐帧写入

  // ---- 鼠标滚轮在堆叠区切换（无限循环） ----
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    let acc = 0
    let lockUntil = 0
    const onWheel = (e) => {
      // 顶部下拉揭示层已经消费了这次滚轮（滚到顶后继续向上滚），不要再切海报
      if (e.defaultPrevented) return
      // 触控板横向滑与普通滚轮纵向滚都算切换；竖向滚动优先
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!delta) return
      // 阻止页面滚动（React 的 onWheel 是 passive，必须用原生监听才能 preventDefault）
      e.preventDefault()
      const now = performance.now()
      if (now < lockUntil) return
      acc += delta
      if (Math.abs(acc) < 36) return
      const dir = acc > 0 ? 1 : -1
      acc = 0
      lockUntil = now + 360
      step(dir)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // total 变化（从 0 到有数据）时重新绑定，确保数据晚到时也能挂上
  }, [step, total, stageRef])

  // 背景剧照档位：手机用 w780，桌面用 w1280（只挂载中心附近 7 张，控制首屏体积）
  const backdropSize = useMemo(
    () => (typeof window !== 'undefined' && window.innerWidth < 768 ? 'w780' : 'w1280'),
    []
  )

  const grainCssVar = useMemo(() => getCorridorGrainUrl(), [])

  // 半轨字数随视口现算（半轨必须 ≥ 视口宽，-50% 循环才不会有缺口）；窗口尺寸变化时重算
  const [wordsPerHalf, setWordsPerHalf] = useState(() => (
    typeof window === 'undefined' ? 2 : marqueeWordsPerHalf()
  ))
  useEffect(() => {
    const onResize = () => setWordsPerHalf(marqueeWordsPerHalf())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const halfTrack = Array.from({ length: wordsPerHalf }, (_, i) => (
    <MarqueeWord key={i} index={i} clip={MARQUEE_CLIPS[i % MARQUEE_CLIPS.length]} />
  ))

  return (
    <section
      className="relative isolate -mx-4 -mt-20 flex min-h-[100svh] flex-col overflow-hidden bg-ink text-paper sm:-mx-8 sm:-mt-24 lg:-mx-12"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <h1 className="sr-only">Lumenframe — {t('footer.tagline')}</h1>

      {/* 整页 FilmGrain：直接复用回廊的 .lf-artfoot-grain（同一张 canvas 噪点贴图、同一 0.038 透明度、
          同一组 steps 漂移与明暗呼吸动画），压在背景、滚动字标、卡片与片名之上，不拦截任何点击 */}
      {grainCssVar && (
        <div
          aria-hidden="true"
          className="lf-artfoot-grain lf-page-grain pointer-events-none"
          style={{ '--lf-grain': grainCssVar }}
        />
      )}

      {/* 背景：与中心影片对应的剧照叠放交叉淡入，每张各自极慢推近。
          只挂载中心前后 3 张（20 部片全挂会一次性下 20 张 backdrop） */}
      <div className="hero-backdrop absolute inset-0 -z-10 bg-ink">
        {showcase.map((m, i) => {
          if (!m.backdrop_path) return null
          const d = signedOffset(i, center, total)
          if (Math.abs(d) > BACKDROP_RANGE) return null
          const isCenter = d === 0
          return (
            <img
              key={m.id}
              src={posterUrl(m.backdrop_path, backdropSize)}
              alt=""
              aria-hidden="true"
              loading={isCenter ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={isCenter ? 'high' : undefined}
              className={`hero-kenburns absolute inset-0 h-full w-full object-cover transition-opacity duration-[2200ms] ease-out ${
                isCenter ? 'opacity-80' : 'opacity-0'
              }`}
            />
          )
        })}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(20,19,16,0.72)_0%,rgba(20,19,16,0.26)_34%,rgba(20,19,16,0.5)_68%,rgba(20,19,16,0.94)_100%)]" />
        <div className="film-grain absolute inset-0" />
      </div>

      {/* 顶栏字标正下方：搜索条（深色 Hero 版） */}
      <div className="relative z-50 flex shrink-0 justify-center px-6 pt-16 sm:pt-[72px]">
        <SearchBox variant="hero" onOpenTitle={onOpenTitle} onOpenPerson={onOpenPerson} />
      </div>

      {/* 巨幅滚动字：字身由影片片段填充。
          上边距随视口高度变化（clamp(0, 11.6vh - 80px, 4rem)），让它在「搜索条」与
          「下方主推」之间保持视觉居中：高屏多让一些、矮屏自动收紧，不会把主推挤出首屏 */}
      <div className="relative mt-[clamp(0px,calc(11.6vh-80px),4rem)] select-none overflow-hidden">
        <div className="flex w-max animate-marquee">
          <div className="flex shrink-0">{halfTrack}</div>
          <div className="flex shrink-0">{halfTrack}</div>
        </div>
      </div>

      {/* 中间：本周热门主推 */}
      <div className="relative flex flex-1 flex-col items-center justify-center px-6 pb-1 pt-1 text-center">
        <p className="text-[10px] uppercase tracking-[0.34em] text-paper/65">
          {t('home.nowTrending')}
        </p>

        {featured ? (
          <>
            {/* 大画幅圆角海报：卡片本身就是一张完整的大海报（无任何黑色衬底 / 外框），画面由回廊
                同一套 WebGL shader 画（FilmGrain / 圆角 / 横向 motion blur + 重影），动效同一套阻尼 */}
            <div
              ref={stageRef}
              role="group"
              aria-roledescription="carousel"
              aria-label={t('home.nowTrending')}
              className="lf-trend-stage relative mt-1 h-[clamp(19rem,55vh,38rem)] w-full cursor-grab touch-pan-y select-none"
            >
              {showcase.map((m, i) => {
                const d = signedOffset(i, center, total)
                const abs = Math.abs(d)
                const isCenter = abs === 0
                const sidePoster = posterFor(m, 'w500')
                // 中心卡优先展示当前海报（主海报 w780 / 轮换的备选海报），切到中心时只改 src、
                // 不卸载重建 <img>：旧图会一直显示到新图解码完成，不会出现空白闪帧
                const cardPoster = isCenter ? (poster || sidePoster) : sidePoster
                return (
                  <button
                    key={m.id}
                    ref={(el) => { cardEls.current[i] = el }}
                    type="button"
                    onClick={() => {
                      if (stageRef.current?.dataset.justDragged) return
                      if (!isCenter) centerOn(i)
                    }}
                    aria-label={m.title}
                    aria-current={isCenter ? 'true' : undefined}
                    tabIndex={isCenter ? -1 : 0}
                    className={`lf-trend-card ${isCenter ? 'cursor-default' : 'cursor-pointer'}`}
                  >
                    {abs <= STACK_IMG_RANGE && cardPoster && (
                      <img
                        src={cardPoster}
                        alt={isCenter ? m.title : ''}
                        aria-hidden={isCenter ? undefined : 'true'}
                        draggable={false}
                        data-lf-poster-source={isCenter ? 'hero' : undefined}
                        className={`${isCenter && !noPosterFade ? 'hero-poster-in' : ''} h-full w-full object-cover`}
                      />
                    )}
                  </button>
                )
              })}
              <canvas ref={glCanvasRef} className="pointer-events-none absolute inset-0 h-full w-full" style={{ zIndex: 250 }} aria-hidden="true" />
            </div>

            {/* 片名固定占两行高度（行高 1.1 → 2.2em）并垂直居中：
                这样长片名换行、短片名单行都不会改变这块区域的高度，
                切换影片时海报堆叠与下方按钮纹丝不动，不会一上一下地跳。
                超过两行的极长片名用 line-clamp-2 截断。 */}
            <div className="mt-1 flex h-[2.2em] items-center justify-center text-[clamp(1.7rem,3vh,2.5rem)] leading-[1.1]">
              <h2 className="line-clamp-2 max-w-[18em] text-balance font-serif font-medium leading-[1.1] tracking-[0.01em]">
                {featured.title}
              </h2>
            </div>
            <p className="mt-1 text-[11px] uppercase tracking-[0.28em] text-paper/60">
              {featured.year || ''}
              {typeof featured.rating === 'number' && featured.rating > 0 ? ` · ★ ${featured.rating.toFixed(1)}` : ''}
            </p>
            <button
              type="button"
              // 把当前显示的海报（可能是轮播到的备用海报）一起带进详情页：
              // 转场时源快照与新页海报是同一张图，同时舞台首屏直接用它，不闪回主海报
              onClick={() => {
                const sourceEl = document.querySelector('img[data-lf-poster-source="hero"]')
                onOpenTitle?.(featured, { posterSrc: poster, sourceEl, origin: 'home' })
              }}
              className="group mt-1 inline-flex items-center gap-2 border-b border-paper/50 pb-1 text-[11px] uppercase tracking-[0.28em] text-paper transition hover:border-paper"
            >
              {t('home.viewFilm')}
              <span className="transition group-hover:translate-x-1">→</span>
            </button>

            {/* 序号：当前是 20 部里的第几部（20 张海报时用细条会太挤，改成简洁计数） */}
            <p className="mt-1 text-[10px] tabular-nums tracking-[0.3em] text-paper/60">
              {String(center + 1).padStart(2, '0')}
              <span className="text-paper/30"> / {String(total).padStart(2, '0')}</span>
            </p>
          </>
        ) : (
          <div className="mt-6 flex flex-col items-center gap-4">
            <div className="aspect-[2/3] h-[clamp(15rem,50vh,34rem)] animate-pulse bg-paper/10" />
            <p className="text-[11px] uppercase tracking-[0.28em] text-paper/50">{lang === 'zh' ? '正在挑选本周热门…' : 'Curating this week…'}</p>
          </div>
        )}
      </div>

      {/* 页脚：收在首屏主视觉最下方（不加分隔线，直接落在影像上） */}
      <footer className="relative z-10 shrink-0 px-6 pb-2 pt-1">
        <p className="text-center text-[10px] uppercase leading-relaxed tracking-[0.22em] text-paper/45">
          {t('footer.copyright')}
        </p>
      </footer>
    </section>
  )
}
