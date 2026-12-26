import { useEffect, useState } from 'react'
import { useI18n, LANG_SWITCH_ENABLED } from '../i18n'
import { DISCOVER_ENABLED } from '../routes'

const REFERENCES = [
  { name: 'Film Art Gallery', url: 'https://filmartgallery.com' },
  { name: 'Stillslab', url: 'https://stillslab.com/' },
  { name: 'Frameset', url: 'https://frameset.app/' },
  { name: 'Shot.Cafe', url: 'https://shot.cafe/' },
  { name: 'Filmvibes', url: 'https://filmvibes.io/' },
  { name: 'Flim', url: 'https://flim.ai/' },
  { name: 'ShotDeck', url: 'https://shotdeck.com' },
]

const API_SOURCES = [
  { name: 'TMDB API', url: 'https://developer.themoviedb.org/docs' },
  { name: 'TVmaze API', url: 'https://www.tvmaze.com/api' },
  { name: 'OMDB API', url: 'https://www.omdbapi.com/' },
  { name: 'Watchmode API', url: 'https://api.watchmode.com/docs/' },
  { name: 'TasteDive API', url: 'https://tastedive.com/api/v1/' },
  { name: 'YouTube Data API', url: 'https://developers.google.com/youtube/v3' },
  { name: 'Torrent API', url: 'https://github.com/Ryuk-me/Torrent-Api-py' },
  { name: 'OpenSubtitles API', url: 'https://trac.opensubtitles.org/wiki/DevReadLine' },
  { name: 'ShotOnWhat?', url: 'https://shotonwhat.com' },
]

function ArrowIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17L17 7" />
      <path d="M7 7h10v10" />
    </svg>
  )
}

function SectionHead({ label, count }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <span className="text-[9px] uppercase tracking-[0.32em] text-paper/55">{label}</span>
      <span className="text-[9px] tabular-nums text-paper/30">{String(count).padStart(2, '0')}</span>
    </div>
  )
}

function RefRow({ name, url, index }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex items-center gap-4 border-b border-paper/10 py-3 text-[13px] text-paper/70 transition hover:text-paper"
    >
      <span className="w-6 shrink-0 text-[10px] tabular-nums tracking-[0.12em] text-paper/30 transition group-hover:text-paper">
        {String(index + 1).padStart(2, '0')}
      </span>
      <span className="flex-1">{name}</span>
      <span className="text-paper/30 transition group-hover:translate-x-0.5 group-hover:text-paper">
        <ArrowIcon />
      </span>
    </a>
  )
}

export default function Header({ view = 'home', onHome, onDiscover }) {
  const [open, setOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const { t, lang, setLang } = useI18n()

  // 首页顶部时透明叠在主视觉上；滚过一段或进入内页后变成纸色实底。
  // 详情页 / 人物页是整屏暗场舞台（不滚动），顶栏始终透明、纸白字标。
  const overlay = (view === 'home' && !scrolled) || view === 'movie' || view === 'person'

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 48)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [view])

  // 锁定背景滚动
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [open])

  // Esc 关闭抽屉
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const textBase = overlay ? 'text-paper' : 'text-ink'
  const mutedBase = overlay ? 'text-paper/60' : 'text-ink/50'
  const hoverBase = overlay ? 'hover:text-white' : 'hover:text-ink'
  const borderBase = overlay ? 'border-paper/20' : 'border-line'

  return (
    <>
      <header
        className={`fixed inset-x-0 top-0 z-[1000] transition-[background-color,border-color,color] duration-500 ${
          overlay
            ? 'border-b border-transparent bg-transparent'
            : 'border-b border-line bg-paper/92 backdrop-blur-md'
        }`}
      >
        <div className={`relative mx-auto flex h-16 max-w-[1560px] items-center justify-between px-5 sm:h-[72px] sm:px-8 lg:px-12 ${textBase}`}>
          {/* 左侧导航 */}
          <nav className="flex items-center gap-5 sm:gap-8">
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label={t('header.openMenu')}
              className={`flex h-8 w-8 -ml-2 items-center justify-center transition sm:hidden ${hoverBase}`}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <line x1="3" y1="7" x2="21" y2="7" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="17" x2="21" y2="17" />
              </svg>
            </button>
            {DISCOVER_ENABLED && (
              <button
                type="button"
                onClick={onDiscover}
                className={`hidden text-[11px] uppercase tracking-[0.24em] transition sm:block ${hoverBase}`}
              >
                {t('header.discover')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(true)}
              className={`hidden text-[11px] uppercase tracking-[0.24em] transition sm:block ${hoverBase}`}
            >
              {t('header.references')}
            </button>
          </nav>

          {/* 中间字标：Jost 几何无衬线、宽字距，像经典电影片头字卡 */}
          <button
            type="button"
            onClick={onHome}
            className="absolute left-1/2 -translate-x-1/2 font-serif text-[19px] font-medium uppercase leading-none tracking-[0.2em] transition hover:opacity-60 sm:text-[22px] sm:tracking-[0.24em]"
          >
            Lumenframe
          </button>

          {/* 右侧：语言切换（中文暂搁置期隐藏） */}
          {LANG_SWITCH_ENABLED && (
            <div
              role="group"
              aria-label={t('header.switchLang')}
              className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em]"
            >
              {['en', 'zh'].map((code, i) => (
                <span key={code} className="flex items-center gap-1.5">
                  {i > 0 && <span className={mutedBase}>/</span>}
                  <button
                    type="button"
                    onClick={() => setLang(code)}
                    aria-pressed={lang === code}
                    className={`transition ${
                      lang === code ? 'opacity-100' : `opacity-50 ${hoverBase}`
                    } ${code === 'zh' ? 'font-system-cjk font-bold tracking-normal' : ''}`}
                  >
                    {code === 'en' ? t('lang.en') : t('lang.zh')}
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </header>

      {/* 遮罩 */}
      <div
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-[1001] bg-black/65 backdrop-blur-[3px] transition-opacity duration-300 ${
          open ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />

      {/* 右侧抽屉：暗场文艺质感，与详情页舞台一致；导航 + API 来源 + References */}
      <aside
        aria-hidden={!open}
        className={`fixed right-0 top-0 z-[1002] flex h-full w-[24rem] max-w-[88vw] flex-col border-l border-paper/15 bg-[#141310]/97 text-paper shadow-[-32px_0_80px_rgba(0,0,0,0.7)] backdrop-blur-xl transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="film-grain pointer-events-none absolute inset-0" />

        <div className="relative flex items-start justify-between border-b border-paper/12 px-7 pb-6 pt-7">
          <div>
            <span className="text-[9px] uppercase tracking-[0.34em] text-paper/45">Lumenframe / Index</span>
            <h2 className="mt-3 font-serif text-[26px] font-medium uppercase tracking-[0.16em] text-paper">
              {t('header.references')}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t('header.close')}
            className="flex h-9 w-9 items-center justify-center border border-paper/20 text-paper/75 transition hover:border-paper/55 hover:text-paper"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <nav className="lf-scroll-y relative flex-1 overflow-y-auto px-7 py-7">
          {/* 移动端导航入口 */}
          {DISCOVER_ENABLED && (
            <div className="mb-8 sm:hidden">
              <button
                type="button"
                onClick={() => { setOpen(false); onDiscover?.() }}
                className="flex w-full items-center justify-between border-b border-paper/12 py-3 text-left font-serif text-xl text-paper"
              >
                <span>{t('header.discover')}</span>
                <ArrowIcon />
              </button>
            </div>
          )}

          {LANG_SWITCH_ENABLED && (
            <>
              <p className="mb-3 text-[9px] uppercase tracking-[0.32em] text-paper/45">{t('header.language')}</p>
              <div className="mb-9 flex items-center gap-2">
                {['en', 'zh'].map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setLang(code)}
                    aria-pressed={lang === code}
                    className={`flex h-8 min-w-[52px] items-center justify-center border px-3 text-[10px] font-semibold uppercase tracking-[0.16em] transition ${
                      lang === code
                        ? 'border-paper bg-paper text-ink'
                        : 'border-paper/20 text-paper/60 hover:border-paper/55 hover:text-paper'
                    }`}
                  >
                    <span className={code === 'zh' ? 'font-system-cjk font-bold' : ''}>
                      {code === 'en' ? t('lang.en') : t('lang.zh')}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          <SectionHead label={t('header.apiSources')} count={API_SOURCES.length} />
          <div className="mb-9">
            {API_SOURCES.map((r, i) => (
              <RefRow key={r.url} name={r.name} url={r.url} index={i} />
            ))}
          </div>

          <SectionHead label={t('header.references')} count={REFERENCES.length} />
          <div>
            {REFERENCES.map((r, i) => (
              <RefRow key={r.url} name={r.name} url={r.url} index={i} />
            ))}
          </div>
        </nav>

        <div className="relative flex items-center justify-between border-t border-paper/12 px-7 py-5">
          <span className="font-serif text-sm italic text-paper/45">Every frame tells a story.</span>
          {/* @ts-expect-error custom element */}
          <author-avatar
            src={`${import.meta.env.BASE_URL}avatar/1.jpg`}
            href="https://liveinpassion.me"
            target="_blank"
            alt="Author Avatar"
            size="36"
            style={{
              '--author-avatar-radius': '0',
              '--author-avatar-border': 'rgba(242, 238, 228, 0.25)',
              '--author-avatar-border-hover': '#f2eee4',
            }}
          />
        </div>
      </aside>
    </>
  )
}
