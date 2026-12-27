import time
from fastapi import APIRouter
from typing import Optional
from helper.is_site_available import check_if_site_available
from fastapi import status
from helper.error_messages import error_handler

router = APIRouter(tags=["Search"])

# 站点被墙/超时（国内服务器直连海外种子站）时按“暂无结果”返回 200 空列表：
# 前端把非 2xx 也当无结果，但浏览器控制台会留下红色 403/404 报错。
# 同时把不可达站点短期记住，避免每次开详情页都重复等 8s 连接超时。
_BLOCKED_TTL = 600
_blocked_until = {}


def _empty(page=None, blocked=False):
    data = {"data": [], "total": 0, "current_page": page, "total_pages": None}
    if blocked:
        data["blocked"] = True
    return data


@router.get("/")
@router.get("")
async def search_for_torrents(
    site: str, query: str, limit: Optional[int] = 0, page: Optional[int] = 1
):
    site = site.lower()
    query = query.lower()
    if time.time() < _blocked_until.get(site, 0):
        return _empty(blocked=True)

    all_sites = check_if_site_available(site)
    if all_sites:
        limit = (
            all_sites[site]["limit"]
            if limit == 0 or limit > all_sites[site]["limit"]
            else limit
        )

        resp = await all_sites[site]["website"]().search(query, page, limit)
        if resp is None:
            _blocked_until[site] = time.time() + _BLOCKED_TTL
            return _empty(blocked=True)
        elif len(resp["data"]) > 0:
            return resp
        else:
            return _empty(page)

    return error_handler(
        status_code=status.HTTP_404_NOT_FOUND,
        json_message={"error": "Selected Site Not Available"},
    )
