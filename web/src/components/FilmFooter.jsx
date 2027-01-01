import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { posterUrl } from '../api'
import { useI18n } from '../i18n'
import { createRollGL } from '../rollGl'
import { getCorridorGrainUrl } from '../grain'
import { ceremonyEn, categoryEn } from '../awardsEn'

// 影片详情页 · 页脚「艺术长廊」（版式与信息结构对照 siena.film 主页）：
// 藏在详情页舞台背后、贴着视口底部；页内滚动栏到底后继续下滚，整页被向上抬起，
// 这一页从下方露出并整屏吸附展开（机制在 useFootReveal）。
//
// 展开后的画面照参考站主页做成「黑场里的一块圆角画框」：
//   - 每件展品（剧照 / 各版海报）各占一格，整格在视口里上下滑动；
//   - 剧照格：画面由 WebGL 画进画框（rollGl.js）：cover 适配 + 画框内纵向视差 + 桶形畸变
//     + 胶片颗粒；纹理没就绪 / WebGL 不可用时保留普通 <img> 兜底；
//   - 海报格：画框正中放一张独立的 2:3 圆角海报（无边框 / 无衬纸），由 WebGL 画（颗粒一致）；
//   - 文字在画框内分三层做纵深：画面慢（框内反向约 10%）、大标题 / 获奖清单 / 完整短评逐级加快
//     （--o 为这一格相对中心的屏数，CSS 用 --o 乘各自系数，和参考站的 data-parallax 同一套算法）；
//   - 左上：年份 + 轮换资料行 + 环形印章；左侧居中：全英文获奖清单（只在随机的一部分屏出现）；
//     右侧：五星 + TMDB 影评（随机排成「右上角省略」或「右侧居中完整」）；
//     左下：巨型片名 + DIRECTOR / FORMAT / YEAR|CATEGORY 目录；
//     右上角固定返回标签、顶部字标与页码，不再有 EXPLORE。
//   - 入场时轮盘自动快速滑到最下面一张；点返回标签时先快速滚回第一张再收起长廊。
// 全程只直接写 DOM 样式 / WebGL uniform，不触发 React 重渲染。

const pad2 = (n) => String(n).padStart(2, '0')
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const mod = (v, m) => ((v % m) + m) % m

// 画面比例标签：常见比例给「16:9」这类写法，其余保留两位小数
function ratioLabel(w, h) {
  if (!w || !h) return ''
  const r = w / h
  const known = [
    [16 / 9, '16:9'], [4 / 3, '4:3'], [3 / 2, '3:2'], [2 / 3, '2:3'],
    [1, '1:1'], [3 / 4, '3:4'], [1.85, '1.85:1'], [2.39, '2.39:1'], [5 / 4, '5:4'],
  ]
  for (const [v, label] of known) {
    if (Math.abs(r - v) < 0.025) return label
  }
  return `${r.toFixed(2)} : 1`
}

// 把 TMDB 影评整理成干净正文：去标签 / 链接、折行压成空格。不再截断 —— 长廊右侧要完整展示
function cleanReview(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// 按正文长度收字号：短评大字优雅，长评自动缩一档，尽量在右侧画框里整段放下
function quoteSizeFor(text) {
  const len = text.length
  if (len > 2800) return 8.5
  if (len > 2200) return 9
  if (len > 1800) return 9.5
  if (len > 1400) return 10.5
  if (len > 1000) return 11.5
  if (len > 700) return 12.5
  if (len > 420) return 13.5
  if (len > 200) return 14.5
  return 15
}

// 确定性伪随机：同一个影片、同一屏永远得到同一个结果（重渲染 / 翻回来不会变），
// 用来决定哪些屏展示获奖清单、哪些屏的评论放在右上角省略 / 右侧居中完整展示
function hashStr(s) {
  let h = 2166136261 >>> 0
  const str = String(s || '')
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
function mulberry32(a) {
  let t = a >>> 0
  return () => {
    t = (t + 0x6d2b79f5) | 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}
function shuffled(arr, rnd) {
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function Stars({ value }) {
  // TMDB 评分 0-10 → 1-5 星；没有评分时只画暗星
  const filled = value != null ? clamp(Math.round(value / 2), 1, 5) : 0
  return (
    <span className="lf-roll-stars" role="img" aria-label={value != null ? `${value}/10` : undefined}>
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className={i < filled ? 'is-on' : ''} aria-hidden="true">★</span>
      ))}
    </span>
  )
}

// ---------------- 真实奖项桂冠（月桂环 + 颁奖礼英文名 + WINNER / NOMINEE + 年份） ----------------
// 月桂枝几何在模块加载时生成一次：沿一条三次贝塞尔主茎排 8 对内外叶片 + 顶芽，
// 合并成一条 path 的 d（左枝 + scale(-1,1) 镜像出右枝），每屏只有 4 个 SVG 节点，DOM 很轻。
const LAUREL_P0 = [78, 107]
const LAUREL_P1 = [24, 104]
const LAUREL_P2 = [8, 52]
const LAUREL_P3 = [26, 11]
const LAUREL_STEM_D = `M${LAUREL_P0[0]} ${LAUREL_P0[1]}C${LAUREL_P1[0]} ${LAUREL_P1[1]} ${LAUREL_P2[0]} ${LAUREL_P2[1]} ${LAUREL_P3[0]} ${LAUREL_P3[1]}`

const laurelCubic = (t) => {
  const [p0, p1, p2, p3] = [LAUREL_P0, LAUREL_P1, LAUREL_P2, LAUREL_P3]
  const u = 1 - t
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ]
}
const laurelTangent = (t) => {
  const [p0, p1, p2, p3] = [LAUREL_P0, LAUREL_P1, LAUREL_P2, LAUREL_P3]
  const u = 1 - t
  return [
    3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  ]
}
function laurelLeaf(bx, by, deg, len, w) {
  const a = (deg * Math.PI) / 180
  const ux = Math.cos(a), uy = Math.sin(a)
  const nx = -uy, ny = ux
  const f = (n) => n.toFixed(2)
  return `M${f(bx)} ${f(by)}Q${f(bx + ux * len * 0.34 + nx * w)} ${f(by + uy * len * 0.34 + ny * w)} ${f(bx + ux * len)} ${f(by + uy * len)}Q${f(bx + ux * len * 0.36 - nx * w * 0.85)} ${f(by + uy * len * 0.36 - ny * w * 0.85)} ${f(bx)} ${f(by)}Z`
}
const LAUREL_LEAVES_D = (() => {
  let d = ''
  ;[0.11, 0.23, 0.35, 0.47, 0.59, 0.71, 0.82, 0.92].forEach((t, i) => {
    const [bx, by] = laurelCubic(t)
    const [tx, ty] = laurelTangent(t)
    const tanDeg = (Math.atan2(ty, tx) * 180) / Math.PI
    const s = 1 - i * 0.055 // 越往尖端叶片越小，自然收尖
    d += laurelLeaf(bx, by, tanDeg - 66, 22 * s, 4.2 * s)
    d += laurelLeaf(bx, by, tanDeg + 34, 17.5 * s, 3.6 * s)
  })
  const [bx, by] = laurelCubic(0.97)
  const [tx, ty] = laurelTangent(0.97)
  d += laurelLeaf(bx, by, (Math.atan2(ty, tx) * 180) / Math.PI, 13, 2.6)
  return d
})()

// 颁奖礼短名（去掉「72nd 」届数前缀，年份单独一行）按字数折成最多 3 行，返回 { lines, fontSize }
function laurelNameLines(name) {
  const words = String(name || '').replace(/^\d+(?:st|nd|rd|th)\s+/, '').split(/\s+/).filter(Boolean)
  const lines = []
  let cur = ''
  for (const w of words) {
    if (!cur) cur = w
    else if (`${cur} ${w}`.length <= 15) cur += ` ${w}`
    else { lines.push(cur); cur = w }
  }
  if (cur) lines.push(cur)
  const finalLines = lines.length <= 3 ? lines : [...lines.slice(0, 2), lines.slice(2).join(' ')]
  const maxLen = finalLines.length ? Math.max(...finalLines.map((l) => l.length)) : 1
  const fontSize = maxLen > 15 ? 7.2 : maxLen > 12 ? 8.1 : 9
  return { lines: finalLines.length ? finalLines : ['AWARDS'], fontSize }
}

function Laurel({ name, status, year }) {
  const { lines, fontSize } = laurelNameLines(name)
  const lh = fontSize * 1.22
  const firstBase = 63 - ((lines.length - 1) * lh) / 2 + fontSize * 0.34
  return (
    <svg className="lf-roll-laurel-svg" viewBox="0 0 160 118" aria-hidden="true">
      <path d={LAUREL_STEM_D} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" transform="translate(156,0) scale(-1,1)" />
      <path d={LAUREL_STEM_D} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d={LAUREL_LEAVES_D} fill="currentColor" transform="translate(156,0) scale(-1,1)" />
      <path d={LAUREL_LEAVES_D} fill="currentColor" />
      <text x="80" y="36" textAnchor="middle" fill="currentColor" fontSize="7.4" fontWeight="600" letterSpacing="1.5">{status}</text>
      <text x="80" textAnchor="middle" fill="currentColor" fontSize={fontSize} fontWeight="500">
        {lines.map((l, i) => <tspan key={i} x="80" y={(firstBase + i * lh).toFixed(2)}>{l}</tspan>)}
      </text>
      <text x="80" y="94" textAnchor="middle" fill="currentColor" fontSize="8" letterSpacing="1.8">{year}</text>
    </svg>
  )
}

export default function FilmFooter({
  movie,
  ratings,
  detailsPoster,
  backdrops = [],
  posters = [],
  reviews = [],
  awards = [],
  onClose,
  rollbackRef,
}) {
  const { t } = useI18n()
  // open 直接跟随 <html> 的 lf-foot-open 类（由 useFootReveal 在抬升到位时写入），
  // 避免 App 因 open 布尔值变化重渲染整棵 DetailStage 子树（消掉展开收尾时的长任务卡顿）
  const [open, setOpen] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('lf-foot-open'))
  useEffect(() => {
    const html = document.documentElement
    const sync = () => {
      const v = html.classList.contains('lf-foot-open')
      setOpen((prev) => (prev === v ? prev : v))
    }
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(html, { attributes: true, attributeFilter: ['class'] })
    return () => mo.disconnect()
  }, [])
  const rootRef = useRef(null)
  const rollRef = useRef(null)
  const canvasRef = useRef(null)
  const itemEls = useRef([])
  const uiEls = useRef([])
  const counterRef = useRef(null)
  const countRef = useRef(0)
  const itemsRef = useRef([])
  // 当前已给 DOM 兜底 <img> 设过 src 的展品下标：远处及时清掉，避免上百张原图同时排队下载
  const domKeepRef = useRef(new Set())
  const glRef = useRef(null)
  const geomRef = useRef(null)
  const openRef = useRef(false)
  openRef.current = open
  // 艺术回廊已抬起（lf-foot-engaged）：只有此时才开始拉取当前屏附近的高清原图，
  // 详情页正常浏览时不预下载几 MB 一张的原始剧照
  const engagedRef = useRef(false)

  // 轮盘状态全部放在 ref：pos 是连续位置（可为任意实数，靠 mod 首尾相接），
  // target 是目标位置（滚轮累加 / 拖拽跟随 / 松手吸附到整数），cur 用指数趋近 target。
  const stateRef = useRef({
    pos: 0,
    target: 0,
    raf: 0,
    last: 0,
    tau: 110,
    snapTimer: null,
    drag: null,
    active: -1,
    speed: 0,
    domPos: NaN,
    domSpeed: NaN,
    // 视差增益：平时 1（背景与文字的内层视差按正常幅度），手指/鼠标拖动时升到 ~1.25，
    // 让拖动过程中的「字与画面错开一点」手感更明显，松手后平滑收回
    parGain: 1,
    domGain: NaN,
    // 指针相对屏幕中心的归一化偏移（-1..1）与平滑后的值：驱动海报流光与部分海报的整体倾斜
    lookX: 0,
    lookY: 0,
    tLookX: 0,
    tLookY: 0,
    glLast: 0,
    warmLast: 0,
    // 程序化滚动动画：入场快速滑到最后一张 / 点返回时快速滚回第一张
    anim: null,
    closing: false,
  })

  // 挂载时生成一次随机种子，保持浏览期间的混排顺序和倾斜分配稳定。
  const [gallerySeed] = useState(() => Math.random())
  const items = useMemo(() => {
    // 尺寸信息挂在展品上：每屏的左下角标版会显示这张图自己的画幅与像素
    const stillMeta = new Map()
    for (const b of backdrops || []) if (b?.file_path) stillMeta.set(b.file_path, b)
    const sheetMeta = new Map()
    for (const q of posters || []) if (q?.file_path) sheetMeta.set(q.file_path, q)

    const stillKeys = []
    const seenStill = new Set()
    const pushStill = (p) => {
      if (!p || seenStill.has(p)) return
      seenStill.add(p)
      stillKeys.push(p)
    }
    pushStill(movie?.backdrop_path)
    for (const b of backdrops || []) pushStill(b?.file_path)

    const sheetKeys = []
    const seenSheet = new Set()
    const pushSheet = (p) => {
      if (!p || seenSheet.has(p)) return
      seenSheet.add(p)
      sheetKeys.push(p)
    }
    pushSheet(movie?.poster_path)
    for (const q of posters || []) pushSheet(q?.file_path)
    if (sheetKeys.length === 0 && detailsPoster) sheetKeys.push('__detail_poster__')
    const seed = hashStr(gallerySeed + ':' + movie?.id)
    const tiltCount = Math.round(sheetKeys.length / 4)
    const tilted = new Set(shuffled(sheetKeys, mulberry32(seed)).slice(0, tiltCount))
    const list = []
    stillKeys.forEach((p) => {
      const meta = stillMeta.get(p)
      list.push({
        kind: 'still',
        key: `s:${p}`,
        // 原图用于落定后的高清展示；w1280 预览图用于快速滚动动效途中，
        // 这样几十上百张原图的画廊也能完整滚回第一张而不黑闪
        src: posterUrl(p, 'original'),
        previewSrc: posterUrl(p, 'w1280'),
        w: meta?.width || 0,
        h: meta?.height || 0,
      })
    })
    sheetKeys.forEach((p) => {
      const meta = sheetMeta.get(p)
      const sheetSrc = p === '__detail_poster__' ? detailsPoster : posterUrl(p, 'w780')
      list.push({
        kind: 'sheet',
        tilt: tilted.has(p),
        key: `p:${p}`,
        src: sheetSrc,
        previewSrc: sheetSrc,
        w: meta?.width || 0,
        h: meta?.height || 0,
      })
    })
    return shuffled(list, mulberry32(seed ^ 0x59af421d))
  }, [movie, backdrops, posters, detailsPoster, gallerySeed])
  itemsRef.current = items
  countRef.current = items.length

  const movieId = movie?.id ?? ''

  // 获奖清单：全部转成英文（颁奖礼 + 类别），映射不到的颁奖礼 / 类别直接丢弃，画面不出现中文
  const awardGroups = useMemo(() => {
    const out = []
    for (const g of awards || []) {
      if (!g) continue
      const title = ceremonyEn(g)
      if (!title) continue
      const won = (g.won || []).map(categoryEn).filter(Boolean)
      const nominated = (g.nominated || []).map(categoryEn).filter(Boolean)
      if (!won.length && !nominated.length) continue
      // wonAny 记原始获奖标记（即使部分获奖类别没翻成英文被过滤，桂冠仍写 WINNER，不误标）
      out.push({ ...g, title, won, nominated, wonAny: (g.won || []).length > 0 })
    }
    return out
  }, [awards])

  // 每屏的获奖清单是随机的：部分屏展示、部分屏不展示，但翻完一圈能看完整部片的所有奖项；
  // 同一部片 / 同一屏的分配固定（伪随机种子 = 影片 id），重渲染不会变
  const awardPlan = useMemo(() => {
    const count = items.length
    const plan = new Array(count).fill(null)
    if (!count) return plan
    const rnd = mulberry32(hashStr(`${movieId}:award-slides`))
    const n = awardGroups.length
    const order = shuffled(Array.from({ length: count }, (_, i) => i), rnd)
    if (n) {
      const size = Math.min(2, n)
      const need = Math.ceil(n / size)
      // 约四到五成的屏展示获奖清单（至少够铺完所有颁奖礼）
      const shownN = Math.min(count, Math.max(need, Math.round(count * (0.38 + rnd() * 0.14))))
      const shown = order.slice(0, shownN)
      let cursor = 0
      for (const idx of shown) {
        const slice = []
        for (let k = 0; k < size; k++) {
          const g = awardGroups[cursor % n]
          cursor++
          if (g && !slice.includes(g)) slice.push(g)
        }
        plan[idx] = slice
      }
    } else {
      // 没有明细、只有 OMDb 概述：也只随机落在部分屏
      const shownN = Math.max(1, Math.round(count * 0.42))
      for (const idx of order.slice(0, shownN)) plan[idx] = []
    }
    return plan
  }, [items.length, awardGroups, movieId])

  // 桂冠用的候选池：只要「颁奖礼英文名 + 年份 + 有获奖/提名」够格即可（桂冠上只写颁奖礼名、WINNER/NOMINEE 与年份，
  // 不印类别名，所以比左侧清单多覆盖一些如 Golden Globes / TIFF 这类细分类没翻全的颁奖礼）
  const laurelPool = useMemo(() => {
    const out = []
    for (const g of awards || []) {
      if (!g) continue
      const title = ceremonyEn(g)
      if (!title) continue
      const wonAny = (g.won || []).length > 0
      if (!wonAny && !(g.nominated || []).length) continue
      if (out.some((x) => x.title === title)) continue
      out.push({ title, year: g.year || '', wonAny })
    }
    return out
  }, [awards])

  // 左上真实奖项桂冠：每一屏都挂本片真实奖项（颁奖礼英文名 + WINNER / NOMINEE + 颁奖年份）。
  // 优先挂当屏左侧获奖清单里出现的颁奖礼（优先有获奖的那组），其余屏按伪随机种子轮换着挂；
  // 全片没有可映射的英文奖项时一律不渲染（只留年份与资料行），绝不画假桂冠。
  const laurelPlan = useMemo(() => {
    const count = items.length
    const plan = new Array(count).fill(null)
    if (!count || !laurelPool.length) return plan
    const rnd = mulberry32(hashStr(`${movieId}:laurels`))
    const pool = []
    while (pool.length < count) {
      for (const g of shuffled(laurelPool, rnd)) pool.push(g)
    }
    for (let i = 0; i < count; i++) {
      const slice = awardPlan[i]
      if (slice && slice.length) {
        const pick = slice.find((g) => g.wonAny) || slice[0]
        plan[i] = laurelPool.find((g) => g.title === pick.title) || pick
      } else {
        plan[i] = pool[i]
      }
    }
    return plan
  }, [items.length, laurelPool, awardPlan, movieId])

  // 右侧评论的两种随机排法：top = 右上角省略展示；mid = 右侧居中完整展示
  const reviewVariantPlan = useMemo(() => {
    const count = items.length
    const rnd = mulberry32(hashStr(`${movieId}:review-variants`))
    const arr = Array.from({ length: count }, () => (rnd() < 0.5 ? 'top' : 'mid'))
    if (count >= 2 && arr.every((v) => v === arr[0])) arr[count - 1] = arr[0] === 'top' ? 'mid' : 'top'
    return arr
  }, [items.length, movieId])

  // 全屏颗粒贴图：与首页共用同一生成器（160×160 单色随机噪点），不用 feTurbulence 避免细线 / 摩尔纹
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const u = getCorridorGrainUrl()
    if (u) el.style.setProperty('--lf-grain', u)
  }, [])

  // 收起时对键盘/读屏完全不可达；展开后才恢复可交互
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    if (open) el.removeAttribute('inert')
    else el.setAttribute('inert', '')
  }, [open])

  // 按当前位置加载素材：落定时只预热 ±2 屏高清原图；快速滚动动画中改拉 w1280 预览图并放大窗口
  // （±8 屏），让上百张原图的大画廊也能完整滚回第一张、且沿途不出现黑帧。
  // 小画廊（<=12 张）干脆全量预热；远处及时清掉纹理与 DOM src。
  const warmAround = useCallback((active, preview = false) => {
    const list = itemsRef.current
    const count = list.length
    if (!count) return
    const glw = glRef.current
    const keep = new Set()
    const nextDom = new Set()
    const all = count <= 12
    const span = preview ? 8 : 2
    const indexes = all
      ? Array.from({ length: count }, (_, i) => i)
      : Array.from({ length: span * 2 + 1 }, (_, k) => mod(active + k - span, count))
    for (const idx of indexes) {
      const it = list[idx]
      if (!it?.src) continue
      const url = preview ? (it.previewSrc || it.src) : it.src
      keep.add(url)
      nextDom.add(idx)
      if (glw) glw.tex(url)
      if (!preview && it.previewSrc && it.previewSrc !== url) keep.add(it.previewSrc)
      const img = itemEls.current[idx]?.querySelector('img')
      if (img && img.getAttribute('src') !== url) {
        img.decoding = 'async'
        img.src = url
      }
    }
    // 清掉滑出窗口的 DOM 兜底图，释放内存并中止无谓的排队下载
    for (const idx of domKeepRef.current) {
      if (nextDom.has(idx)) continue
      const img = itemEls.current[idx]?.querySelector('img')
      if (img) img.removeAttribute('src')
    }
    domKeepRef.current = nextDom
    if (glw) glw.prune(keep)
  }, [])

  // 回廊一抬起（lf-foot-engaged）立刻预热入场第一屏；收起后重置，下次展开重新按需加载
  useEffect(() => {
    const html = document.documentElement
    const sync = () => {
      const engaged = html.classList.contains('lf-foot-engaged')
      if (engaged === engagedRef.current) return
      engagedRef.current = engaged
      if (!engaged) return
      const count = countRef.current
      if (!count) return
      // 入场动画从第一张开始滑向末张；先预热起点附近
      warmAround(0)
    }
    sync()
    const mo = new MutationObserver(sync)
    mo.observe(html, { attributes: true, attributeFilter: ['class'] })
    return () => mo.disconnect()
  }, [warmAround])

  // 每件展品写 --o（相对中心的屏数，首尾相接）与滑动时的速度模糊；
  // 画框、文字层的位移全由 CSS 读 --o 完成（框内各层系数不同 = 纵深）。
  const paint = useCallback(() => {
    const s = stateRef.current
    const els = itemEls.current
    const uis = uiEls.current
    const count = countRef.current
    if (!count) return
    const half = count / 2
    // 缓慢滚动下峰值速度降低，模糊阈值同步放软：柔化更细腻，不至于出现生硬的糊片
    const blurPx = s.speed > 0.03 ? Math.min(3.6, s.speed * 4.2) : 0
    const blurStr = blurPx ? `blur(${blurPx.toFixed(1)}px)` : ''

    for (let i = 0; i < count; i++) {
      const el = els[i]
      if (!el) continue
      // 只有一件展品时不存在首尾相接，固定居中
      const rel = count === 1 ? 0 : mod(i - s.pos + half, count) - half
      if (Math.abs(rel) > 1.6) {
        if (el.dataset.vis !== '0') {
          el.style.visibility = 'hidden'
          el.dataset.vis = '0'
        }
        continue
      }
      if (el.dataset.vis !== '1') {
        el.style.visibility = 'visible'
        el.dataset.vis = '1'
      }
      el.style.setProperty('--o', clamp(rel, -1.6, 1.6).toFixed(4))
      // 内层视差专用位移：与 --o 同号、但乘以视差增益（拖动时字与背景相对错开幅度更大）
      el.style.setProperty('--o-p', (clamp(rel, -1.6, 1.6) * (s.parGain || 1)).toFixed(4))
      const ui = uis[i]
      if (ui && (ui.dataset.blur || '') !== blurStr) {
        ui.style.filter = blurStr
        ui.dataset.blur = blurStr
      }
    }

    const active = mod(Math.round(s.pos), count)
    if (active !== s.active) {
      s.active = active
      // 回廊尚未抬起 / 正在收起时不拉图；动画中按预览图窗口预热，落定后再换高清原图
      if (engagedRef.current && !s.closing) warmAround(active, !!s.anim)
    }
    if (counterRef.current) {
      counterRef.current.textContent = `${pad2(active + 1)} / ${pad2(count)}`
    }
  }, [warmAround])

  // WebGL 合成：把当前可见的几格画面画进圆角画框（dy 跟随 --o 同样的位移）
  const drawGL = useCallback((ts) => {
    const glw = glRef.current
    const geom = geomRef.current
    const canvas = canvasRef.current
    const s = stateRef.current
    const list = itemsRef.current
    const count = list.length
    if (!glw || !geom || !canvas || !count) return

    const half = count / 2
    const H = geom.H
    const f = geom.frame
    // 海报格：海报在自己的居中衬纸画框里，矩形由 measure() 从 DOM 量出（与兜底 <img> 对齐）
    const sheetRect = geom.sheetRect
    const quads = []

    for (let i = 0; i < count; i++) {
      const it = list[i]
      const el = itemEls.current[i]
      const rel = count === 1 ? 0 : mod(i - s.pos + half, count) - half
      if (Math.abs(rel) > 1.25) {
        if (el && el.dataset.gl) el.dataset.gl = ''
        continue
      }
      const dy = rel * H
      let gpu = false
      // 滚动动效途中优先用已预热的预览纹理，落定后切回高清原图
      const texUrl = s.anim ? (it.previewSrc || it.src) : it.src
      if (it.kind === 'still') {
        const tx = glw.tex(texUrl)
        if (tx && tx.ready) {
          // pan 取负：框在往下走时，画面在框里反而往上慢移（视差）
          // 框内视差与 DOM 兜底（-14% 位移 + 1.34 缩放）对齐：u_pan 乘缩放系数后等于 CSS 位移
          quads.push({ tex: tx, rect: f, dy, mode: 0, pan: -rel * 0.14 * (s.parGain || 1), zoom: 1.34 })
          gpu = true
        }
      } else if (sheetRect) {
        // 海报格只有正中那张海报一个 quad，背景是 DOM 里的衬纸画框（不再铺满幅模糊底图）
        const tx = glw.tex(texUrl)
        if (tx && tx.ready) {
          quads.push({
            tex: tx,
            rect: sheetRect,
            dy,
            mode: 1,
            pan: 0,
            zoom: 1,
            tilt: it.tilt,
            look: [s.lookX, s.lookY],
          })
          gpu = true
        }
      }
      if (el) {
        const v = gpu ? '1' : ''
        if ((el.dataset.gl || '') !== v) el.dataset.gl = v
      }
    }
    glw.draw(quads, { time: ts / 1000, speed: s.speed, dpr: geom.dpr })
  }, [])

  // 主循环：展开期间一直跑（位置静止时降频到 ~30fps，仅维持颗粒抖动与呼吸）
  const kick = useCallback(() => {
    const s = stateRef.current
    if (s.raf) return
    s.last = 0
    const step = (ts) => {
      s.raf = 0
      if (!openRef.current) {
        s.last = 0
        return
      }
      const dt = s.last ? Math.min(ts - s.last, 48) : 16.7
      s.last = ts
      const prev = s.pos
      if (s.anim) {
        // 程序化滚动：入场缓缓滑到最后一张 / 返回时缓缓滚回第一张。
        // 'smoother' 为五次平滑曲线（smootherstep），首尾的加减速更长更柔，整体缓慢优雅
        const a = s.anim
        if (!a.t0) a.t0 = ts
        const t = clamp((ts - a.t0) / a.dur, 0, 1)
        const e = a.ease === 'smoother'
          ? t * t * t * (t * (t * 6 - 15) + 10)
          : a.ease === 'inout'
            ? (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
            : 1 - Math.pow(1 - t, 3)
        s.pos = a.from + (a.to - a.from) * e
        s.target = s.pos
        if (t >= 1) {
          s.anim = null
          s.closing = false
          s.warmLast = 0
          // 动画期间拉的是预览图：结束后强制下一帧 paint 触发一次高清原图加载
          s.active = -1
          s.domPos = NaN
          const done = a.onDone
          if (done) done()
        } else if (engagedRef.current && !s.closing && ts - s.warmLast >= 90) {
          // 动画跨过多屏时按当前位置持续滚动预热预览图，避免沿途黑帧
          s.warmLast = ts
          const count = countRef.current
          if (count) warmAround(mod(Math.round(s.pos), count), true)
        }
      } else {
        const alpha = 1 - Math.exp(-dt / s.tau)
        let pos = s.pos + (s.target - s.pos) * alpha
        if (Math.abs(s.target - pos) < 0.0008) pos = s.target
        s.pos = pos
      }
      const pos = s.pos

      // 平滑速度（屏 / 秒 → 0..1）：画面柔化与文字模糊都跟着它
      const inst = ((pos - prev) / dt) * 1000
      const want = Math.min(1, Math.abs(inst) / 3.2)
      s.speed += (want - s.speed) * (1 - Math.exp(-dt / 70))
      if (s.speed < 0.004 && !s.anim && Math.abs(s.target - pos) < 0.0008) s.speed = 0

      // 视差增益：拖动时略微放大内层视差（字与背景相对错开更明显），松手后柔和回到 1
      const wantGain = s.drag ? 1.25 : 1
      s.parGain += (wantGain - s.parGain) * (1 - Math.exp(-dt / 110))
      if (Math.abs(wantGain - s.parGain) < 0.002) s.parGain = wantGain

      // 视角平滑跟随指针，回到中心时恢复原图。
      const lookAlpha = 1 - Math.exp(-dt / 180)
      s.lookX += ((s.tLookX || 0) - s.lookX) * lookAlpha
      s.lookY += ((s.tLookY || 0) - s.lookY) * lookAlpha

      const moving = pos !== s.domPos || s.speed !== s.domSpeed || s.parGain !== s.domGain
      if (moving) {
        s.domPos = pos
        s.domSpeed = s.speed
        s.domGain = s.parGain
        paint()
      }
      if (ts - s.glLast >= (moving ? 0 : 30)) {
        s.glLast = ts
        drawGL(ts)
      }
      s.raf = requestAnimationFrame(step)
    }
    s.raf = requestAnimationFrame(step)
  }, [paint, drawGL, warmAround])

  // WebGL 预热与几何测量：详情页挂载后的空闲期就建好上下文、编译 shader 并量好画框，
  // 再分批把前 10 张纹理抓取解码上传到 GPU（错峰小批量，不跟详情页首屏抢带宽）。
  // 这样点底部箭头进入回廊时不再有「建上下文 + 编译 + 首张贴图上传」的集中卡顿。
  // （父层只是 visibility:hidden 不是 display:none，offsetWidth/offsetLeft 在隐藏期也能量到真实值。）
  useEffect(() => {
    const canvas = canvasRef.current
    const roll = rollRef.current
    if (!canvas || !roll) return undefined
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    const measure = () => {
      const frameEl = roll.querySelector('.lf-roll-frame')
      if (!frameEl) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const W = roll.clientWidth || window.innerWidth || 1
      const H = roll.clientHeight || window.innerHeight || 1
      // 海报格：居中衬纸画框里的海报矩形（相对 roll），WebGL 的 quad 与 DOM 兜底完全对齐
      let sheetRect = null
      const sheetImg = roll.querySelector('.lf-roll-item--sheet .lf-roll-poster')
      if (sheetImg && sheetImg.offsetWidth > 0) {
        let x = 0
        let y = 0
        let node = sheetImg
        while (node && node !== roll) {
          x += node.offsetLeft
          y += node.offsetTop
          node = node.offsetParent
        }
        sheetRect = {
          x,
          y,
          w: sheetImg.offsetWidth,
          h: sheetImg.offsetHeight,
          r: parseFloat(getComputedStyle(sheetImg).borderTopLeftRadius) || 10,
        }
      }
      geomRef.current = {
        dpr,
        W,
        H,
        frame: {
          x: frameEl.offsetLeft,
          y: frameEl.offsetTop,
          w: frameEl.offsetWidth,
          h: frameEl.offsetHeight,
          r: parseFloat(getComputedStyle(frameEl).borderTopLeftRadius) || 10,
        },
        sheetRect,
      }
      if (glRef.current) glRef.current.resize(W * dpr, H * dpr)
    }

    // 在长廊露出前先摆好每格位置并画出首帧 WebGL：避免抬起过程中 20 格叠在同一屏、
    // 或等 open=true（抬升结束）才第一次 paint/drawGL 导致尾帧突然一跳
    measure()
    stateRef.current.pos = 0
    stateRef.current.target = 0
    stateRef.current.active = -1
    paint()
    let rafPre = requestAnimationFrame((ts) => { measure(); paint(); drawGL(ts) })

    let cancelled = false
    const timers = []
    const schedule = (fn, ms) => {
      const id = setTimeout(() => { if (!cancelled) fn() }, ms)
      timers.push(id)
    }
    // 延到详情页首屏稳定后再做 GL 初始化；高清原图不在这里预下载（只在回廊抬起后按需加载），
    // 若用户在这 450ms 内已经点开回廊，GL 刚建好就补一次当前屏附近预热
    schedule(() => {
      if (!reduced && !glRef.current) glRef.current = createRollGL(canvas)
      measure()
      drawGL(performance.now())
      if (engagedRef.current && countRef.current) warmAround(0, !!stateRef.current.anim)
    }, 450)

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      measure()
      if (!openRef.current) drawGL(performance.now())
    }) : null
    if (ro) ro.observe(roll)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(rafPre)
      cancelled = true
      timers.forEach(clearTimeout)
      if (ro) ro.disconnect()
      window.removeEventListener('resize', measure)
    }
    // 换片或海报格数量变化时重新量画框并补预热
  }, [movie?.id, items.length, paint, drawGL, warmAround])

  // 未展开时素材异步更新也同步一次 DOM 兜底位置，保证 .lf-artfoot 一露出就是干净的第一屏
  useEffect(() => {
    if (open) return
    stateRef.current.pos = 0
    stateRef.current.target = 0
    paint()
  }, [open, items.length, paint])

  // 展开 / 换片：回到第一屏并启动循环；收起时停循环
  useEffect(() => {
    const s = stateRef.current
    if (!open) {
      if (s.raf) {
        cancelAnimationFrame(s.raf)
        s.raf = 0
      }
      s.last = 0
      s.drag = null
      s.speed = 0
      s.parGain = 1
      s.anim = null
      s.closing = false
      return undefined
    }
    clearTimeout(s.snapTimer)
    s.drag = null
    s.pos = 0
    s.target = 0
    s.tau = 110
    s.active = -1
    s.speed = 0
    s.domPos = NaN
    s.domSpeed = NaN
    s.parGain = 1
    s.domGain = NaN
    s.glLast = 0
    s.warmLast = 0
    s.closing = false
    s.anim = null
    // 入场动画：展开后先快速滑到最下面一张，再交给用户自由浏览（减弱动效时直接停在第一屏）
    // 大画廊沿途用 w1280 预览纹理滚动、落定后再换高清原图，因此和画廊一样保留完整滚动动效
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    const count = itemsRef.current.length
    if (count > 1 && !reduced) {
      // 每张约 75ms，上限 4.2s，五次平滑缓动
      const dur = clamp(1000 + (count - 1) * 75, 1000, 4200)
      s.anim = { from: 0, to: count - 1, t0: 0, dur, ease: 'smoother' }
      s.target = count - 1
    }
    paint()
    kick()
    return () => {
      if (s.raf) {
        cancelAnimationFrame(s.raf)
        s.raf = 0
      }
      s.last = 0
    }
  }, [open, movie?.id, paint, kick])

  // 换片：丢掉旧片纹理与 data-gl 标记，按需重新载入
  useEffect(() => {
    const glw = glRef.current
    if (glw) glw.prune(new Set())
    for (const el of itemEls.current) {
      if (el) el.dataset.gl = ''
    }
  }, [movie?.id])

  // 组件卸载时释放 WebGL
  useEffect(() => () => {
    if (glRef.current) {
      glRef.current.dispose()
      glRef.current = null
    }
  }, [])

  // 素材数量变化（图片/短评异步到达）：把 pos/target 一起平移整数圈，相对位置保持不变
  useEffect(() => {
    const s = stateRef.current
    const count = items.length
    if (!count) return
    // 入场 / 返回的快速滚动动画进行中：不要平移动画目标
    if (s.anim) return
    const shift = Math.round(s.target / count) * count
    s.pos -= shift
    s.target -= shift
    paint()
  }, [items.length, paint])

  // 展开状态下的交互：滚轮翻页、拖拽跟随 + 惯性吸附、方向键 / 空格、监听统一挂 window
  useEffect(() => {
    if (!open) return undefined
    const root = rollRef.current
    if (!root) return undefined
    const s = stateRef.current
    const H = () => window.innerHeight || 1

    const onWheel = (e) => {
      if (e.ctrlKey) return
      e.preventDefault()
      e.stopPropagation()
      // 收起动画进行中：吃掉滚轮事件，避免动画期间底下的详情页被滚动
      if (s.closing) return
      // 用户主动滚动：打断入场动画，从当前位置接着翻
      if (s.anim) { s.anim = null; s.target = s.pos }
      const raw = e.deltaMode === 1 ? e.deltaY * 16
        : e.deltaMode === 2 ? e.deltaY * H()
          : e.deltaY
      const dy = clamp(raw, -220, 220)
      if (!dy) return
      s.target += (dy / H()) * 2.2
      s.tau = 70
      kick()
      clearTimeout(s.snapTimer)
      s.snapTimer = setTimeout(() => {
        s.target = Math.round(s.target)
        s.tau = 150
        kick()
      }, 140)
    }

    const onDown = (e) => {
      if (s.closing) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const tgt = e.target
      if (tgt && tgt.closest && tgt.closest('button, a, input, textarea')) return
      if (s.anim) { s.anim = null; s.target = s.pos }
      if (e.cancelable) e.preventDefault()
      clearTimeout(s.snapTimer)
      s.drag = {
        id: e.pointerId,
        y: e.clientY,
        startTarget: s.target,
        moved: false,
        samples: [{ t: performance.now(), y: e.clientY }],
      }
    }

    const onMove = (e) => {
      const d = s.drag
      if (!d || d.id !== e.pointerId) return
      const dy = e.clientY - d.y
      if (!d.moved) {
        if (Math.abs(dy) < 5) return
        d.moved = true
        root.classList.add('is-dragging')
        try { root.setPointerCapture(e.pointerId) } catch { /* 忽略 */ }
      }
      s.target = d.startTarget - dy / H()
      s.tau = 38
      kick()
      d.samples.push({ t: performance.now(), y: e.clientY })
      if (d.samples.length > 8) d.samples.shift()
    }

    // 指针视角：记录相对视口中心的归一化位置（触屏横向拖动也可改变视角）
    const onLook = (e) => {
      if (e.pointerType === 'touch' && !s.drag) return
      const w = window.innerWidth || 1
      const h = window.innerHeight || 1
      s.tLookX = clamp((e.clientX / w) * 2 - 1, -1, 1)
      s.tLookY = clamp((e.clientY / h) * 2 - 1, -1, 1)
    }

    const resetLook = () => {
      s.tLookX = 0
      s.tLookY = 0
    }
    const onUp = (e) => {
      if (e.pointerType === 'touch') resetLook()
      const d = s.drag
      if (!d || d.id !== e.pointerId) return
      s.drag = null
      root.classList.remove('is-dragging')
      if (!d.moved) return
      try { root.releasePointerCapture(e.pointerId) } catch { /* 忽略 */ }
      // 惯性：取最近 120ms 的手速，换算成屏数，再吸附到最近整屏
      const now = performance.now()
      const recent = d.samples.filter((p) => now - p.t < 120)
      let fling = 0
      if (recent.length >= 2) {
        const a = recent[0]
        const b = recent[recent.length - 1]
        const dt = Math.max(1, b.t - a.t)
        const v = -(b.y - a.y) / dt / H() // 屏 / ms
        fling = clamp(v * 200, -2.4, 2.4)
      }
      s.target = Math.round(s.target + fling)
      s.tau = 150
      kick()
    }

    const onKey = (e) => {
      if (s.closing) return
      const tag = e.target && e.target.tagName
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA') return
      if (s.drag || s.closing) return
      const down = e.key === 'ArrowDown' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)
      const up = e.key === 'ArrowUp' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)
      if (!down && !up) return
      e.preventDefault()
      if (s.anim) { s.anim = null; s.target = s.pos }
      s.target = Math.round(s.target) + (down ? 1 : -1)
      s.tau = 150
      kick()
    }

    root.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointermove', onLook)
    document.documentElement.addEventListener('pointerleave', resetLook)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(s.snapTimer)
      s.drag = null
      root.classList.remove('is-dragging')
      root.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointermove', onLook)
      document.documentElement.removeEventListener('pointerleave', resetLook)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, kick])

  // 返回详情页：先快速把轮盘从当前位置滚回第一张，动画结束再交给 useFootReveal 收起长廊
  const requestClose = useCallback(() => {
    const s = stateRef.current
    if (s.closing) return
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    if (reduced || !openRef.current || s.pos <= 0.001) {
      onClose?.()
      return
    }
    clearTimeout(s.snapTimer)
    s.drag = null
    s.closing = true
    s.warmLast = 0
    // 返回：按当前屏距缓慢滚回第一张（每张约 72ms，上限 3.4s），沿途用预览纹理，滚完再收起长廊
    const dur = clamp(700 + Math.abs(s.pos) * 72, 700, 3400)
    s.anim = { from: s.pos, to: 0, t0: 0, dur, ease: 'smoother', onDone: () => onClose?.() }
    s.target = 0
    kick()
    return true
  }, [kick, onClose])

  // 让 Esc 也能触发「滚回第一张」再收起，而不是直接收起
  useEffect(() => {
    if (!rollbackRef) return undefined
    rollbackRef.current = requestClose
    return () => { rollbackRef.current = null }
  }, [rollbackRef, requestClose])

  if (!movie) return null

  const title = movie.title || movie.name || ''
  const year = movie.year || ''
  const runtime = movie.runtime > 0 ? `${movie.runtime} ${t('artfoot.min')}` : ''
  const genres = movie.genres || []
  const director = movie.credits?.director || ''
  const genreLabel = genres.slice(0, 2).join(' / ')
  const chipPoster = movie.poster_path ? posterUrl(movie.poster_path, 'w185') : detailsPoster || null

  // 获奖概述（OMDb 原句，如 "Won 3 Oscars. 12 wins & 15 nominations total"）：放在获奖清单顶部当引言
  const awardsText = String(ratings?.awards || '').trim()

  // 左上角碑文的「资料行」：每屏轮换一条真实资料（片长 / 评分 / 类型）。
  // 导演固定在左下目录里、奖项单独占左侧居中的获奖清单，这里都不再重复；没有的字段自动跳过
  const facts = []
  if (runtime) facts.push(runtime)
  const scoreBits = []
  if (ratings?.imdb != null) scoreBits.push(`IMDb ${Number(ratings.imdb).toFixed(1)}`)
  if (ratings?.rotten_tomatoes != null) scoreBits.push(`TOMATOMETER ${ratings.rotten_tomatoes}%`)
  if (ratings?.metacritic != null) scoreBits.push(`METASCORE ${ratings.metacritic}`)
  if (scoreBits.length) facts.push(scoreBits.join(' · '))
  if (genreLabel) facts.push(genreLabel)
  if (!facts.length) facts.push(t('artfoot.acclaim'))

  // 长片名降一档字号（Jost 比 Anton 宽，档位收得更紧一些）
  const titleLen = title.length
  const titleScale = titleLen > 34 ? 0.5 : titleLen > 26 ? 0.62 : titleLen > 18 ? 0.74 : titleLen > 12 ? 0.86 : 1

  // 右侧的影评：TMDB 真实影评，每屏一条、翻页循环；
  // 排法按屏随机（reviewVariantPlan）：top = 右上角省略展示，mid = 右侧居中完整展示
  // 整部片没有评论时整列隐藏
  const liveReviews = (reviews || [])
    .map((r) => (r && r.content ? { ...r, text: cleanReview(r.content) } : null))
    .filter((r) => r && r.text)
  const reviewFor = (idx) => (liveReviews.length ? liveReviews[idx % liveReviews.length] : null)

  // 左下角标版：每屏用自己的素材信息（画幅 + 像素）+ 影片主创，不再带序号
  const rowsFor = (it) => {
    const list = []
    if (director) list.push({ label: t('artfoot.director'), value: director })
    const ratio = ratioLabel(it.w, it.h)
    const format = [ratio, it.w && it.h ? `${it.w} × ${it.h}` : ''].filter(Boolean).join(' · ')
    if (format) list.push({ label: t('artfoot.format'), value: format })
    if (it.kind === 'sheet') {
      if (year) list.push({ label: t('artfoot.year'), value: year })
    } else if (genreLabel) {
      list.push({ label: t('artfoot.category'), value: genreLabel })
    }
    return list
  }

  return (
    <footer
      ref={rootRef}
      data-lf-artfoot="1"
      aria-hidden={!open}
      className="lf-artfoot"
      aria-label={title ? `${title} — ${t('artfoot.corridor')}` : undefined}
    >
      <div
        ref={rollRef}
        className="lf-artfoot-roll"
        role="region"
        aria-roledescription="carousel"
        aria-label={t('artfoot.corridor')}
      >
        {/* WebGL 放映层：画框里的画面（圆角 / 畸变 / 拖影 / 颗粒）全由它输出，
            位于每格 DOM 之上、文字层之下；纹理没就绪时该格保留自己的 <img> */}
        <canvas ref={canvasRef} className="lf-roll-gl" aria-hidden="true" />

        {items.map((it, i) => {
          const review = reviewFor(i)
          const reviewVariant = reviewVariantPlan[i] || 'mid'
          const fact = facts[i % facts.length]
          const rows = rowsFor(it)
          const awardSlice = awardPlan[i] || []
          const laurel = laurelPlan[i] || null
          // 每屏获奖清单随机出现：有奖项明细就展示，只有 OMDb 概述时同样按随机屏展示
          const hasAwards = awardPlan[i] != null && (awardSlice.length > 0 || !!awardsText)
          return (
            <article
              key={it.key}
              ref={(el) => { itemEls.current[i] = el }}
              className={`lf-roll-item lf-roll-item--${it.kind}`}
            >
              {/* 画框：黑场里的圆角矩形。剧照铺满画框；海报格居中放一张独立圆角海报，
                  不再套衬纸边框。DOM 画面是 WebGL 的兜底 */}
              <div className="lf-roll-frame" aria-hidden="true">
                {it.kind === 'still' ? (
                  <div className="lf-roll-media">
                    {/* src 由 warmAround 在回廊抬起后按需写入（只加载当前屏附近几张大图） */}
                    <img
                      className="lf-roll-still"
                      alt=""
                      draggable={false}
                      decoding="async"
                      crossOrigin="anonymous"
                    />
                    <span className="lf-roll-shade" />
                  </div>
                ) : (
                  <div className="lf-roll-sheetstage">
                    <img
                      className="lf-roll-poster"
                      alt=""
                      draggable={false}
                      decoding="async"
                      crossOrigin="anonymous"
                    />
                  </div>
                )}
              </div>

              {/* 文字层：整体随画框一起滑动，框内各块再按 --o 叠加不同幅度的位移（纵深） */}
              <div
                className="lf-roll-ui"
                ref={(el) => { uiEls.current[i] = el }}
              >
                <div className="lf-roll-laurel">
                  <span className="lf-roll-year tabular-nums">{year}</span>
                  <span className="lf-roll-award">{fact}</span>
                  {laurel && (
                    <Laurel
                      name={laurel.title}
                      status={laurel.wonAny ? 'WINNER' : 'NOMINEE'}
                      year={laurel.year || year}
                    />
                  )}
                </div>

                {/* 左侧居中：获奖清单（全英文；只在随机的一部分屏上出现，翻完一圈覆盖全部奖项） */}
                {hasAwards && (
                  <aside className="lf-roll-awards">
                    <span className="lf-roll-awards-kicker">AWARDS</span>
                    {awardsText && <p className="lf-roll-awards-summary">{awardsText}</p>}
                    {awardSlice.length > 0 && (
                      <ul className="lf-roll-awards-list">
                        {awardSlice.map((g, gi) => (
                          <li key={`${g.title}-${g.year}-${gi}`} className="lf-roll-awardgrp">
                            <p className="lf-roll-awardcer">
                              <span>{g.title}</span>
                              {g.year ? <em>{g.year}</em> : null}
                            </p>
                            {g.won && g.won.length > 0 && (
                              <p className="lf-roll-awardwon">
                                <b>WON</b>
                                <span>{g.won.join(' · ')}</span>
                              </p>
                            )}
                            {g.nominated && g.nominated.length > 0 && (
                              <p className="lf-roll-awardnom">
                                <b>NOMINATED</b>
                                <span>{g.nominated.join(' · ')}</span>
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </aside>
                )}

                {/* 右侧：五星 + TMDB 影评。随机排成「右上角省略」或「右侧居中完整」 */}
                {review && (
                  <aside className={`lf-roll-quotes lf-roll-quotes--${reviewVariant}`}>
                    <figure className="lf-roll-quote">
                      <Stars value={review.rating} />
                      <figcaption className="lf-roll-quotesrc">
                        {review.author || t('artfoot.review')}
                      </figcaption>
                      <blockquote
                        className="lf-roll-quotetext"
                        style={{ '--quote-size': `${quoteSizeFor(review.text)}px` }}
                      >
                        {review.text}
                      </blockquote>
                    </figure>
                  </aside>
                )}

                <div className="lf-roll-head">
                  <h2
                    className="lf-roll-title"
                    style={{ fontSize: `calc(clamp(2rem, min(4.4vw, 7.6vh), 4.6rem) * ${titleScale})` }}
                  >
                    {title}
                  </h2>
                  {rows.length > 0 && (
                    <dl className="lf-roll-rows">
                      {rows.map((r) => (
                        <div key={r.label} className="lf-roll-row">
                          <dt>{r.label}</dt>
                          <dd>{r.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              </div>
            </article>
          )
        })}
      </div>

      {/* 全屏细颗粒：叠在画面与文字之上，和 WebGL 里的放映机颗粒叠成两层（不用 blend-mode） */}
      <div className="lf-artfoot-grain" aria-hidden="true" />
      <div className="lf-artfoot-grain lf-artfoot-grain--b" aria-hidden="true" />

      <p className="lf-roll-hint" aria-hidden="true">{t('artfoot.hint')}</p>

      <header className="lf-roll-topbar">
        <span className="lf-roll-brand">LUMENFRAME</span>
        <span ref={counterRef} className="lf-roll-count tabular-nums" aria-hidden="true">
          {items.length ? `01 / ${pad2(items.length)}` : ''}
        </span>
        {/* 返回票根默认藏在屏幕右侧，鼠标移到右上角热区才从右侧滑出 */}
        <div className="lf-roll-chip-dock">
          <button
            type="button"
            className="lf-roll-chip"
            onClick={requestClose}
            tabIndex={open ? 0 : -1}
            aria-label={t('artfoot.back')}
          >
            <span className="lf-roll-chip-sprockets" aria-hidden="true" />
            {chipPoster && <img src={chipPoster} alt="" className="lf-roll-chipposter" draggable={false} />}
            <span className="lf-roll-chiptext">
              <span className="lf-roll-chiptitle">{title}</span>
              <span className="lf-roll-chipmeta">
                {[year, runtime].filter(Boolean).join(' · ') || t('artfoot.back')}
              </span>
            </span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="19" x2="12" y2="5" /><polyline points="6 11 12 5 18 11" />
            </svg>
          </button>
        </div>
      </header>
    </footer>
  )
}
