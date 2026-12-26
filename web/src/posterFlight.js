import { flushSync } from 'react-dom'

// 真正的共享元素转场（Shared Element Transition）——原生 View Transitions API：
// 给「源海报」和「目标海报」挂同一个 view-transition-name，浏览器在切换前后各拍一张快照，
// 由合成器直接插值同一元素的几何位置与尺寸，同时协同旧页淡出 / 新页淡入，
// 不再靠克隆幽灵图 + 隐藏真图接力，因此不会出现代理克隆的割裂感。
// 不支持该 API 或用户偏好减少动态效果时，直接同步切换页面。
// 注：目前只用于人物页的头像共享元素转场；影片切换改走 introCurtain 的页眉幕布，不再飞海报。
const POSTER_NAME = 'lf-poster'
let flightOrigin = null
let pendingSearchRestore = null
// 返回首页时让 HomeHero 首帧就用飞回来的那张海报、且不触发入场淡入动画，避免落地闪一下
let pendingHomePoster = null
// 从人物页飞回详情页时，详情页两栏（左栏 Starring / 右栏）各自是内部滚动容器，
// 挂载时要还原到离开前的位置，头像才会出现在新快照的视口里。
// 用微任务清空：StrictMode 会把 mount 的 layout effect 连续跑两遍，两遍要读到同一份值。
let pendingDetailScroll = null
let vtPosterFadeSuppressed = false

export function setPendingDetailScroll(v) { pendingDetailScroll = v || null }
export function getPendingDetailScroll() {
  const v = pendingDetailScroll
  if (v) queueMicrotask(() => { if (pendingDetailScroll === v) pendingDetailScroll = null })
  return v
}

export function setFlightOrigin(o) { flightOrigin = o }
export function getFlightOrigin() { return flightOrigin }
export function setPendingSearchRestore(o) { pendingSearchRestore = o }
export function consumePendingSearchRestore() {
  const v = pendingSearchRestore
  pendingSearchRestore = null
  return v
}
export function setPendingHomePoster(v) { pendingHomePoster = v }
export function getPendingHomePoster(id) {
  if (!pendingHomePoster || (id != null && pendingHomePoster.id !== id)) return null
  return pendingHomePoster.src
}
export function shouldSuppressPosterFade() { return vtPosterFadeSuppressed }

export function prefersReducedMotion() {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function clearPosterName() {
  for (const el of document.querySelectorAll('*')) {
    if (el.style?.viewTransitionName === POSTER_NAME) el.style.viewTransitionName = ''
  }
}

export function runPosterTransition({ fromEl, getTargetEl, beforeRun, run }) {
  if (!fromEl || typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
    beforeRun?.()
    run()
    return false
  }

  clearPosterName()
  fromEl.style.viewTransitionName = POSTER_NAME
  vtPosterFadeSuppressed = true
  document.documentElement.classList.add('lf-vt-active')
  let targetEl = null

  let transition
  try {
    transition = document.startViewTransition(() => {
      // 旧快照已捕获，立即摘掉源元素上的名字，保证新快照里只有目标元素带这个名字
      fromEl.style.viewTransitionName = ''
      beforeRun?.()
      flushSync(run)
      targetEl = getTargetEl?.() || null
      if (targetEl) targetEl.style.viewTransitionName = POSTER_NAME
    })
  } catch {
    // 启动失败（例如上一次转场还没结束）：清干净后直接切页，不能把页面卡在原地
    fromEl.style.viewTransitionName = ''
    vtPosterFadeSuppressed = false
    document.documentElement.classList.remove('lf-vt-active')
    beforeRun?.()
    run()
    return false
  }

  transition.finished.catch(() => {}).finally(() => {
    document.documentElement.classList.remove('lf-vt-active')
    vtPosterFadeSuppressed = false
    pendingHomePoster = null
    if (fromEl) fromEl.style.viewTransitionName = ''
    if (targetEl) targetEl.style.viewTransitionName = ''
  })
  return true
}
