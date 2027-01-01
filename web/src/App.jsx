import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import FilmGrabShots from './components/FilmGrabShots'
import Torrents from './components/Torrents'
import PlaySources from './components/PlaySources'
import TasteDiveSimilar from './components/TasteDiveSimilar'
import AlsoLiked from './components/AlsoLiked'
import ShowEpisodes from './components/ShowEpisodes'
import TvBackdrops from './components/TvBackdrops'
import Footer from './components/Footer'
import Header from './components/Header'
import PullDownHeader from './components/PullDownHeader'
import FilmFooter from './components/FilmFooter'
import TitleLoading from './components/TitleLoading'
import { runTitlePreload } from './preloadTitle'
import { usePullReveal } from './usePullReveal'
import { useFootReveal } from './useFootReveal'
import HomeHero from './components/HomeHero'
import SearchBox from './components/SearchBox'
import DetailStage from './components/DetailStage'
import PersonPage from './components/PersonPage'
import LanguagePicker from './components/LanguagePicker'
import { useTrending } from './hooks/useTrending'
import { onIdle } from './idle'
import { useI18n, LANG_SWITCH_ENABLED } from './i18n'
import { apiUrl, apiUrlWithLang, posterUrl, posterFor, downloadImage } from './api'
import { genreIdByName } from './genres'
import { BASE_PATH, resolveSpaRedirect } from './spaUrl'
import {
  titleUrl, personUrl, genreUrl, discoverUrl,
  parseTitleRoute, parsePersonRoute, parseGenreRoute, parseDiscoverRoute,
  preopenTab, setTabUrl, closeTab, DISCOVER_ENABLED,
} from './routes'
import NavLink from './components/NavLink'
import { setDocTitle, setTabTitle } from './docTitle'
import { runPosterTransition, setFlightOrigin, getFlightOrigin, setPendingSearchRestore, setPendingHomePoster, setPendingDetailScroll, prefersReducedMotion } from './posterFlight'
import { playIntro, playTitleCurtain, cancelTitleCurtain } from './introCurtain'

// 按需加载：这几个都只在特定路由/状态下才渲染，静态引入会把它们的代码塞进首屏主包。
// 注意 PersonPage 不走 lazy：React.lazy 首次渲染一定会挂起（Suspense 占位），
// 而头像共享元素转场要求目标肖像在切换的同一帧同步出现——一旦挂起，新快照里就没有带
// view-transition-name 的大图，转场会随机失效。它依赖很小，直接静态引入。
const GenrePage = lazy(() => import('./components/GenrePage'))
const DiscoverPage = lazy(() => import('./components/DiscoverPage'))

// ---- 极简 History API 路由 ----
// 电影：{BASE}movie/{tmdbId}-{slug}；剧集：{BASE}tv/{tvmazeId}-{slug}
// 演职员：{BASE}person/{tmdbPersonId}-{slug}；类型：{BASE}genre/{kind}/{id}-{slug}
// id 保证刷新/分享链接能精确还原；slug 仅用于可读 URL，非 ASCII 片名时可缺省。
//
// 路径拼装/解析都在 ./routes，内容卡片要自己拼 <a href>（新标签页打开），
// 放在这里子组件就得反向 import App.jsx。

// 深链回退（_spa 解包）与 BASE_PATH 推导已搬到 ./spaUrl：
// Supabase 的邮件回调地址也要用 BASE_PATH，从那里 import 可避免循环依赖。
// 这里必须仍在模块求值期同步调用一次——它是深链能正常还原的前提。
resolveSpaRedirect()

// 滚动海报背景墙（Canvas 绘制，海报来源 = TMDB 本周热门）
function PosterBackground() {
  const canvasRef = useRef(null)
  const posters = useTrending()

  // 只在 posters 变化时重新构建列数据，不重建 RAF/监听
  const colsRef = useRef([])

  // 动画 + 尺寸监听（posters 不变时不会重建）
  useEffect(() => {
    if (posters.length === 0) return
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const GAP = 8

    function calcColumns(w) {
      if (w >= 1600) return 7
      if (w >= 1280) return 6
      if (w >= 1024) return 5
      if (w >= 768) return 4
      if (w >= 480) return 3
      return 2
    }

    function buildCols(n) {
      return Array.from({ length: n }, (_, i) => ({
        items: posters.filter((_, idx) => idx % n === i),
        offset: -i * 60,
        speed: 0.25 + (i % 3) * 0.12,
        reverse: i % 2 === 1,
      }))
    }

    // 海报墙的图像延后到浏览器空闲再建。canvas 的 Image() 没有懒加载：原先
    // /api/trending 一返回就并发拉 20 张 w342（约 1 MB），正好在 LCP 那张海报图
    // 要下载时把慢速 4G 的带宽吃干净 —— 这是首屏 LCP 最大的单一干扰源。
    // 本墙画在 rgba(255,255,255,0.85) 遮罩 + 灰度滤镜下，canvas globalAlpha 0.38，
    // 有效不透明度约 5.7%，晚出现几秒、尺寸降一档都看不出来。
    // w185 与 MovieCollage 的 srcset 移动端档位一致，可复用同一份 HTTP 缓存。
    const imgMap = new Map()
    const buildImages = () => {
      posters.forEach((p) => {
        const img = new Image()
        img.crossOrigin = 'anonymous' // 跨域部署时保证背景 canvas 不被标记为 tainted
        img.src = posterUrl(p.poster_path, 'w185')
        imgMap.set(p.id, img)
      })
    }
    const cancelIdleBuild = onIdle(buildImages, 3000)

    let COLUMNS = calcColumns(window.innerWidth)
    let cols = buildCols(COLUMNS)
    colsRef.current = cols

    let colW = 0, posterH = 0
    function resize() {
      const w = window.innerWidth, h = window.innerHeight
      canvas.width = w * dpr
      canvas.height = h * dpr
      canvas.style.width = w + 'px'
      canvas.style.height = h + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const n = calcColumns(w)
      if (n !== COLUMNS) { COLUMNS = n; cols = buildCols(n); colsRef.current = cols }
      colW = (w - GAP * (COLUMNS + 1)) / COLUMNS
      posterH = colW * 1.5
    }
    resize()
    window.addEventListener('resize', resize)

    // 视口外暂停动画，节省 CPU
    let visible = true
    const io = new IntersectionObserver(
      (entries) => { visible = entries[0].isIntersecting },
      { threshold: 0 }
    )
    io.observe(canvas)

    let raf
    function draw() {
      raf = requestAnimationFrame(draw)
      if (!visible) return
      const w = window.innerWidth, h = window.innerHeight
      ctx.clearRect(0, 0, w, h)
      ctx.globalAlpha = 0.38
      const colsNow = colsRef.current
      colsNow.forEach((col, i) => {
        const x = GAP + i * (colW + GAP)
        const items = col.items
        const span = items.length * (posterH + GAP)
        let y = col.offset
        for (let k = 0; k < 2; k++) {
          for (const p of items) {
            if (y <= h && y + posterH >= 0) {
              const img = imgMap.get(p.id)
              if (img && img.complete && img.naturalWidth > 0) {
                ctx.drawImage(img, x, y, colW, posterH)
              }
            }
            y += posterH + GAP
          }
          if (k === 0) y = col.offset + span
        }
        col.offset += col.reverse ? -col.speed : col.speed
        if (col.offset > 0) col.offset -= span
        if (col.offset < -span) col.offset += span
      })
    }
    raf = requestAnimationFrame(draw)

    return () => {
      cancelIdleBuild()
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      io.disconnect()
    }
  }, [posters])

  return (
    <div className="poster-wall" aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  )
}

export default function App() {
  const [error, setError] = useState('')
  const [movie, setMovie] = useState(null)
  // 首屏若是深链（/movie/... 或 /tv/...），直接进入加载态，避免首页闪一下
  const initialTitleRef = useRef(parseTitleRoute())
  const initialPersonRef = useRef(parsePersonRoute())
  const initialGenreRef = useRef(parseGenreRoute())
  const initialDiscoverRef = useRef(parseDiscoverRoute())
  const [view, setView] = useState(
    initialPersonRef.current
      ? 'person'
      : initialGenreRef.current
        ? 'genre'
        : initialDiscoverRef.current && DISCOVER_ENABLED
          ? 'discover'
          : 'home'
  )
  const [discover, setDiscover] = useState(
    DISCOVER_ENABLED && initialDiscoverRef.current ? { kind: initialDiscoverRef.current.kind } : null
  )
  const [person, setPerson] = useState(
    initialPersonRef.current ? { id: initialPersonRef.current.id, name: '' } : null
  )
  const [genre, setGenre] = useState(
    initialGenreRef.current
      ? { kind: initialGenreRef.current.kind, id: initialGenreRef.current.id, name: '' }
      : null
  )
  const [personSearchLoading, setPersonSearchLoading] = useState(false)
  const [personSearchError, setPersonSearchError] = useState('')
  const [detailLoading, setDetailLoading] = useState(initialTitleRef.current != null)
  // 独立预载页状态：非零进度 / 阶段 / 错误由 runTitlePreload 推进
  const [preloadState, setPreloadState] = useState(null)
  const [detailJustReady, setDetailJustReady] = useState(false)
  const preloadedTvExtrasRef = useRef(null)
  const [specs, setSpecs] = useState(null)
  const [specsLoading, setSpecsLoading] = useState(false)
  const [ratings, setRatings] = useState(null)
  const [ratingsLoading, setRatingsLoading] = useState(false)
  const [backdrops, setBackdrops] = useState([])
  const [posters, setPosters] = useState([])
  const [reviews, setReviews] = useState([])
  const [awards, setAwards] = useState([])
  const [imagesLoading, setImagesLoading] = useState(false)
  // 从 Posters / Film Stills / Backdrops 中挑选、用于生成卡片的自定义图片（null = 官方主海报）
  const [cardImage, setCardImage] = useState(null)
  // 海报引导转场：从首页 / 搜索带进详情页的那张海报（可能是轮播到的备用海报），
  // 详情页舞台首屏直接用它，转场前后是同一张图；深链直开时为 null，退回 poster_path
  const [detailPoster, setDetailPoster] = useState(null)
  // Backdrops / Posters 灯箱当前图片
  const [activeBackdrop, setActiveBackdrop] = useState(null)
  const [activePoster, setActivePoster] = useState(null)
  // 分享模式（详情页内切换：左栏控件 + 右栏预览与选图），离开详情页或换片时自动退出
  const [shareOpen, setShareOpen] = useState(false)
  // 主页当前居中主推（供隐藏式抽拉页眉的海报镂空字使用）
  const [homeFeature, setHomeFeature] = useState(null)
  // 进场开场幕布播放中：先禁掉下拉揭示手势，免得幕布盖着时页面被拉出页眉
  const [introActive, setIntroActive] = useState(() => !prefersReducedMotion())
  // 每次打开电影自增；过期异步响应（旧电影晚到的 specs/ratings/images）一律丢弃
  const reqTokenRef = useRef(0)
  // popstate 监听只挂一次（deps=[]），要读最新 movie / person 必须走 ref
  const movieRef = useRef(null)
  movieRef.current = movie
  const personRef = useRef(null)
  personRef.current = person
  // 同上：popstate 监听只挂一次，读「主页当前主推」必须走 ref（闭包里的 state 永远是首帧的 null）
  const homeFeatureRef = useRef(null)
  homeFeatureRef.current = homeFeature
  // 开场字标闪切用的图池（本周热门剧照 / 海报）；首屏数据是异步到的，轮询时走 ref 取最新
  const introTrending = useTrending()
  const introTrendingRef = useRef([])
  introTrendingRef.current = introTrending
  const { t, apiLang, lang } = useI18n()
  // 当前电影页能否用浏览器后退：应用内点选进来为 true（回到上一页）；
  // 深链直接打开为 false（Back 按钮改走回主页）
  const canBackRef = useRef(false)

  // 灯箱：Esc 关闭（Backdrops / Posters 共用）
  useEffect(() => {
    if (activeBackdrop == null && activePoster == null) return
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      setActiveBackdrop(null)
      setActivePoster(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeBackdrop, activePoster])

  // 详情页 Esc 返回（与 Back 按钮一致，走同一反向海报引导转场）。
  // 仅当没有灯箱 / 弹窗 / 抽屉 / 搜索下拉等浮层打开时才触发，避免抢掉它们的 Esc 关闭行为。
  // 分享模式由 DetailStage 自己监听 Esc 先退回普通详情页，这里让位。
  useEffect(() => {
    if (view !== 'movie') return
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (shareOpen) return
      // 底部页脚长廊展开/露出时，Esc 只负责收起它（useFootReveal 自己处理）
      if (document.documentElement.classList.contains('lf-foot-engaged')) return
      if (activeBackdrop != null || activePoster != null) return
      if (document.querySelector('[role="dialog"], .lf-dropdown')) return
      // 只拦真正可见的遮罩（Header 抽屉的 fixed inset-0 常驻但 opacity-0）
      const visibleScrim = [...document.querySelectorAll('.fixed.inset-0')]
        .some((el) => Number(getComputedStyle(el).opacity) > 0.05)
      if (visibleScrim) return
      if (canBackRef.current) window.history.back()
      else goHome()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, activeBackdrop, activePoster, shareOpen])

  // 人物页 Esc 返回：与 Back 按钮走同一条 history.back() → popstate 反向头像共享元素转场
  useEffect(() => {
    if (view !== 'person') return
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[role="dialog"], .lf-dropdown')) return
      const visibleScrim = [...document.querySelectorAll('.fixed.inset-0')]
        .some((el) => Number(getComputedStyle(el).opacity) > 0.05)
      if (visibleScrim) return
      if (canBackRef.current) window.history.back()
      else goHome()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  // 离开详情页（或切到其他页面）时退出分享模式
  useEffect(() => {
    if (view !== 'movie') setShareOpen(false)
  }, [view])

  // 输入时实时搜索：300ms 防抖 + 序号守卫防止旧请求晚返回造成乱序。
  // 不用 AbortController——取消在途 fetch 会让浏览器打印 net::ERR_ABORTED；
  // 旧响应靠 seq 丢弃即可（请求本身很轻，且后端有缓存）。
  // 同时并行查 TMDB person（演职员），让用户能直接搜导演/演员名进入其作品页。
  // 搜索框与建议下拉已抽成独立组件 <SearchBox />（首页在 Hero 里用深色版，其余页面用常规版）。

  async function loadSpecs(m, token) {
    setSpecs(null)
    setSpecsLoading(true)
    if (!m.imdb_id) {
      if (token === reqTokenRef.current) setSpecsLoading(false)
      return
    }
    try {
      // ShotOnWhat 只认英文片名：中文界面下用 title_en（后端也会做一次 IMDb 反查兜底）
      const url = apiUrl(`/api/specs/${m.imdb_id}?title=${encodeURIComponent(m.title_en || m.title)}&year=${m.year}`)
      const res = await fetch(url)
      if (token !== reqTokenRef.current) return
      setSpecs(res.ok ? await res.json() : { found: false })
    } catch {
      if (token !== reqTokenRef.current) return
      setSpecs({ found: false })
    } finally {
      if (token === reqTokenRef.current) setSpecsLoading(false)
    }
  }

  async function loadRatings(m, token) {
    setRatings(null)
    setRatingsLoading(true)
    if (!m.imdb_id) {
      if (token === reqTokenRef.current) setRatingsLoading(false)
      return
    }
    try {
      // RT 页面抓取只认英文片名（同上）
      const url = apiUrl(`/api/ratings/${m.imdb_id}?title=${encodeURIComponent(m.title_en || m.title)}&year=${m.year}`)
      const res = await fetch(url)
      if (token !== reqTokenRef.current) return
      const data = res.ok
        ? await res.json()
        : { imdb: null, metacritic: null, rotten_tomatoes: null, popcornmeter: null }
      setRatings(data)
    } catch {
      if (token !== reqTokenRef.current) return
      setRatings({ imdb: null, metacritic: null, rotten_tomatoes: null, popcornmeter: null })
    } finally {
      if (token === reqTokenRef.current) setRatingsLoading(false)
    }
  }

  async function loadImages(id, token) {
    setBackdrops([])
    setPosters([])
    setImagesLoading(true)
    try {
      const res = await fetch(apiUrlWithLang(`/api/movie/${id}/images`))
      if (token !== reqTokenRef.current) return
      if (res.ok) {
        const data = await res.json()
        setBackdrops(data.backdrops || [])
        setPosters(data.posters || [])
      }
    } catch {
      if (token !== reqTokenRef.current) return
      setBackdrops([])
      setPosters([])
    } finally {
      if (token === reqTokenRef.current) setImagesLoading(false)
    }
  }

  // 页脚长廊评论列：TMDB 短评（后端按语言取，空则回退英文）；失败/无数据时该列自动隐藏
  async function loadReviews(id, token) {
    setReviews([])
    try {
      const res = await fetch(apiUrlWithLang(`/api/movie/${id}/reviews`))
      if (token !== reqTokenRef.current) return
      if (res.ok) {
        const data = await res.json()
        setReviews(Array.isArray(data.reviews) ? data.reviews : [])
      }
    } catch {
      if (token === reqTokenRef.current) setReviews([])
    }
  }

  // 页脚长廊获奖清单：后端用 TMDB 片名匹配豆瓣条目取奖项明细；失败/无数据时该区只留 OMDb 概述
  async function loadAwards(id, token) {
    setAwards([])
    try {
      const res = await fetch(apiUrlWithLang(`/api/movie/${id}/awards`))
      if (token !== reqTokenRef.current) return
      if (res.ok) {
        const data = await res.json()
        setAwards(Array.isArray(data.groups) ? data.groups : [])
      }
    } catch {
      if (token === reqTokenRef.current) setAwards([])
    }
  }

  // 清空当前标题的全部视图状态（回主页 / 前进后退到主页时复用）
  function resetMovieView() {
    setError('')
    setPreloadState(null)
    setDetailJustReady(false)
    setCardImage(null)
    setShareOpen(false)
    setDetailPoster(null)
    setActiveBackdrop(null)
    setActivePoster(null)
    setSpecs(null)
    setRatings(null)
    setBackdrops([])
    setPosters([])
    setReviews([])
    setAwards([])
    setMovie(null)
  }

  // 把预载结果写进页面状态并挂载详情页（「幕布字标进度条」与「深链预载页」两条入口共用）。
  // 正常时一次性把详情、评分、规格、剧照墙等全部填好，详情页首帧就是完整的；
  // error 时直接落到详情页错误态（幕布预载失败走这里）。
  function commitPreloadedTitle(kind, id, seed, res, token) {
    setCardImage(null)
    setShareOpen(false)
    setActiveBackdrop(null)
    setActivePoster(null)
    if (res.error) {
      setError(res.error)
      setMovie(null)
      setView('movie')
      setDetailLoading(false)
      setPreloadState(null)
      return
    }
    const data = res.data
    setError('')
    setMovie({
      ...data,
      // 详情接口不带 kind / backdrop_path：kind 必须保留（返回还原、剧集判定都靠它），
      // 剧集补充物料里的 backdrop_path / tmdb_id / trailerId / creators 在这里一次合入
      backdrop_path: data.backdrop_path || seed?.backdrop_path || null,
      ...(res.tvExtras ? {
        tmdb_id: data.tmdb_id || res.tvExtras.tmdb_id || null,
        trailerId: data.trailerId || res.tvExtras.trailer?.videoId || null,
        creators: res.tvExtras.creators || [],
      } : {}),
    })
    setRatings(res.ratings)
    setSpecs(res.specs)
    setBackdrops(res.backdrops)
    setPosters(res.posters)
    setReviews(res.reviews)
    setAwards(res.awards)
    setDetailPoster(seed?.posterSrc || res.posterSrc)
    if (res.tvExtras) preloadedTvExtrasRef.current = kind === 'tv' ? id : null
    setView('movie')
    setDetailLoading(false)
    setPreloadState(null)
    window.scrollTo(0, 0)
    setDetailJustReady(true)
    setTimeout(() => { if (token === reqTokenRef.current) setDetailJustReady(false) }, 450)
    // 同步规范 URL（含正式片名 slug）；历史条目已在点击 / 预载开始时入栈，这里只做 replace
    const canonical = titleUrl(kind, data.id, data.title)
    if (window.location.pathname !== canonical) {
      window.history.replaceState({ kind, id: data.id }, '', canonical)
    }
    // 慢速可选接口（如 ShotOnWhat 规格抓取）超时未归时，进详情页后继续后台补齐，不挡预载
    if (!res.specs && kind === 'movie' && data.imdb_id) loadSpecs(data, token)
    if (!res.ratings && kind === 'movie' && data.imdb_id) loadRatings(data, token)
  }

  // history: 'push' 点击选片（新增历史条目）；'none' 前进后退/深链/首屏（URL 已就位）
  // seed: 从首页 / 搜索带过来的轻量影片对象（id / title / poster_path / backdrop_path / year / posterSrc），
  //       预载页首帧就能显示海报与片名，不必等接口返回
  // preload: true（默认）先进入预载页把详情数据 + 首屏大图全部拉齐再进详情页；
  //          false 仅用于语言切换这类原地刷新，直接沿用详情页骨架
  async function openTitle(kind, id, { history = 'push', scroll = true, seed = null, preload = true } = {}) {
    // 新请求使所有在途旧请求失效，杜绝快速切换时旧数据串到新页面
    const token = ++reqTokenRef.current
    setView('movie')
    setDetailLoading(true)
    setDetailJustReady(false)
    setError('')
    setCardImage(null)
    setShareOpen(false)
    setActiveBackdrop(null)
    setActivePoster(null)
    setSpecs(null)
    setRatings(null)
    setBackdrops([])
    setPosters([])
    setReviews([])
    setAwards([])
    setDetailPoster(seed?.posterSrc || null)
    if (seed) {
      setMovie({ ...seed, kind, id })
      window.scrollTo(0, 0)
    } else if (preload) {
      setMovie(null)
    }

    // 同步规范 URL（含正式片名 slug）；popstate/深链只在 slug 缺失或不符时 replace
    let pushed = false
    const syncUrl = (data) => {
      const canonical = titleUrl(kind, data.id, data.title)
      if (history === 'push' && !pushed) {
        window.history.pushState({ kind, id: data.id }, '', canonical)
        pushed = true
        canBackRef.current = true
      } else if (window.location.pathname !== canonical) {
        window.history.replaceState({ kind, id: data.id }, '', canonical)
      }
    }

    if (preload) {
      // 点击瞬间就入栈，预载途中按浏览器后退也能立刻回到上一页；拿到正式片名后再 replace 规范 URL
      syncUrl({ id, title: seed?.title || seed?.name || '' })
      if (scroll) window.scrollTo(0, 0)
      setPreloadState({
        kind, id, seed, history, scroll, pct: 0, stage: 'detail', error: '',
        title: seed?.title || seed?.name || '',
        year: seed?.year || '',
        posterSrc: seed?.posterSrc || null,
        backdropSrc: seed?.backdrop_path && !/^https?:\/\//i.test(seed.backdrop_path)
          ? posterUrl(seed.backdrop_path, 'w1280')
          : null,
        shots: [],
      })
      const res = await runTitlePreload({
        kind,
        id,
        seed,
        onProgress: ({ pct, stage, shot }) => {
          if (token !== reqTokenRef.current) return
          setPreloadState((prev) => {
            if (!prev || prev.kind !== kind || prev.id !== id) return prev
            const next = { ...prev, pct, stage }
            // 每拉回一张新图就追加进 shots：字标进度条的亮面随之换到这张新图
            if (shot && !prev.shots.includes(shot)) next.shots = [...prev.shots, shot].slice(-8)
            return next
          })
        },
      })
      if (token !== reqTokenRef.current) return
      if (res.error) {
        setError(res.error)
        setPreloadState((prev) => (prev ? { ...prev, error: res.error } : prev))
        return
      }
      commitPreloadedTitle(kind, id, seed, res, token)
      return
    }

    try {
      const endpoint = kind === 'tv' ? `/api/tv/${id}` : `/api/movie/${id}`
      // 电影与剧集都是可本地化接口：剧集的载荷本体来自 TVmaze（英文），
      // 后端在 ?lang= 下把 TMDB 的中文片名/简介/类型叠上去（server/tvmeta.js）
      const res = await fetch(apiUrlWithLang(endpoint))
      if (token !== reqTokenRef.current) return
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `Failed to load ${kind === 'tv' ? 'show' : 'movie'}`)
      setMovie((prev) => ({
        ...data,
        kind,
        backdrop_path: data.backdrop_path || seed?.backdrop_path || prev?.backdrop_path || null,
      }))
      syncUrl(data)
      if (scroll && !seed) window.scrollTo({ top: 0, behavior: 'smooth' })
      loadRatings(data, token)
      if (kind === 'movie') {
        loadSpecs(data, token)
        loadImages(id, token)
        loadReviews(id, token)
        loadAwards(id, token)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      if (token === reqTokenRef.current) setDetailLoading(false)
    }
  }

  // 幕布字标里的「当前页画面」：优先用当前页最有辨识度的完整画面（剧照 / 主页主推背景），
  // 没有时退回当前可见的大图（详情页海报 / 人物页肖像）
  function curtainSourceImage() {
    if (view === 'movie') {
      if (movie?.backdrop_path) return posterUrl(movie.backdrop_path, 'w1280')
      const el = document.querySelector('[data-lf-poster-target]')
      return el?.currentSrc || el?.src || detailPoster || null
    }
    if (view === 'home') {
      return homeFeature?.backdrop || homeFeature?.poster
        || document.querySelector('img[data-lf-poster-source="hero"]')?.currentSrc || null
    }
    const el = document.querySelector('[data-lf-person-target]')
    return el?.currentSrc || el?.src || null
  }

  // 点击影片：页眉那块镂空字标幕布一路滑到正中后不立刻换页，而是留在正中当预载进度条 ——
  // 点击瞬间就开始预载，字标里的画面先压暗成字影，已拉回的剧照随着进度从左到右把字填亮，
  // 每拉到一张新图亮面就交叉淡换到那张新图。预载全部就位后字标才让位：幕后换页，
  // 新页面自下方升上来盖住幕布。全程只有这一块页眉字标，不再出现单独的加载页。
  function openTitleWithCurtain(kind, id, seed, { fromSrc = '', toSrc = '', title = '', year = '' } = {}, extra = {}) {
    const token = ++reqTokenRef.current
    // 点击瞬间就入栈：预载途中按浏览器后退也能立刻回到上一页；拿到正式片名后再 replace 到规范 URL
    window.history.pushState({ kind, id }, '', titleUrl(kind, id, seed?.title || seed?.name || ''))
    canBackRef.current = true
    let result = null
    const curtain = playTitleCurtain({
      fromSrc,
      toSrc,
      title,
      year,
      hold: true,
      onSwap: () => {
        if (token !== reqTokenRef.current || !result) return
        flushSync(() => commitPreloadedTitle(kind, id, seed, result, token))
      },
    })
    runTitlePreload({
      kind,
      id,
      seed,
      onProgress: ({ pct, shot }) => {
        if (token === reqTokenRef.current) curtain.setProgress(pct, shot)
      },
    }).then((res) => {
      if (token !== reqTokenRef.current) {
        // 预载途中已经跳到别的页面（浏览器后退等）：收掉仍停在正中的幕布
        curtain.cancel()
        return
      }
      result = res
      curtain.finish()
    })
    extra.onDone?.()
  }

  // 从首页海报堆 / 搜索下拉 / 相似推荐 / 人物页作品进入详情页。
  // 不再做海报共享元素飞行：整个换片由「页眉幕布」完成 ——
  // 当前页下拉露出隐藏页眉（镂空字标）→ 字标推到正中 → 字内画面换成目标影片 →
  // 字标就地充当预载进度条（照片逐渐填满字内）→ 预载就位后幕布后换页 →
  // 幕布上移，新页面从下方逐渐升上来。
  // 来源信息仍存进 flightOrigin，供 Back 返回时还原搜索下拉 / 主页主推。
  function openTitleFromHome(item, extra = {}) {
    if (!item) return
    const kind = item.kind === 'tv' ? 'tv' : 'movie'
    const posterSrc = extra.posterSrc || posterFor(item, 'w342')
    const seed = { ...item, kind, posterSrc }
    setFlightOrigin({
      origin: extra.origin || 'home',
      id: item.id,
      kind,
      restore: extra.restore || null,
      src: posterSrc,
    })
    if (prefersReducedMotion()) {
      window.scrollTo(0, 0)
      openTitle(kind, item.id, { seed })
      extra.onDone?.()
      return
    }
    const toSrc = (item.backdrop_path ? posterUrl(item.backdrop_path, 'w1280') : '')
      || posterFor(item, 'w780') || posterSrc || ''
    openTitleWithCurtain(kind, item.id, seed, {
      fromSrc: curtainSourceImage() || '',
      toSrc,
      title: item.title || item.name || '',
      year: item.year || '',
    }, extra)
  }

  function openShow(id, opts) {
    return openTitle('tv', id, opts)
  }

  // 从详情页返回首页（Back / Esc / 浏览器后退）：同样走页眉幕布（不用海报共享元素）。
  // 当前影片的幕布随页眉下沉露出来 → 字标从页眉位滑到正中 →
  // 字内画面是「回去后主页 Hero 背景」（同一部片的 w1280 剧照，横版高清、与落地画面同图）→
  // 幕后切回主页（同步还原搜索下拉 / 主页主推海报）→ 主页从下方升上来盖住幕布。
  function returnHomeWithFlight(run) {
    const detailEl = document.querySelector('[data-lf-poster-target]')
    const origin = getFlightOrigin()
    const beforeRun = () => {
      if (origin?.type !== 'person') {
        if (origin?.origin === 'search' && origin.restore) setPendingSearchRestore(origin.restore)
        setPendingHomePoster({
          id: origin?.id,
          src: origin?.src || detailEl?.currentSrc || detailEl?.src,
        })
      }
    }
    // 只在影片详情页（有左栏大海报）才播幕布；从主页 / 人物页 / 类型页回主页直接切
    if (!detailEl || prefersReducedMotion()) {
      beforeRun()
      run()
      return
    }
    const m = movieRef.current
    // 字标里的「目标画面」必须和主页落地画面一致：优先用主页 Hero 正在用的那张横版剧照
    // （点击时的竖版小海报 origin.src 是给 Hero 中心海报还原用的，放大进巨幅镂空字里
    //  又糊又只剩中段特写，不能当字内画面）；没有 Hero 信息（深链直达详情页）时退回本片 w1280 剧照
    const toSrc = homeFeatureRef.current?.backdrop
      || homeFeatureRef.current?.poster
      || (m?.backdrop_path ? posterUrl(m.backdrop_path, 'w1280') : '')
      || (m ? posterFor(m, 'w1280') : '')
      || detailEl.currentSrc || detailEl.src || ''
    playTitleCurtain({
      fromSrc: curtainSourceImage() || '',
      toSrc,
      title: m?.title || m?.name || '',
      year: m?.year || '',
      onSwap: () => {
        beforeRun()
        flushSync(run)
      },
    })
  }

  // 回主页：清状态 + URL 回根（已是根则不入栈）。
  // 若当前在详情页，走反向海报飞行：详情左栏大 poster 飞回最初来源位。
  function goHome() {
    const run = () => {
      reqTokenRef.current++
      resetMovieView()
      setFlightOrigin(null)
      setView('home')
      if (window.location.pathname !== BASE_PATH) {
        window.history.pushState({ home: true }, '', BASE_PATH)
      }
      window.scrollTo(0, 0)
    }
    returnHomeWithFlight(run)
  }

  // 打开演职员详情页：source='tmdb' 时 id 直接是 TMDB person id；
  // source='tvmaze'（剧集 cast）时需先用名字查 TMDB person，再跳转
  //
  // target='new'：同步能拼出 URL 的调用点直接用 <NavLink> 了，走不到这里；
  // 会走到这里的是「剧集演职员」这类要先 await 查 id 的。await 期间调用栈已经退出点击事件，
  // 那时再 window.open 会被弹窗拦截，所以必须在点击的**同步阶段**先占一个空白标签页。
  async function openPerson({ id, name, source = 'tmdb', profileSrc = null, profilePath = null } = {},
                            { history: historyOpt = 'push', scroll = true, target = 'self', keepMovie = false } = {}) {
    let tab = target === 'new' ? preopenTab() : null
    if (target === 'new' && !tab) target = 'self' // 被拦截 → 退回原地跳转
    // 占位标签页在查到 TMDB id 之前标题是 about:blank，先把人名填上
    if (tab) setTabTitle(tab, name)

    let tmdbId = null
    if (source === 'tmdb' && id) {
      tmdbId = id
    } else if (name) {
      setPersonSearchLoading(true)
      setPersonSearchError('')
      try {
        const qs = new URLSearchParams({ q: name, limit: '1' })
        const r = await fetch(apiUrlWithLang(`/api/person/search?${qs}`))
        if (r.ok) {
          const data = await r.json()
          tmdbId = data.results?.[0]?.id
        }
      } catch { /* swallow */ }
      finally {
        setPersonSearchLoading(false)
      }
      if (!tmdbId) {
        closeTab(tab) // 查不到就别留个空白标签页
        setPersonSearchError(t('detail.couldntFindPerson', { name }))
        // 5 秒后自动清掉错误提示
        setTimeout(() => setPersonSearchError(''), 5000)
        return
      }
    }
    if (!tmdbId) { closeTab(tab); return }

    // 新标签页分支：当前页面完全不动，所以不碰 reqTokenRef / resetMovieView
    if (tab) {
      setTabUrl(tab, personUrl(tmdbId, name))
      return
    }

    // keepMovie：从详情页 Starring 进入人物页时保留原片全部状态，
    // 返回时可直接同步恢复详情舞台（共享元素反飞回头像），不用重新请求。
    if (!keepMovie) {
      reqTokenRef.current++
      resetMovieView()
    }
    // seed：人名 + 头像在首帧就位，共享元素转场的新快照里才有目标大图
    setPerson({
      id: tmdbId,
      name: name || '',
      profileSrc: profileSrc || null,
      profilePath: profilePath || null,
    })
    setView('person')
    const url = personUrl(tmdbId, name)
    if (historyOpt === 'push') {
      window.history.pushState({ person: true, id: tmdbId, name: name || '' }, '', url)
      canBackRef.current = true
    } else if (window.location.pathname !== url) {
      window.history.replaceState({ person: true, id: tmdbId, name: name || '' }, '', url)
    }
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // 从头像进入人物页（详情页 Starring 的方形头像 / 搜索下拉 People 的方形头像）：
  // 与海报→详情页同一套原生共享元素转场，头像飞成人物页左栏的大幅肖像。
  // 来源信息写进 flightOrigin，供 Back 原路飞回。
  function openPersonFromAvatar(p, extra = {}) {
    if (!p || !p.id) return
    const profilePath = extra.profilePath || p.profile_path || null
    const profileSrc = extra.src
      || (profilePath ? posterUrl(profilePath, 'w185') : p.image ? tvImageUrl(p.image) : null)
    const run = () => {
      const prevOrigin = extra.keepPrevOrigin ? getFlightOrigin() : null
      // 详情页两栏各自是内部滚动容器（window 不动），记下离开时的位置，返回时还原
      const posterPane = document.querySelector('[data-pane="poster"]')
      const galleryPane = document.querySelector('[data-pane="gallery"]')
      setFlightOrigin({
        type: 'person',
        id: p.id,
        name: p.name || '',
        src: profileSrc,
        origin: extra.origin || 'starring',
        fromTitle: extra.fromTitle || null,
        restore: extra.restore || null,
        prevOrigin,
        // 记下离开时的页面滚动位置：返回详情页时要在同一帧还原，头像得在新快照的视口里
        scrollY: window.scrollY || 0,
        paneScroll: {
          poster: posterPane?.scrollTop || 0,
          gallery: galleryPane?.scrollTop || 0,
        },
      })
      openPerson(
        { id: p.id, name: p.name || '', source: 'tmdb', profileSrc, profilePath },
        { history: 'push', scroll: false, keepMovie: !!extra.fromTitle },
      )
      // 人物页是整屏舞台，新页面从顶部开始
      window.scrollTo(0, 0)
      extra.onDone?.()
    }
    runPosterTransition({
      fromEl: extra.sourceEl,
      getTargetEl: () => document.querySelector('[data-lf-person-target]'),
      run,
    })
  }

  // 从人物页返回（Back / 浏览器后退）：肖像反飞回来源头像。
  // 目标页若是原详情页且数据仍在内存里，可直接同步恢复；若是搜索下拉，则同步还原下拉。
  function returnFromPersonWithFlight(run, targetSelector, beforeRun) {
    const fromEl = document.querySelector('[data-lf-person-target]')
    runPosterTransition({
      fromEl,
      beforeRun,
      getTargetEl: () => (targetSelector ? document.querySelector(targetSelector) : null),
      run,
    })
  }

  // <Credit> 的回调：剧集演职员没有 TMDB id，先占标签页再异步查（见 openPerson）
  function lookupPersonInNewTab(args) {
    return openPerson(args, { target: 'new' })
  }

  // 打开类型浏览页（已有 TMDB id）
  function openGenre(kind, id, name, { history: historyOpt = 'push', scroll = true } = {}) {
    if (!id) return
    reqTokenRef.current++
    resetMovieView()
    setGenre({ kind, id, name: name || '' })
    setView('genre')
    const url = genreUrl(kind, id, name)
    if (historyOpt === 'push') {
      window.history.pushState({ genre: true, kind, id, name: name || '' }, '', url)
      canBackRef.current = true
    } else if (window.location.pathname !== url) {
      window.history.replaceState({ genre: true, kind, id, name: name || '' }, '', url)
    }
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // 打开筛选发现页（kind = 电影/剧集标签；筛选/排序条件留在组件内，不进 URL）
  function openDiscover(kind, { history: historyOpt = 'push', scroll = true } = {}) {
    if (!DISCOVER_ENABLED) { goHome(); return }
    reqTokenRef.current++
    resetMovieView()
    setDiscover({ kind: kind === 'movie' ? 'movie' : 'tv' })
    setView('discover')
    const url = discoverUrl(kind)
    if (historyOpt === 'push') {
      window.history.pushState({ discover: true, kind }, '', url)
      canBackRef.current = true
    } else if (window.location.pathname !== url) {
      window.history.replaceState({ discover: true, kind }, '', url)
    }
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // 详情页点击 genres 字符串时调用：优先用静态英文名映射表反查 TMDB id；
  // 中文界面下类型名是中文（映射表命中不了），用后端返回的 genre_ids[idx] 兜底
  function openGenreByName(name, kind, idx) {
    const id = genreIdByName(name, kind) || movie?.genre_ids?.[idx] || null
    if (!id) return
    openGenre(kind, id, name)
  }

  // 语言切换：当前详情页立即用新语言重拉。
  // 电影和剧集都要 —— 剧集的载荷虽然来自 TVmaze，中文片名/简介/类型是后端从 TMDB
  // 叠上去的（server/tvmeta.js），不重拉就一直是上一个语言的。
  const prevApiLangRef = useRef(apiLang)
  useEffect(() => {
    if (prevApiLangRef.current === apiLang) return
    prevApiLangRef.current = apiLang
    if (view === 'movie' && movie) {
      openTitle(movie.kind === 'tv' ? 'tv' : 'movie', movie.id, { history: 'none', scroll: false, preload: false })
    }
    // 仅在语言变化时触发；openTitle 每次渲染都是新引用，不能进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiLang])

  // 标签页标题：当前页面 + 当前语言。
  // 电影/剧集、首页在这里统管；演职员页和类型页由各自组件设置 ——
  // App 手里只有 URL 里的 id，名字要等子组件取到数据 / 类型名录才有。
  useEffect(() => {
    if (view === 'movie') setDocTitle(movie?.title)
    else if (view === 'home') setDocTitle(null)
  }, [view, movie?.title, lang])

  // 进场开场：正中 LUMENFRAME 停留片刻（字内随机剧照 / 海报快速闪切，收尾落定到主页剧照）
  // → 页面自下方升上来覆盖幕布
  useEffect(() => {
    if (prefersReducedMotion()) {
      setIntroActive(false)
      return
    }
    const ctrl = playIntro({
      onDone: () => setIntroActive(false),
      stillItems: () => introTrendingRef.current || [],
      finalStill: () => homeFeatureRef.current?.backdrop || homeFeatureRef.current?.poster || '',
    })
    return () => ctrl.cancel()
  }, [])

  // 首屏深链直开
  useEffect(() => {
    // 发现页暂时下线：直接输入 /discover 或 /discover/tv 访问时替换成首页地址
    if (!DISCOVER_ENABLED && initialDiscoverRef.current) {
      window.history.replaceState({ home: true }, '', BASE_PATH)
    }
    if (initialTitleRef.current != null) {
      const { kind, id } = initialTitleRef.current
      openTitle(kind, id, { history: 'none', scroll: false })
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 浏览器前进 / 后退
  useEffect(() => {
    const onPop = () => {
      // 若正处于“字标进度条”预载途中（幕布锁着屏幕），先把它收掉再按后退路由落地
      cancelTitleCurtain()
      const titleRoute = parseTitleRoute()
      const personRoute = parsePersonRoute()
      const genreRoute = parseGenreRoute()
      const discoverRoute = parseDiscoverRoute()
      // 后退/前进到标题/演职员/类型/发现页时仍可继续后退；落到主页/库页则 Back 应回主页
      canBackRef.current = titleRoute != null || personRoute != null || genreRoute != null || (discoverRoute != null && DISCOVER_ENABLED)
      if (titleRoute != null) {
        // 从人物页后退回原详情页：肖像反飞回 Starring 头像（电影数据仍保留在内存里）
        const fo = getFlightOrigin()
        const curMovie = movieRef.current
        const canRestoreMovie = fo?.type === 'person' && fo.fromTitle && curMovie
          && curMovie.id === titleRoute.id && curMovie.kind === titleRoute.kind
          && fo.fromTitle.kind === titleRoute.kind && fo.fromTitle.id === titleRoute.id
        if (canRestoreMovie) {
          const prevOrigin = fo.prevOrigin || null
          const backScroll = fo.scrollY || 0
          // 先挂上两栏滚动还原值：DetailStage 在 flushSync 挂载的同一帧读它，
          // 新快照里 Starring 头像才会落在离开时的视口位置（不然两栏归零、头像在视口外拍不到）
          setPendingDetailScroll(fo.paneScroll || null)
          returnFromPersonWithFlight(
            () => {
              setFlightOrigin(prevOrigin)
              setView('movie')
              window.scrollTo(0, backScroll)
            },
            // 详情页 Starring 的 data-lf-person-avatar 挂在 img 本身（搜索下拉则挂在外层 div）
            `img[data-lf-person-avatar="${fo.id}"], [data-lf-person-avatar="${fo.id}"] img`,
          )
        } else {
          openTitle(titleRoute.kind, titleRoute.id, { history: 'none', scroll: false })
        }
      } else if (personRoute != null) {
        if (personRef.current?.id === personRoute.id) {
          // 回到同一个人的页面：保留 seed / 已加载状态，直接切回
          setView('person')
        } else {
          reqTokenRef.current++
          resetMovieView()
          setPerson({ id: personRoute.id, name: '' })
          setView('person')
        }
      } else if (genreRoute != null) {
        reqTokenRef.current++
        resetMovieView()
        setGenre({ kind: genreRoute.kind, id: genreRoute.id, name: '' })
        setView('genre')
      } else if (discoverRoute != null && DISCOVER_ENABLED) {
        reqTokenRef.current++
        resetMovieView()
        setDiscover({ kind: discoverRoute.kind })
        setView('discover')
      } else {
        // 从人物页后退回带搜索下拉的首页：肖像反飞回搜索里的那张头像缩略图
        const fo = getFlightOrigin()
        if (fo?.type === 'person' && fo.origin === 'search' && fo.restore) {
          const restore = fo.restore
          returnFromPersonWithFlight(
            () => {
              reqTokenRef.current++
              resetMovieView()
              setFlightOrigin(null)
              setView('home')
              window.scrollTo(0, 0)
            },
            `[data-lf-person-thumb="${fo.id}"] img`,
            () => setPendingSearchRestore(restore),
          )
          return
        }
        // 从详情页 Back 回首页：反向海报飞行（详情大 poster 飞回最初来源位）
        const run = () => {
          reqTokenRef.current++
          resetMovieView()
          setView('home')
          window.scrollTo(0, 0)
        }
        returnHomeWithFlight(run)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  // TV 剧集补充物料：TVmaze 主载荷不带剧照/海报/背景图/主创/官方预告，
  // 进入剧集详情（含深链与前进后退）后叠加拉取 /extras，失败静默退回基础展示。
  useEffect(() => {
    if (view !== 'movie' || movie?.kind !== 'tv' || !movie.id) return
    if (preloadedTvExtrasRef.current === movie.id) return
    const token = reqTokenRef.current
    const tvId = movie.id
    let alive = true
    setImagesLoading(true)
    fetch(apiUrlWithLang(`/api/tv/${tvId}/extras`))
      .then((r) => (r.ok ? r.json() : null))
      .then((ex) => {
        if (!alive || !ex || token !== reqTokenRef.current) return
        setMovie((prev) => (prev && prev.id === tvId ? {
          ...prev,
          backdrop_path: prev.backdrop_path || ex.backdrop_path || null,
          tmdb_id: prev.tmdb_id || ex.tmdb_id || null,
          trailerId: ex.trailer?.videoId || prev.trailerId || null,
          creators: ex.creators || [],
        } : prev))
        setBackdrops(ex.backdrops || [])
        setPosters(ex.posters || [])
      })
      .catch(() => {})
      .finally(() => { if (alive && token === reqTokenRef.current) setImagesLoading(false) })
    return () => { alive = false }
  }, [view, movie?.kind, movie?.id])

  const isHome = view === 'home' && !movie && !detailLoading

  // 详情页内联展开的长内容（分集 / 剧照 / 推荐 / 资源 / 播放源 / 截图）
  const detailSheets = movie && !detailLoading ? {
    episodes: movie.kind === 'tv' ? {
      title: t('showEpisodes.title'),
      node: <ShowEpisodes key={`episodes-${movie.id}`} show={movie} cardImage={cardImage} onSelectCardImage={setCardImage} />,
    } : null,
    tvBackdrops: movie.kind === 'tv' ? {
      title: t('tvBackdrops.title'),
      node: <TvBackdrops key={`backdrops-${movie.id}`} show={movie} selected={cardImage} onSelect={setCardImage} />,
    } : null,
    similar: {
      title: t('detail.recommendations'),
      node: (
        <>
          <TasteDiveSimilar key={`similar-${movie.id}`} movie={movie} embed />
          <AlsoLiked key={`liked-${movie.id}`} movie={movie} embed />
        </>
      ),
    },
    torrents: {
      title: t('torrents.title'),
      node: <Torrents key={`torrents-${movie.id}`} movie={movie} />,
    },
    play: {
      title: t('play.title'),
      node: <PlaySources key={`play-${movie.kind}-${movie.id}`} movie={movie} />,
    },
    filmGrab: movie.kind !== 'tv' ? {
      title: t('filmGrab.title'),
      node: <FilmGrabShots key={movie.id} movie={movie} selected={cardImage} onSelect={setCardImage} />,
    } : null,
  } : {}

  // 隐藏式抽拉页眉：优先用横版高清剧照 w1280 填充巨幅镂空字标（与字标接近 1:1，不糊）；
  // 没有剧照时才回退到竖版海报 w780。主页跟随居中主推，详情页轮播该片的剧照画廊。
  const detailPullBackdrops = view === 'movie'
    ? [...new Set([
        movie?.backdrop_path ? posterUrl(movie.backdrop_path, 'w1280') : '',
        ...backdrops.map((b) => (b?.file_path ? posterUrl(b.file_path, 'w1280') : '')),
      ])].filter(Boolean)
    : []
  const pullPosters = view === 'movie'
    ? (detailPullBackdrops.length
        ? detailPullBackdrops
        : [...new Set([
            detailPoster || (movie?.poster_path ? posterFor(movie, 'w780') : ''),
            ...posters.map((p) => (p?.file_path ? posterUrl(p.file_path, 'w780') : '')),
          ])].filter(Boolean))
    : (homeFeature?.backdrop ? [homeFeature.backdrop] : homeFeature?.poster ? [homeFeature.poster] : [])
  const pullTitle = view === 'movie' ? (movie?.title || movie?.name || '') : (homeFeature?.title || '')
  const pullYear = view === 'movie' ? (movie?.year || '') : (homeFeature?.year || '')
  // 顶部下拉揭示：页眉是背景延伸层，整页作为前景层盖在它上面；
  // 只有滚到顶后继续向上滚，前景层才整体下移把底下的页眉揭出来。
  const pullEnabled = (isHome || view === 'movie') && !introActive && !detailLoading
  const { collapse: collapsePull } =
    usePullReveal(pullEnabled, `${view}:${movie?.id ?? ''}`)
  // 底部页脚揭示（Footer Reveal）：只挂在影片详情页；与顶部页眉下拉互为镜像。
  // 长廊一开始露出就收起下拉页眉（collapsePull），两个 reveal 互斥，不会同时位移。
  const footEnabled = view === 'movie' && !!movie && !introActive && !detailLoading
  const footRollbackRef = useRef(null)
  const { close: closeFoot, expand: openFoot } =
    useFootReveal(footEnabled, `${view}:${movie?.id ?? ''}`, collapsePull, footRollbackRef)

  return (
    <div className={`relative flex min-h-screen flex-col bg-ink text-ink ${pullEnabled ? 'overflow-y-clip' : ''}`}>
      {/* 背景延伸层：位于整页背后 / 上方，平时被前景页完全遮住 */}
      {pullEnabled && (
        <PullDownHeader
          posters={pullPosters}
          title={pullTitle}
          year={pullYear}
          onHome={goHome}
          collapse={collapsePull}
        />
      )}
      {/* 底部艺术长廊页脚：贴在视口底部、位于前景页面层之下；页内滚到底后继续下滚，
          页面层向上抬起把它露出来（见 useFootReveal / .lf-artfoot） */}
      {footEnabled && (
        <FilmFooter
          movie={movie}
          ratings={ratings}
          detailsPoster={detailPoster}
          backdrops={backdrops}
          posters={posters}
          reviews={reviews}
          awards={awards}
          onClose={closeFoot}
          rollbackRef={footRollbackRef}
        />
      )}
      {/* 长廊入口：底部居中的深色 35mm 胶片票根（与回廊右上角深色返回票根首尾呼应）。
          挂在被位移的页面层之外，点它整页向上抬起展开回廊；回廊一露出立即隐去。
          桌面端默认藏在屏幕下方，鼠标移到其位置（底部热区）才从下方滑出 */}
      {footEnabled && (
        <div className="lf-foot-dock">
          <button
            type="button"
            className="lf-foot-entry"
            onClick={openFoot}
            aria-label={t('artfoot.entry')}
            title={t('artfoot.entry')}
          >
            <span className="lf-foot-entry-sprockets" aria-hidden="true" />
            <span className="lf-foot-entry-poster" aria-hidden="true">
              {(posterFor(movie, 'w185') || detailPoster) ? (
                <img src={posterFor(movie, 'w185') || detailPoster} alt="" draggable={false} />
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="14" rx="1.5" />
                  <line x1="7" y1="5" x2="7" y2="19" />
                  <line x1="17" y1="5" x2="17" y2="19" />
                </svg>
              )}
            </span>
            <span className="lf-foot-entry-perf" aria-hidden="true" />
            <span className="lf-foot-entry-title">{movie?.title || movie?.name || ''}</span>
            <span className="lf-foot-entry-arrow" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14" />
                <path d="m5.5 12.5 6.5 6.5 6.5-6.5" />
              </svg>
            </span>
          </button>
        </div>
      )}
      {/* 前景页面层：整体在页眉之上，只用暗投影像形成层级，不放白边；
          位移由 CSS 变量在 GPU 合成层完成，手势过程零 React 重渲染 */}
      <div className={`lf-pull-layer relative z-10 flex min-h-screen flex-col shadow-[0_-4px_16px_rgba(0,0,0,0.9)] ${isHome || view === 'movie' || view === 'person' ? 'bg-ink' : 'bg-paper'}`}>
      {!isHome && view !== 'movie' && view !== 'person' && <PosterBackground />}
      {/* 首次访问（localStorage 里还没有语言选择）时弹出的语言偏好选择；中文搁置期关闭 */}
      {LANG_SWITCH_ENABLED && <LanguagePicker />}
      {!detailLoading && (
        <Header view={view} onHome={goHome} onDiscover={() => {
          // 已在发现页时不重复入栈（重复 push 同一 URL 会堆历史条目）
          if (view !== 'discover') openDiscover('tv')
        }} />
      )}

      {/* TV 演员跳转 TMDB 时的查找提示：右下角 toast（上移避开语言切换按钮） */}
      {(personSearchLoading || personSearchError) && (
        <div className="fixed bottom-20 right-6 z-[1100] border border-zinc-200 bg-white px-4 py-3 text-xs shadow-lg">
          {personSearchLoading ? (
            <span className="text-zinc-700">{t('detail.lookingUpPerson')}</span>
          ) : (
            <span className="text-red-600">{personSearchError}</span>
          )}
        </div>
      )}

      {view === 'movie' && detailLoading ? (
        <TitleLoading
          title={preloadState?.title || movie?.title || movie?.name || ''}
          year={preloadState?.year || movie?.year || ''}
          posterSrc={preloadState?.posterSrc || detailPoster || posterFor(movie, 'w780')}
          backdropSrc={preloadState?.backdropSrc || (movie?.backdrop_path ? posterUrl(movie.backdrop_path, 'w1280') : null)}
          shots={preloadState?.shots || []}
          pct={preloadState?.pct || 0}
          stage={preloadState?.stage || 'detail'}
          error={preloadState?.error || ''}
          onRetry={preloadState ? () => openTitle(preloadState.kind, preloadState.id, {
            history: 'none', scroll: false, seed: preloadState.seed, preload: true,
          }) : null}
          onBack={goHome}
        />
      ) : view === 'movie' ? (
        <>
          <DetailStage
            key={`${movie?.kind || 'movie'}:${movie?.id || ''}`}
            movie={movie}
            error={error}
            posterSrc={detailPoster || posterFor(movie, 'w342')}
            ratings={ratings}
            ratingsLoading={ratingsLoading}
            specs={specs}
            specsLoading={specsLoading}
            posters={posters}
            backdrops={backdrops}
            imagesLoading={imagesLoading}
            setActivePoster={setActivePoster}
            setActiveBackdrop={setActiveBackdrop}
            onBack={() => (canBackRef.current ? window.history.back() : goHome())}
            onShare={() => { if (!shareOpen) collapsePull(); setShareOpen((v) => !v) }}
            shareMode={shareOpen}
            cardImage={cardImage}
            onSelectCardImage={setCardImage}
            cardPosterSrc={detailPoster || posterFor(movie, 'w780')}
            onLookupPerson={lookupPersonInNewTab}
            onOpenPerson={openPersonFromAvatar}
            onGenreByName={openGenreByName}
            onOpenTitle={openTitleFromHome}
            sheets={detailSheets}
            className={detailJustReady ? 'lf-detail-enter' : ''}
          />

          {/* 灯箱必须 portal 到 body：祖先 .lf-pull-layer 带 transform，
              会让 fixed 相对它定位（页面滚动后偏离视口），并被裁切 / 压在下层 */}
          {activePoster != null && createPortal(
            <div
              className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/90 p-4"
              onClick={() => setActivePoster(null)}
              role="dialog"
              aria-modal="true"
            >
              <img
                src={activePoster}
                alt={`${movie?.title || ''} poster`}
                crossOrigin="anonymous"
                className="max-h-[90dvh] max-w-[92vw] object-contain"
              />
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setActivePoster(null) }}
                aria-label="Close"
                className="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/30"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); downloadImage(activePoster, `${movie?.title || 'poster'} - poster.jpg`) }}
                aria-label={t('detail.downloadPoster')}
                className="absolute bottom-4 right-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/30"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            </div>,
            document.body,
          )}

          {activeBackdrop != null && createPortal(
            <div
              className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/90 p-4"
              onClick={() => setActiveBackdrop(null)}
              role="dialog"
              aria-modal="true"
            >
              <img
                src={activeBackdrop}
                alt={`${movie?.title || ''} backdrop`}
                crossOrigin="anonymous"
                className="max-h-[90dvh] max-w-[92vw] object-contain"
              />
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setActiveBackdrop(null) }}
                aria-label="Close"
                className="absolute right-4 top-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/30"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); downloadImage(activeBackdrop, `${movie?.title || 'backdrop'} - backdrop.jpg`) }}
                aria-label={t('detail.downloadBackdrop')}
                className="absolute bottom-4 right-4 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/30"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            </div>,
            document.body,
          )}
        </>
      ) : view === 'person' ? (
        person && (
          <PersonPage
            key={person.id}
            personId={person.id}
            seed={person}
            onBack={() => (canBackRef.current ? window.history.back() : goHome())}
            onOpenShow={openShow}
            onOpenTitle={openTitleFromHome}
          />
        )
      ) : view === 'genre' ? (
        <main
          className="mx-auto flex w-full flex-1 flex-col pt-20 sm:pt-24"
        >
          {genre && (
            <Suspense fallback={null}>
              <GenrePage
                kind={genre.kind}
                genreId={genre.id}
                genreName={genre.name}
                onBack={() => (canBackRef.current ? window.history.back() : goHome())}
              />
            </Suspense>
          )}
        </main>
      ) : view === 'discover' ? (
        <main
          className="mx-auto flex w-full flex-1 flex-col pt-20 sm:pt-24"
        >
          {discover && (
            <Suspense fallback={null}>
              <DiscoverPage
                kind={discover.kind}
                onKindChange={(next) => openDiscover(next)}
                onBack={() => (canBackRef.current ? window.history.back() : goHome())}
              />
            </Suspense>
          )}
        </main>
      ) : (
        <main className="mx-auto flex w-full flex-1 flex-col px-4 pt-20 sm:px-8 sm:pt-24 lg:px-12">
          {isHome && <HomeHero onOpenTitle={openTitleFromHome} onOpenPerson={openPersonFromAvatar} onCenterChange={setHomeFeature} />}
          {error && <p className="mt-4 text-sm text-red-500">{error}</p>}
        </main>
      )}
      {/* 首页的页脚收在 Hero 最下方；详情页 / 人物页是整屏舞台；其余页面仍跟在正文末尾 */}
      {!isHome && view !== 'movie' && view !== 'person' && <Footer />}
      </div>
    </div>
  )
}
