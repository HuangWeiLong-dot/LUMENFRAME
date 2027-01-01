import { useMemo } from 'react'
import { WORD_MASK_STYLE } from '../wordmark'
import { useI18n } from '../i18n'

// 预载界面（深链直开 / 剧集 / 前进后退等没有页眉幕布的入口）：
// 不另做一套加载页 —— 用的就是下拉页眉 / 换片幕布那块 Anton 镂空字标。
// 字内先垫一层压暗的影片画面当「字影」，真实剧照随着预载进度从左到右把字标填满；
// 预载器每拉回一张新图就把亮面换成新图，所谓的进度条就是这块页眉字标本身。
export default function TitleLoading({
  title = '',
  year = '',
  posterSrc = null,
  backdropSrc = null,
  shots = [],
  pct = 0,
  stage = 'detail',
  error = '',
  onRetry,
  onBack,
}) {
  const { t } = useI18n()
  const label = error
    ? t('loading.error')
    : stage === 'detail' ? t('loading.detail')
      : stage === 'images' ? t('loading.images')
        : stage === 'ready' ? t('loading.ready')
          : t('loading.assets')

  // 已拉回来的剧照按到达顺序排好，最后一张（最新拉回的）就是字内的当前亮面
  const slides = useMemo(() => {
    const out = []
    for (const s of shots) if (s && !out.includes(s)) out.push(s)
    for (const s of [backdropSrc, posterSrc]) if (s && !out.includes(s)) out.push(s)
    return out
  }, [shots, backdropSrc, posterSrc])
  const current = (shots.length ? shots[shots.length - 1] : '') || backdropSrc || posterSrc || slides[0] || ''
  const ghost = backdropSrc || slides[0] || ''
  const fill = Math.max(0, Math.min(100, Math.round(pct)))
  const clip = `inset(0 ${(100 - fill).toFixed(1)}% 0 0)`

  return (
    <main className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-[#0e0d0b] text-paper">
      <div className="relative flex w-full max-w-[1560px] flex-col items-center px-4 sm:px-10">
        {/* 与页眉同一条字号 clamp、同一份镂空遮罩：字标大小在任何入口都完全一致 */}
        <div
          className="lf-load-word"
          style={{ ...WORD_MASK_STYLE, fontSize: 'clamp(3.2rem, min(17.6vw, 46vh), 19rem)' }}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fill}
          aria-label={title || 'Lumenframe'}
        >
          {ghost && <img src={ghost} alt="" aria-hidden="true" draggable={false} className="lf-load-ghost" />}
          <div className="lf-load-fill" style={{ clipPath: clip, WebkitClipPath: clip }}>
            {slides.map((src) => (
              <img
                key={src}
                src={src}
                alt=""
                aria-hidden="true"
                draggable={false}
                decoding="async"
                className="lf-load-shot"
                style={{ opacity: src === current ? 1 : 0 }}
              />
            ))}
          </div>
          {!error && fill > 0 && fill < 100 && (
            <span className="lf-load-edge" aria-hidden="true" style={{ left: `${fill}%` }} />
          )}
        </div>

        {(title || year) && (
          <p className="mt-4 line-clamp-2 max-w-[86%] text-center text-[10px] uppercase leading-relaxed tracking-[0.22em] text-paper/75 sm:line-clamp-1 sm:text-[11px] sm:tracking-[0.34em]">
            {title}{year ? ` · ${year}` : ''}
          </p>
        )}

        {error ? (
          <div className="mt-6 flex flex-col items-center gap-4">
            <p className="max-w-[80vw] text-center text-xs tracking-[0.08em] text-red-300">{error}</p>
            <div className="flex items-center gap-3">
              {onRetry && (
                <button type="button" onClick={onRetry} className="lf-preload-btn">
                  {t('loading.retry')}
                </button>
              )}
              {onBack && (
                <button type="button" onClick={onBack} className="lf-preload-btn lf-preload-btn--ghost">
                  {t('common.back')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-[10px] uppercase tracking-[0.3em] text-paper/40 tabular-nums">
            {label} · {String(fill).padStart(2, '0')}%
          </p>
        )}
      </div>
    </main>
  )
}
