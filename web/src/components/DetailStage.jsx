import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiUrl, apiUrlWithLang, posterFor, posterUrl, tvImageUrl, FILMGRAB_BASE } from '../api'
import { useI18n } from '../i18n'
import { personUrl } from '../routes'
import { metacriticTier, tomatometerTier, popcornTier } from '../ratingStyle'
import NavLink from './NavLink'
import { ExpandAllContext } from './CollapsibleSection'
import { SharePickContext } from '../sharePick'
import { getPendingDetailScroll } from '../posterFlight'
import {
  useShareCard,
  useMyRating,
  useShowMyRating,
  useShareRatio,
  useMyJournal,
  useSheetDeck,
  SharePreview,
  ShareRatio,
  ShareRating,
  ShareJournal,
  ShareSheetDeck,
  ShareActions,
  SHARE_VARIANTS,
} from './ShareSheet'

// 详情页：一屏铺开的左右两栏舞台（中间不放分隔线），两栏各自带可见细滚动条、内部纵向滚动。
// 右半栏（移动端排在最前）：大号海报在栏内水平居中 → 片名信息 → 带品牌徽章的评分行
//   → 简介全文、credits & specs、starring 直角方形头像全部完整展开，不截断、不留底部空当。
// 左半栏：各板块竖向依次排开并完整展开（剧照横向滚动带 → 海报横向滚动带 → FilmGrab 剧照 →
//   预告与观看 → 相似影片 → 分集/播放源/下载/卡片工坊），不设「More」入口，也不弹抽屉。
// 两半栏水平内边距完全一致；每行网格/弹性布局的 gap 统一，推荐不足 6 张时等宽拉伸铺满整行。

function BlockHead({ label, count }) {
  return (
    <div className="flex h-5 items-center gap-3">
      <span className="text-[10px] uppercase tracking-[0.34em] text-paper/65">{label}</span>
      {count > 0 && <span className="text-[10px] tabular-nums text-paper/35">{count}</span>}
    </div>
  )
}

function StageCredit({ id, name, source, onLookup, children }) {
  const cls = 'text-paper/90 underline decoration-paper/20 underline-offset-2 transition hover:text-paper hover:decoration-paper/60'
  if (source === 'tmdb' && id) {
    return <NavLink to={personUrl(id, name)} className={cls}>{children}</NavLink>
  }
  return (
    <button type="button" onClick={() => onLookup({ id, name, source })} className={cls}>
      {children}
    </button>
  )
}

// ---- 评分媒体真实官方 SVG 图标（来自 Simple Icons 官方矢量包，存于 public/icons/） ----
function RatingIconBadge({ src, alt, value, suffix }) {
  return (
    <span className="lf-rate-badge" title={alt}>
      <img src={src} alt={alt} className="lf-rate-icon" />
      <span className="lf-rate-value text-paper">
        {value}{suffix || ''}
      </span>
    </span>
  )
}

// 主演：直角方形照片 + 完整名字（最多自然换行，不省略）
function CastAvatar({ person, isTv, onLookup, onOpenPerson, fromTitle, index }) {
  const [failed, setFailed] = useState(false)
  const src = person.profile_path
    ? posterUrl(person.profile_path, 'w185')
    : person.image
      ? tvImageUrl(person.image)
      : null
  const inner = (
    <>
      <span className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-md bg-paper/10 ring-1 ring-paper/15 transition group-hover:ring-paper/40">
        {src && !failed ? (
          <img
            src={src}
            alt={person.name}
            data-lf-person-avatar={person.id || undefined}
            loading="lazy"
            crossOrigin="anonymous"
            onError={() => setFailed(true)}
            className="h-full w-full object-cover object-[50%_20%] transition duration-500 group-hover:scale-105"
          />
        ) : (
          <span className="text-lg text-paper/50">{(person.name || '?').slice(0, 1)}</span>
        )}
      </span>
      <span className="mt-2 block text-xs font-medium leading-[1.25] text-paper/90">
        {person.name}
      </span>
      {person.character && (
        <span className="mt-0.5 block text-[11px] leading-tight text-paper/45">{person.character}</span>
      )}
    </>
  )
  const cls = 'group block w-full text-left transition hover:opacity-90'
  if (person.id && !isTv) {
    // 应用内打开人物页 + 头像共享元素转场；没有回调时退回新标签页
    if (onOpenPerson) {
      return (
        <button
          type="button"
          key={index}
          onClick={(e) => {
            const sourceEl = e.currentTarget.querySelector('img')
            onOpenPerson(person, {
              src,
              sourceEl,
              origin: 'starring',
              fromTitle,
              profilePath: person.profile_path || null,
              keepPrevOrigin: true,
            })
          }}
          className={cls}
        >
          {inner}
        </button>
      )
    }
    return <NavLink key={index} to={personUrl(person.id, person.name)} className={cls}>{inner}</NavLink>
  }
  return (
    <button type="button" key={index} onClick={() => onLookup({ id: person.id, name: person.name, source: 'tvmaze' })} className={cls}>
      {inner}
    </button>
  )
}

function TrailerBlock({ movie }) {
  const { t } = useI18n()
  const isTv = movie.kind === 'tv'
  const [status, setStatus] = useState('loading')
  const [trailer, setTrailer] = useState(null)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    let alive = true
    setStatus('loading')
    setTrailer(null)
    setPlaying(false)
    if (isTv && movie.trailerId) {
      setTrailer({ videoId: movie.trailerId, title: movie.title, official: true })
      setStatus('done')
      return undefined
    }
    const timer = setTimeout(() => {
      const url = isTv
        ? `${FILMGRAB_BASE}/trailer?movie=${encodeURIComponent(movie.title)}&year=${encodeURIComponent(movie.year || '')}`
        : apiUrl(`/api/trailer/${movie.id}`)
      fetch(url)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() })
        .then((data) => {
          if (!alive) return
          setTrailer(data.videoId ? data : false)
          setStatus('done')
        })
        .catch(() => { if (alive) setStatus('error') })
    }, 0)
    return () => { alive = false; clearTimeout(timer) }
  }, [movie.id, isTv, movie.title, movie.year, movie.trailerId])

  return (
    <div className="min-w-0 flex-1">
      <BlockHead label={t('trailer.title')} />
      <div className="mt-4 aspect-video w-full overflow-hidden bg-black/40 ring-1 ring-paper/15">
        {playing && trailer ? (
          <iframe
            className="h-full w-full"
            src={`https://www.youtube.com/embed/${trailer.videoId}?autoplay=1&rel=0`}
            title={trailer.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        ) : trailer ? (
          <button
            type="button"
            onClick={() => setPlaying(true)}
            aria-label={t('trailer.play')}
            className="group relative block h-full w-full"
          >
            <img
              src={`https://i.ytimg.com/vi/${trailer.videoId}/hqdefault.jpg`}
              alt={trailer.title}
              className="h-full w-full object-cover opacity-85 transition duration-500 group-hover:opacity-100"
            />
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full border border-paper/80 bg-ink/35 text-paper transition duration-300 group-hover:scale-105 group-hover:bg-paper group-hover:text-ink">
                <svg viewBox="0 0 24 24" className="ml-0.5 h-4 w-4" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7L8 5Z" /></svg>
              </span>
            </span>
          </button>
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-paper/45">
            {status === 'loading' ? t('trailer.loading') : status === 'error' ? t('trailer.error') : t('trailer.notFound')}
          </div>
        )}
      </div>
      {trailer && (
        <div className="mt-2 flex items-center justify-between text-[11px] text-paper/45">
          <span>{trailer.official ? t('trailer.official') : ''}</span>
          <a
            href={`https://www.youtube.com/watch?v=${encodeURIComponent(trailer.videoId)}`}
            target="_blank"
            rel="noreferrer"
            className="underline-offset-2 transition hover:text-paper hover:underline"
          >
            {t('trailer.openYouTube')}
          </a>
        </div>
      )}
    </div>
  )
}

const TYPE_ORDER = ['sub', 'free', 'rent', 'buy', 'tve']
function typeLabel(type, t) {
  return ({
    sub: t('whereToWatch.streaming'),
    free: t('whereToWatch.free'),
    rent: t('whereToWatch.rent'),
    buy: t('whereToWatch.buy'),
    tve: t('whereToWatch.tv'),
  })[type] || type
}

function WatchList({ movie }) {
  const { t } = useI18n()
  const isTv = movie.kind === 'tv'
  const [status, setStatus] = useState('loading')
  const [sources, setSources] = useState([])

  useEffect(() => {
    let alive = true
    setStatus('loading')
    setSources([])
    if (isTv ? !movie.imdb_id : !movie.id) { setStatus('done'); return undefined }
    const url = isTv ? apiUrl(`/api/watch/tv/${movie.imdb_id}`) : apiUrl(`/api/watch/${movie.id}`)
    const timer = setTimeout(() => {
      fetch(url)
        .then((r) => { if (!r.ok) throw new Error(); return r.json() })
        .then((data) => { if (!alive) return; setSources(data.sources || []); setStatus('done') })
        .catch(() => { if (alive) setStatus('error') })
    }, 0)
    return () => { alive = false; clearTimeout(timer) }
  }, [isTv, movie.id, movie.imdb_id])

  const grouped = TYPE_ORDER
    .map((type) => ({ type, items: sources.filter((s) => s.type === type) }))
    .filter((g) => g.items.length > 0)

  return (
    <div className="w-full shrink-0 sm:w-56">
      <BlockHead label={t('whereToWatch.title')} count={sources.length} />
      <div className="mt-4">
        {status === 'loading' && <p className="text-xs text-paper/45">{t('whereToWatch.checking')}</p>}
        {status === 'error' && <p className="text-xs text-paper/45">{t('whereToWatch.error')}</p>}
        {status === 'done' && sources.length === 0 && <p className="text-xs text-paper/45">{t('whereToWatch.noAvail')}</p>}
        {grouped.slice(0, 3).map((g) => (
          <div key={g.type} className="mb-3 last:mb-0">
            <p className="mb-1 text-[10px] uppercase tracking-[0.24em] text-paper/40">{typeLabel(g.type, t)}</p>
            {g.items.slice(0, 3).map((s, i) => (
              <a
                key={`${s.name}-${i}`}
                href={s.webUrl || '#'}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between gap-2 border-b border-paper/10 py-1.5 text-xs text-paper/85 transition hover:border-paper/40 hover:text-paper"
              >
                <span className="truncate">{s.name}</span>
                {s.price != null && <span className="shrink-0 text-[11px] text-paper/40">${s.price}</span>}
              </a>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

// 相似影片：桌面端 flex 等宽拉伸（5 部就 5 列铺满整行，右侧不留空位，gap 统一）；
// 移动端用横向滚动带浏览全部。
function SimilarRow({ movie, onOpenTitle }) {
  const { t } = useI18n()
  const isTv = movie.kind === 'tv'
  const [items, setItems] = useState(null)

  useEffect(() => {
    let alive = true
    setItems(null)
    const url = isTv ? apiUrl(`/api/similar/tv/${movie.id}`) : apiUrlWithLang(`/api/similar/${movie.id}`)
    fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((data) => {
        if (!alive) return
        const list = (data.results || data.similar || data.items || [])
          .map((m) => {
            if (isTv) {
              const id = m.tvmaze_id ?? m.id
              const thumb = m.poster_path ? posterUrl(m.poster_path, 'w342') : m.tvPoster ? tvImageUrl(m.tvPoster) : null
              return { ...m, id, kind: 'tv', _poster: thumb }
            }
            const thumb = m.poster_path ? posterUrl(m.poster_path, 'w342') : null
            return { ...m, id: m.tmdb_id ?? m.id, kind: 'movie', _poster: thumb }
          })
          .filter((m) => m.id && m._poster)
        setItems(list)
      })
      .catch(() => { if (alive) setItems([]) })
  }, [isTv, movie.id])

  const shown = (items || []).slice(0, 6)

  return (
    <div>
      <BlockHead label={t('detail.recommendations')} count={items?.length || 0} />
      {items === null ? (
        <div className="mt-4 flex gap-4 overflow-hidden">
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className={`aspect-[2/3] w-28 flex-none animate-pulse bg-paper/10 sm:w-auto sm:flex-1 ${i > 2 ? 'hidden sm:block' : ''}`} />)}
        </div>
      ) : items.length === 0 ? (
        <p className="mt-4 text-xs text-paper/45">{t('alsoLiked.empty')}</p>
      ) : (
        <div className="lf-scroll-x mt-4 flex gap-3 overflow-x-auto pb-3 sm:gap-4 sm:overflow-visible sm:pb-0">
          {shown.map((m) => {
            const poster = m._poster
            return (
              <button
                key={m.id}
                type="button"
                onClick={(e) => {
                  const sourceEl = e.currentTarget.querySelector('img')
                  onOpenTitle?.({ ...m, kind: isTv ? 'tv' : 'movie' }, { posterSrc: poster, sourceEl, origin: 'similar' })
                }}
                className={`group w-28 flex-none text-left ${
                  shown.length === 1
                    ? 'sm:w-[8.5rem] sm:flex-none'
                    : 'sm:w-auto sm:flex-1'
                }`}
              >
                <img
                  src={poster}
                  alt={m.title}
                  crossOrigin="anonymous"
                  className="aspect-[2/3] w-full object-cover ring-1 ring-paper/10 transition duration-500 group-hover:ring-paper/50"
                />
                <span className="mt-2 block text-xs leading-snug text-paper/85">{m.title}</span>
                {m.year && <span className="mt-0.5 block text-[11px] text-paper/45">{m.year}</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default function DetailStage({
  movie,
  error,
  posterSrc,
  ratings,
  specs,
  specsLoading,
  posters,
  backdrops,
  imagesLoading,
  setActivePoster,
  setActiveBackdrop,
  onBack,
  onShare,
  shareMode = false,
  cardImage = null,
  onSelectCardImage,
  cardPosterSrc,
  onLookupPerson,
  onOpenPerson,
  onOpenTitle,
  sheets = {},
  className = '',
}) {
  const { t } = useI18n()
  const galleryRef = useRef(null)
  const posterPaneRef = useRef(null)
  // 宽屏（>= lg）双栏舞台强制各折叠板块初始展开；窄屏整页滚动流恢复用户按需点开的折叠态，
  // 避免几十张剧照墙、几十个播放源与种子/字幕链接把移动端页面撑成上万像素长卷
  const [isWideStage, setIsWideStage] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 1024))
  useEffect(() => {
    const onResize = () => setIsWideStage(window.innerWidth >= 1024)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // 挂载时的页面标识：只有初次挂载才套用外部还原的滚动位置（从人物页返回时），
  // 之后切影片 / 切分享模式都归零。用 state 固定初值，StrictMode 双执行 effect 也是幂等的。
  const [initialKey] = useState(() => `${movie?.id ?? ''}:${shareMode ? 1 : 0}`)

  // 切换影片时归零左右两栏滚动位置与横向图带位置（layout effect 保证新快照归零）；
  // 从人物页返回的共享元素转场则还原两栏滚动 —— 头像要在新快照的视口里才能飞回来。
  useLayoutEffect(() => {
    const key = `${movie?.id ?? ''}:${shareMode ? 1 : 0}`
    const target = key === initialKey ? getPendingDetailScroll() : null
    if (posterPaneRef.current) posterPaneRef.current.scrollTop = target?.poster || 0
    if (galleryRef.current) {
      galleryRef.current.scrollTop = target?.gallery || 0
      galleryRef.current.querySelectorAll('.lf-scroll-x').forEach((el) => { el.scrollLeft = 0 })
    }
    // 窄屏（< lg）下整页跟随 window 自然纵向滚动：切片/进入分享时回到顶部，从人物页返回时保留外部还原位置
    if (!target && window.innerWidth < 1024) window.scrollTo(0, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movie?.id, shareMode])

  // 鼠标悬停在剧照 / 海报横向图带上滚轮 → 横向滚动该图带，不带动整栏上下滚；
  // 推到最左或最右尽头后自动交还给纵向滚动。
  useEffect(() => {
    const pane = galleryRef.current
    if (!pane) return undefined
    const onWheel = (e) => {
      const target = e.target
      const strip = target && target.closest ? target.closest('.lf-scroll-x') : null
      if (!strip) return
      const max = strip.scrollWidth - strip.clientWidth
      if (max <= 1) return
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!delta) return
      if ((delta < 0 && strip.scrollLeft <= 0) || (delta > 0 && strip.scrollLeft >= max - 1)) return
      e.preventDefault()
      strip.scrollLeft = Math.max(0, Math.min(max, strip.scrollLeft + delta * 1.4))
    }
    pane.addEventListener('wheel', onWheel, { passive: false })
    return () => pane.removeEventListener('wheel', onWheel)
  }, [movie?.id, shareMode])

  // 个人评分（0–10，本机存储）：同时驱动左栏评分控件与分享卡片最末一行
  const myRating = useMyRating(movie)
  // 评分卡是否并入个人评分一行（开关在评分面板下方）
  const showMyRating = useShowMyRating()
  // 分享卡片比例（默认比例 / 1024×1220，作用于所有卡片样式）
  const shareRatio = useShareRatio()
  // 观影手记（一句话短评 + 观看日期，本机存储）
  const journal = useMyJournal(movie)
  // 接触印样槽位（张数 / 替换 / 拖动排序）
  const sharePosterSrc = cardPosterSrc || posterSrc
  const sheetDeck = useSheetDeck({ movie, cardImage, backdrops })

  // 分享卡片样式轮播：评分卡 → 剧照一句话 → 接触印样 → 演职信息 → 观影手记 → 字标海报（固定最后）
  const [variantIndex, setVariantIndex] = useState(0)
  useEffect(() => { setVariantIndex(0) }, [movie?.id])
  useEffect(() => { if (!shareMode) setVariantIndex(0) }, [shareMode])
  const variant = SHARE_VARIANTS[variantIndex] || SHARE_VARIANTS[0]

  // 分享卡面状态（固定 2:3 / 个人评分入卡 / 卡片样式 / 导出），画布渲染在左栏预览
  const share = useShareCard({
    movie,
    ratings,
    posterSrc: sharePosterSrc,
    cardImage,
    myRating: myRating.score,
    variant,
    ratio: shareRatio.ratio,
    active: shareMode,
    backdrops,
    sheetDeck,
    journal,
    showMyRating: showMyRating.on,
  })

  // 分享模式下：Esc 收回分享控件；← / → 切换分享卡片样式
  useEffect(() => {
    if (!shareMode) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') onShare?.()
      else if (e.key === 'ArrowLeft') setVariantIndex((i) => Math.max(0, i - 1))
      else if (e.key === 'ArrowRight') setVariantIndex((i) => Math.min(SHARE_VARIANTS.length - 1, i + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shareMode, onShare])

  // 评分徽章行自适应单行：同步测量自然总宽，放不下时通过 --lf-rate-scale 等比缩小图标/分数/间距。
  // 图标宽、内外间距、字号均为 scale 的线性函数，(avail - 2) / total 可严格保证缩放后不超过可用宽度。
  const ratingsRowRef = useRef(null)
  useLayoutEffect(() => {
    const row = ratingsRowRef.current
    if (!row) return undefined
    const fit = () => {
      const avail = row.clientWidth
      if (!avail) return
      row.style.setProperty('--lf-rate-scale', '1')
      const cs = window.getComputedStyle(row)
      const gap = parseFloat(cs.columnGap || cs.gap) || 0
      const items = Array.from(row.children)
      let total = 0
      items.forEach((el, i) => {
        total += el.getBoundingClientRect().width
        if (i > 0) total += gap
      })
      const scale = total > avail - 2 ? Math.min(1, (avail - 2) / total) : 1
      row.style.setProperty('--lf-rate-scale', String(scale))
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(row)
    // .lf-share-pane 在 lg 断点切换分栏宽时有 560ms width 过渡，过渡结束后再兜底校准一次
    let settleTimer = 0
    const onResize = () => {
      fit()
      clearTimeout(settleTimer)
      settleTimer = setTimeout(fit, 600)
    }
    window.addEventListener('resize', onResize)
    if (document.fonts?.ready) document.fonts.ready.then(fit).catch(() => {})
    return () => {
      ro.disconnect()
      clearTimeout(settleTimer)
      window.removeEventListener('resize', onResize)
    }
  }, [movie?.id, movie?.kind, movie?.rating, ratings?.imdb, ratings?.metacritic, ratings?.rotten_tomatoes, ratings?.popcornmeter])

  if (!movie) {
    return (
      <section className={`relative flex h-[100svh] w-full flex-col overflow-hidden bg-ink text-paper ${className}`}>
        <div className="film-grain absolute inset-0" />
        <div className="relative z-10 flex h-full items-center gap-10 px-8 pt-20">
          <div className="aspect-[2/3] h-64 shrink-0 animate-pulse bg-paper/10" />
          <div className="w-full max-w-md space-y-4">
            <div className="h-8 w-3/4 animate-pulse bg-paper/10" />
            <div className="h-3 w-40 animate-pulse bg-paper/10" />
            <div className="h-16 w-full animate-pulse bg-paper/10" />
          </div>
        </div>
        {error && <p className="relative z-10 px-8 pb-6 text-sm text-red-300">{error}</p>}
      </section>
    )
  }

  const isTv = movie.kind === 'tv'
  const title = movie.title
  const poster = posterSrc || posterFor(movie, 'w342')
  const backdropSrc = movie.backdrop_path
    ? posterUrl(movie.backdrop_path, 'w1280')
    : backdrops?.[0]?.file_path
      ? posterUrl(backdrops[0].file_path, 'w1280')
      : null
  const yearLabel = isTv ? (movie.yearRange || movie.year) : movie.year

  const metaBits = []
  if (yearLabel) metaBits.push(yearLabel)
  if (!isTv && movie.runtime > 0) metaBits.push(`${Math.floor(movie.runtime / 60)}h ${movie.runtime % 60}m`)
  if (isTv && movie.status) metaBits.push(movie.status)
  if (isTv && movie.seasonsCount != null) metaBits.push(`${movie.seasonsCount} ${movie.seasonsCount === 1 ? t('common.season') : t('common.seasons')}`)
  if (movie.genres?.length) metaBits.push(movie.genres.join(' / '))

  // credits & specs 全部完整展开（不 slice 截断、不 line-clamp）
  const specRows = []
  const creditLink = (id, name, source) => (
    <StageCredit id={id} name={name} source={source} onLookup={onLookupPerson}>{name}</StageCredit>
  )
  if (isTv && movie.creators?.length) {
    specRows.push({ label: t('stage.creator'), node: movie.creators.join(', ') })
  }
  if (movie.credits?.director) {
    specRows.push({
      label: t('detail.director'),
      node: creditLink(movie.credits.directorId, movie.credits.director, movie.credits.directorId ? 'tmdb' : 'tvmaze'),
    })
  }
  if (movie.credits?.writers?.length > 0) {
    specRows.push({
      label: t('detail.writers'),
      node: movie.credits.writers.map((n, i) => (
        <span key={`${n}-${i}`}>
          {i > 0 && <span className="text-paper/35">, </span>}
          {creditLink(movie.credits.writerIds?.[i], n, movie.credits.writerIds?.[i] ? 'tmdb' : 'tvmaze')}
        </span>
      )),
    })
  }
  if (movie.credits?.dop) {
    specRows.push({ label: t('stage.dopLabel'), node: movie.credits.dop })
  }
  if (specs?.cameras?.length) specRows.push({ label: t('detail.camera'), node: specs.cameras.join(', ') })
  if (specs?.lenses?.length) specRows.push({ label: t('detail.lenses'), node: specs.lenses.join(', ') })
  if (specs?.aspectRatios?.length) specRows.push({ label: t('detail.aspectRatio'), node: specs.aspectRatios.join(', ') })
  if (specs?.negativeStocks?.length) specRows.push({ label: t('detail.negative'), node: specs.negativeStocks.join(', ') })
  if (specs?.processes?.length) specRows.push({ label: t('detail.process'), node: specs.processes.join(', ') })
  if (ratings?.awards) specRows.push({ label: t('detail.awards'), node: ratings.awards, wide: true })

  const altPosters = posters.filter((p) => p.file_path !== movie.poster_path)
  // 分享模式的海报带补上主海报，方便切回默认卡面图
  const posterList = shareMode && movie.poster_path && !altPosters.some((p) => p.file_path === movie.poster_path)
    ? [{ file_path: movie.poster_path }, ...altPosters]
    : altPosters
  const allStills = backdrops || []
  const cast = movie.credits?.cast || []
  const overviewText = movie.overview || ''

  const hasBrandRatings = (typeof movie.rating === 'number' && !isTv) || ratings?.imdb != null || ratings?.metacritic != null || ratings?.rotten_tomatoes != null || ratings?.popcornmeter != null || (typeof movie.rating === 'number' && isTv)

  const expandIcon = (
    <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  )

  // 统一的左右内边距：左右两栏在所有断点上使用完全相同的横向 padding
  const panePadding = 'px-6 sm:px-10 xl:px-12'

  // 单个可横向滚动的图片项：普通状态点击直接打开高清大图预览；
  // 分享模式下点击切换 ON CARD（选作卡面图）。
  // 接触印样（sheet）下：ON CARD 标记代表「已经在印样里」；先在左侧选中一格，
  // 再点右侧任意图即可替换那一格，不再弹下方的 Replace Frame 面板。
  const sheetMode = shareMode && variant === 'sheet'
  const sheetSlotHas = (item, full, isStill) => {
    if (!sheetMode) return false
    return (sheetDeck.slots || []).some((s) => {
      if (!s) return false
      if (s.source === 'card') return cardImage === full
      if (s.source === 'backdrop') return !!item.file_path && s.path === item.file_path
      if (s.source === 'poster') return !isStill && !!item.file_path && item.file_path === movie?.poster_path
      if (s.source === 'image') return (!!item.file_path && s.path === item.file_path) || s.src === full
      return false
    })
  }
  const galleryItem = (item, isStill, i) => {
    const thumb = posterUrl(item.file_path, isStill ? 'w780' : 'w342')
    const full = posterUrl(item.file_path, isStill ? 'w1280' : 'w780')
    const inSheet = sheetSlotHas(item, full, isStill)
    const isSelected = sheetMode ? inSheet : shareMode && cardImage === full
    const onPick = () => {
      if (shareMode) {
        if (sheetMode && sheetDeck.picking != null) {
          // 替换左侧选中的那一格：剧照/背景图存路径，海报存可用的全尺寸地址
          const option = isStill
            ? { key: `bd:${item.file_path}`, source: 'backdrop', path: item.file_path }
            : { key: `img:${full}`, source: 'image', src: full, path: item.file_path || null }
          sheetDeck.replaceSlot(sheetDeck.picking, option)
          sheetDeck.setPicking(null)
          return
        }
        if (sheetMode && inSheet) return
        onSelectCardImage?.(isSelected ? null : full)
      } else if (isStill) setActiveBackdrop(full)
      else setActivePoster(full)
    }
    return (
      <div
        key={item.file_path || i}
        className={`group relative w-auto shrink-0 overflow-hidden bg-paper/5 ${
          isStill ? 'aspect-video h-36 sm:h-44 lg:h-52' : 'aspect-[2/3] h-44 sm:h-48 lg:h-52'
        } ${isSelected ? 'ring-2 ring-inset ring-paper' : ''}`}
      >
        <button
          type="button"
          onClick={onPick}
          aria-label={
            shareMode
              ? (isSelected ? t('common.onCard') : isStill ? t('detail.useThisBackdropOnCard') : t('detail.useThisPosterOnCard'))
              : isStill ? t('detail.previewBackdrop') : t('detail.previewPoster')
          }
          aria-pressed={shareMode ? isSelected : undefined}
          className="absolute inset-0 block h-full w-full"
        >
          <img src={thumb} alt="" crossOrigin="anonymous" loading="lazy" className="h-full w-full object-cover transition duration-700 group-hover:scale-105" />
        </button>
        {shareMode ? (
          <span
            className={`pointer-events-none absolute bottom-2 left-2 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.18em] transition ${
              isSelected
                ? 'bg-paper text-ink opacity-100'
                : 'bg-ink/80 text-paper opacity-0 group-hover:opacity-100'
            }`}
          >
            {t('common.onCard')}
          </span>
        ) : (
          <span className="pointer-events-none absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-ink/60 text-paper opacity-0 transition duration-300 group-hover:opacity-100">
            {expandIcon}
          </span>
        )}
      </div>
    )
  }

  // 右栏画廊：分享模式下只保留可选作卡面图的板块（剧照 / 海报 / FilmGrab 截图），
  // 预告、推荐、分集、播放源、下载等板块在分享状态下隐藏。
  // Provider 把印样选格上下文传给内部挂载的 FilmGrabShots（ON CARD 标记 / 点击替换目标格）
  const sharePickValue = sheetMode
    ? {
        picking: sheetDeck.picking,
        isOnCard: (src) => (sheetDeck.slots || []).some((s) => (
          s && ((s.source === 'card' && cardImage === src) || (s.source === 'image' && s.src === src))
        )),
        pick: (src) => {
          if (sheetDeck.picking == null) return false
          sheetDeck.replaceSlot(sheetDeck.picking, { key: `img:${src}`, source: 'image', src, path: null })
          sheetDeck.setPicking(null)
          return true
        },
      }
    : null
  const gallerySections = (
    <SharePickContext.Provider value={sharePickValue}>
    <ExpandAllContext.Provider value={isWideStage}>
      {/* 1. 剧照：横向滚动带（放大版，与下方推荐卡片同量级），鼠标悬停滚轮横向滚 */}
      <div data-section="stills">
        <BlockHead label={t('detail.backdrops')} count={allStills.length} />
        {imagesLoading ? (
          <div className="mt-4 flex gap-4">
            {[0, 1, 2].map((i) => <div key={i} className="aspect-video h-36 w-auto shrink-0 animate-pulse bg-paper/10 sm:h-44 lg:h-52" />)}
          </div>
        ) : allStills.length > 0 ? (
          <div className="lf-scroll-x mt-4 flex gap-4 overflow-x-auto pb-3">
            {allStills.map((b, i) => galleryItem(b, true, i))}
          </div>
        ) : (
          <p className="mt-4 text-xs text-paper/40">{t('detail.noBackdrops')}</p>
        )}
      </div>

      {/* 2. 海报：横向滚动带（放大版） */}
      {(posterList.length > 0 || imagesLoading) && (
        <div className="mt-8" data-section="posters">
          <BlockHead label={t('detail.posters')} count={posterList.length} />
          {imagesLoading ? (
            <div className="mt-4 flex gap-4">
              {[0, 1, 2, 3, 4].map((i) => <div key={i} className="aspect-[2/3] h-44 w-auto shrink-0 animate-pulse bg-paper/10 sm:h-48 lg:h-52" />)}
            </div>
          ) : (
            <div className="lf-scroll-x mt-4 flex gap-4 overflow-x-auto pb-3">
              {posterList.map((p, i) => galleryItem(p, false, i))}
            </div>
          )}
        </div>
      )}

      {/* 3. FilmGrab 高清剧照墙 */}
      {sheets.filmGrab?.node && (
        <div className="stage-embed mt-8" data-section="filmgrab">
          {sheets.filmGrab.node}
        </div>
      )}

      {!shareMode && (
        <>
          {/* 4. 预告与观看 */}
          <div className="mt-8 flex flex-col gap-6 sm:flex-row sm:items-start" data-section="watch">
            <TrailerBlock movie={movie} />
            <WatchList movie={movie} />
          </div>

          {/* 5. 相似影片（等宽铺满整行，gap 一致） */}
          <div className="mt-8" data-section="similar">
            <SimilarRow movie={movie} onOpenTitle={onOpenTitle} />
          </div>

          {/* 6. 剧集分集（TV） */}
          {isTv && sheets.episodes?.node && (
            <div className="stage-embed mt-8" data-section="episodes">
              {sheets.episodes.node}
            </div>
          )}

          {/* 7. 在线播放源（展开即开始检索） */}
          {sheets.play?.node && (
            <div className="stage-embed mt-8" data-section="play">
              {sheets.play.node}
            </div>
          )}

          {/* 8. 下载资源（展开显示） */}
          {sheets.torrents?.node && (
            <div className="stage-embed mt-8" data-section="torrents">
              {sheets.torrents.node}
            </div>
          )}
        </>
      )}
    </ExpandAllContext.Provider>
    </SharePickContext.Provider>
  )

  return (
    <section className={`relative min-h-[100svh] w-full overflow-x-clip bg-ink text-paper lg:h-[100svh] lg:overflow-hidden ${className}`}>
      {/* 剧照背景：窄屏铺在首屏顶部并向下渐隐进纯墨黑底，下方长内容干净不花；桌面铺满整屏 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[108svh] overflow-hidden lg:inset-0 lg:h-auto">
        {backdropSrc ? (
          <img src={backdropSrc} alt="" className="hero-kenburns h-full w-full object-cover opacity-80" style={{ objectPosition: 'center 35%' }} />
        ) : poster ? (
          <img src={poster} alt="" className="h-full w-full scale-110 object-cover opacity-25 blur-2xl" />
        ) : null}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(20,19,16,0.86)_0%,rgba(20,19,16,0.78)_48%,rgba(20,19,16,0.96)_88%,#141310_100%)] lg:hidden" />
        <div className="absolute inset-0 hidden bg-[linear-gradient(90deg,rgba(20,19,16,0.88)_0%,rgba(20,19,16,0.86)_44%,rgba(20,19,16,0.9)_60%,rgba(20,19,16,0.94)_100%)] lg:block" />
        <div className="absolute inset-0 hidden bg-[linear-gradient(180deg,rgba(20,19,16,0.82)_0%,rgba(20,19,16,0.35)_28%,rgba(20,19,16,0.5)_72%,rgba(20,19,16,0.94)_100%)] lg:block" />
        <div className="film-grain absolute inset-0" />
      </div>

      {/* 窄屏：整页一条自然纵向滚动流；lg 及以上：左右两栏各自独立滚动的舞台 */}
      <div className="relative z-10 flex flex-col pt-16 sm:pt-[72px] lg:h-full lg:flex-row">
        {/* ================= 主信息栏：Back/Share + 海报 + 片名/评分/简介/主创/主演 ================= */}
        <div
          ref={posterPaneRef}
          data-pane="poster"
          className={`lf-scroll-y lf-share-pane order-1 w-full pt-3 pb-8 sm:pt-4 lg:h-full lg:min-h-0 lg:shrink-0 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-10 lg:pt-5 ${shareMode ? 'lg:w-[58%]' : 'lg:w-[42%]'} ${panePadding}`}
        >
          {/* 顶行：Back + Share（h-5，与右栏首个 BlockHead 同高同基线）；Share 为模式开关，激活后反白 */}
          <div className="flex h-5 items-center justify-between">
            <button
              type="button"
              onClick={onBack}
              className="group inline-flex h-5 items-center gap-2 text-[10px] uppercase leading-5 tracking-[0.28em] text-paper/60 transition hover:text-paper"
            >
              <svg className="h-3 w-3 transition group-hover:-translate-x-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="19" y1="12" x2="5" y2="12" /><polyline points="12 19 5 12 12 5" />
              </svg>
              {t('detail.back')}
            </button>
            <button
              type="button"
              onClick={onShare}
              aria-pressed={shareMode}
              className={`inline-flex h-5 items-center gap-1.5 text-[10px] uppercase leading-5 tracking-[0.28em] transition ${
                shareMode ? 'bg-paper px-2 text-ink' : 'text-paper/60 hover:text-paper'
              }`}
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 16V4" /><polyline points="7 9 12 4 17 9" /><path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
              </svg>
              {t('detail.share')}
            </button>
          </div>

          {shareMode ? (
            /* 分享模式：最上方实时预览居中展示，评分标准常驻在下方，再往下是导出操作（整体左侧挤压过来） */
            <div
              key="share"
              className="lf-mode-swap mt-5 flex w-full flex-col gap-7"
              style={{ '--lf-swap-x': '-18px' }}
            >
              <SharePreview
                share={share}
                variantIndex={variantIndex}
                variantCount={SHARE_VARIANTS.length}
                onPrev={() => setVariantIndex((i) => Math.max(0, i - 1))}
                onNext={() => setVariantIndex((i) => Math.min(SHARE_VARIANTS.length - 1, i + 1))}
                deck={sheetDeck}
                ratio={shareRatio.ratio}
              />
              <ShareRatio ratio={shareRatio.ratio} onChange={shareRatio.set} variant={variant} />
              {variant === 'sheet' && (
                <ShareSheetDeck deck={sheetDeck} cardImage={cardImage} posterSrc={sharePosterSrc} />
              )}
              {variant === 'note' && <ShareJournal journal={journal} />}
              <ShareRating
                rating={myRating}
                showOnCard={showMyRating.on}
                onToggleShow={showMyRating.toggle}
              />
              <ShareActions
                share={share}
                cardImage={cardImage}
                onClearCardImage={() => onSelectCardImage?.(null)}
              />
            </div>
          ) : (
            /* 普通模式：内容从右侧回位（与分享模式对称的平滑过渡） */
            <div key="detail" className="lf-mode-swap" style={{ '--lf-swap-x': '18px' }}>
            <>
          {/* 大号海报：在左栏水平居中（mt-4 使海报顶边与右栏第一张剧照顶边对齐） */}
          <div className="mt-4 flex justify-center">
            {poster ? (
              <img
                src={poster}
                alt={title}
                data-lf-poster-target="1"
                className="aspect-[2/3] h-56 w-auto object-cover shadow-[0_32px_90px_rgba(0,0,0,0.7)] ring-1 ring-paper/20 sm:h-64 lg:h-[clamp(19rem,41svh,26rem)]"
              />
            ) : (
              <div className="aspect-[2/3] h-56 w-auto bg-paper/10 sm:h-64 lg:h-[clamp(19rem,41svh,26rem)]" />
            )}
          </div>

          {/* 海报下方：片名与元信息 */}
          <div className="mt-5 text-center">
            <h1 className="font-serif text-[clamp(1.65rem,2.3vw,2.55rem)] font-medium leading-[1.1] tracking-[0.01em] text-paper">
              {title}
            </h1>
            {movie.original_title && movie.original_title !== title && (
              <p className="mt-1.5 text-xs text-paper/45">{movie.original_title}</p>
            )}
            {metaBits.length > 0 && (
              <p className="mt-2.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[10px] uppercase leading-snug tracking-[0.22em] text-paper/55">
                {metaBits.map((b, i) => (
                  <span key={i} className="inline-flex items-center gap-2.5">
                    {i > 0 && <span className="text-paper/25">·</span>}
                    {b}
                  </span>
                ))}
              </p>
            )}
          </div>

          {/* 评分徽章行：IMDb / TMDB / Metacritic / 烂番茄 Tomatometer / 爆米花指数 Popcornmeter 官方 SVG 图标 */}
          {hasBrandRatings && (
            <div ref={ratingsRowRef} className="lf-rate-row mt-5 flex flex-nowrap items-center justify-center overflow-visible" data-block="ratings">
              {ratings?.imdb != null && <RatingIconBadge src="/icons/imdb.svg" alt="IMDb" value={Number(ratings.imdb).toFixed(1)} />}
              {typeof movie.rating === 'number' && !isTv && <RatingIconBadge src="/icons/tmdb.svg" alt="TMDB" value={movie.rating.toFixed(1)} />}
              {ratings?.metacritic != null && (
                <RatingIconBadge
                  src={metacriticTier(ratings.metacritic).icon}
                  alt="Metacritic"
                  value={ratings.metacritic}
                />
              )}
              {ratings?.rotten_tomatoes != null && (
                <RatingIconBadge
                  src={tomatometerTier(ratings.rotten_tomatoes).icon}
                  alt="Rotten Tomatoes Tomatometer"
                  value={ratings.rotten_tomatoes}
                  suffix="%"
                />
              )}
              {ratings?.popcornmeter != null && (
                <RatingIconBadge
                  src={popcornTier(ratings.popcornmeter).icon}
                  alt="Rotten Tomatoes Popcornmeter"
                  value={ratings.popcornmeter}
                  suffix="%"
                />
              )}
              {typeof movie.rating === 'number' && isTv && (
                <span className="lf-rate-badge text-paper/75" title="TVmaze">
                  <span className="lf-rate-tvmaze-label uppercase tracking-[0.18em]">TVmaze</span>
                  <span className="lf-rate-tvmaze-value font-semibold tabular-nums text-paper">{movie.rating.toFixed(1)}</span>
                </span>
              )}
            </div>
          )}

          {/* 简介：全文完整展示 */}
          {overviewText && (
            <div className="mt-6">
              <BlockHead label={t('stage.overview')} />
              <p className="mt-3 text-[13px] leading-relaxed text-paper/80">{overviewText}</p>
            </div>
          )}

          {/* Credits & Specs：完整展开 */}
          {(specRows.length > 0 || specsLoading) && (
            <div className="mt-6">
              <BlockHead label="Credits" />
              {specRows.length > 0 ? (
                <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3.5">
                  {specRows.map((r) => (
                    <div key={r.label} className={`min-w-0 ${r.wide ? 'col-span-2' : ''}`}>
                      <dt className="text-[9px] uppercase leading-tight tracking-[0.22em] text-paper/40">{r.label}</dt>
                      <dd className="mt-1 text-xs leading-relaxed text-paper/90">{r.node}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <div className="mt-3 space-y-2">
                  <div className="h-2.5 w-2/3 animate-pulse bg-paper/10" />
                  <div className="h-2.5 w-1/2 animate-pulse bg-paper/10" />
                </div>
              )}
            </div>
          )}

          {/* Starring：窄屏为一条紧凑横向头像带（不铺满一长串人脸墙）；lg 及以上 5 列网格铺满 */}
          {cast.length > 0 && (
            <div className="mt-7 lg:mt-6" data-block="starring">
              <BlockHead label={t('detail.starring')} count={cast.length} />
              <div className="lf-scroll-x mt-3 flex gap-3 overflow-x-auto pb-2 lg:grid lg:grid-cols-5 lg:gap-2.5 lg:overflow-visible lg:pb-0">
                {cast.map((p, idx) => (
                  <div key={`${p.id || p.name}-${idx}`} className="w-[88px] shrink-0 lg:w-auto">
                    <CastAvatar
                      index={idx}
                      person={p}
                      isTv={isTv}
                      onLookup={onLookupPerson}
                      onOpenPerson={onOpenPerson}
                      fromTitle={{ kind: movie.kind === 'tv' ? 'tv' : 'movie', id: movie.id }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
            </>
            </div>
          )}
        </div>

        {/* ================= 右半栏：分享模式被压回原左栏宽度，只留选图板块；普通模式为各板块 ================= */}
        <div
          ref={galleryRef}
          data-pane="gallery"
          className={`lf-scroll-y order-2 w-full min-w-0 pt-2 pb-28 sm:pt-4 lg:h-full lg:min-h-0 lg:flex-1 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-16 lg:pt-5 ${panePadding}`}
        >
          <div
            key={shareMode ? 'gallery-share' : 'gallery-detail'}
            className="lf-mode-swap"
            style={{ '--lf-swap-x': shareMode ? '18px' : '-18px' }}
          >
            {gallerySections}
          </div>
        </div>
      </div>
    </section>
  )
}
