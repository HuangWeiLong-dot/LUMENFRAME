# -*- coding: utf-8 -*-
"""
stills_sources.py — 多来源电影剧照聚合与图片代理策略

把原来「只有 FilmGrab 一个站点」的剧照墙扩展成无水印的互补来源：
  1. Flim.ai        (https://flim.ai)                25 万+ 高清电影剧照，实体精确匹配，无水印
  2. DVDBeaver      (https://www.dvdbeaver.com)      蓝光/DVD 逐帧截图档案，无水印
  3. TMDB           (https://image.tmdb.org)         官方剧照兜底（读 server/.env 的 TMDB_API_KEY）
  4. FilmGrab       (https://film-grab.com)          原有策展片单（403 时优雅降级）

Caps-a-holic（https://caps-a-holic.com）抓下来的图全部带站点水印，已彻底移除；
MovieStillsDB（https://www.moviestillsdb.com）图片带站点水印，已从默认来源移除；
适配器仍保留，仅在显式传 sources=moviestillsdb 时启用。

统一数据结构：
  {"url": <代理用原始图片地址>, "thumb": <缩略图地址或 None>, "source": <来源 ID>}

所有图片都经 /api/proxy 白名单校验后转发，不落地存储。
仅供个人学习使用；各站图片版权归制片方/发行方所有，请勿公开分发或商业化。
"""

import os
import re
import json
import time
import logging
from concurrent.futures import ThreadPoolExecutor, wait
from urllib.parse import urljoin, urlparse, parse_qs, urlencode

from curl_cffi import requests as cffi_requests
from bs4 import BeautifulSoup

import filmgrab_scraper as fg

logger = logging.getLogger("filmgrab")

SOURCE_INFO = {
    "flim":          {"name": "Flim.ai",       "homepage": "https://flim.ai",              "kind": "HD film stills"},
    "dvdbeaver":     {"name": "DVDBeaver",     "homepage": "https://www.dvdbeaver.com",    "kind": "Blu-ray frame caps"},
    "tmdb":          {"name": "TMDB",          "homepage": "https://www.themoviedb.org",   "kind": "official backdrops"},
    "filmgrab":      {"name": "FilmGrab",      "homepage": "https://film-grab.com",        "kind": "curated frames"},
    "moviestillsdb": {"name": "MovieStillsDB", "homepage": "https://www.moviestillsdb.com", "kind": "publicity stills (watermarked)"},
}
DEFAULT_SOURCES = ("flim", "tmdb", "filmgrab")
# dvdbeaver 索引页偶发极慢、moviestillsdb 带水印：不默认启用，可通过 sources= 显式选择
MAX_PER_SOURCE = 45
MAX_TOTAL = 80
# 单次请求内等待各来源的预算（秒）：到点就带着已完成来源先返回。
# 国内机房连不上 film-grab.com 时旧逻辑会等它重试完 3×20s≈62s，超过 Nginx 60s 反代超时，
# 变成没有 CORS 头的 504；任何来源卡住都不能再拖垮整个接口。
AGGREGATE_BUDGET = 8.0
_FG_DISABLED_UNTIL = 0.0   # FilmGrab 不可用熔断时间戳（403 / 超时 / 连接失败）

_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
_REFERERS = {
    "film-grab.com": "https://film-grab.com/",
    "www.film-grab.com": "https://film-grab.com/",
    "www.moviestillsdb.com": "https://www.moviestillsdb.com/",
    "moviestillsdb.com": "https://www.moviestillsdb.com/",
    "image.tmdb.org": "https://www.themoviedb.org/",
    "flim-1-0-2.s3.eu-central-1.amazonaws.com": "https://app.flim.ai/",
    "www.dvdbeaver.com": "https://www.dvdbeaver.com/",
    "dvdbeaver.com": "https://www.dvdbeaver.com/",
}
_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")


def _get(url, *, params=None, referer=None, timeout=18, retries=1):
    """无状态 GET（线程安全，curl_cffi Chrome TLS 指纹 + 环境代理）。"""
    headers = dict(_HEADERS)
    if referer:
        headers["Referer"] = referer
    last = None
    for attempt in range(retries + 1):
        try:
            resp = cffi_requests.get(
                url,
                params=params,
                headers=headers,
                proxies=fg._PROXIES,
                impersonate="chrome",
                timeout=timeout,
            )
            if resp.status_code >= 400:
                raise RuntimeError("HTTP %s" % resp.status_code)
            return resp
        except Exception as exc:
            last = exc
            logger.debug("GET %s 失败 (%d): %s", url, attempt + 1, exc)
            if attempt < retries:
                time.sleep(0.6)
    raise last


def _tmdb_api_key():
    key = os.environ.get("TMDB_API_KEY", "").strip()
    if key:
        return key
    env_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server", ".env")
    try:
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line.startswith("TMDB_API_KEY="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return ""


# ----------------------------- 1. MovieStillsDB -----------------------------

def _moviestillsdb_detail(title, year=None, imdb_id=None):
    query = imdb_id if imdb_id and re.match(r"^tt\d+$", imdb_id) else title
    resp = _get("https://www.moviestillsdb.com/search", params={"query": query})
    soup = BeautifulSoup(resp.text, "html.parser")
    candidates = []
    for a in soup.select('a[href^="/movies/"]'):
        href = a.get("href", "")
        text = a.get_text(" ", strip=True)
        if href and text and re.search(r"-i\d+$", href):
            candidates.append((text, urljoin("https://www.moviestillsdb.com", href)))
    # 去重保序
    seen, uniq = set(), []
    for c in candidates:
        if c[1] not in seen:
            seen.add(c[1])
            uniq.append(c)
    picked = fg._pick_detail_url(title, uniq, year=year)
    if not picked:
        return None
    return picked[1]


def fetch_moviestillsdb(title, year=None, imdb_id=None, limit=MAX_PER_SOURCE):
    detail_url = _moviestillsdb_detail(title, year=year, imdb_id=imdb_id)
    if not detail_url:
        return []
    html = _get(detail_url).text
    m = re.search(r"window\.titleId\s*=\s*'(\d+)'", html)
    if not m:
        logger.warning("MovieStillsDB 页面 %s 未找到 titleId", detail_url)
        return []
    title_id = m.group(1)
    out = []
    for page in range(1, 5):
        if len(out) >= limit:
            break
        data = _get(
            "https://www.moviestillsdb.com/api/pictures",
            params={"t": title_id, "page": str(page), "sort": "popularity"},
            referer=detail_url,
        ).json()
        rows = data.get("data") or []
        if not rows:
            break
        for item in rows:
            if item.get("status") != 1 or item.get("has_nudity"):
                continue
            cat = (item.get("category") or {}).get("name", "")
            if cat and "poster" in cat.lower():
                continue
            preview = (item.get("preview") or {}).get("path")
            if not preview:
                continue
            out.append({"url": preview, "thumb": None, "source": "moviestillsdb"})
            if len(out) >= limit:
                break
        if not (data.get("links") or {}).get("next"):
            break
    return out


# ----------------------------- 3. FilmGrab ----------------------------------

def fetch_filmgrab(title, year=None, imdb_id=None, limit=MAX_PER_SOURCE):
    global _FG_DISABLED_UNTIL
    if time.time() < _FG_DISABLED_UNTIL:
        return []
    try:
        data = fg.fetch_screenshots(title, year)
    except Exception as exc:
        # 反爬 403 熔断 10 分钟；连接超时 / 被墙等网络不可达熔断 1 小时，避免每个新片名都白等重试
        _FG_DISABLED_UNTIL = time.time() + (600 if "403" in str(exc) else 3600)
        logger.info("FilmGrab 不可用（已跳过）: %s", exc)
        return []
    out = []
    for u in data.get("screenshots") or []:
        out.append({"url": u, "thumb": fg.thumb_variant(u), "source": "filmgrab"})
        if len(out) >= limit:
            break
    return out


# ----------------------------- 4. TMDB --------------------------------------

def fetch_tmdb(title, year=None, imdb_id=None, limit=MAX_PER_SOURCE):
    key = _tmdb_api_key()
    if not key:
        return []
    try:
        params = {"api_key": key, "query": title, "include_adult": "false"}
        if year:
            params["year"] = str(year)
        search = _get("https://api.themoviedb.org/3/search/movie", params=params).json()
        results = search.get("results") or []
        if not results:
            return []
        movie_id = results[0]["id"]
        images = _get(
            f"https://api.themoviedb.org/3/movie/{movie_id}/images",
            params={"api_key": key, "include_image_language": "en,null"},
        ).json()
        backdrops = sorted(
            images.get("backdrops") or [],
            key=lambda b: (b.get("vote_average") or 0, b.get("vote_count") or 0),
            reverse=True,
        )
        out = []
        for b in backdrops:
            path = b.get("file_path")
            if not path:
                continue
            out.append({
                "url": "https://image.tmdb.org/t/p/original" + path,
                "thumb": "https://image.tmdb.org/t/p/w780" + path,
                "source": "tmdb",
            })
            if len(out) >= limit:
                break
        return out
    except Exception as exc:
        logger.info("TMDB 剧照不可用（已跳过）: %s", exc)
        return []


# ----------------------------- 5. Flim.ai ----------------------------------

_FLIM_API = "https://api-elysia-prod.flim.ai/2.1.0"


def _flim_post(path, body):
    resp = cffi_requests.post(
        _FLIM_API + path,
        json=body,
        headers={**_HEADERS, "Origin": "https://app.flim.ai", "Referer": "https://app.flim.ai/"},
        proxies=fg._PROXIES,
        impersonate="chrome",
        timeout=20,
    )
    if resp.status_code >= 400:
        raise RuntimeError("HTTP %s" % resp.status_code)
    return resp.json()


def fetch_flim(title, year=None, imdb_id=None, limit=MAX_PER_SOURCE):
    """25 万+ 无水印电影剧照：先解析实体 ID，再按 movie_id 精确拉图。"""
    sug = _flim_post("/suggest-entities", {"media_type": "", "suggest": title}) or {}
    candidates = [
        (s["name"], s["id"])
        for s in sug.get("suggestions") or []
        if s.get("entity") in ("ENTITY_MOVIE", "ENTITY_DOCUMENTARY") and s.get("id")
    ]
    picked = fg._pick_detail_url(title, candidates, year=year)
    if not picked:
        return []
    movie_id = picked[1]
    resp = _flim_post("/search", {"search": {"movie_id": movie_id}, "number_per_pages": min(limit, 50)})
    images = ((resp.get("query_response") or {}).get("images")) or []
    out = []
    for im in images:
        full = im.get("medium_resolution_url") or im.get("thumbnail_url")
        if not full:
            continue
        out.append({
            "url": full,
            "thumb": im.get("thumbnail_url") or im.get("thumbnail_150px_url"),
            "source": "flim",
        })
        if len(out) >= limit:
            break
    return out


# ----------------------------- 6. DVDBeaver --------------------------------

def fetch_dvdbeaver(title, year=None, imdb_id=None, limit=MAX_PER_SOURCE):
    """无水印蓝光/DVD 逐帧截图：先查 A-Z 索引，再从评测页提取 800px / large 画面。"""
    base = "http://www.dvdbeaver.com/"
    first = re.sub(r"[^a-z0-9]", "", title.lower())[:1]
    letter = first if first and first.isalpha() else "num"
    cache_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".cache", "dvdbeaver")
    os.makedirs(cache_dir, exist_ok=True)
    cache_file = os.path.join(cache_dir, f"{letter}.htm")
    if os.path.exists(cache_file) and time.time() - os.path.getmtime(cache_file) < 7 * 86400:
        with open(cache_file, "r", encoding="utf-8", errors="replace") as f:
            listing = f.read()
    else:
        listing = _get(base + f"listing/{letter}.htm", timeout=25).text
        try:
            with open(cache_file, "w", encoding="utf-8") as f:
                f.write(listing)
        except OSError:
            pass
    soup = BeautifulSoup(listing, "html.parser")
    candidates = []
    for a in soup.select('a[href]'):
        text = a.get_text(" ", strip=True)
        href = a.get("href", "")
        if text and ".htm" in href and not href.startswith("#"):
            candidates.append((text, urljoin(base + "listing/", href)))
    # 去重保序
    seen, uniq = set(), []
    for c in candidates:
        if c[1] not in seen:
            seen.add(c[1])
            uniq.append(c)
    picked = fg._pick_detail_url(title, uniq, year=year)
    if not picked:
        return []
    page_url = picked[1]
    page_html = _get(page_url).text
    page = BeautifulSoup(page_html, "html.parser")
    out = []
    for img in page.select("img[src]"):
        src = img.get("src", "")
        # 截图命名为 <800|1280|1920>_<slug>_<nn>_<edition>.jpg，菜单/封面等排除
        m = re.search(r"(?:^|/)(\d{3,4})_([^/]+\.jpg)$", src, re.I)
        if not m or m.group(2).lower().startswith(("menu", "cover", "title", "rating", "bitrate")):
            continue
        full_url = urljoin(page_url, src)
        parent_href = img.parent.get("href", "") if img.parent else ""
        if "/large/large_" in parent_href:
            full_url = urljoin(page_url, parent_href)
        out.append({"url": full_url, "thumb": urljoin(page_url, src), "source": "dvdbeaver"})
        if len(out) >= limit:
            break
    return out


# ----------------------------- 聚合 -----------------------------------------

_FETCHERS = {
    "flim": fetch_flim,
    "dvdbeaver": fetch_dvdbeaver,
    "tmdb": fetch_tmdb,
    "filmgrab": fetch_filmgrab,
    "moviestillsdb": fetch_moviestillsdb,
}


def aggregate(title, year=None, imdb_id=None, sources=None):
    """
    并发抓取各来源，按来源轮转交错合并（保证首屏就能看到多元来源），去重。
    返回 {"items": [...], "sources": [{"id","name","count","status"}]}。
    """
    if sources:
        wanted = [s.strip().lower() for s in sources if s.strip().lower() in _FETCHERS]
    else:
        wanted = list(DEFAULT_SOURCES)
    if not wanted:
        wanted = list(DEFAULT_SOURCES)

    global _FG_DISABLED_UNTIL
    collected = {s: [] for s in wanted}
    meta = {}
    pool = ThreadPoolExecutor(max_workers=min(5, len(wanted)))
    futures = {
        pool.submit(_FETCHERS[s], title, year, imdb_id): s
        for s in wanted
    }
    done, pending = wait(futures, timeout=AGGREGATE_BUDGET)
    for fut in done:
        sid = futures[fut]
        try:
            items = fut.result() or []
            collected[sid] = items
            meta[sid] = "ok"
        except Exception as exc:
            logger.warning("来源 %s 抓取失败: %s", sid, exc)
            meta[sid] = "error"
    for fut in pending:
        sid = futures[fut]
        meta[sid] = "timeout"
        if sid == "filmgrab":
            _FG_DISABLED_UNTIL = time.time() + 3600
        fut.cancel()
        logger.warning("来源 %s 超过 %.0fs 预算仍未返回，先返回其余来源", sid, AGGREGATE_BUDGET)
    # 不等待仍在跑上游请求的线程结束（shutdown(wait=False)），否则仍会被它们拖回长等待
    pool.shutdown(wait=False, cancel_futures=True)

    # 轮转交错，避免某一家把整页占满
    merged, seen = [], set()
    buckets = [list(collected[s]) for s in wanted]
    while len(merged) < MAX_TOTAL and any(buckets):
        for i, bucket in enumerate(buckets):
            if not bucket:
                continue
            item = bucket.pop(0)
            u = item["url"]
            if u in seen:
                continue
            seen.add(u)
            merged.append(item)
            if len(merged) >= MAX_TOTAL:
                break

    source_meta = [
        {
            "id": s,
            "name": SOURCE_INFO[s]["name"],
            "count": len(collected[s]),
            "status": meta.get(s, "ok"),
        }
        for s in wanted
    ]
    return {"items": merged, "sources": source_meta}


# ----------------------------- 图片代理策略 ---------------------------------

def is_allowed_image_url(url):
    """白名单：仅允许 4 个来源域名的图片地址。"""
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    host = parsed.hostname
    if parsed.scheme not in ("http", "https") or host not in _REFERERS:
        return False
    path = parsed.path.lower()
    qs = parse_qs(parsed.query)

    if host in ("film-grab.com", "www.film-grab.com"):
        return path.startswith("/wp-content/uploads/") and any(path.endswith(e) for e in _IMAGE_EXTS)
    if host in ("www.moviestillsdb.com", "moviestillsdb.com"):
        return path.startswith("/i/") and any(path.endswith(e) for e in _IMAGE_EXTS)
    if host == "image.tmdb.org":
        return path.startswith("/t/p/") and any(path.endswith(e) for e in _IMAGE_EXTS)
    if host == "flim-1-0-2.s3.eu-central-1.amazonaws.com":
        return path.startswith("/thumbs/") and any(path.endswith(e) for e in _IMAGE_EXTS)
    if host in ("www.dvdbeaver.com", "dvdbeaver.com"):
        return "/film" in path and any(path.endswith(e) for e in _IMAGE_EXTS)
    return False


def thumb_variant(url):
    """推导缩略图地址；推导不出返回 None（代理会使用原图）。"""
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    host, path = parsed.hostname, parsed.path
    if host in ("film-grab.com", "www.film-grab.com"):
        return fg.thumb_variant(url)
    if host == "image.tmdb.org":
        if "/t/p/original/" in path:
            return url.replace("/t/p/original/", "/t/p/w780/", 1)
        return None
    if host == "flim-1-0-2.s3.eu-central-1.amazonaws.com":
        if "/thumbs/hd_720px/" in path:
            return url.replace("/thumbs/hd_720px/", "/thumbs/thumbnail/", 1)
        return None
    if host in ("www.dvdbeaver.com", "dvdbeaver.com"):
        # large/large_<slug>.jpg -> <800px>_<slug>.jpg
        m = re.search(r"/large/large_([^/]+\.jpg)$", path)
        if m:
            return url[:m.start()] + "/800_" + m.group(1)
        return None
    # MovieStillsDB 只有 160x / 500x，500x 本身仅 ~60KB，网格直接用它更清晰
    return None


def source_of(url):
    try:
        host = urlparse(url).hostname or ""
    except ValueError:
        return "unknown"
    if "film-grab.com" in host:
        return "filmgrab"
    if "moviestillsdb.com" in host:
        return "moviestillsdb"
    if "image.tmdb.org" in host:
        return "tmdb"
    if "flim-1-0-2.s3" in host:
        return "flim"
    if "dvdbeaver.com" in host:
        return "dvdbeaver"
    return "unknown"


def fetch_image(url, timeout=20):
    """代理下载图片，返回 (content_bytes, content_type)。"""
    host = urlparse(url).hostname or ""
    resp = _get(url, referer=_REFERERS.get(host), timeout=timeout, retries=1)
    content = resp.content
    content_type = resp.headers.get("Content-Type", "").split(";")[0].strip()
    if not content_type or not content_type.startswith("image/"):
        content_type = fg.sniff_image_type(content)
    return content, content_type
