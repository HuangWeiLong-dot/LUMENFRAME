import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiUrlWithLang, posterFor, posterUrl } from '../api'
import { useI18n } from '../i18n'
import { absUrl, personUrl, titleUrl } from '../routes'
import { consumePendingSearchRestore } from '../posterFlight'
import SmartImage from './SmartImage'

// 搜索框 + 紧贴下方的实时建议下拉面板（影视 / 剧集 / 演职员混合搜索，无需切换）。
// variant='hero'：首页主视觉搜索条（透明底、纸白字、下划线）；其余为纸面常规版。
// 下拉统一使用墨黑玻璃质感（与首页 Hero 和详情页舞台一致）：Jost 片名、方角海报缩略图、IMDb 官方 SVG 评分徽章。
// 下拉面板用 absolute 悬浮于搜索框正下方（脱离文档流），绝不挤压或推移首页主视觉、滚动大字和海报堆。
// 加载策略：
//  - 220ms 防抖 + 单调递增序号守卫（fetch 与 json 解析全部 await 完之后再校验序号，杜绝旧响应覆盖新词）
//  - 内存缓存（语言 + 规范化关键词）：回删或重搜旧词直接命中缓存秒开，不发请求也不闪骨架
//  - 首次加载显示结构化骨架行；换词精化时保留旧结果并降低不透明度，顶部一条金色细线提示正在刷新
//  - 支持 ↑↓ 选择、Enter 打开、Esc 关闭；鼠标悬停与键盘高亮共用同一 activeIndex
// onOpenTitle：应用内打开影片（带海报引导转场）；不传则退回浏览器新标签页。
const searchCache = new Map()
const imdbScoreCache = new Map() // `${kind}:${id}` -> number | null
const CACHE_LIMIT = 60
const itemKey = (m) => `${m.kind === 'tv' ? 'tv' : 'movie'}:${m.id}`

function cachedImdbMap(titles) {
  const out = {}
  for (const m of titles || []) {
    const k = itemKey(m)
    if (imdbScoreCache.has(k)) out[k] = imdbScoreCache.get(k)
  }
  return out
}

function readCache(key) {
  return searchCache.get(key) || null
}

function writeCache(key, value) {
  if (searchCache.has(key)) searchCache.delete(key)
  searchCache.set(key, value)
  while (searchCache.size > CACHE_LIMIT) {
    searchCache.delete(searchCache.keys().next().value)
  }
}

export default function SearchBox({ variant = 'page', onOpenTitle, onOpenPerson }) {
  const { t, apiLang } = useI18n()
  const hero = variant === 'hero'
  // 从详情页返回时：同步还原上次搜索词与缓存结果（在 useState 初始化器里完成），
  // 首帧就是完整下拉，不经过 loading 骨架 / effect 刷新，杜绝闪烁一帧。
  const [restore] = useState(() => (hero ? consumePendingSearchRestore() : null))
  const [query, setQuery] = useState(() => restore?.query || '')
  const [results, setResults] = useState(() => restore?.results || [])
  const [personResults, setPersonResults] = useState(() => restore?.personResults || [])
  const [suggestLoading, setSuggestLoading] = useState(false)
  const [error, setError] = useState(false)
  const [dropdownOpen, setDropdownOpen] = useState(() => !!restore)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [retryNonce, setRetryNonce] = useState(0)
  const [imdbScores, setImdbScores] = useState(() => restore?.imdbScores || {})
  const [imdbLoading, setImdbLoading] = useState(false)
  const searchBoxRef = useRef(null)
  const listRef = useRef(null)
  const searchSeqRef = useRef(0)
  const imdbSeqRef = useRef(0)

  // 还原下拉列表的滚动位置（飞行的目标缩略图要回到用户离开时的同一坐标）
  useLayoutEffect(() => {
    if (restore && listRef.current && restore.scrollTop > 0) {
      listRef.current.scrollTop = restore.scrollTop
    }
  }, [restore])

  const trimmed = query.trim()
  const navItems = [
    ...results.map((m) => ({ type: 'title', m })),
    ...personResults.map((p) => ({ type: 'person', p })),
  ]

  useEffect(() => {
    const q = query.trim()
    // 每次输入或切语言都先递增序号，立即使所有在途旧请求失效
    const seq = ++searchSeqRef.current
    setActiveIndex(-1)

    if (!q) {
      setResults([])
      setPersonResults([])
      setImdbScores({})
      setImdbLoading(false)
      setSuggestLoading(false)
      setError(false)
      return undefined
    }

    const cached = readCache(`${apiLang}:${q.toLowerCase()}`)
    if (cached) {
      setResults(cached.titles)
      setPersonResults(cached.people)
      setImdbScores(cachedImdbMap(cached.titles))
      setSuggestLoading(false)
      setError(false)
      return undefined
    }

    setSuggestLoading(true)
    setError(false)
    const timer = setTimeout(async () => {
      const [titleRes, personRes] = await Promise.allSettled([
        fetch(apiUrlWithLang(`/api/search?q=${encodeURIComponent(q)}`)),
        fetch(apiUrlWithLang(`/api/person/search?q=${encodeURIComponent(q)}&limit=5`)),
      ])
      // 在拿到 Response 后先解析 body，最后统一校验序号，杜绝解析期间乱序
      let titleData = null
      let personData = null
      if (titleRes.status === 'fulfilled' && titleRes.value.ok) {
        try { titleData = await titleRes.value.json() } catch { titleData = null }
      }
      if (personRes.status === 'fulfilled' && personRes.value.ok) {
        try { personData = await personRes.value.json() } catch { personData = null }
      }
      if (seq !== searchSeqRef.current) return

      const nextTitles = (titleData?.results || []).slice(0, 8)
      const nextPeople = (personData?.results || []).slice(0, 4)
      if (titleData !== null || personData !== null) {
        writeCache(`${apiLang}:${q.toLowerCase()}`, { titles: nextTitles, people: nextPeople })
        setResults(nextTitles)
        setPersonResults(nextPeople)
        setImdbScores(cachedImdbMap(nextTitles))
        setError(false)
      } else {
        setError(true)
      }
      setSuggestLoading(false)
    }, 220)

    return () => clearTimeout(timer)
  }, [query, apiLang, retryNonce])

  // IMDb 评分异步批量补齐：不阻塞标题/海报先出，也不触碰 suggestLoading（不闪骨架、不降透明度）
  useEffect(() => {
    const seq = ++imdbSeqRef.current
    if (!results.length) {
      setImdbLoading(false)
      return
    }
    const missing = results.filter((m) => !imdbScoreCache.has(itemKey(m)))
    if (!missing.length) {
      setImdbLoading(false)
      return
    }
    let alive = true
    setImdbLoading(true)
    ;(async () => {
      try {
        const res = await fetch(apiUrlWithLang('/api/search/imdb-ratings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: missing.map((m) => ({ key: itemKey(m), kind: m.kind || 'movie', id: m.id, imdb_id: m.imdb_id || null })),
          }),
        })
        const data = res.ok ? await res.json() : null
        if (!alive || seq !== imdbSeqRef.current) return
        const patch = {}
        for (const m of missing) {
          const k = itemKey(m)
          const val = data?.ratings?.[k]?.imdb ?? null
          imdbScoreCache.set(k, val)
          patch[k] = val
        }
        setImdbScores((prev) => ({ ...prev, ...patch }))
      } catch {
        // 评分拿不到就静默留空，绝不影响搜索主流程
      } finally {
        if (alive && seq === imdbSeqRef.current) setImdbLoading(false)
      }
    })()
    return () => { alive = false }
  }, [results])

  // 键盘高亮项滚动到可见区域
  useEffect(() => {
    if (activeIndex < 0 || !listRef.current) return
    const el = listRef.current.querySelector(`[data-idx="${activeIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  // 点击下拉外部或按 Esc 关闭
  useEffect(() => {
    if (!dropdownOpen) return undefined
    const onDown = (e) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target)) setDropdownOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setDropdownOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [dropdownOpen])

  function clearAndClose() {
    setDropdownOpen(false)
    setActiveIndex(-1)
    setQuery('')
  }

  function openPersonInNewTab(p) {
    window.open(absUrl(personUrl(p.id, p.name)), '_blank', 'noopener,noreferrer')
  }

  function openNavItem(item, sourceEl) {
    if (!item) return
    if (item.type === 'title') {
      const m = item.m
      const poster = posterFor(m, 'w342')
      if (onOpenTitle) {
        // 把整个搜索下拉状态一起交给 App 记入 flightOrigin：返回时同步还原缓存结果 +
        // 滚动位置，海报就能精确飞回刚才点击的那张缩略图，而不是首页中心海报。
        const restore = {
          query,
          results,
          personResults,
          imdbScores,
          scrollTop: listRef.current?.scrollTop || 0,
          thumbKey: `${m.kind === 'tv' ? 'tv' : 'movie'}:${m.id}`,
        }
        onOpenTitle(m, { posterSrc: poster, sourceEl, origin: 'search', restore, onDone: clearAndClose })
      } else {
        clearAndClose()
        window.open(titleUrl(m.kind === 'tv' ? 'tv' : 'movie', m.id, m.title), '_blank', 'noopener,noreferrer')
      }
      return
    }
    const p = item.p
    const profile = p.profile_path ? posterUrl(p.profile_path, 'w185') : null
    if (onOpenPerson) {
      // 与标题同一套共享元素：头像缩略图飞成人物页左栏的大幅肖像，
      // 并把下拉状态交给 App，返回时同步还原后原路飞回这张缩略图。
      const restore = {
        query,
        results,
        personResults,
        imdbScores,
        scrollTop: listRef.current?.scrollTop || 0,
        personId: p.id,
      }
      onOpenPerson(p, { src: profile, sourceEl, origin: 'search', restore, onDone: clearAndClose })
    } else {
      clearAndClose()
      openPersonInNewTab(p)
    }
  }

  function handleSubmit(e) {
    e.preventDefault()
    if (!trimmed) return
    if (dropdownOpen && activeIndex >= 0 && navItems[activeIndex]) {
      const rowEl = listRef.current?.querySelector(`[data-idx="${activeIndex}"]`)
      const sourceEl = rowEl?.querySelector('[data-lf-poster-thumb] img, [data-lf-person-thumb] img')
      openNavItem(navItems[activeIndex], sourceEl)
    } else {
      setDropdownOpen(true)
    }
  }

  function handleInputKeyDown(e) {
    if (e.key === 'Escape') {
      setDropdownOpen(false)
      setActiveIndex(-1)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (navItems.length === 0) return
      e.preventDefault()
      setDropdownOpen(true)
      setActiveIndex((prev) => {
        if (e.key === 'ArrowDown') return prev + 1 >= navItems.length ? 0 : prev + 1
        return prev <= 0 ? navItems.length - 1 : prev - 1
      })
      return
    }
    if (e.key === 'Enter' && dropdownOpen && activeIndex >= 0 && navItems[activeIndex]) {
      e.preventDefault()
      const rowEl = listRef.current?.querySelector(`[data-idx="${activeIndex}"]`)
      const sourceEl = rowEl?.querySelector('[data-lf-poster-thumb] img, [data-lf-person-thumb] img')
      openNavItem(navItems[activeIndex], sourceEl)
    }
  }

  const itemActiveCls = 'bg-paper/[0.09]'
  const rowBaseCls = 'group relative flex w-full items-center gap-4 px-5 py-3 text-left transition-colors duration-150'

  return (
    <div
      ref={searchBoxRef}
      className={hero ? 'relative z-[60] w-full max-w-[52rem]' : 'relative z-40 mx-auto mt-12 w-full max-w-2xl'}
    >
      <form
        onSubmit={handleSubmit}
        className={
          hero
            ? 'relative flex items-center border-b border-paper/30 transition-colors focus-within:border-paper/85'
            : 'flex gap-0 border-b border-black'
        }
      >
        {hero && (
          <svg
            className="pointer-events-none absolute left-0 h-5 w-5 text-paper/50"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="20" y1="20" x2="16.65" y2="16.65" />
          </svg>
        )}
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); setDropdownOpen(true) }}
          onFocus={() => { if (trimmed) setDropdownOpen(true) }}
          onKeyDown={handleInputKeyDown}
          autoComplete="off"
          aria-label={t('common.search')}
          role="combobox"
          aria-expanded={dropdownOpen && !!trimmed}
          aria-autocomplete="list"
          className={
            hero
              ? 'min-w-0 flex-1 bg-transparent py-3.5 pl-10 pr-20 text-base text-paper outline-none placeholder:text-paper/45 sm:text-lg sm:pr-24'
              : 'flex-1 bg-transparent py-3 text-base text-black outline-none placeholder:text-zinc-500'
          }
        />
        {hero ? (
          <button
            type="submit"
            disabled={!trimmed}
            aria-label={t('common.search')}
            className="absolute right-0 top-1/2 flex -translate-y-1/2 items-center gap-2.5 py-1 text-[11px] uppercase tracking-[0.24em] text-paper/75 transition hover:text-paper disabled:opacity-40"
          >
            {suggestLoading && <span className="h-1.5 w-1.5 rounded-full bg-paper animate-pulse" aria-hidden="true" />}
            <span className="hidden sm:inline">{t('common.search')}</span>
            <svg
              className="h-5 w-5 sm:hidden"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="5" y1="12" x2="19" y2="12" />
              <polyline points="13 6 19 12 13 18" />
            </svg>
          </button>
        ) : (
          <button
            type="submit"
            disabled={!trimmed}
            className="px-6 py-3 text-sm uppercase tracking-widest text-black transition hover:bg-black hover:text-white disabled:opacity-40"
          >
            {t('common.search')}
          </button>
        )}
      </form>

      {dropdownOpen && trimmed && (
        <div
          className="lf-dropdown absolute left-0 right-0 top-full z-[70] mt-2.5 overflow-hidden bg-[#141310]/95 text-paper shadow-[0_32px_80px_rgba(0,0,0,0.72)] ring-1 ring-paper/15 backdrop-blur-xl"
        >
          {/* 顶部纸白加载细线：精化查询时固定在面板顶边，不挤压内容 */}
          {suggestLoading && (
            <div className="pointer-events-none absolute inset-x-0 top-0 z-30 h-[2px] bg-paper/70 animate-pulse" />
          )}

          <div
            ref={listRef}
            role="listbox"
            className={`lf-scroll-y max-h-[min(30rem,60svh)] overflow-y-auto transition-opacity duration-200 ${
              suggestLoading && (results.length > 0 || personResults.length > 0) ? 'opacity-60' : 'opacity-100'
            }`}
          >
            {/* 首次加载：结构化骨架行（海报块 + 两行文字条），不再是一行干巴巴的 Searching */}
            {suggestLoading && results.length === 0 && personResults.length === 0 && !error && (
              <div className="py-1" aria-label={t('common.searching')}>
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-4 px-5 py-3">
                    <div className="aspect-[2/3] h-[4.5rem] w-auto shrink-0 animate-pulse bg-paper/10" />
                    <div className="min-w-0 flex-1 space-y-2.5">
                      <div className="h-3.5 animate-pulse bg-paper/12" style={{ width: `${45 + i * 8}%` }} />
                      <div className="h-3 animate-pulse bg-paper/[0.07]" style={{ width: `${72 - i * 7}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 全部请求失败：错误提示 + 重试 */}
            {error && (
              <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
                <p className="text-xs text-paper/60">{t('search.errorText')}</p>
                <button
                  type="button"
                  onClick={() => { setError(false); setRetryNonce((n) => n + 1) }}
                  className="text-[10px] uppercase tracking-[0.24em] text-paper/80 underline decoration-paper/40 underline-offset-4 transition hover:text-paper"
                >
                  {t('search.retry')}
                </button>
              </div>
            )}

            {/* 有结果且非加载中但零匹配：空状态 */}
            {!error && !suggestLoading && results.length === 0 && personResults.length === 0 && (
              <div className="px-6 py-8 text-center">
                <p className="font-serif text-base text-paper/85">“{trimmed}”</p>
                <p className="mt-1.5 text-xs text-paper/45">{t('common.noResults')}</p>
              </div>
            )}

            {/* 影视结果在前：方角 2:3 海报缩略图 + Jost 片名 + 金色星级 */}
            {results.length > 0 && (
              <div>
                <div className="flex items-center justify-between px-5 pb-1.5 pt-3.5">
                  <span className="text-[11px] uppercase tracking-[0.28em] text-paper/45">{t('common.titles')}</span>
                  <span className="text-[11px] tabular-nums text-paper/30">{results.length}</span>
                </div>
                {results.map((m, i) => {
                  const isTv = m.kind === 'tv'
                  const poster = posterFor(m, 'w185')
                  const active = activeIndex === i
                  return (
                    <a
                      key={`${isTv ? 'tv' : 'm'}:${m.id}`}
                      href={titleUrl(isTv ? 'tv' : 'movie', m.id, m.title)}
                      data-idx={i}
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={(e) => {
                        if (!onOpenTitle) { clearAndClose(); return }
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                          clearAndClose()
                          return
                        }
                        e.preventDefault()
                        const sourceEl = e.currentTarget.querySelector('[data-lf-poster-thumb] img')
                        openNavItem({ type: 'title', m }, sourceEl)
                      }}
                      className={`${rowBaseCls} border-t border-paper/[0.06] ${active ? itemActiveCls : ''}`}
                    >
                      <span className={`absolute inset-y-0 left-0 w-[2px] bg-paper transition-opacity ${active ? 'opacity-100' : 'opacity-0'}`} />
                      <div data-lf-poster-thumb data-lf-poster-key={`${isTv ? 'tv' : 'movie'}:${m.id}`} className="aspect-[2/3] h-[4.5rem] w-auto shrink-0 overflow-hidden bg-paper/10">
                        {poster ? (
                          <SmartImage src={poster} alt="" className="h-full w-full" objectFit="cover" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[9px] uppercase text-paper/40">
                            {isTv ? 'TV' : 'FILM'}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          {isTv && (
                            <span className="shrink-0 border border-paper/20 px-1 py-px text-[8px] font-medium uppercase leading-none tracking-[0.18em] text-paper/60">
                              TV
                            </span>
                          )}
                          <p className="min-w-0 truncate font-serif text-base leading-snug text-paper">
                            {m.title}
                          </p>
                          {m.year && <span className="shrink-0 text-sm text-paper/40">{m.year}</span>}
                        </div>
                        {m.overview && (
                          <p className="mt-1 line-clamp-2 text-xs leading-[1.45] text-paper/45">{m.overview}</p>
                        )}
                      </div>
                      {/* 右侧独立评分位：官方 IMDb SVG + IMDb 分数；固定宽度不挤压片名 */}
                      <div className="flex w-[78px] shrink-0 items-center justify-end self-center" data-imdb-slot={itemKey(m)}>
                        {imdbScores[itemKey(m)] != null ? (
                          <span className="inline-flex items-center gap-2" title={`IMDb ${Number(imdbScores[itemKey(m)]).toFixed(1)}`}>
                            <img src="/icons/imdb.svg" alt="IMDb" className="h-7 w-7 shrink-0 object-contain" />
                            <span className="text-[17px] font-semibold leading-none tabular-nums text-paper">
                              {Number(imdbScores[itemKey(m)]).toFixed(1)}
                            </span>
                          </span>
                        ) : imdbLoading ? (
                          <span className="h-5 w-12 animate-pulse bg-paper/10" aria-hidden="true" />
                        ) : null}
                      </div>
                    </a>
                  )
                })}
              </div>
            )}

            {/* 人物结果在后：直角方形头像，与主演区方形基调一致 */}
            {personResults.length > 0 && (
              <div className={results.length > 0 ? 'mt-1 border-t border-paper/12' : ''}>
                <div className="flex items-center justify-between px-5 pb-1.5 pt-3.5">
                  <span className="text-[11px] uppercase tracking-[0.28em] text-paper/45">{t('common.people')}</span>
                  <span className="text-[11px] tabular-nums text-paper/30">{personResults.length}</span>
                </div>
                {personResults.map((p, j) => {
                  const idx = results.length + j
                  const active = activeIndex === idx
                  const profile = p.profile_path ? posterUrl(p.profile_path, 'w185') : null
                  const knownTitles = (p.known_for || []).map((k) => k.title).filter(Boolean).slice(0, 3)
                  return (
                    <a
                      key={`p:${p.id}`}
                      href={absUrl(personUrl(p.id, p.name))}
                      data-idx={idx}
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={(e) => {
                        if (!onOpenPerson) { clearAndClose(); return }
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                          clearAndClose()
                          return
                        }
                        e.preventDefault()
                        const sourceEl = e.currentTarget.querySelector('[data-lf-person-thumb] img')
                        openNavItem({ type: 'person', p }, sourceEl)
                      }}
                      className={`${rowBaseCls} border-t border-paper/[0.06] ${active ? itemActiveCls : ''}`}
                    >
                      <span className={`absolute inset-y-0 left-0 w-[2px] bg-paper transition-opacity ${active ? 'opacity-100' : 'opacity-0'}`} />
                      <div data-lf-person-thumb={p.id} className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden bg-paper/10">
                        {profile ? (
                          // 普通 img 而不是 SmartImage：返回时头像共享元素要在切换的同一帧
                          // 就有 src 可拍（SmartImage 要等 effect 里排队拿槽位，新快照会是空白）
                          <img
                            src={profile}
                            alt=""
                            crossOrigin="anonymous"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <span className="text-xs text-paper/40">{(p.name || '?').slice(0, 1)}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-serif text-base leading-snug text-paper">{p.name}</p>
                        <p className="mt-1 line-clamp-1 text-xs text-paper/45">
                          {[p.known_for_department, knownTitles.length ? knownTitles.join(', ') : ''].filter(Boolean).join(' · ') || t('common.noDescription')}
                        </p>
                      </div>
                    </a>
                  )
                })}
              </div>
            )}

            {/* 底部键盘操作提示 */}
            {navItems.length > 0 && (
              <div className="border-t border-paper/10 bg-ink/40 px-5 py-2.5 text-[10px] uppercase tracking-[0.2em] text-paper/35">
                {t('search.hintNav')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
