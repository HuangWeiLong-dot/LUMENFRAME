import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

// 顶部下拉揭示（Pull-to-Reveal），手感为阻尼平滑的滚动驱动连续跟随：
// 滚轮离散增量只累加到 targetRef，实际位移由 rAF 按帧率无关指数阻尼单调逼近 target——
// 消除滚轮断点，无过冲、无吸附、无回弹，停在哪就稳在哪。
// 性能：直接把 translate3d 写到 .lf-pull-layer 的内联样式上（与 useFootReveal 同一套优化），
// 不再每帧改 <html> 的 --lf-pull 自定义属性——那会让整棵 DOM 树（1 万+ 节点）每帧重算样式。
// 手势期间给 html 挂 lf-pulling：提升为独立合成层、临时去掉 backdrop-filter、暂停背景动画。
const PULL_SCALE = 1
const TAU_WHEEL = 95
const TAU_TOUCH = 45
const RESET_DURATION = 300

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

// 下拉页眉是否已露出：用模块级外部 store 暴露，只让 PullDownHeader 订阅重渲染，
// 避免整页（App 里上万个节点）因为一个布尔翻转就全量 reconcile。
let revealedSnapshot = false
const revealedListeners = new Set()
export function subscribePullRevealed(fn) {
  revealedListeners.add(fn)
  return () => revealedListeners.delete(fn)
}
export function getPullRevealed() {
  return revealedSnapshot
}
function publishRevealed(v) {
  if (v === revealedSnapshot) return
  revealedSnapshot = v
  for (const fn of revealedListeners) fn()
}
export function usePullRevealed() {
  return useSyncExternalStore(subscribePullRevealed, getPullRevealed, () => false)
}

// 当前下拉位移（px），供 useFootReveal 展开时并入起点，避免用根元素 CSS 变量传值
let pullOffset = 0
export function getPullOffset() {
  return pullOffset
}
export function resetPullOffset() {
  pullOffset = 0
}

// 按设备物理像素对齐位移：低分辨率 + Windows 125%/150% 缩放下 DPR 为小数，
// 只取整 CSS 像素仍会落在半个物理像素上，导致前景层顶边与视频角逐帧闪烁。
const toDevicePx = (v) => {
  const dpr = window.devicePixelRatio || 1
  return Math.round(v * dpr) / dpr
}

function maxPullForViewport() {
  if (typeof window === 'undefined') return 420
  if (window.innerWidth < 640) return clamp(window.innerHeight * 0.26, 170, 230)
  return clamp(window.innerHeight * 0.46, 260, 480)
}

function atPageTop() {
  if (window.scrollY > 1) return false
  // 只读 scrollTop，不做 getComputedStyle / getClientRects：滚轮事件里避免强制同步样式与布局
  for (const el of document.querySelectorAll('.lf-scroll-y')) {
    if (el.closest('[aria-hidden="true"]')) continue
    if (el.scrollTop > 1) return false
  }
  return true
}

// 底部艺术长廊已露出 / 展开（useFootReveal 在 html 上挂的类）：两者互斥，
// 长廊接管期间下拉页眉不再响应滚轮与触摸，避免同一手势同时拉扯两个层级。
function footEngaged() {
  return !!document.documentElement && document.documentElement.classList.contains('lf-foot-engaged')
}

export function usePullReveal(enabled = true, resetKey = '') {
  const targetRef = useRef(0)
  const currentRef = useRef(0)
  const revealedRef = useRef(false)
  const maxRef = useRef(maxPullForViewport())
  const tauRef = useRef(TAU_WHEEL)
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const resetTimer = useRef(null)
  const touchActive = useRef(false)
  const startY = useRef(null)
  const startX = useRef(null)
  const pullingRef = useRef(false)
  const layerRef = useRef(null)

  // 只改 .lf-pull-layer 自己的 transform：不触发整页样式重算，也不产生布局
  const writeLayer = useCallback((cur) => {
    const html = document.documentElement
    // 底部回廊接管期间位移由 useFootReveal 负责，这里不能覆盖它写的内联 transform
    if (html.classList.contains('lf-foot-lifting') || html.classList.contains('lf-foot-engaged')) return
    let layer = layerRef.current
    if (!layer || !layer.isConnected) {
      layer = document.querySelector('.lf-pull-layer')
      layerRef.current = layer
    }
    if (!layer) return
    if (cur > 0.01) layer.style.transform = `translate3d(0, ${toDevicePx(cur)}px, 0)`
    else if (layer.style.transform) layer.style.transform = ''
  }, [])

  const tick = useCallback((ts) => {
    const dt = lastTsRef.current ? Math.min(ts - lastTsRef.current, 50) : 16.7
    lastTsRef.current = ts
    const alpha = 1 - Math.exp(-dt / tauRef.current)
    const target = targetRef.current
    let cur = currentRef.current
    cur += (target - cur) * alpha
    if (Math.abs(target - cur) < 0.5) cur = target
    currentRef.current = cur
    pullOffset = cur
    writeLayer(cur)

    const isOpen = cur > 2
    if (isOpen !== revealedRef.current) {
      revealedRef.current = isOpen
      publishRevealed(isOpen)
    }
    // 前景层正在位移（下拉揭示手势中）：给 html 挂 lf-pulling，CSS 借此把前景层提升为合成层、
    // 临时去掉 backdrop-filter，并暂停 Hero 背景的 Ken Burns 缩放，整段位移只在合成器上完成
    const pulling = cur > 0.5
    if (pulling !== pullingRef.current) {
      pullingRef.current = pulling
      document.documentElement.classList.toggle('lf-pulling', pulling)
    }

    if (cur !== target) {
      rafRef.current = requestAnimationFrame(tick)
    } else {
      rafRef.current = 0
      lastTsRef.current = 0
    }
  }, [writeLayer])

  const setTarget = useCallback((v, tau) => {
    const html = document.documentElement
    clearTimeout(resetTimer.current)
    html.classList.remove('lf-pull-resetting')
    targetRef.current = clamp(v, 0, maxRef.current)
    tauRef.current = tau
    if (!rafRef.current) {
      lastTsRef.current = 0
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [tick])

  // 仅在切页 / 点击底层字标回首页时归零，不参与手势
  const collapse = useCallback(() => {
    if (targetRef.current === 0 && currentRef.current === 0 && !revealedRef.current) return
    const html = document.documentElement
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; lastTsRef.current = 0 }
    targetRef.current = 0
    currentRef.current = 0
    pullOffset = 0
    revealedRef.current = false
    publishRevealed(false)
    pullingRef.current = false
    html.classList.remove('lf-pulling')
    html.classList.add('lf-pull-resetting')
    // 移除内联位移，交给 .lf-pull-resetting 的 transition 平滑归零
    if (layerRef.current && layerRef.current.isConnected) layerRef.current.style.transform = ''
    clearTimeout(resetTimer.current)
    resetTimer.current = setTimeout(() => html.classList.remove('lf-pull-resetting'), RESET_DURATION + 40)
  }, [])

  useEffect(() => {
    const onResize = () => {
      const h = maxPullForViewport()
      maxRef.current = h
      targetRef.current = clamp(targetRef.current, 0, h)
      currentRef.current = clamp(currentRef.current, 0, h)
      document.documentElement.style.setProperty('--lf-pull-h', `${h}px`)
      pullOffset = currentRef.current
      writeLayer(currentRef.current)
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [writeLayer])

  useEffect(() => { collapse() }, [resetKey, collapse])

  useEffect(() => {
    if (!enabled) { collapse(); return }

    const onWheel = (e) => {
      // 开场幕布 / 影片转场幕布盖着时不响应下拉揭示
      if (document.documentElement.classList.contains('lf-curtain-lock')) return
      // 底部长廊已露出 / 展开：滚轮归长廊，不再拉动下拉页眉
      if (footEngaged()) return
      const top = atPageTop()
      const target = targetRef.current
      const raw = e.deltaMode === 1 ? e.deltaY * 16
        : e.deltaMode === 2 ? e.deltaY * window.innerHeight
          : e.deltaY
      const dy = clamp(raw, -180, 180)
      if (dy < 0 && top) {
        e.preventDefault()
        setTarget(target - dy * PULL_SCALE, TAU_WHEEL)
      } else if (dy > 0 && (target > 0 || currentRef.current > 1)) {
        e.preventDefault()
        setTarget(target - dy * PULL_SCALE, TAU_WHEEL)
      }
    }

    const onTouchStart = (e) => {
      if (document.documentElement.classList.contains('lf-curtain-lock') || footEngaged()) {
        touchActive.current = false
        startY.current = null
        return
      }
      startY.current = e.touches[0]?.clientY ?? null
      startX.current = e.touches[0]?.clientX ?? null
      touchActive.current = atPageTop() || targetRef.current > 0
    }
    const onTouchMove = (e) => {
      if (!touchActive.current || startY.current == null || footEngaged()) return
      const t = e.touches[0]
      if (!t) return
      // 横向滑图带优先，不在横滑时抢下拉页眉手势
      if (startX.current != null && Math.abs(t.clientX - startX.current) > Math.abs(t.clientY - startY.current) + 6 && Math.abs(t.clientX - startX.current) > 12) {
        touchActive.current = false
        return
      }
      const dy = (t.clientY ?? startY.current) - startY.current
      const target = targetRef.current
      if (dy > 0 && atPageTop()) {
        if (e.cancelable) e.preventDefault()
        setTarget(dy * PULL_SCALE, TAU_TOUCH)
      } else if (dy < 0 && (target > 0 || currentRef.current > 1)) {
        if (e.cancelable) e.preventDefault()
        setTarget(target + dy * PULL_SCALE, TAU_TOUCH)
      }
    }
    const onTouchEnd = () => {
      touchActive.current = false
      startY.current = null
    }

    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
    return () => {
      clearTimeout(resetTimer.current)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('touchstart', onTouchStart, true)
      window.removeEventListener('touchmove', onTouchMove, true)
      window.removeEventListener('touchend', onTouchEnd, true)
    }
  }, [enabled, setTarget, collapse])

  return { collapse }
}
