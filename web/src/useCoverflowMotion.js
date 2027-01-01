import { useEffect, useLayoutEffect, useRef } from 'react'

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const modIdx = (v, n) => (n > 0 ? ((Math.round(v) % n) + n) % n : 0)

export function wrapOffset(d, n) {
  if (!n) return 0
  let r = d % n
  if (r < 0) r += n
  if (r > n / 2) r -= n
  return r
}

// 与回廊（FilmFooter）同一套运动模型：
// - 拖拽时不直接写死位置，而是写 target、用 tau=38ms 指数阻尼跟手（重量感与丝滑滞后）；
// - 松手按最近 120ms 手速折算前冲 fling（上限 ±2.4 格），四舍五入整格吸附（tau=110ms）；
// - 点两侧 / 滚轮 / 自动轮播走 smootherstep 缓动曲线；
// - speed 与回廊一致按 3.2 格/秒归一化、tau=70ms 平滑（带符号供横向拖影方向判断）。
export function useCoverflowMotion(total, center, onFrame, onSettle) {
  const posRef = useRef(0)
  const targetRef = useRef(0)
  const tauRef = useRef(110)
  const velRef = useRef(0) // 归一化带符号速度（-1..1）
  const animRef = useRef(null) // { from, to, t0, dur }
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const lastIdleDrawRef = useRef(0)
  const stageRef = useRef(null)
  const dragRef = useRef(null)

  const frameCbRef = useRef(onFrame)
  frameCbRef.current = onFrame
  const settleCbRef = useRef(onSettle)
  settleCbRef.current = onSettle
  const centerRef = useRef(center)
  centerRef.current = center
  const totalRef = useRef(total)
  totalRef.current = total

  useEffect(() => {
    const stepFn = (ts) => {
      const n = totalRef.current
      const dt = lastTsRef.current ? Math.min(ts - lastTsRef.current, 48) : 16.7
      lastTsRef.current = ts
      const prev = posRef.current

      const a = animRef.current
      if (a) {
        if (!a.t0) a.t0 = ts
        const t = clamp((ts - a.t0) / a.dur, 0, 1)
        const e = t * t * t * (t * (t * 6 - 15) + 10)
        posRef.current = a.from + (a.to - a.from) * e
        targetRef.current = posRef.current
        if (t >= 1) animRef.current = null
      } else {
        const alpha = 1 - Math.exp(-dt / tauRef.current)
        let next = posRef.current + (targetRef.current - posRef.current) * alpha
        if (Math.abs(targetRef.current - next) < 0.0008) next = targetRef.current
        posRef.current = next
      }

      const inst = dt > 0 ? ((posRef.current - prev) / dt) * 1000 : 0
      const wantVel = clamp(inst / 3.2, -1, 1)
      velRef.current += (wantVel - velRef.current) * (1 - Math.exp(-dt / 70))
      const moving = !!dragRef.current || !!animRef.current || posRef.current !== targetRef.current || Math.abs(velRef.current) >= 0.004
      if (!moving) velRef.current = 0

      // 移动时每帧绘制；静止时 ~30fps 维持回廊同款的 24fps 胶片颗粒呼吸
      if (moving || ts - lastIdleDrawRef.current >= 32) {
        lastIdleDrawRef.current = ts
        frameCbRef.current?.(posRef.current, velRef.current)
      }
      rafRef.current = requestAnimationFrame(stepFn)
    }
    if (total > 0 && !rafRef.current) {
      lastTsRef.current = 0
      rafRef.current = requestAnimationFrame(stepFn)
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [total > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  // 外部 center 变化（点击两侧 / 滚轮 / 自动轮播）→ 平滑曲线过渡
  useEffect(() => {
    if (!total || dragRef.current) return
    // 拖拽吸附落点回同步到 React center 时，若目标本就是该格则不重启动画
    const goal = posRef.current + wrapOffset(center - posRef.current, total)
    if (!animRef.current && Math.abs(targetRef.current - goal) < 0.002 && Math.abs(posRef.current - goal) < 0.05) return
    animRef.current = { from: posRef.current, to: goal, t0: 0, dur: clamp(600 + Math.abs(goal - posRef.current) * 60, 600, 960) }
    targetRef.current = goal
  }, [center, total])

  // 首次数据到达：在首帧绘制前定位到初始中心并立即绘制一帧
  useLayoutEffect(() => {
    if (!total) return
    if (posRef.current === 0 && centerRef.current !== 0) {
      posRef.current = centerRef.current
      targetRef.current = centerRef.current
    }
    frameCbRef.current?.(posRef.current, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total])

  // 指针拖拽：鼠标左右按住 + 触屏横滑（纵向滚页不拦截）
  // 依赖 total > 0： trending 数据未到时 HomeHero 不渲染 stage 节点，必须等 stage 挂载后再绑定
  useEffect(() => {
    const el = stageRef.current
    if (!el) return undefined

    const cardStepPx = () => {
      const h = el.clientHeight || 480
      // 2:3 海报宽 = h*2/3，步距与 HomeHero TREND_STEP_RATIO 0.78 保持一致
      return Math.max(80, (h * (2 / 3)) * 0.78)
    }

    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const n = totalRef.current
      if (n < 2) return
      animRef.current = null
      velRef.current = 0
      dragRef.current = {
        id: e.pointerId,
        type: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
        startTarget: posRef.current,
        startPos: posRef.current,
        moved: false,
        horiz: false,
        samples: [{ t: performance.now(), p: posRef.current }],
      }
      tauRef.current = 38
      if (e.pointerType === 'mouse') {
        try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        el.classList.add('is-dragging')
      }
    }

    const onMove = (e) => {
      const d = dragRef.current
      if (!d || d.id !== e.pointerId) return
      const dx = e.clientX - d.startX
      const dy = e.clientY - d.startY
      if (!d.horiz) {
        if (d.type !== 'mouse' && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          dragRef.current = null
          tauRef.current = 110
          targetRef.current = Math.round(posRef.current)
          return
        }
        if (Math.abs(dx) < 4) return
        d.horiz = true
        d.startTarget = posRef.current
        d.startX = e.clientX
        d.samples = [{ t: performance.now(), p: posRef.current }]
        el.classList.add('is-dragging')
        if (d.type !== 'mouse') {
          try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
        }
      }
      if (Math.abs(e.clientX - d.startX) > 6) d.moved = true
      const rawOffset = -(e.clientX - d.startX) / cardStepPx()
      const limit = 4
      const off = Math.abs(rawOffset) <= limit ? rawOffset : Math.sign(rawOffset) * (limit + (Math.abs(rawOffset) - limit) * 0.3)
      targetRef.current = d.startTarget + off
      tauRef.current = 38
      const now = performance.now()
      d.samples.push({ t: now, p: targetRef.current })
      while (d.samples.length > 2 && now - d.samples[0].t > 120) d.samples.shift()
    }

    const onUp = (e, cancelled = false) => {
      const d = dragRef.current
      if (!d || (e && d.id !== e.pointerId)) return
      dragRef.current = null
      el.classList.remove('is-dragging')
      try { if (el.hasPointerCapture(d.id)) el.releasePointerCapture(d.id) } catch { /* ignore */ }
      if (d.moved) {
        el.dataset.justDragged = '1'
        setTimeout(() => { delete el.dataset.justDragged }, 140)
      }
      const n = totalRef.current
      if (!n) return
      let fling = 0
      if (!cancelled && d.moved && d.samples.length >= 2) {
        const a = d.samples[0]
        const b = d.samples[d.samples.length - 1]
        const dt = Math.max(1, b.t - a.t)
        const v = (b.p - a.p) / dt // 格 / ms
        fling = clamp(v * 210, -2.4, 2.4)
      }
      const snapped = cancelled ? Math.round(posRef.current) : Math.round(targetRef.current + fling)
      targetRef.current = snapped
      tauRef.current = 110
      const settledIdx = modIdx(snapped, n)
      if (settledIdx !== centerRef.current) settleCbRef.current?.(settledIdx)
      else if (d.moved) settleCbRef.current?.(settledIdx) // 同格也触发 navTick 重置自动轮播计时
    }

    const onPointerUp = (e) => onUp(e, false)
    const onPointerCancel = (e) => onUp(e, true)
    const onDragStart = (e) => e.preventDefault()

    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove, { passive: true })
    el.addEventListener('dragstart', onDragStart)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('dragstart', onDragStart)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [total > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  return { stageRef, posRef }
}
