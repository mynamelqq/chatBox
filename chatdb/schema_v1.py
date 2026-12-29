"""Frozen initial schema shared by the first Alembic revision and offline tests."""

import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME, LONGBLOB, LONGTEXT

metadata = sa.MetaData()
OPTIONS = dict(mysql_engine="InnoDB", mysql_charset="utf8mb4",
               mysql_collate="utf8mb4_0900_bin")


def identifier(name="id", **kwargs):
    return sa.Column(name, sa.String(64), **kwargs)


sessions = sa.Table(
    "sessions", metadata,
    identifier(primary_key=True),
    sa.Column("title", sa.String(80), nullable=False),
    sa.Column("created_at", DATETIME(fsp=6), nullable=False),
    sa.Column("updated_at", DATETIME(fsp=6), nullable=False),
    sa.Column("draft_content", LONGTEXT, nullable=False, default=""),
    sa.Column("draft_has_images", sa.Boolean),
    sa.Column("title_edited", sa.Boolean, nullable=False, server_default="0"),
    sa.Column("revision", sa.BigInteger, nullable=False, server_default="1"),
    sa.Index("ix_sessions_recent", "updated_at", "created_at", "id"),
    **OPTIONS,
)

messages = sa.Table(
    "messages", metadata,
    sa.Column("id", sa.BigInteger, primary_key=True, autoincrement=True),
    identifier("session_id", nullable=False),
    sa.Column("role", sa.String(16), nullable=False),
    sa.Column("content", LONGTEXT, nullable=False),
    sa.Column("created_at", DATETIME(fsp=6), nullable=False),
    sa.Column("model", sa.String(255)),
    sa.Column("provider_format", sa.String(64)),
    sa.Column("thinking_level", sa.String(64)),
    sa.Column("has_images", sa.Boolean),
    sa.Column("reply_to", sa.BigInteger),
    sa.CheckConstraint("role IN ('user','assistant')", name="ck_messages_role"),
    sa.ForeignKeyConstraint(["session_id"], ["sessions.id"],
                            name="fk_messages_session", ondelete="CASCADE"),
    sa.UniqueConstraint("session_id", "id", name="uq_messages_session_id"),
    sa.UniqueConstraint("session_id", "reply_to", name="uq_messages_answer"),
    sa.ForeignKeyConstraint(["session_id", "reply_to"],
                            ["messages.session_id", "messages.id"],
                            name="fk_messages_question", ondelete="CASCADE"),
    **OPTIONS,
)

settings = sa.Table(
    "settings", metadata,
    sa.Column("key", sa.String(191), primary_key=True),
    sa.Column("value", LONGTEXT, nullable=False),
    **OPTIONS,
)

api_profiles = sa.Table(
    "api_profiles", metadata,
    identifier(primary_key=True),
    sa.Column("name", sa.String(80), nullable=False),
    sa.Column("api_key", LONGBLOB, nullable=False),
    sa.Column("model", sa.String(255), nullable=False),
    sa.Column("base_url", sa.Text),
    sa.Column("provider_format", sa.String(64)),
    **OPTIONS,
)

# Lock the singleton row only during the final write transaction.
search_clock = sa.Table(
    "search_clock", metadata,
    sa.Column("id", sa.SmallInteger, primary_key=True, autoincrement=False),
    sa.Column("revision", sa.BigInteger, nullable=False),
    sa.CheckConstraint("id = 1", name="ck_search_clock_singleton"),
    **OPTIONS,
)

# Deliberately independent of sessions: pending deletes must survive the parent.
search_outbox = sa.Table(
    "search_outbox", metadata,
    identifier("session_id", primary_key=True),
    sa.Column("revision", sa.BigInteger, nullable=False),
    sa.Column("operation", sa.String(8), nullable=False),
    sa.Column("retry_count", sa.Integer, nullable=False, server_default="0"),
    sa.Column("next_retry_at", DATETIME(fsp=6), nullable=False),
    sa.Column("created_at", DATETIME(fsp=6), nullable=False),
    sa.Column("last_error", sa.String(512)),
    sa.CheckConstraint("operation IN ('UPSERT','DELETE')", name="ck_outbox_operation"),
    sa.Index("ix_outbox_due", "next_retry_at", "revision"),
    **OPTIONS,
)
