"""Provider routing for assistant image cards. Only search metadata is cached."""
import asyncio
import os
from time import monotonic
from typing import Literal
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field


KEYS = {"stock": "PEXELS_API_KEY", "web": "SERPER_API_KEY"}


class ImageSearch(BaseModel):
    query: str = Field(min_length=1, max_length=160, pattern=r"\S")
    type: Literal["stock", "web"]
    count: int = Field(default=5, ge=1, le=10, strict=True)


def validate_gallery(body):
    if not isinstance(body, dict) or body.get("layout", "list") not in (
            "single", "list", "grid", "row", "hero", "masonry", "carousel"):
        raise ValueError("无效的图片布局")
    if "items" not in body:
        ImageSearch(**body)
        return
    items = body["items"]
    if not isinstance(items, list) or not 1 <= len(items) <= 6:
        raise ValueError("图片组需要 1 至 6 项")
    for item in items:
        ImageSearch(**item)


def image_rule(fence):
    choices = {"stock": "通用摄影和装饰素材，优先英文检索", "web": "特定实体、商品、地点和全网图片"}
    enabled = [k for k in KEYS if os.getenv(KEYS[k], "").strip()]
    if not enabled:
        return f"{fence} 未启用，禁止生成。"
    return (f"{fence}：真实照片有助于识别、比较或选择时主动使用。每组一个 JSON 围栏，组内图片不可拆成多个围栏。"
            f'示例 {{"layout":"row","items":[{{"query":"ocean","type":"{enabled[0]}"}},{{"query":"forest","type":"{enabled[0]}"}}]}}。'
            "每组1至6张，全回答最多6种不同搜索，演示多种布局时复用相同搜索。"
            "按意图选 layout：single 单张大图，row 双图或三图并排，grid 网格（4张为四宫格），hero 左侧竖版主图配右侧上下两张横图，说明写在围栏下方，"
            "masonry 瀑布流，carousel 横向滑动，list 左图右文。图片项为"
            '{"query":"公开检索词","type":"' + enabled[0] + '","count":5,"title":"名称","subtitle":"副标题","description":"说明"}。'
            "自行指定 type，仅可用 " + "，".join(k + " 用于" + choices[k] for k in enabled) +
            "。query 最多 160 字，不含隐私或网址。count 为候选数 1-10，展示一张。后三个文字字段可省。图片仅供参考，勿声称已核实商品或价格。")


def https_host(url):
    if not isinstance(url, str) or not url.startswith("https://") or "\\" in url:
        return None
    try:
        parts = urlsplit(url)
        if not parts.username and parts.port in (None, 443):
            return parts.hostname
    except ValueError:
        return None


def normalize(data, stock, count):
    rows = data.get("photos" if stock else "images") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise HTTPException(502, "图片服务返回格式异常")
    results = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        if stock:
            sizes = row.get("src")
            thumb = (sizes.get("large") or sizes.get("medium")) if isinstance(sizes, dict) else None
            source = row.get("url")
            credit = "Pexels · " + str(row.get("photographer") or "摄影作品")
        else:
            thumb = row.get("thumbnailUrl") or row.get("imageUrl")
            source = row.get("link") or row.get("imageUrl")
            credit = https_host(source)
        if not https_host(thumb) or not https_host(source) or thumb in seen:
            continue
        seen.add(thumb)
        results.append({"thumbnail": thumb, "source": source, "credit": credit})
        if len(results) == count:
            break
    return results


_cache = {}
_slots = asyncio.Semaphore(4)
_locks = [asyncio.Lock() for _ in range(32)]


async def search_images(request: ImageSearch):
    key = os.getenv(KEYS[request.type], "").strip()
    if not key:
        raise HTTPException(503, f"未配置 {KEYS[request.type]}")
    query = request.query.strip()
    cache_key = (request.type, query, request.count)
    async with _locks[hash(cache_key) % len(_locks)]:
        cached = _cache.get(cache_key)
        if cached and cached[0] > monotonic():
            return cached[1]
        stock = request.type == "stock"
        try:
            async with _slots, httpx.AsyncClient(timeout=10, trust_env=False,
                    proxy=os.getenv("UPSTREAM_PROXY_URL", "").strip() or None) as client:
                if stock:
                    response = await client.get("https://api.pexels.com/v1/search",
                        headers={"Authorization": key}, params={"query": query, "per_page": request.count})
                else:
                    response = await client.post("https://google.serper.dev/images",
                        headers={"X-API-KEY": key}, json={"q": query, "num": request.count})
                response.raise_for_status()
                result = {"images": normalize(response.json(), stock, request.count)}
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 429:
                raise HTTPException(429, "图片搜索额度不足或请求过于频繁") from None
            if exc.response.status_code in (401, 403):
                raise HTTPException(502, "图片搜索授权失败") from None
            raise HTTPException(502, "图片搜索失败") from None
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "图片搜索暂时不可用") from None
        if len(_cache) >= 256:
            _cache.pop(next(iter(_cache)))
        _cache[cache_key] = (monotonic() + (3600 if result["images"] else 60), result)
        return result
