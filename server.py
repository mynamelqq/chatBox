"""A small Anthropic Messages API proxy built with FastAPI."""

import asyncio
import base64
import json
import logging
import os
import sqlite3
import uuid
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import quote, urlsplit

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

load_dotenv()

API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
API_BASE_URL = os.getenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com").rstrip("/")
MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-20250514")
LOCAL_MODEL_PATH = os.getenv("VLLM_MODEL_PATH", r"F:\AAA model\Qwen3___5-9B")
LOCAL_MODEL_NAME = os.getenv("VLLM_MODEL_NAME", "Qwen3___5-9B")
MAX_TOKENS = int(os.getenv("ANTHROPIC_MAX_TOKENS", "32768"))
CONNECT_TIMEOUT = float(os.getenv("ANTHROPIC_CONNECT_TIMEOUT", "15"))
READ_TIMEOUT = float(os.getenv("ANTHROPIC_READ_TIMEOUT", "180"))
WRITE_TIMEOUT = float(os.getenv("ANTHROPIC_WRITE_TIMEOUT", "30"))
POOL_TIMEOUT = float(os.getenv("ANTHROPIC_POOL_TIMEOUT", "15"))
# Set this to a local HTTP proxy (for example Clash Verge: http://127.0.0.1:7890).
# An explicit proxy is more reliable than inheriting Windows system proxy settings.
UPSTREAM_PROXY_URL = os.getenv("UPSTREAM_PROXY_URL", "").strip() or None
MESSAGES_URL = f"{API_BASE_URL}/messages" if API_BASE_URL.endswith("/v1") else f"{API_BASE_URL}/v1/messages"
BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "chat.db"
TRANSIENT_STATUS_CODES = {429, 500, 502, 503, 504}
MAX_PROVIDER_ATTEMPTS = 3
MAX_IMAGES_PER_MESSAGE = 4
MAX_IMAGE_BYTES = 5 * 1024 * 1024
SUPPORTED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}
ProviderFormat = Literal["anthropic", "openai", "gemini"]
INITIAL_PROVIDER_FORMAT = os.getenv("CHAT_PROVIDER_FORMAT", "anthropic")
LOCAL_API_KEY = os.getenv("VLLM_API_KEY", "").strip()
PROFILE_DEFAULT_FORMAT: ProviderFormat = "openai"

logger = logging.getLogger("uvicorn.error")

SVG_INSTRUCTIONS = """在用户要求画图，或图解能明显帮助理解架构、数据流、结构和算法时，可在 Markdown 正文中插入静态 SVG。
每张图用独立的 ```svg-render 代码块，开头和结尾围栏各占一行。用户要看源码时用普通 ```svg。不要用图片模型或 Mermaid。
绘图前先确定节点数、分层、文字行数和连接方向。优先自上而下的单列流程或双列分支。复杂图拆成几幅，避免缩小字号。
画布透明，不画整张底色、外框、阴影或重复大标题。用 <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 270" fill="currentColor"> 起笔，270 换成实际内容高度加底部留白。首个子元素用简短 title 描述图意。
以宽 340 为基准，四周留 5–10。单列宽 260、x=40。双列宽 156、x=5 和 179，文字中心分别为 83、257。主节点居中 x=170（文字锚点）。行间留 16–32 给连线。其他画布按比例调整所有尺寸。
节点用圆角矩形 rx=7 或 8，描边宽 1，填充与描边同色，仅用 fill-opacity="0.09" 至 "0.12" 降低填充浓度。中性 #888888，常规分支 #64748b，重点分支 #0d9488。同类同色，避免大面积实色。
文字用 fill="currentColor"、text-anchor="middle"，主标签 font-size="13" font-weight="600"，说明字号 10.5–11、字重 400。左右内边距至少 8，每行按汉字约一个字号估算。长文精简或分行，每行间距 16–18，并增高节点。单行框高约 38，双行 44–61，三行约 72。
双行节点示例（坐标应按实际布局调整）：
<g><rect x="40" y="4" width="260" height="44" rx="7" fill="#0d9488" fill-opacity="0.09" stroke="#0d9488"/><text x="170" y="21" text-anchor="middle" font-size="13" font-weight="600" fill="currentColor">请求进入</text><text x="170" y="37" text-anchor="middle" font-size="11" fill="currentColor">客户端发送消息</text></g>
连线从边缘中点到目标边缘，优先水平或垂直折线。分支共用主干，避免交叉、穿框和压字。用 stroke="#999" stroke-width="1.5" fill="none"。有方向时用开放式箭头，如 <path d="M170 48 V61 M166 56 L170 61 L174 56" fill="none" stroke="#999" stroke-width="1.5"/>。
按阅读顺序逐个输出完整 g 和连接线，及时闭合以便预览。检查每行文字在框内、箭头方向符合语义、最后一个节点未被裁切。转义 XML 中的 & 和 <，闭合 svg 和围栏。需要补充说明时，紧接围栏下一行写 *一句简短图注*，不要空行或重复图中文字。
仅用 svg、title、desc、g、rect、circle、ellipse、line、path、polyline、polygon、text、tspan、defs、marker、linearGradient、radialGradient、stop。
仅用原生展示属性。仅允许 url(#id) 引用已定义的图内渐变或 marker-end/marker-start 箭头。禁止 style、class、脚本、事件、动画、图片、外链、DTD 和 XML 声明。"""


def normalize_base_url(value: str) -> str:
    """Normalize a provider base URL to its host or /v1 root."""
    url = value.strip().rstrip("/")
    for suffix in ("/chat/completions", "/messages", ":generateContent", ":streamGenerateContent"):
        if url.endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
    return url


def provider_origin(url: str) -> tuple:
    try:
        parts = urlsplit(url)
        if (parts.scheme in ("http", "https") and parts.hostname and parts.username is None
                and not parts.query and not parts.fragment and "\\" not in url):
            return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        pass
    raise HTTPException(status_code=422, detail="请填写完整的 HTTP 或 HTTPS 接口地址，不含凭据、查询参数或片段。")


def validate_images(images: list["ImageAttachment"]) -> None:
    for image in images:
        if image.media_type not in SUPPORTED_IMAGE_TYPES:
            raise HTTPException(status_code=422, detail="仅支持 JPEG、PNG、GIF 或 WebP 图片。")
        try:
            raw = base64.b64decode(image.data, validate=True)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="图片数据格式无效。") from exc
        if not raw or len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=422, detail="单张图片不能超过 5MB。")


def serialize_user_content(text: str, images: list["ImageAttachment"]) -> str:
    if not images:
        return text
    return json.dumps(
        {"version": 1, "text": text, "images": [image.model_dump() for image in images]},
        ensure_ascii=False,
        separators=(",", ":"),
    )


def parse_stored_content(value: str, has_images: bool | None = None) -> tuple[str, list[dict[str, str]]]:
    # NULL marks legacy rows where only the original attachment envelope is identifiable.
    if has_images == 0:
        return value, []
    try:
        decoded = json.loads(value)
    except (TypeError, ValueError, RecursionError):
        return value, []
    if not isinstance(decoded, dict) or decoded.get("version") != 1:
        return value, []
    text = decoded.get("text", "")
    images = decoded.get("images", [])
    if (set(decoded) != {"version", "text", "images"} or not isinstance(text, str)
            or not isinstance(images, list) or not images):
        return value, []
    safe_images = [
        image for image in images
        if isinstance(image, dict)
        and isinstance(image.get("media_type"), str)
        and image["media_type"] in SUPPORTED_IMAGE_TYPES
        and isinstance(image.get("data"), str)
    ]
    return (text, safe_images) if len(images) == len(safe_images) else (value, [])


def conversation_rows(connection: sqlite3.Connection, session_id: str, *, latest_only=False) -> list[dict]:
    """Group answers by question. Older databases only recorded chronological order."""
    rows = connection.execute(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY id", (session_id,)
    )
    turns = {}
    previous = None
    for row in rows:
        item = dict(row)
        if item["role"] == "user":
            previous = item["id"]
            turns[previous] = [item]
        else:
            question = item["reply_to"] or previous
            item["reply_to"] = question
            turns.setdefault(question, []).append(item)
    result = []
    for turn in turns.values():
        if latest_only and len(turn) > 2:
            result.extend((turn[0], turn[-1]))
        else:
            if len(turn) > 2:
                for version, answer in enumerate(turn[1:], 1):
                    answer["version"] = version
                    answer["version_count"] = len(turn) - 1
            result.extend(turn)
    return result


def provider_history(rows: list[dict], provider_format: ProviderFormat) -> list[dict[str, object]]:
    history: list[dict[str, object]] = []
    for row in rows:
        text, images = parse_stored_content(row["content"], row.get("has_images") if row["role"] == "user" else False)
        if provider_format == "gemini":
            parts: list[dict[str, object]] = []
            if text:
                parts.append({"text": text})
            parts.extend(
                {"inline_data": {"mime_type": image["media_type"], "data": image["data"]}}
                for image in images
            )
            history.append({"role": "model" if row["role"] == "assistant" else "user", "parts": parts})
            continue
        if provider_format == "anthropic":
            content: list[dict[str, object]] = []
            if text:
                content.append({"type": "text", "text": text})
            content.extend(
                {"type": "image", "source": {"type": "base64", "media_type": image["media_type"], "data": image["data"]}}
                for image in images
            )
        else:
            content = []
            if text:
                content.append({"type": "text", "text": text})
            content.extend(
                {"type": "image_url", "image_url": {"url": f"data:{image['media_type']};base64,{image['data']}"}}
                for image in images
            )
        history.append({"role": row["role"], "content": content if (images or provider_format == "anthropic") else text})
    return history


def anthropic_payload(model: str, history: list[dict[str, object]], thinking_level: str) -> dict[str, object]:
    payload: dict[str, object] = {"model": model, "max_tokens": MAX_TOKENS, "messages": history}
    # Claude 5 uses adaptive thinking and effort instead of a token budget.
    if model.lower().startswith("claude-") and any(
        model.lower().startswith(f"claude-{family}-5") for family in ("opus", "sonnet", "haiku", "fable", "mythos")
    ):
        payload["thinking"] = {"type": "adaptive"}
        payload["output_config"] = {"effort": thinking_level}
    elif thinking_level != "low":
        budget_ratio = {"medium": 0.55, "high": 0.9}[thinking_level]
        # Reserve the extra output capacity for visible text.
        budget_cap = {"medium": 6144, "high": 9216}[thinking_level]
        budget_tokens = min(budget_cap, max(1024, int(MAX_TOKENS * budget_ratio)))
        payload["max_tokens"] = max(MAX_TOKENS, budget_tokens + 512)
        payload["thinking"] = {"type": "enabled", "budget_tokens": budget_tokens}
    return payload


def gemini_stream_url(base_url: str, model: str) -> str:
    """Build the Gemini streaming endpoint from a host or v1beta base URL."""
    base = normalize_base_url(base_url).rstrip("/")
    if "/models/" in base:
        base = base.split("/models/", 1)[0]
    version_root = base if base.endswith("/v1beta") else f"{base}/v1beta"
    return f"{version_root}/models/{quote(model, safe='-._')}:streamGenerateContent?alt=sse"


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1)


class ImageAttachment(BaseModel):
    media_type: str
    data: str = Field(min_length=1, max_length=MAX_IMAGE_BYTES * 4 // 3 + 16)
    name: str = Field(default="图片", max_length=240)


class ChatRequest(BaseModel):
    session_id: str
    request_id: uuid.UUID | None = None
    resume_from: int | None = Field(default=None, ge=0)
    content: str = ""
    images: list[ImageAttachment] = Field(default_factory=list, max_length=MAX_IMAGES_PER_MESSAGE)
    retry_of_message_id: int | None = Field(default=None, ge=1)


class SessionCreate(BaseModel):
    title: str = Field(default="新对话", min_length=1, max_length=80)


class SessionRename(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class SessionDraft(BaseModel):
    content: str = ""
    images: list[ImageAttachment] = Field(default_factory=list, max_length=MAX_IMAGES_PER_MESSAGE)


class ChatResponse(BaseModel):
    message: Message


class SettingsUpdate(BaseModel):
    local_enabled: bool = False
    local_model_path: str = Field(default=LOCAL_MODEL_PATH, max_length=500)
    provider_format: ProviderFormat
    base_url: str = Field(min_length=1, max_length=300)
    api_key: str | None = Field(default=None, max_length=500)
    model: str = Field(min_length=1, max_length=160)
    thinking_level: Literal["low", "medium", "high"] = "medium"


class QuickSettings(BaseModel):
    local_enabled: bool | None = None
    thinking_level: Literal["low", "medium", "high"] | None = None


class SettingsView(BaseModel):
    local_model_name: str = LOCAL_MODEL_NAME
    local_enabled: bool
    local_model_path: str
    provider_format: ProviderFormat
    base_url: str
    api_key_masked: str
    model: str
    thinking_level: Literal["low", "medium", "high"]
    active_profile_id: str


class ProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    api_key: str = Field(min_length=1, max_length=500)
    model: str = Field(min_length=1, max_length=160)
    base_url: str | None = Field(default=None, max_length=300)
    provider_format: ProviderFormat | None = None


class ProfileView(BaseModel):
    id: str
    name: str
    model: str
    api_key_masked: str
    base_url: str
    provider_format: ProviderFormat
    active: bool


runtime_settings = {
    "local_enabled": False,
    "local_model_path": LOCAL_MODEL_PATH,
    "provider_format": INITIAL_PROVIDER_FORMAT if INITIAL_PROVIDER_FORMAT in ("anthropic", "openai", "gemini") else "anthropic",
    "base_url": normalize_base_url(API_BASE_URL),
    "api_key": API_KEY,
    "model": MODEL,
    "thinking_level": "medium",
    "active_profile_id": "default",
}


app = FastAPI(title="留白 Chat API", version="0.1.0")
app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def db_connection():
    DATA_DIR.mkdir(exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    with db_connection() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                draft_content TEXT NOT NULL DEFAULT '',
                title_edited INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                model TEXT,
                provider_format TEXT,
                thinking_level TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session
                ON messages(session_id, id);
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS api_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                api_key TEXT NOT NULL,
                model TEXT NOT NULL,
                base_url TEXT NOT NULL DEFAULT '',
                provider_format TEXT NOT NULL DEFAULT 'openai'
            );
            """
        )
        if "draft_content" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN draft_content TEXT NOT NULL DEFAULT ''")
        message_columns = {row["name"] for row in connection.execute("PRAGMA table_info(messages)")}
        for column in ("model", "provider_format", "thinking_level"):
            if column not in message_columns:
                connection.execute(f"ALTER TABLE messages ADD COLUMN {column} TEXT")
        if "title_edited" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN title_edited INTEGER NOT NULL DEFAULT 0")
        if "draft_has_images" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN draft_has_images INTEGER")
        for column in ("has_images", "reply_to"):
            if column not in message_columns:
                connection.execute(f"ALTER TABLE messages ADD COLUMN {column} INTEGER")
        profile_columns = {row["name"] for row in connection.execute("PRAGMA table_info(api_profiles)")}
        if "base_url" not in profile_columns:
            connection.execute("ALTER TABLE api_profiles ADD COLUMN base_url TEXT")
        if "provider_format" not in profile_columns:
            connection.execute("ALTER TABLE api_profiles ADD COLUMN provider_format TEXT")
        defaults = {
            "local_enabled": str(runtime_settings["local_enabled"]),
            "local_model_path": runtime_settings["local_model_path"],
            "provider_format": runtime_settings["provider_format"],
            "base_url": runtime_settings["base_url"],
            "api_key": runtime_settings["api_key"],
            "model": runtime_settings["model"],
            "thinking_level": runtime_settings["thinking_level"],
            "active_profile_id": runtime_settings["active_profile_id"],
        }
        for key, value in defaults.items():
            connection.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (key, value))
        stored = connection.execute("SELECT key, value FROM settings").fetchall()
        for row in stored:
            if row["key"] in runtime_settings:
                runtime_settings[row["key"]] = row["value"] == "True" if row["key"] == "local_enabled" else row["value"]
        connection.execute(
            "UPDATE api_profiles SET base_url = ? WHERE base_url IS NULL OR base_url = ''",
            (runtime_settings["base_url"],),
        )
        connection.execute(
            "UPDATE api_profiles SET provider_format = ? "
            "WHERE provider_format IS NULL OR provider_format NOT IN ('anthropic', 'openai', 'gemini')",
            (runtime_settings["provider_format"],),
        )
        connection.execute(
            "INSERT OR IGNORE INTO api_profiles (id, name, api_key, model, base_url, provider_format) VALUES (?, ?, ?, ?, ?, ?)",
            ("default", "默认分组", runtime_settings["api_key"], runtime_settings["model"],
             runtime_settings["base_url"], runtime_settings["provider_format"]),
        )
        active = connection.execute(
            "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = ?",
            (runtime_settings["active_profile_id"],),
        ).fetchone()
        if active is None:
            runtime_settings["active_profile_id"] = "default"
            active = connection.execute(
                "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = 'default'"
            ).fetchone()
        runtime_settings["api_key"], runtime_settings["model"] = active["api_key"], active["model"]
        runtime_settings["base_url"] = active["base_url"] or runtime_settings["base_url"]
        runtime_settings["provider_format"] = active["provider_format"] or runtime_settings["provider_format"]


initialize_database()


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "provider": runtime_settings["provider_format"], "model": runtime_settings["model"]}


def masked_key(key: str) -> str:
    if not key:
        return "未设置"
    return f"{key[:4]}{'•' * min(max(len(key) - 4, 4), 12)}"


def settings_view() -> SettingsView:
    return SettingsView(
        local_enabled=bool(runtime_settings["local_enabled"]),
        local_model_path=runtime_settings["local_model_path"],
        provider_format=runtime_settings["provider_format"],
        base_url=runtime_settings["base_url"],
        api_key_masked=masked_key(runtime_settings["api_key"]),
        model=runtime_settings["model"],
        thinking_level=runtime_settings["thinking_level"],
        active_profile_id=runtime_settings["active_profile_id"],
    )


@app.get("/api/settings", response_model=SettingsView)
async def get_settings() -> SettingsView:
    return settings_view()


@app.patch("/api/settings", response_model=SettingsView)
async def quick_settings(request: QuickSettings) -> SettingsView:
    # Only update the preference that changed, never overwrite credentials from a stale tab.
    changes = request.model_dump(exclude_none=True)
    with db_connection() as connection:
        for key, value in changes.items():
            connection.execute("UPDATE settings SET value = ? WHERE key = ?", (str(value), key))
    runtime_settings.update(changes)
    return settings_view()


@app.put("/api/settings", response_model=SettingsView)
async def update_settings(request: SettingsUpdate) -> SettingsView:
    if not request.model.strip():
        raise HTTPException(status_code=422, detail="模型不能为空。")
    if request.api_key and not request.api_key.startswith("••••") and not request.api_key.strip():
        raise HTTPException(status_code=422, detail="API Key 不能为空白字符。")
    origin = provider_origin(normalize_base_url(request.base_url))
    if runtime_settings["api_key"] and not (request.api_key and not request.api_key.startswith("••••")):
        if origin != provider_origin(runtime_settings["base_url"]):
            raise HTTPException(status_code=422, detail="接口地址已变更，请重新填写该服务的 API Key。")
    runtime_settings["local_enabled"] = request.local_enabled
    runtime_settings["local_model_path"] = request.local_model_path.strip()
    runtime_settings["provider_format"] = request.provider_format
    runtime_settings["base_url"] = normalize_base_url(request.base_url)
    runtime_settings["model"] = request.model.strip()
    runtime_settings["thinking_level"] = request.thinking_level
    if request.api_key and not request.api_key.startswith("••••"):
        runtime_settings["api_key"] = request.api_key.strip()
    with db_connection() as connection:
        connection.execute(
            "UPDATE api_profiles SET api_key = ?, model = ?, base_url = ?, provider_format = ? WHERE id = ?",
            (runtime_settings["api_key"], runtime_settings["model"], runtime_settings["base_url"],
             runtime_settings["provider_format"], runtime_settings["active_profile_id"]),
        )
        for key in ("local_enabled", "local_model_path", "provider_format", "base_url", "api_key", "model", "thinking_level"):
            connection.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, str(runtime_settings[key]) if key == "local_enabled" else runtime_settings[key]),
            )
    return settings_view()


@app.get("/api/profiles", response_model=list[ProfileView])
async def list_profiles() -> list[ProfileView]:
    with db_connection() as connection:
        rows = connection.execute(
            "SELECT id, name, api_key, model, base_url, provider_format FROM api_profiles ORDER BY rowid"
        ).fetchall()
    return [ProfileView(id=row["id"], name=row["name"], model=row["model"],
                        api_key_masked=masked_key(row["api_key"]),
                        base_url=row["base_url"],
                        provider_format=row["provider_format"] if row["provider_format"] in ("anthropic", "openai", "gemini") else PROFILE_DEFAULT_FORMAT,
                        active=row["id"] == runtime_settings["active_profile_id"]) for row in rows]


@app.post("/api/profiles", response_model=ProfileView)
async def create_profile(request: ProfileCreate) -> ProfileView:
    name, api_key, model = request.name.strip(), request.api_key.strip(), request.model.strip()
    if not name or not api_key or not model:
        raise HTTPException(status_code=422, detail="分组名称、API Key 和模型均不能为空。")
    base_url = normalize_base_url(request.base_url or "")
    provider_origin(base_url)
    provider_format = request.provider_format or PROFILE_DEFAULT_FORMAT
    profile_id = str(uuid.uuid4())
    with db_connection() as connection:
        connection.execute(
            "INSERT INTO api_profiles (id, name, api_key, model, base_url, provider_format) VALUES (?, ?, ?, ?, ?, ?)",
            (profile_id, name, api_key, model, base_url, provider_format),
        )
    return ProfileView(id=profile_id, name=name, model=model, api_key_masked=masked_key(api_key),
                       base_url=base_url, provider_format=provider_format, active=False)


@app.put("/api/profiles/{profile_id}/activate", response_model=SettingsView)
async def activate_profile(profile_id: str, cloud: bool = False) -> SettingsView:
    with db_connection() as connection:
        row = connection.execute(
            "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = ?", (profile_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="分组不存在。")
        connection.execute(
            "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value", (profile_id,),
        )
        for key in ("api_key", "model", "base_url", "provider_format"):
            if row[key]:
                connection.execute("UPDATE settings SET value = ? WHERE key = ?", (row[key], key))
        if cloud:
            connection.execute("UPDATE settings SET value = 'False' WHERE key = 'local_enabled'")
    if cloud:
        runtime_settings["local_enabled"] = False
    runtime_settings["active_profile_id"] = profile_id
    runtime_settings["api_key"], runtime_settings["model"] = row["api_key"], row["model"]
    if row["base_url"]:
        runtime_settings["base_url"] = row["base_url"]
    if row["provider_format"]:
        runtime_settings["provider_format"] = row["provider_format"]
    return settings_view()


@app.delete("/api/profiles/{profile_id}")
async def delete_profile(profile_id: str) -> dict[str, str]:
    if profile_id == "default":
        raise HTTPException(status_code=400, detail="默认分组不能删除。")
    with db_connection() as connection:
        cursor = connection.execute("DELETE FROM api_profiles WHERE id = ?", (profile_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="分组不存在。")
    if profile_id == runtime_settings["active_profile_id"]:
        await activate_profile("default")
    return {"status": "ok"}


@app.get("/api/sessions")
async def list_sessions() -> list[dict[str, object]]:
    with db_connection() as connection:
        rows = connection.execute(
            """
            SELECT s.id, s.title, s.created_at,
                   CASE WHEN s.draft_content <> '' THEN s.updated_at
                        ELSE COALESCE(MAX(m.created_at), s.created_at) END AS updated_at,
                   COUNT(m.id) AS message_count
            FROM sessions s
            LEFT JOIN messages m ON m.session_id = s.id
            GROUP BY s.id
            ORDER BY updated_at DESC, s.created_at DESC
            """
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/sessions")
async def create_session(request: SessionCreate | None = None) -> dict[str, str]:
    session_id = str(uuid.uuid4())
    timestamp = now_iso()
    title = request.title.strip() if request else "新对话"
    with db_connection() as connection:
        connection.execute(
            "INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (session_id, title or "新对话", timestamp, timestamp),
        )
    return {"id": session_id, "title": title or "新对话"}


@app.get("/api/sessions/{session_id}/messages")
async def session_messages(session_id: str) -> list[dict[str, object]]:
    with db_connection() as connection:
        session = connection.execute(
            "SELECT id FROM sessions WHERE id = ?", (session_id,)
        ).fetchone()
        if session is None:
            raise HTTPException(status_code=404, detail="会话不存在。")
        rows = conversation_rows(connection, session_id)
    for message in rows:
        flag = message.pop("has_images")
        message["content"], message["images"] = parse_stored_content(
            message["content"], flag if message["role"] == "user" else False
        )
    return rows


@app.patch("/api/sessions/{session_id}")
async def rename_session(session_id: str, request: SessionRename) -> dict[str, str]:
    title = request.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="标题不能为空。")
    with db_connection() as connection:
        result = connection.execute(
            "UPDATE sessions SET title = ?, title_edited = 1 WHERE id = ?",
            (title, session_id),
        )
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="会话不存在。")
    return {"id": session_id, "title": title}


@app.get("/api/sessions/{session_id}/draft", response_model=SessionDraft)
async def get_session_draft(session_id: str) -> SessionDraft:
    with db_connection() as connection:
        row = connection.execute("SELECT draft_content, draft_has_images FROM sessions WHERE id = ?", (session_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="会话不存在。")
    content, images = parse_stored_content(row["draft_content"], row["draft_has_images"])
    return SessionDraft(content=content, images=images)


@app.put("/api/sessions/{session_id}/draft", response_model=SessionDraft)
async def update_session_draft(session_id: str, draft: SessionDraft) -> SessionDraft:
    validate_images(draft.images)
    stored_content = serialize_user_content(draft.content, draft.images)
    with db_connection() as connection:
        row = connection.execute(
            "SELECT title, title_edited, draft_content, draft_has_images, (SELECT COUNT(*) FROM messages WHERE session_id = ?) AS message_count "
            "FROM sessions WHERE id = ?", (session_id, session_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="会话不存在。")
        title = row["title"]
        if row["message_count"] == 0 and not row["title_edited"]:
            title = (draft.content.strip() or (draft.images[0].name if draft.images else "新对话"))[:32]
        if stored_content != row["draft_content"] or title != row["title"] or row["draft_has_images"] != bool(draft.images):
            connection.execute(
                "UPDATE sessions SET draft_content = ?, draft_has_images = ?, title = ?, updated_at = ? WHERE id = ?",
                (stored_content, bool(draft.images), title, now_iso(), session_id),
            )
    return draft


@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str) -> dict[str, bool]:
    with db_connection() as connection:
        result = connection.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="会话不存在。")
    return {"deleted": True}


class StreamFailure(Exception):
    pass


def upstream_error_detail(response: httpx.Response, api_key: str) -> str:
    """Support both nested API errors and gateways with top-level error fields."""
    try:
        data = response.json()
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    error = data.get("error")
    metadata = data.get("metadata")
    reason = data.get("reason")
    candidates = [
        error.get("message") if isinstance(error, dict) else error,
        metadata.get("reason") if isinstance(metadata, dict) else None,
        data.get("message"), data.get("detail"), reason,
    ]
    detail = next((v.strip() for v in candidates if isinstance(v, str) and v.strip()),
                  "第三方 AI 服务返回了错误。")
    if reason == "MODEL_NOT_AVAILABLE":
        detail = f"当前接口无法使用该模型，请检查模型名称或分组权限。{detail}"
    if api_key:
        detail = detail.replace(api_key, "***")
    request_id = response.headers.get("x-request-id")
    suffix = f"，请求 ID：{request_id[:128]}" if request_id and not (api_key and api_key in request_id) else ""
    return f"{detail[:500]}（上游状态码：{response.status_code}{suffix}）"


def parse_stream_chunk(provider: ProviderFormat, data: dict) -> tuple[str, bool, str | None]:
    if "error" in data or data.get("type") == "error":
        error = data.get("error")
        detail = error.get("message") if isinstance(error, dict) else error
        raise StreamFailure(str(detail or "上游服务报告错误。"))

    reason = None
    text = ""
    finished = False
    if provider == "anthropic":
        if data.get("type") == "content_block_delta":
            text = data["delta"].get("text", "")
        elif data.get("type") == "message_delta":
            reason = data["delta"].get("stop_reason")
        finished = data.get("type") == "message_stop"
    elif provider == "gemini":
        if (data.get("promptFeedback") or {}).get("blockReason"):
            raise StreamFailure("请求被上游服务拦截。")
        candidates = data.get("candidates") or []
        if candidates:
            parts = candidates[0].get("content", {}).get("parts", [])
            text = "".join(part.get("text", "") for part in parts)
            reason = candidates[0].get("finishReason")
            finished = reason == "STOP"
    else:
        choices = data.get("choices") or []
        if choices:
            text = (choices[0].get("delta") or {}).get("content") or ""
            reason = choices[0].get("finish_reason")
            finished = reason == "stop"
    if not isinstance(text, str):
        raise StreamFailure("上游文本格式异常。")
    if reason == "model_context_window_exceeded":
        return text, True, "已达模型上下文上限"
    if reason in ("length", "max_tokens", "MAX_TOKENS"):
        return text, True, "回答达到长度上限"
    if reason and reason not in ("stop", "STOP", "end_turn", "stop_sequence"):
        raise StreamFailure(f"上游未正常完成回答（{reason}）。")
    return text, finished, None


class ReplayStream:
    """One producer per generation, with a bounded tail for reconnecting readers."""

    def __init__(self, source):
        self.frames = deque()
        self.start = 0
        self.size = 0
        self.changed = asyncio.Event()
        self.finished = False
        self.task = asyncio.create_task(self.produce(source))

    def publish(self, frame):
        self.frames.append(frame)
        self.size += len(frame)
        while len(self.frames) > 2048 or (self.size > 256_000 and len(self.frames) > 1):
            self.size -= len(self.frames.popleft())
            self.start += 1
        self.changed.set()
        self.changed = asyncio.Event()

    async def produce(self, source):
        try:
            async for frame in source:
                self.publish(frame)
                # Let connected clients drain even when the upstream is buffered.
                await asyncio.sleep(0)
        except Exception:
            logger.exception("Chat stream interrupted")
            self.publish('event: error\ndata: {"detail":"生成中断，请查看历史或重试。"}\n\n')
        finally:
            self.finished = True
            self.changed.set()

    async def read(self, offset):
        while True:
            if offset < self.start:
                yield 'event: error\ndata: {"detail":"续传缓存已过期，请查看历史或重试。"}\n\n'
                return
            if offset < self.start + len(self.frames):
                frame = self.frames[offset - self.start]
                offset += 1
                yield frame
            elif self.finished:
                return
            else:
                await self.changed.wait()


streams: dict[tuple[str, uuid.UUID], ReplayStream] = {}


def expire_stream(key, stream):
    if streams.get(key) is stream:
        del streams[key]


def sse_response(frames):
    return StreamingResponse(frames, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/chat")
async def chat(request: ChatRequest) -> StreamingResponse:
    key = (request.session_id, request.request_id)
    stream = streams.get(key)
    if request.resume_from is not None:
        # Never fall through to another paid request on an expired cursor.
        if not stream or not stream.start <= request.resume_from <= stream.start + len(stream.frames):
            raise HTTPException(status_code=410, detail="无法续传，请查看历史或重试。")
        return sse_response(stream.read(request.resume_from))
    if stream:
        raise HTTPException(status_code=409, detail="本次生成已经开始。")
    if request.request_id and len(streams) >= 32:
        oldest = next((k for k, item in streams.items() if item.finished), None)
        if oldest is None:
            raise HTTPException(status_code=503, detail="生成任务过多，请稍后重试。")
        del streams[oldest]
    provider_format = runtime_settings["provider_format"]
    api_key = runtime_settings["api_key"]
    base_url = normalize_base_url(runtime_settings["base_url"])
    model = runtime_settings["model"]
    thinking_level = runtime_settings["thinking_level"]
    is_local = bool(runtime_settings["local_enabled"])
    if is_local:
        provider_format = "openai"
        base_url = "http://127.0.0.1:8001/v1"
        model = LOCAL_MODEL_NAME
        api_key = LOCAL_API_KEY
    if not api_key and not runtime_settings["local_enabled"]:
        raise HTTPException(
            status_code=503,
            detail="服务端尚未配置 API Key，请在顶部的“配置接口”中填写。",
        )
    if request.retry_of_message_id is None and not request.content.strip() and not request.images:
        raise HTTPException(status_code=422, detail="请输入消息或选择图片。")
    if request.retry_of_message_id is None:
        validate_images(request.images)

    with db_connection() as connection:
        session = connection.execute(
            "SELECT id, title, title_edited FROM sessions WHERE id = ?", (request.session_id,)
        ).fetchone()
        if session is None:
            raise HTTPException(status_code=404, detail="会话不存在，请新建会话。")
        if request.retry_of_message_id is not None:
            target = connection.execute(
                "SELECT id, role, reply_to FROM messages WHERE session_id = ? AND id = ?",
                (request.session_id, request.retry_of_message_id),
            ).fetchone()
            if target is None:
                raise HTTPException(status_code=404, detail="要重试的消息不存在。")
            question_id = target["id"] if target["role"] == "user" else target["reply_to"]
            if question_id is None:
                question_id = connection.execute(
                    "SELECT MAX(id) FROM messages WHERE session_id = ? AND role = 'user' AND id < ?",
                    (request.session_id, target["id"]),
                ).fetchone()[0]
            if question_id is None:
                raise HTTPException(status_code=422, detail="找不到对应的用户提问。")
        else:
            timestamp = now_iso()
            question_id = connection.execute(
                "INSERT INTO messages (session_id, role, content, created_at, has_images) VALUES (?, 'user', ?, ?, ?)",
                (request.session_id, serialize_user_content(request.content.strip(), request.images),
                 timestamp, bool(request.images)),
            ).lastrowid
            connection.execute("UPDATE sessions SET draft_content = '' WHERE id = ?", (request.session_id,))
            if session["title"] == "新对话" and not session["title_edited"]:
                connection.execute(
                    "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
                    ((request.content.strip() or request.images[0].name)[:32], timestamp, request.session_id),
                )
            else:
                connection.execute(
                    "UPDATE sessions SET updated_at = ? WHERE id = ?",
                    (timestamp, request.session_id),
                )
        history_rows = []
        for row in conversation_rows(connection, request.session_id, latest_only=True):
            history_rows.append(row)
            if row["id"] == question_id:
                break
        else:
            raise HTTPException(status_code=422, detail="找不到对应的用户提问。")

    history = provider_history(history_rows, provider_format)
    if provider_format == "anthropic":
        payload = anthropic_payload(model, history, thinking_level)
        payload["system"] = SVG_INSTRUCTIONS
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        messages_url = f"{base_url}/messages" if base_url.endswith("/v1") else f"{base_url}/v1/messages"
    elif provider_format == "gemini":
        payload = {"contents": history, "generationConfig": {"maxOutputTokens": MAX_TOKENS}}
        payload["systemInstruction"] = {"parts": [{"text": SVG_INSTRUCTIONS}]}
        headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
        messages_url = gemini_stream_url(base_url, model)
    else:
        payload = {"model": model, "messages": [{"role": "system", "content": SVG_INSTRUCTIONS}, *history],
                   "max_tokens": MAX_TOKENS}
        if is_local:
            payload["chat_template_kwargs"] = {"enable_thinking": thinking_level != "low"}
        elif thinking_level == "low":
            payload["reasoning_effort"] = "low"
        elif thinking_level == "medium":
            payload["reasoning_effort"] = "medium"
        else:
            payload["reasoning_effort"] = "high"
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        messages_url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"

    async def event_stream():
        full_content = ""
        limit = None
        timeout = httpx.Timeout(connect=CONNECT_TIMEOUT, read=READ_TIMEOUT, write=WRITE_TIMEOUT, pool=POOL_TIMEOUT)
        try:
            async with httpx.AsyncClient(
                timeout=timeout,
                proxy=None if is_local else UPSTREAM_PROXY_URL,
                trust_env=False,
            ) as client:
                for attempt in range(MAX_PROVIDER_ATTEMPTS):
                    async with client.stream("POST", messages_url, json={**payload, "stream": True}, headers=headers) as response:
                        if response.status_code in TRANSIENT_STATUS_CODES and attempt < MAX_PROVIDER_ATTEMPTS - 1:
                            await asyncio.sleep(0.6 * (2**attempt))
                            continue
                        if response.is_error:
                            await response.aread()
                            detail = upstream_error_detail(response, api_key)
                            yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
                            return
                        finished = False
                        async for line in response.aiter_lines():
                            if line.startswith("event:") and line[6:].strip() == "error":
                                raise StreamFailure("上游服务在生成过程中报告错误。")
                            if not line.startswith("data:"):
                                continue
                            raw = line[5:].strip()
                            if not raw:
                                continue
                            if raw == "[DONE]" and provider_format == "openai":
                                finished = True
                                break
                            try:
                                text, terminal, limit = parse_stream_chunk(provider_format, json.loads(raw))
                            except (ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
                                raise StreamFailure("无法解析上游响应，回答可能不完整。") from exc
                            finished |= terminal
                            if text:
                                full_content += text
                                yield f"data: {json.dumps({'text': text}, ensure_ascii=False)}\n\n"
                            if limit:
                                break
                        if not finished:
                            raise StreamFailure("连接提前结束，未收到回答完成标记。")
                        break
            if not full_content:
                detail = f"{limit}，未收到正文。请缩短上下文或降低思考强度。" if limit else "第三方 AI 服务没有返回文本内容。"
                yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
                return
            with db_connection() as connection:
                connection.execute(
                    "INSERT INTO messages (session_id, role, content, created_at, model, provider_format, thinking_level, reply_to) "
                    "VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?)",
                    (request.session_id, full_content, now_iso(), model, "local" if is_local else provider_format, thinking_level, question_id),
                )
                connection.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now_iso(), request.session_id))
            result = {}
            if limit:
                result["warning"] = f"{limit}，已保存部分回答。可发送“继续”让模型接着写，或精简上下文后重试。"
            yield f"event: done\ndata: {json.dumps(result, ensure_ascii=False)}\n\n"
        except StreamFailure as exc:
            detail = f"{exc} 本次回答未保存，请重试。"
            yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
        except httpx.TimeoutException:
            yield f"event: error\ndata: {json.dumps({'detail': f'第三方 AI 服务在 {READ_TIMEOUT:g} 秒内没有完成响应。'}, ensure_ascii=False)}\n\n"
        except httpx.RequestError as exc:
            logger.warning("Upstream streaming connection failed: %s target=%s", type(exc).__name__, messages_url)
            yield f"event: error\ndata: {json.dumps({'detail': f'暂时无法连接第三方 AI 服务（{type(exc).__name__}）。'}, ensure_ascii=False)}\n\n"

    if request.request_id is None:
        return sse_response(event_stream())
    stream = streams[key] = ReplayStream(event_stream())
    loop = asyncio.get_running_loop()
    stream.task.add_done_callback(lambda _: loop.call_later(45, expire_stream, key, stream))
    return sse_response(stream.read(0))
