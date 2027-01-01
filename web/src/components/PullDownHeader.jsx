import { useEffect, useMemo, useRef, useState } from 'react'
import { WORD_MASK_STYLE } from '../wordmark'
import { usePullRevealed } from '../usePullReveal'

// 顶部隐藏延伸层（Pull-to-Reveal）：位于整页背后 / 上方，平时被前景页完全遮住。
// 滚到顶后继续向上滚，前景层按阻尼连续跟随下移，把这一层缓缓揭出来；
// 巨幅「LUMENFRAME」Anton 镂空大字撑满页眉，字形透出当前影片海报，下方只居中显示片名与年份。
const CYCLE_MS = 5600
const MAX_SLIDES = 4

export default function PullDownHeader({ posters = [], title = '', year = '', onHome, collapse }) {
  // 只让这个小页眉订阅露出状态：下拉越过阈值时不会连带整页（App）重渲染
  const revealed = usePullRevealed()
  const [active, setActive] = useState(0)
  const slides = useMemo(() => posters.slice(0, MAX_SLIDES), [posters])
  // 字标的第一张填充图落画后再撤掉纸白底色：遮罩 + 底色叠着时，页面下拉位移会让
  // 两者栅格化错开半像素，字的上下边缘会闪出两道纸白细线。图没加载出来前仍用底色兜底。
  const [artReady, setArtReady] = useState(false)
  // 其余几张轮播图等下拉手势停稳一小会儿后再挂 src：避免手势进行中同时解码几张大图造成一次卡顿
  const [warmSlides, setWarmSlides] = useState(false)
  const firstImgRef = useRef(null)

  useEffect(() => { setActive(0); setArtReady(false) }, [title, year, slides[0]])
  useEffect(() => {
    if (!revealed) { setWarmSlides(false); return undefined }
    if (warmSlides) return undefined
    const timer = setTimeout(() => setWarmSlides(true), 900)
    return () => clearTimeout(timer)
  }, [revealed, warmSlides])
  // 图片若命中缓存，挂载时 onLoad 不会再触发，这里补查一次 complete
  useEffect(() => {
    const img = firstImgRef.current
    if (img && img.complete && img.naturalWidth > 0) setArtReady(true)
  }, [slides[0], artReady])

  useEffect(() => {
    if (!revealed || slides.length < 2) return
    const timer = setInterval(() => setActive((i) => (i + 1) % slides.length), CYCLE_MS)
    return () => clearInterval(timer)
  }, [revealed, slides.length])

  return (
    <div
      aria-hidden={!revealed}
      className="lf-pull-header absolute inset-x-0 top-0 z-0 overflow-hidden bg-[#0e0d0b]"
      style={{ height: 'var(--lf-pull-h, 420px)' }}
    >
      <div className="relative mx-auto flex h-full max-w-[1560px] flex-col items-center justify-center px-4 sm:px-10">
        <button
          type="button"
          data-lf-pull-word="1"
          onClick={() => { collapse?.(); onHome?.() }}
          aria-label="Lumenframe — Back to home"
          tabIndex={revealed ? 0 : -1}
          className={`relative block shrink-0 overflow-hidden ${artReady ? '' : 'bg-paper'}`}
          style={{
            ...WORD_MASK_STYLE,
            fontSize: 'clamp(3.2rem, min(17.6vw, 46vh), 19rem)',
          }}
        >
          {slides.map((src, i) => {
            const isActive = i === active
            return (
              <img
                key={src}
                ref={i === 0 ? firstImgRef : undefined}
                src={i === 0 || warmSlides ? src : undefined}
                alt=""
                aria-hidden="true"
                decoding="async"
                onLoad={i === 0 ? () => setArtReady(true) : undefined}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                style={{
                  objectPosition: 'center 40%',
                  opacity: isActive ? 1 : 0,
                  transform: isActive ? 'scale(1.06)' : 'none',
                  transition: isActive
                    ? 'opacity 1000ms ease-out, transform 6500ms linear'
                    : 'opacity 1000ms ease-out',
                }}
              />
            )
          })}
        </button>

        {title && (
          <p className="mt-3 line-clamp-2 max-w-[92%] text-center text-[10px] uppercase leading-relaxed tracking-[0.22em] text-paper/75 sm:line-clamp-1 sm:text-[11px] sm:tracking-[0.34em]">
            {title}{year ? ` · ${year}` : ''}
          </p>
        )}
      </div>
    </div>
  )
}
