import os
import asyncio
import aiohttp
from .asyncioPoliciesFix import decorator_asyncio_fix
from constants.headers import HEADER_AIO

HTTP_PROXY = os.environ.get("HTTP_PROXY", None)
# 国内服务器直连海外种子站会被丢包黑洞，不设超时单个请求能挂几分钟
REQUEST_TIMEOUT = 8


class Scraper:
    @decorator_asyncio_fix
    async def _get_html(self, session, url):
        try:
            async with session.get(
                url,
                headers=HEADER_AIO,
                proxy=HTTP_PROXY,
                timeout=aiohttp.ClientTimeout(total=REQUEST_TIMEOUT),
            ) as r:
                return await r.text()
        except:
            return None

    async def get_all_results(self, session, url):
        return await asyncio.gather(asyncio.create_task(self._get_html(session, url)))
