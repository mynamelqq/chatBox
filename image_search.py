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
    count: int = Field(default=5, ge=1, strict=True)


def validate_gallery(body):
    if not isinstance(body, dict) or body.get("layout", "list") not in (
            "single", "list", "grid", "row", "hero", "masonry", "carousel"):
        raise ValueError("无效的图片布局")
    if "items" not in body:
        ImageSearch(**body)
        return
    items = body["items"]
    if not isinstance(items, list) or not items:
        raise ValueError("图片组不能为空")
    for item in items:
        ImageSearch(**item)


def image_enabled():
    return [k for k in KEYS if os.getenv(KEYS[k], "").strip()]


def image_rule(fence):
    choices = {"stock": "generic scenes or mood photos", "web": "identifiable subjects or interfaces"}
    enabled = image_enabled()
    if not enabled:
        return f"- `{fence}` disabled. Omit image searches and Markdown images."
    return (f"- {fence}: host image search. Never claim to have seen results. Markdown `![](url)` blocked. "
            "JSON object with layout and items array. "
            "Per item: `query` (<=160 chars, public only, no URLs/PII), `type` (" +
            ", ".join(f"{k}={choices[k]}" for k in enabled) +
            "); optional `title`, `description`, `subtitle`, `count` (positive candidate count). "
            "`layout`: single (detail), list (text beside images), row/grid (captions below), hero, masonry, carousel.")


def image_guidance(catalog):
    fence = catalog["fences"].get("image")
    if not fence or not os.getenv(KEYS["web"], "").strip():
        return ""
    return (
        "Primary visual medium for real-world subjects and software tutorials: photographs and screenshots. "
        f"In these answers, use {fence} as the main illustration throughout. Show each real object, part or "
        "screen at its point of use. Use diagrams only for invisible relationships. The client searches "
        "automatically for each query you write, so you can request images without browsing or knowing URLs. "
        f"Syntax:\n```{fence}\n"
        '{"items":[{"type":"web","query":"<precise public image search terms>","title":"<name>","description":"<explanation>"}]}\n'
        "```\nUse as many items and blocks as helpful. Choose layout to fit the content. "
        "Never imply you inspected a search result."
    )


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
        item = {"thumbnail": thumb, "source": source, "credit": credit}
        if not stock and https_host(row.get("imageUrl")) and row["imageUrl"] != thumb:
            item["original"] = row["imageUrl"]
        results.append(item)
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
