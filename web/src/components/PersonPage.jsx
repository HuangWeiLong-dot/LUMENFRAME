import { useEffect, useState } from 'react'
import NavLink from './NavLink'
import { apiUrlWithLang, posterUrl } from '../api'
import { titleUrl, preopenTab, setTabUrl, closeTab } from '../routes'
import { setDocTitle, setTabTitle } from '../docTitle'
import { useI18n } from '../i18n'

// 人物页：沿用详情页（DetailStage）的整屏暗场双栏舞台。
// 左栏：返回 / 大幅肖像（共享元素转场的目标位，对应详情页的大海报位置）+ 姓名、职业、
//   生卒、出生地与完整传记；右栏：按 Acting / Directing / Writing 分组，再分电影与剧集，
//   每部作品以 2:3 海报卡展示（电影卡点击在原标签页内带海报引导转场进入详情页）。

function StageHead({ label, count }) {
  return (
    <div className="flex h-5 items-center gap-3">
      <span className="text-[10px] uppercase tracking-[0.34em] text-paper/65">{label}</span>
      {count > 0 && <span className="text-[10px] tabular-nums text-paper/35">{count}</span>}
    </div>
  )
}

function formatLifeSpan(birth, death) {
  if (!birth) return null
  const start = birth.slice(0, 4)
  if (death) return `${start}–${death.slice(0, 4)}`
  return `b. ${start}`
}

function WorkCard({ work, onOpen, onOpenTitle }) {
  const { t } = useI18n()
  const poster = work.poster_path ? posterUrl(work.poster_path, 'w342') : null
  // 电影：work.id 就是本站用的 TMDB id，点击在应用内打开详情页（海报共享元素转场，与详情页推荐一致）。
  // 剧集：work.id 是 TMDB id，本站用的是 TVmaze id，得先按片名搜（走 onOpen 异步处理）。
  const isMovie = work.kind !== 'tv'
  const titleAttr = `${work.title}${work.year ? ` (${work.year})` : ''}`
  const body = (
    <>
      <span className="relative block aspect-[2/3] w-full overflow-hidden bg-paper/5 ring-1 ring-paper/10 transition duration-500 group-hover:ring-paper/50">
        {poster ? (
          <img
            src={poster}
            alt={work.title}
            loading="lazy"
            crossOrigin="anonymous"
            className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-[10px] uppercase tracking-wider text-paper/35">
            {t('common.noPoster')}
          </span>
        )}
      </span>
      <span className="mt-2 block text-left">
        <span className="line-clamp-2 text-xs font-medium leading-tight text-paper/90">
          {work.title}
          {work.year && <span className="ml-1.5 font-normal text-paper/45">{work.year}</span>}
        </span>
        {work.character && (
          <span className="mt-0.5 block truncate text-[11px] text-paper/45">{t('person.as', { character: work.character })}</span>
        )}
        {work.episode_count > 0 && (
          <span className="mt-0.5 block text-[11px] text-paper/45">{t('person.episodes', { n: work.episode_count })}</span>
        )}
        {work.vote_average > 0 && (
          <span className="mt-0.5 block text-[11px] font-semibold text-amber-300/85">★ {work.vote_average.toFixed(1)}</span>
        )}
      </span>
    </>
  )

  if (isMovie && onOpenTitle) {
    return (
      <button
        type="button"
        title={titleAttr}
        onClick={(e) => {
          const sourceEl = e.currentTarget.querySelector('img')
          onOpenTitle(work, { posterSrc: poster, sourceEl, origin: 'person' })
        }}
        className="group block w-full text-left transition hover:opacity-95"
      >
        {body}
      </button>
    )
  }
  return (
    <button
      type="button"
      title={titleAttr}
      onClick={() => onOpen(work)}
      className="group block w-full text-left transition hover:opacity-95"
    >
      {body}
    </button>
  )
}

function RoleSection({ title, role, onOpen, onOpenTitle }) {
  const { t } = useI18n()
  const movies = role?.movies || []
  const tv = role?.tv || []
  if (!movies.length && !tv.length) return null
  return (
    <section className="mt-8 first:mt-0">
      <StageHead label={title} count={movies.length + tv.length} />
      {movies.length > 0 && (
        <div className="mt-4">
          <p className="mb-3 text-[9px] uppercase tracking-[0.28em] text-paper/40">{t('person.movies')}</p>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5">
            {movies.map((w) => (
              <WorkCard key={`m:${w.id}`} work={w} onOpen={onOpen} onOpenTitle={onOpenTitle} />
            ))}
          </div>
        </div>
      )}
      {tv.length > 0 && (
        <div className="mt-6">
          <p className="mb-3 text-[9px] uppercase tracking-[0.28em] text-paper/40">{t('person.tvShows')}</p>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5">
            {tv.map((w) => (
              <WorkCard key={`t:${w.id}`} work={w} onOpen={onOpen} onOpenTitle={onOpenTitle} />
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

export default function PersonPage({ personId, seed = null, onBack, onOpenShow, onOpenTitle }) {
  const { t, apiLang } = useI18n()
  // seed：进入时带过来的轻量人物信息（id / 姓名 / 头像），首帧就渲染肖像与姓名，
  // 既让共享元素转场能拍到目标大图，也避免整页先闪一下骨架。
  const [data, setData] = useState(() => (seed ? {
    id: seed.id,
    name: seed.name || null,
    profile_path: seed.profilePath || null,
    credits: null,
  } : null))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [portraitSrc, setPortraitSrc] = useState(() => seed?.profileSrc || null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    ;(async () => {
      try {
        const r = await fetch(apiUrlWithLang(`/api/person/${personId}/credits`))
        if (cancelled) return
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const json = await r.json()
        if (!cancelled) setData((prev) => ({ ...(prev || {}), ...json }))
      } catch (e) {
        if (!cancelled) setError(e.message || t('common.error'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
    // apiLang：切换语言后重新拉取（简介、作品片名随语言变化）
  }, [personId, apiLang])

  // 肖像：首帧用共享元素带来的缓存头像（同一 URL，立即可见）；
  // 资料返回后再预加载更清晰的 w342 大图，加载完成才替换，避免转场后闪白。
  useEffect(() => {
    const path = data?.profile_path
    if (!path) return undefined
    const full = posterUrl(path, 'w342')
    if (portraitSrc === full) return undefined
    if (!portraitSrc) { setPortraitSrc(full); return undefined }
    let alive = true
    const img = new Image()
    img.onload = () => { if (alive) setPortraitSrc(full) }
    img.src = full
    return () => { alive = false }
  }, [data?.profile_path, portraitSrc])

  // 标签页标题：人名只有这里取到（App 手里只有 URL 里的 id）。
  // 名字来自 TMDB person，本身不随语言变，语言切换后的重取不会改变结果。
  useEffect(() => { setDocTitle(data?.name) }, [data?.name])

  // 剧集作品：work.id 是 TMDB id，与本站使用的 TVmaze id 不一致，先按 title+year 搜到再打开。
  async function handleOpenWork(work) {
    // 先在点击的同步阶段占一个标签页：下面的 await 之后调用栈已退出点击事件，
    // 那时再 window.open 会被弹窗拦截
    const tab = preopenTab()
    // 占位标签页在搜到 TVmaze id 之前标题是 about:blank，先把剧名填上
    setTabTitle(tab, work.title)
    // 用原名（original_title）搜：TVmaze 只有英文名，中文界面下的本地化剧名匹配不到
    try {
      const qs = new URLSearchParams({ q: work.original_title || work.title, limit: '3' })
      const r = await fetch(apiUrlWithLang(`/api/search?${qs}`))
      if (!r.ok) { closeTab(tab); return }
      const data = await r.json()
      const candidates = (data.results || []).filter((m) => m.kind === 'tv')
      const match = candidates.find((m) => m.year === work.year) || candidates[0]
      if (!match) { closeTab(tab); return }
      // tab 为 null = 被弹窗拦截，退回原地跳转
      if (tab) setTabUrl(tab, titleUrl('tv', match.id, match.title))
      else onOpenShow(match.id, { history: 'push' })
    } catch {
      closeTab(tab)
    }
  }

  const name = data?.name || ''
  const biography = data?.biography || ''
  const bgSrc = data?.profile_path
    ? posterUrl(data.profile_path, 'w780')
    : portraitSrc

  const metaBits = []
  if (data?.known_for_department) metaBits.push(data.known_for_department)
  const life = formatLifeSpan(data?.birthday, data?.deathday)
  if (life) metaBits.push(life)
  if (data?.place_of_birth) metaBits.push(data.place_of_birth)

  const credits = data?.credits || null
  const creditTotal = credits
    ? ['acting', 'directing', 'writing'].reduce((sum, role) => {
        const r = credits[role] || {}
        return sum + (r.movies?.length || 0) + (r.tv?.length || 0)
      }, 0)
    : 0

  const panePadding = 'px-6 sm:px-10 xl:px-12'

  return (
    <section className="relative min-h-[100svh] w-full overflow-x-clip bg-ink text-paper lg:h-[100svh] lg:overflow-hidden">
      {/* 肖像背景：窄屏铺在首屏并渐隐进墨黑底，下方作品列表自然衔接；桌面铺满整屏 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[108svh] overflow-hidden lg:inset-0 lg:h-auto">
        {bgSrc ? (
          <img
            src={bgSrc}
            alt=""
            className="hero-kenburns h-full w-full object-cover object-[50%_22%] opacity-70"
          />
        ) : null}
        <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(20,19,16,0.88)_0%,rgba(20,19,16,0.8)_48%,rgba(20,19,16,0.96)_88%,#141310_100%)] lg:hidden" />
        <div className="absolute inset-0 hidden bg-[linear-gradient(90deg,rgba(20,19,16,0.88)_0%,rgba(20,19,16,0.86)_44%,rgba(20,19,16,0.9)_60%,rgba(20,19,16,0.94)_100%)] lg:block" />
        <div className="absolute inset-0 hidden bg-[linear-gradient(180deg,rgba(20,19,16,0.82)_0%,rgba(20,19,16,0.35)_28%,rgba(20,19,16,0.5)_72%,rgba(20,19,16,0.94)_100%)] lg:block" />
        <div className="film-grain absolute inset-0" />
      </div>

      {/* 窄屏整页一条纵向滚动流；lg 及以上左右两栏独立滚动 */}
      <div className="relative z-10 flex flex-col pt-16 sm:pt-[72px] lg:h-full lg:flex-row">
        {/* ================= 主信息栏：返回 + 肖像（共享元素落点）+ 姓名 / 元信息 / 传记 ================= */}
        <div
          data-pane="poster"
          className={`lf-scroll-y order-1 w-full pt-3 pb-8 sm:pt-4 lg:h-full lg:min-h-0 lg:w-[42%] lg:shrink-0 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-10 lg:pt-5 ${panePadding}`}
        >
          <div className="flex h-5 items-center">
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
          </div>

          {/* 大幅肖像：与详情页大号海报同一个版位与尺寸；共享元素转场的目标元素 */}
          <div className="mt-4 flex justify-center">
            {portraitSrc ? (
              <img
                src={portraitSrc}
                alt={name}
                data-lf-person-target="1"
                crossOrigin="anonymous"
                className="aspect-[2/3] h-56 w-auto object-cover object-[50%_18%] shadow-[0_32px_90px_rgba(0,0,0,0.7)] ring-1 ring-paper/20 sm:h-64 lg:h-[clamp(19rem,41svh,26rem)]"
              />
            ) : (
              <div className="flex aspect-[2/3] h-56 w-auto items-center justify-center bg-paper/10 text-[10px] uppercase tracking-wider text-paper/40 ring-1 ring-paper/20 sm:h-64 lg:h-[clamp(19rem,41svh,26rem)]">
                {t('common.noPhoto')}
              </div>
            )}
          </div>

          {/* 姓名与元信息 */}
          <div className="mt-5 text-center">
            {name ? (
              <h1 className="font-serif text-[clamp(1.65rem,2.3vw,2.55rem)] font-medium leading-[1.1] tracking-[0.01em] text-paper">
                {name}
              </h1>
            ) : (
              <div className="mx-auto h-8 w-56 max-w-[70%] animate-pulse bg-paper/10" />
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

          {/* 传记：全文完整展示 */}
          {biography && (
            <div className="mt-6">
              <StageHead label={t('person.biography')} />
              <p className="mt-3 whitespace-pre-line text-[13px] leading-relaxed text-paper/80">
                {biography}
              </p>
            </div>
          )}
        </div>

        {/* ================= 右半栏：参演 / 导演 / 编剧作品（电影 + 剧集） ================= */}
        <div
          data-pane="gallery"
          className={`lf-scroll-y order-2 w-full min-w-0 pt-2 pb-20 sm:pt-4 lg:h-full lg:min-h-0 lg:flex-1 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-16 lg:pt-5 ${panePadding}`}
        >
          {error && <p className="text-sm text-red-300">{error}</p>}

          {!credits && loading && !error && (
            <div>
              <div className="flex h-5 items-center">
                <div className="h-2.5 w-24 animate-pulse bg-paper/10" />
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5">
                {Array.from({ length: 10 }).map((_, i) => (
                  <div key={i} className="aspect-[2/3] w-full animate-pulse bg-paper/10" />
                ))}
              </div>
            </div>
          )}

          {credits && creditTotal === 0 && (
            <p className="text-xs text-paper/45">{t('person.noCredits')}</p>
          )}

          {credits && creditTotal > 0 && (
            <>
              <RoleSection title={t('person.acting')} role={credits.acting} onOpen={handleOpenWork} onOpenTitle={onOpenTitle} />
              <RoleSection title={t('person.directing')} role={credits.directing} onOpen={handleOpenWork} onOpenTitle={onOpenTitle} />
              <RoleSection title={t('person.writing')} role={credits.writing} onOpen={handleOpenWork} onOpenTitle={onOpenTitle} />
            </>
          )}
        </div>
      </div>
    </section>
  )
}
