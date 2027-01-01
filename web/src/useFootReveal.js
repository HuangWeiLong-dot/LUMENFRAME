import { useCallback, useEffect, useRef } from 'react'
import { getPullOffset, resetPullOffset } from './usePullReveal'

// 底部艺术长廊揭示（纯程序化开合，不再监听滚轮 / 拖拽手势）：
// - 进入：只由底部常驻入口箭头点击调用 expand()；详情页照常滚到底也不会拉起回廊，
//   彻底避免手势拉扯 .lf-pull-layer 干扰详情页本身的上下滚动。
// - 返回：由右上角返回票券标签点击（FilmFooter 内部先滚回第 1 屏再调 onClose）或 Esc 键触发 close()。
// 位移优化：直接把 transform 写到 .lf-pull-layer 元素上（不写 <html> 的 --lf-foot 自定义属性，
// 避免每帧触发整棵 DOM 树的自定义属性继承重算）；位移期间挂 lf-foot-lifting 类让浏览器提升合成层、
// 临时去掉大投影并暂停背景 Ken Burns 动画，保证整条过渡在 GPU 上纯位移不重新栅格化页面。
const OPEN_DUR = 860
const CLOSE_DUR = 720

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const smootherstep = (t) => t * t * t * (t * (t * 6 - 15) + 10)

function viewportHeight() {
  return typeof window !== 'undefined' ? window.innerHeight : 800
}

export function useFootReveal(enabled = true, resetKey = '', onEngage, rollbackRef) {
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const onEngageRef = useRef(onEngage)
  onEngageRef.current = onEngage
  const openRef = useRef(false)
  const currentRef = useRef(0)
  const animRef = useRef(null) // { from, to, t0, dur }
  const heightRef = useRef(viewportHeight())
  // 展开目标位移：必须让前景层「整条底边」都移出屏幕顶。响应式窄屏下前景层是自然长文档流
  // （高度可能是 2~4 倍屏高），若只上移 innerHeight 会残留半截详情页压在回廊上方。
  const targetRef = useRef(viewportHeight())
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const engagedRef = useRef(false)
  const liftingRef = useRef(false)
  const layerRef = useRef(null)
  const pullBaseRef = useRef(0)

  const paint = useCallback(() => {
    const html = document.documentElement
    const cur = currentRef.current
    const H = heightRef.current

    // 直接写前景层 transform：cur 归零时清空内联样式，把控制权交回 CSS（供下拉页眉 --lf-pull 使用）
    let layer = layerRef.current
    if (!layer || !layer.isConnected) {
      layer = document.querySelector('.lf-pull-layer')
      layerRef.current = layer
    }
    if (layer) {
      const y = pullBaseRef.current - cur
      if (Math.abs(y) > 0.02 || cur > 0.02) layer.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0)`
      else if (layer.style.transform) layer.style.transform = ''
    }

    const wantLifting = animRef.current != null
    if (wantLifting !== liftingRef.current) {
      liftingRef.current = wantLifting
      html.classList.toggle('lf-foot-lifting', wantLifting)
    }

    const engaged = cur > 0.5
    if (engaged !== engagedRef.current) {
      engagedRef.current = engaged
      html.classList.toggle('lf-foot-engaged', engaged)
      if (engaged) onEngageRef.current?.()
    }
    const goal = targetRef.current || H
    const isOpen = goal > 0 && cur >= goal - 1
    if (isOpen !== openRef.current) {
      openRef.current = isOpen
      html.classList.toggle('lf-foot-open', isOpen)
    }
  }, [])

  const tick = useCallback((ts) => {
    const a = animRef.current
    if (a) {
      if (!a.t0) a.t0 = ts
      const t = clamp((ts - a.t0) / a.dur, 0, 1)
      currentRef.current = a.from + (a.to - a.from) * smootherstep(t)
      if (t >= 1) {
        animRef.current = null
        if (a.to === 0) {
          currentRef.current = 0
          pullBaseRef.current = 0
        }
      }
    } else {
      currentRef.current = 0
    }
    paint()
    if (animRef.current) {
      rafRef.current = requestAnimationFrame(tick)
    } else {
      rafRef.current = 0
      lastTsRef.current = 0
    }
  }, [paint])

  const animateTo = useCallback((to, dur) => {
    const cur = currentRef.current
    if (Math.abs(to - cur) < 0.5) {
      currentRef.current = to
      animRef.current = null
      paint()
      return
    }
    const scaleBase = Math.max(1, targetRef.current || heightRef.current)
    animRef.current = { from: cur, to, t0: 0, dur: Math.max(220, Math.round(dur * (Math.abs(to - cur) / scaleBase))) }
    if (!rafRef.current) {
      lastTsRef.current = 0
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [paint, tick])

  const close = useCallback(() => {
    if (currentRef.current <= 0 && !animRef.current) return
    animateTo(0, CLOSE_DUR)
  }, [animateTo])

  // 测量让前景层底边完全离开视口顶部所需的上移量 cur。
  // 由于 paint 里写的是 translate3d(0, pullBase - cur)，cur=0 时画面与当前视觉位置完全一致，
  // 因此底边当前视口坐标 rect.bottom 就是把它推到 y=0 所需的位移；不改文档高度、不动 window.scrollY。
  const measureOpenTarget = useCallback(() => {
    const layer = layerRef.current || document.querySelector('.lf-pull-layer')
    if (layer) layerRef.current = layer
    const H = viewportHeight()
    heightRef.current = H
    if (!layer) return H
    // 底边视口坐标与 cur 呈线性关系 bottom(cur) = B0 - cur，故 B0 = 当前 rect.bottom + 当前 cur
    const rect = layer.getBoundingClientRect()
    const visualBottomAtZero = rect.bottom + currentRef.current
    const goal = Math.max(H, visualBottomAtZero + 2)
    targetRef.current = goal
    return goal
  }, [])

  const expand = useCallback(() => {
    if (!enabledRef.current) return
    if (document.documentElement.classList.contains('lf-curtain-lock')) return
    if (openRef.current && currentRef.current >= targetRef.current - 1) return
    // 若顶部下拉页眉正处于拉开状态，把当前下拉偏移并进本次抬起动画的起点，
    // 避免 collapsePull 瞬间归零前景层位移造成页面向上跳一下
    const pullPx = getPullOffset()
    pullBaseRef.current = pullPx
    const goal = measureOpenTarget()
    onEngageRef.current?.()
    animateTo(goal, OPEN_DUR)
  }, [animateTo, measureOpenTarget])

  // 切页 / 禁用时立即归零（不走动画）
  const collapse = useCallback(() => {
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0 }
    animRef.current = null
    currentRef.current = 0
    pullBaseRef.current = 0
    openRef.current = false
    engagedRef.current = false
    liftingRef.current = false
    if (layerRef.current) layerRef.current.style.transform = ''
    resetPullOffset()
    const html = document.documentElement
    html.style.setProperty('--lf-foot', '0px')
    html.classList.remove('lf-foot-engaged', 'lf-foot-open', 'lf-foot-lifting')
  }, [])

  useEffect(() => { collapse() }, [resetKey, collapse])

  useEffect(() => {
    const onResize = () => {
      const H = viewportHeight()
      heightRef.current = H
      document.documentElement.style.setProperty('--lf-foot-h', `${H}px`)
      if (openRef.current && !animRef.current) {
        currentRef.current = measureOpenTarget()
        paint()
      }
    }
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [paint, measureOpenTarget])

  useEffect(() => {
    if (!enabled) { collapse(); return undefined }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (openRef.current || currentRef.current > 0.5) {
        e.stopPropagation()
        // Esc 也先走轮盘的「滚回第一张」动画，动画结束才真正收起长廊
        if (rollbackRef?.current?.()) return
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enabled, close, collapse])

  return { close, expand }
}
