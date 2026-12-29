"""SQLite-only regression fixture. Never opened by the web application."""
import os
import sqlite3
import tempfile
from contextlib import contextmanager
from pathlib import Path
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool
from chatdb.database import factory
from chatdb.service import ChatService


def install(app, connect):
    DATA_DIR, DB_PATH = app.DATA_DIR, app.DB_PATH
    API_KEY = app.API_KEY
    runtime_settings = app.runtime_settings
    profile_cipher = None
    engine = create_engine("sqlite://", creator=connect, poolclass=NullPool)

    @contextmanager
    def db_connection():
        DATA_DIR.mkdir(exist_ok=True)
        connection = connect()
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            with connection:
                yield connection
        finally:
            connection.close()


    def load_profile_cipher(has_encrypted_keys: bool) -> Fernet:
        key_path = DB_PATH.with_suffix(".key")
        try:
            key = key_path.read_bytes()
        except FileNotFoundError:
            if has_encrypted_keys:
                raise RuntimeError(f"找不到分组加密密钥 {key_path}，请恢复原密钥文件。") from None
            key = Fernet.generate_key()
            # The startup transaction serializes creation for this database. Publish
            # the complete key before any ciphertext can be committed.
            temporary = tempfile.NamedTemporaryFile(dir=key_path.parent, delete=False)
            temporary_path = Path(temporary.name)
            try:
                with temporary:
                    temporary.write(key)
                    temporary.flush()
                    os.fsync(temporary.fileno())
                temporary_path.replace(key_path)
            finally:
                temporary_path.unlink(missing_ok=True)
        try:
            return Fernet(key)
        except (ValueError, TypeError):
            raise RuntimeError(f"分组加密密钥文件 {key_path} 格式无效。") from None


    def decrypt_profile_key(cipher: Fernet, token: bytes) -> str:
        try:
            return cipher.decrypt(token).decode("utf-8")
        except (InvalidToken, TypeError, UnicodeDecodeError):
            raise RuntimeError("无法解密分组 API Key，请确认 data/chat.key 与数据库匹配。") from None


    def initialize_database() -> None:
        nonlocal profile_cipher
        saved_settings = runtime_settings.copy()
        with db_connection() as connection:
            connection.execute("PRAGMA secure_delete = ON")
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
                CREATE INDEX IF NOT EXISTS idx_messages_session_created
                    ON messages(session_id, created_at);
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
            connection.execute("BEGIN IMMEDIATE")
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

            # Legacy values are SQLite TEXT. Fernet tokens are stored as BLOBs, so
            # even a plaintext key that resembles a token is migrated verbatim.
            profiles = connection.execute("SELECT id, api_key FROM api_profiles").fetchall()
            cipher = load_profile_cipher(any(isinstance(row["api_key"], bytes) for row in profiles))
            old_setting = connection.execute("SELECT value FROM settings WHERE key = 'api_key'").fetchone()
            legacy_keys = []
            for row in profiles:
                if isinstance(row["api_key"], str):
                    legacy_keys.append((cipher.encrypt(row["api_key"].encode("utf-8")), row["id"]))
                else:
                    decrypt_profile_key(cipher, row["api_key"])
            connection.executemany("UPDATE api_profiles SET api_key = ? WHERE id = ?", legacy_keys)
            if old_setting is not None or legacy_keys:
                connection.execute("DELETE FROM settings WHERE key = 'api_key'")
                connection.execute("INSERT OR IGNORE INTO settings VALUES ('profile_key_cleanup_pending', '1')")

            defaults = {
                key: str(value) for key, value in saved_settings.items() if key != "api_key"
            }
            for key, value in defaults.items():
                connection.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (key, value))
            stored = connection.execute("SELECT key, value FROM settings").fetchall()
            for row in stored:
                if row["key"] in defaults:
                    saved_settings[row["key"]] = (
                        row["value"] == "True" if row["key"] == "local_enabled" else row["value"]
                    )
            connection.execute(
                "UPDATE api_profiles SET base_url = ? WHERE base_url IS NULL OR base_url = ''",
                (saved_settings["base_url"],),
            )
            connection.execute(
                "UPDATE api_profiles SET provider_format = ? "
                "WHERE provider_format IS NULL OR provider_format NOT IN ('anthropic', 'openai', 'openai-response', 'gemini')",
                (saved_settings["provider_format"],),
            )
            connection.execute(
                "INSERT OR IGNORE INTO api_profiles (id, name, api_key, model, base_url, provider_format) VALUES (?, ?, ?, ?, ?, ?)",
                ("default", "默认分组", cipher.encrypt((old_setting["value"] if old_setting else API_KEY).encode("utf-8")),
                 saved_settings["model"], saved_settings["base_url"], saved_settings["provider_format"]),
            )
            active = connection.execute(
                "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = ?",
                (saved_settings["active_profile_id"],),
            ).fetchone()
            if active is None:
                saved_settings["active_profile_id"] = "default"
                active = connection.execute(
                    "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = 'default'"
                ).fetchone()
            saved_settings["api_key"] = decrypt_profile_key(cipher, active["api_key"])
            saved_settings["model"] = active["model"]
            saved_settings["base_url"] = active["base_url"] or saved_settings["base_url"]
            saved_settings["provider_format"] = active["provider_format"] or saved_settings["provider_format"]
            cleanup_pending = connection.execute(
                "SELECT 1 FROM settings WHERE key = 'profile_key_cleanup_pending'"
            ).fetchone()
            if cleanup_pending:
                connection.commit()
                # Rebuild free pages that may contain older copies of credentials.
                connection.execute("VACUUM")
                if connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
                    raise RuntimeError("分组密钥迁移需要清理 SQLite 日志，请关闭其他数据库连接后重启。")
                connection.execute("DELETE FROM settings WHERE key = 'profile_key_cleanup_pending'")
            if "revision" not in {r["name"] for r in connection.execute("PRAGMA table_info(sessions)")}:
                connection.execute("ALTER TABLE sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
            connection.execute("CREATE TABLE IF NOT EXISTS search_clock(id INTEGER PRIMARY KEY, revision INTEGER)")
            connection.execute("INSERT OR IGNORE INTO search_clock VALUES(1,0)")
            connection.execute("CREATE TABLE IF NOT EXISTS search_outbox(session_id TEXT PRIMARY KEY, revision INTEGER,"
                               "operation TEXT, retry_count INTEGER, next_retry_at DATETIME, created_at DATETIME, last_error TEXT)")
        profile_cipher = cipher
        app.profile_cipher = cipher
        app.service = ChatService(factory(engine), cipher)
        runtime_settings.update(saved_settings)


    app.db_connection = db_connection
    app.initialize_database = initialize_database
    initialize_database()
