# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Run the dev server (serves both UI and API on one port)
uvicorn server:app --reload --port 8000

# Windows one-click start (creates .venv, installs deps, copies .env.example → .env)
start.cmd

# Build the shareable release zip → dist/chatPrism-release.zip
python package.py

# Serve the local vLLM model used by "使用本地模型" mode (OpenAI-compatible, port 8001)
./start_vllm.ps1
```

There is no test suite, linter, or build step (`tests/` is empty; frontend is plain JS, no bundler). Requires Python 3.10+.

## Architecture

单体应用（monolith）：`server.py` 用 FastAPI 同时提供 `web/` 静态页面和 `/api/*` JSON/SSE 接口，API Key 只存在于服务端。

- **Persistence**: SQLite at `data/chat.db` (gitignored). `initialize_database()` runs at module import and doubles as the migration system — new columns are added via idempotent `PRAGMA table_info` checks + `ALTER TABLE`. Add schema changes there, not in a separate migration tool.
- **Settings state**: the module-level `runtime_settings` dict is the single source of truth for provider/base URL/model/key/thinking level. It is loaded from and written back to the `settings` + `api_profiles` tables. Profiles ("调用分组") store per-account key+model pairs; switching a profile only swaps those two fields.
- **Multi-provider layer**: `provider_format` ∈ `anthropic | openai | gemini`. Each format has its own URL builder (`normalize_base_url`, `gemini_stream_url`, inline logic in `chat()`), auth header, payload shape (`anthropic_payload` handles Claude adaptive-thinking vs budget_tokens), and SSE chunk parser — all normalized into one uniform browser-facing stream: `data: {"text": ...}` frames plus `event: done` / `event: error`. When touching streaming, update every format's parser.
- **Local model mode** (`local_enabled`): forces the OpenAI format, rewrites base URL to `http://127.0.0.1:8001/v1` and model to `VLLM_MODEL_NAME`, and passes `chat_template_kwargs: {enable_thinking}`.
- **Messages with images** are stored as a version-tagged JSON blob in the `content` column (`serialize_user_content` / `parse_stored_content`) — anything reading message content must go through these helpers.
- **Retry** (`retry_of_message_id`): truncates provider history at the user message preceding the retried assistant reply; nothing is deleted from the DB.
- **Errors from upstream** are surfaced as SSE `event: error` frames, not HTTP status codes; transient codes (429/5xx) are retried up to 3 times with backoff inside `event_stream()`.
- **Session titles** are auto-derived from the first draft/message (32 chars) unless the user renamed the session (`title_edited` flag).
- **Frontend** (`web/app.js`): vanilla JS, no framework. Consumes `/api/chat` via SSE, debounced draft autosave via `PUT /api/sessions/{id}/draft`.

## Configuration

`.env` (gitignored, copy from `.env.example`): `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, separate connect/read/write/pool timeouts, optional `UPSTREAM_PROXY_URL` for a local HTTP proxy (explicit proxy is used instead of Windows system proxy; `trust_env=False` on the httpx client).

`package.py` ships a fixed file list — new files that must reach end users need to be added to `FILES`.
