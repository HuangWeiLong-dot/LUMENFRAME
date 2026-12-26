import { useCallback, useEffect, useRef, useState } from 'react'

// 影片详情页 · 底部页脚揭示（Footer Reveal，与顶部下拉页眉互为镜像）：
// 任意一栏滚到底后继续向下滚/上推，整页（.lf-pull-layer）被向上抬起，
// 藏在底下的「艺术长廊」整屏从下方露出来；松手后过了阈值就整屏吸附展开，否则回落。
// 展开后，滚轮/拖拽交给长廊自己的无限轮盘（FilmFooter）接管；关闭走右上角返回票券标签 /
// Esc / 底部入口箭头展开后的返回。全程只写 CSS 变量 --lf-foot（像素）与 --lf-foot-p（0..1 进度），
// 位移全部交给合成器，不触发 React 的重渲染（open 状态只在开/合翻转时更新一次）。
//
// 与顶部下拉页眉严格互斥：长廊一开始露出（engaged）就调用 onEngage，
// 由 App 传入的 collapsePull 立刻把下拉页眉归零；反过来 usePullReveal 在
// lf-foot-engaged 期间不响应滚轮 / 触摸。两个 reveal 不会同时写位移。
const TAU_WHEEL = 105
const TAU_TOUCH = 55
const TAU_SNAP = 150
const WHEEL_IDLE = 140
const WHEEL_SCALE = 1
const TOUCH_SCALE = 1.15
const OPEN_RATIO = 0.3 // 从关闭状态拉起超过 30% 屏高 → 吸附展开
const CLOSE_RATIO = 0.26 // 展开状态推回超过 26% 屏高 → 吸附关闭

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

// 同 usePullReveal：按设备物理像素对齐，避免小数 DPR 下半像素抖动
const toDevicePx = (v) => {
  const dpr = window.devicePixelRatio || 1
  return Math.round(v * dpr) / dpr
}

function viewportHeight() {
  return typeof window !== 'undefined' ? window.innerHeight : 800
}

function nearestPane(node) {
  let el = node && node.nodeType === 1 ? node : null
  while (el && el !== document.body && el !== document.documentElement) {
    if (el.classList && el.classList.contains('lf-scroll-y')) return el
    el = el.parentElement
  }
  return null
}

function paneAtBottom(el) {
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 1.5
}

// 指针所在滚动栏滚到底了才算「页面底部」；指针不在滚动栏里（舞台边缘、顶栏）不触发，
// 否则详情页窗口本身不可滚，会被误判成永远在底部。
function atPageBottom(target) {
  const pane = nearestPane(target)
  if (pane) return paneAtBottom(pane)
  const panes = [...document.querySelectorAll('.lf-scroll-y')]
    .filter((el) => !el.closest('[aria-hidden="true"]') && el.offsetParent !== null)
  if (panes.length) return false
  const doc = document.scrollingElement || document.documentElement
  return window.scrollY + window.innerHeight >= doc.scrollHeight - 1.5
}

export function useFootReveal(enabled = true, resetKey = '', onEngage) {
  const [open, setOpen] = useState(false)
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  // 长廊开始露出时通知外部（收起可能还停在半路的下拉页眉）
  const onEngageRef = useRef(onEngage)
  onEngageRef.current = onEngage
  const openRef = useRef(false)
  const targetRef = useRef(0)
  const currentRef = useRef(0)
  const heightRef = useRef(viewportHeight())
  const tauRef = useRef(TAU_WHEEL)
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const wheelTimerRef = useRef(null)
  const engagedRef = useRef(false)
  const touchRef = useRef({ active: false, y: 0, start: 0, mode: null })

  const paint = useCallback(() => {
    const html = document.documentElement
    const cur = currentRef.current
    const H = heightRef.current
    html.style.setProperty('--lf-foot', `${toDevicePx(cur)}px`)
    html.style.setProperty('--lf-foot-p', H > 0 ? clamp(cur / H, 0, 1).toFixed(4) : '0')
    const engaged = cur > 0.5
    if (engaged !== engagedRef.current) {
      engagedRef.current = engaged
      html.classList.toggle('lf-foot-engaged', engaged)
      // 先切换类再通知：下拉页眉的 collapse 会立刻把 --lf-pull 归零，
      // 靠 .lf-foot-engaged .lf-pull-layer { transition: none } 做成瞬时复位
      if (engaged) onEngageRef.current?.()
    }
    const isOpen = H > 0 && cur >= H - 1.5
    if (isOpen !== openRef.current) {
      openRef.current = isOpen
      html.classList.toggle('lf-foot-open', isOpen)
      setOpen(isOpen)
    }
  }, [])

  const tick = useCallback((ts) => {
    const dt = lastTsRef.current ? Math.min(ts - lastTsRef.current, 50) : 16.7
    lastTsRef.current = ts
    const alpha = 1 - Math.exp(-dt / tauRef.current)
    const target = targetRef.current
    let cur = currentRef.current
    cur += (target - cur) * alpha
    if (Math.abs(target - cur) < 0.4) cur = target
    currentRef.current = cur
    paint()
    if (cur !== target) {
      rafRef.current = requestAnimationFrame(tick)
    } else {
      rafRef.current = 0
      lastTsRef.current = 0
    }
  }, [paint])

  const setTarget = useCallback((v, tau) => {
    targetRef.current = clamp(v, 0, heightRef.current)
    tauRef.current = tau
    if (!rafRef.current) {
      lastTsRef.current = 0
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [tick])

  const settle = useCallback((toOpen) => {
    setTarget(toOpen ? heightRef.current : 0, TAU_SNAP)
  }, [setTarget])

  // 松手 / 滚轮停顿：按当前拉出的比例决定吸附展开还是回落
  const commit = useCallback(() => {
    const H = heightRef.current
    const pos = targetRef.current
    if (openRef.current) {
      if (pos > H * (1 - CLOSE_RATIO)) settle(true)
      else settle(false)
    } else {
      if (pos > H * OPEN_RATIO) settle(true)
      else settle(false)
    }
  }, [settle])

  const scheduleCommit = useCallback(() => {
    clearTimeout(wheelTimerRef.current)
    wheelTimerRef.current = setTimeout(commit, WHEEL_IDLE)
  }, [commit])

  const close = useCallback(() => {
    clearTimeout(wheelTimerRef.current)
    settle(false)
  }, [settle])

  // 入口箭头 / 外部调用：不依赖滚动位置，直接从底部整屏吸附展开。
  // 若下拉页眉正在半路或已揭出，先通知收起，避免两层同时位移。
  const expand = useCallback(() => {
    if (!enabledRef.current) return
    if (document.documentElement.classList.contains('lf-curtain-lock')) return
    clearTimeout(wheelTimerRef.current)
    onEngageRef.current?.()
    setTarget(heightRef.current, TAU_SNAP)
  }, [setTarget])

  // 切页 / 禁用时立即归零（不走动画），并撤掉所有状态
  const collapse = useCallback(() => {
    clearTimeout(wheelTimerRef.current)
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; lastTsRef.current = 0 }
    targetRef.current = 0
    currentRef.current = 0
    openRef.current = false
    engagedRef.current = false
    const html = document.documentElement
    html.style.setProperty('--lf-foot', '0px')
    html.style.setProperty('--lf-foot-p', '0')
    html.classList.remove('lf-foot-engaged', 'lf-foot-open')
    setOpen(false)
  }, [])

  useEffect(() => { collapse() }, [resetKey, collapse])

  useEffect(() => {
    const onResize = () => {
      const H = viewportHeight()
      heightRef.current = H
      document.documentElement.style.setProperty('--lf-foot-h', `${H}px`)
      if (openRef.current) {
        targetRef.current = H
        currentRef.current = H
      } else {
        targetRef.current = clamp(targetRef.current, 0, H)
        currentRef.current = clamp(currentRef.current, 0, H)
      }
      paint()
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [paint])

  useEffect(() => {
    if (!enabled) { collapse(); return undefined }
    const html = document.documentElement

    const onWheel = (e) => {
      if (!enabledRef.current) return
      if (html.classList.contains('lf-curtain-lock')) return
      const raw = e.deltaMode === 1 ? e.deltaY * 16
        : e.deltaMode === 2 ? e.deltaY * window.innerHeight
          : e.deltaY
      const dy = clamp(raw, -160, 160)
      if (!dy) return
      const H = heightRef.current
      const pos = targetRef.current
      const isOpen = openRef.current && pos >= H - 0.5

      if (isOpen) {
        // 已展开：滚轮交给长廊轮盘自己的监听（它 preventDefault 并翻页），这里不介入
        return
      }
      // 手势/吸附动画进行中：双向都归这里接管
      if (pos > 0.5 || targetRef.current > 0.5) {
        e.preventDefault()
        setTarget(pos + dy * WHEEL_SCALE, TAU_WHEEL)
        scheduleCommit()
        return
      }
      // 静止关闭态：只有指针所在滚动栏滚到底、继续向下滚才拉起页脚
      if (dy > 0 && atPageBottom(e.target)) {
        e.preventDefault()
        setTarget(pos + dy * WHEEL_SCALE, TAU_WHEEL)
        scheduleCommit()
      }
    }

    const onTouchStart = (e) => {
      touchRef.current.active = false
      if (!enabledRef.current || html.classList.contains('lf-curtain-lock')) return
      const t = e.touches[0]
      if (!t) return
      const H = heightRef.current
      const pos = targetRef.current
      if (openRef.current && pos >= H - 0.5) {
        // 已展开：触摸拖拽由长廊轮盘用 pointer 事件接管，这里不介入
        return
      }
      let mode = null
      if (pos > 0.5) {
        mode = 'mid'
      } else if (atPageBottom(e.target)) {
        mode = 'open'
      }
      if (mode) touchRef.current = { active: true, y: t.clientY, start: pos, mode }
    }

    const onTouchMove = (e) => {
      const s = touchRef.current
      if (!s.active) return
      const t = e.touches[0]
      if (!t) return
      const dy = t.clientY - s.y // <0 手指上推（向下翻），>0 手指下拉
      if (s.mode === 'open' && dy >= 0 && targetRef.current <= 0.5) return
      if (e.cancelable) e.preventDefault()
      setTarget(s.start - dy * TOUCH_SCALE, TAU_TOUCH)
    }

    const onTouchEnd = () => {
      const s = touchRef.current
      if (!s.active) return
      touchRef.current.active = false
      commit()
    }

    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (openRef.current || targetRef.current > 0.5) {
        // 只收起页脚，不让详情页的 Esc 返回同时触发（详情页的 Esc 监听会先看 lf-foot-engaged）
        e.stopPropagation()
        close()
      }
    }

    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
    window.addEventListener('keydown', onKey, true)
    return () => {
      clearTimeout(wheelTimerRef.current)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('touchstart', onTouchStart, true)
      window.removeEventListener('touchmove', onTouchMove, true)
      window.removeEventListener('touchend', onTouchEnd, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [enabled, setTarget, scheduleCommit, commit, close, collapse])

  return { open, close, expand }
}
