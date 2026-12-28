"""Provider routing for assistant image cards and DIL AsyncImage prefetching. Only search metadata is cached."""
import asyncio
import hashlib
import os
import re
from time import monotonic
from typing import Literal
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field


KEYS = {"web": "SERPER_API_KEY", "stock": "PEXELS_API_KEY"}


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
    choices = {
        "web": "for any recognizable object, part, product, species, place or software interface",
        "stock": "generic mood/background photography only (never for specific parts, products or UI)",
    }
    enabled = image_enabled()
    if not enabled:
        return f"- `{fence}` disabled. Omit image searches and Markdown images."
    return (f"- {fence}: host image search. Never claim to have seen results. Markdown `![](url)` blocked. "
            "JSON object with layout and items array. "
            "Per item: `query` (<=160 chars, concise English/precise terms, public only, no URLs/PII), required `type` (" +
            ", ".join(f"{k}={choices[k]}" for k in enabled) +
            "); optional `title`, `description`, `subtitle`, `count` (positive candidate count). "
            "`layout`: single (detail), list (text beside images), row/grid (captions below), hero, masonry, carousel.")


def image_guidance(catalog):
    fence = catalog["fences"].get("image")
    if not fence or not os.getenv(KEYS["web"], "").strip():
        return ""
    return (
        f"To recognize, locate or choose real things or navigate existing interfaces, illustrate with {fence}. "
        "Use actual photos or screenshots even when the user did not ask for pictures. Start with the first subject "
        "and give each distinct subject its own search query. Keep its image and explanation together. "
        "The client runs the searches. A table, drawing or link cannot show the actual appearance. "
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
_prefetch_slots = asyncio.Semaphore(2)
_locks = [asyncio.Lock() for _ in range(32)]


def _config_fingerprint(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]


async def search_images(request: ImageSearch):
    key = os.getenv(KEYS[request.type], "").strip()
    if not key:
        raise HTTPException(503, f"未配置 {KEYS[request.type]}")
    query = request.query.strip()
    cache_key = (request.type, query, request.count, _config_fingerprint(key))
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


_ATTR_STR_RE = re.compile(r"""\b(query|type)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
_ATTR_COUNT_RE = re.compile(r"""\bcount\s*=\s*(?:\{\s*(\d+)\s*\}|"(\d+)"|'(\d+)')""")
_FENCE_LINE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


class DilPrefetchScheduler:
    """Streaming SSE scanner that extracts complete static <AsyncImage ...> tags for background cache warming.

    Security & budget guarantees:
    - Ignores fenced code blocks (``` / ~~~).
    - Defers low-priority {:else} branches.
    - Uses the exact same ImageSearch Pydantic validation as /api/images/search.
    - Deduplicates queries and enforces per-turn prefetch budget.
    """

    def __init__(self, *, max_prefetch: int = 8):
        self.max_prefetch = max_prefetch
        self._buf = ""
        self._line_buf = ""
        self._fence_char: str | None = None
        self._fence_len = 0
        self._else_depth = 0
        self._seen: set[tuple[str, str, int]] = set()
        self.prefetched_count = 0

    def _scan_non_code(self, segment: str) -> list[ImageSearch]:
        if not segment:
            return []
        self._buf += segment
        requests: list[ImageSearch] = []
        enabled = image_enabled()
        if not enabled:
            self._buf = self._buf[-16:]
            return requests
        default_type = "web" if "web" in enabled else enabled[0]

        i = 0
        text = self._buf
        n = len(text)
        while i < n:
            if text.startswith("{:else", i):
                self._else_depth += 1
                i += 6
                continue
            if text.startswith("{/if}", i):
                if self._else_depth > 0:
                    self._else_depth -= 1
                i += 5
                continue
            idx = text.find("<AsyncImage", i)
            if idx < 0:
                # Retain small tail in case `<AsyncImage` is split across chunks.
                self._buf = text[max(i, n - 12):]
                return requests
            after_name = idx + len("<AsyncImage")
            if after_name >= n:
                self._buf = text[idx:]
                return requests
            if not (text[after_name].isspace() or text[after_name] in "/>"):
                i = after_name
                continue
            # Scan to closing `>` respecting quotes and braces.
            quote = ""
            brace = 0
            close_pos = -1
            j = after_name
            while j < n:
                ch = text[j]
                if quote:
                    if ch == "\\":
                        j += 2
                        continue
                    if ch == quote:
                        quote = ""
                elif ch in ('"', "'"):
                    quote = ch
                elif ch == "{":
                    brace += 1
                elif ch == "}" and brace > 0:
                    brace -= 1
                elif ch == ">" and brace == 0:
                    close_pos = j
                    break
                j += 1
            if close_pos < 0:
                # Cap incomplete tag buffer so malformed output cannot grow unbounded.
                self._buf = text[idx:] if (n - idx) <= 1024 else ""
                return requests

            tag_body = text[after_name:close_pos]
            i = close_pos + 1
            if self._else_depth > 0 or self.prefetched_count >= self.max_prefetch:
                continue
            attrs = {}
            for m in _ATTR_STR_RE.finditer(tag_body):
                attrs[m.group(1)] = (m.group(2) if m.group(2) is not None else m.group(3)).strip()
            query = attrs.get("query", "")
            if not query:
                continue
            req_type = attrs.get("type") or default_type
            if req_type not in enabled:
                req_type = default_type
            cm = _ATTR_COUNT_RE.search(tag_body)
            count = int(next(g for g in cm.groups() if g is not None)) if cm else 5
            count = max(1, min(10, count))
            dedupe_key = (req_type, re.sub(r"\s+", " ", query), count)
            if dedupe_key in self._seen:
                continue
            try:
                req = ImageSearch(query=query, type=req_type, count=count)
            except Exception:
                continue
            self._seen.add(dedupe_key)
            self.prefetched_count += 1
            requests.append(req)

        self._buf = ""
        return requests

    def feed(self, chunk: str) -> list[ImageSearch]:
        if not chunk or self.prefetched_count >= self.max_prefetch:
            return []
        self._line_buf += chunk
        results: list[ImageSearch] = []
        while "\n" in self._line_buf:
            line, self._line_buf = self._line_buf.split("\n", 1)
            stripped = line.rstrip("\r")
            if self._fence_char is None:
                m = _FENCE_LINE_RE.match(stripped)
                if m and not (m.group(1).startswith("`") and "`" in m.group(2)):
                    self._fence_char = m.group(1)[0]
                    self._fence_len = len(m.group(1))
                    self._buf = ""
                    continue
                results.extend(self._scan_non_code(line + "\n"))
            else:
                close_re = re.compile(r"^ {0,3}" + re.escape(self._fence_char) + "{" + str(self._fence_len) + r",}[ \t]*$")
                if close_re.match(stripped):
                    self._fence_char = None
                    self._fence_len = 0
        # Also peek current partial line when NOT inside a fence and NOT starting a fence marker!
        if self._fence_char is None and self._line_buf and not re.match(r"^ {0,3}(?:`|~)", self._line_buf):
            if ">" in self._line_buf:
                results.extend(self._scan_non_code(self._line_buf))
                self._line_buf = ""
        return results


async def prefetch_image(request: ImageSearch) -> bool:
    """Warm image_search._cache in the background using the same validated search path."""
    try:
        async with _prefetch_slots:
            await search_images(request)
            return True
    except (HTTPException, asyncio.CancelledError):
        return False
    except Exception:
        return False
