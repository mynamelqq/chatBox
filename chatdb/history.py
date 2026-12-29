"""Synchronous keyset pagination for the MySQL learning database."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import text
from sqlalchemy.orm import Session


@dataclass(frozen=True)
class HistoryCursor:
    updated_at: datetime
    created_at: datetime
    id: str


def history_page(db: Session, after: HistoryCursor | None = None, limit: int = 20):
    """Read one page on a stable dataset. The caller controls transaction scope."""
    if not 1 <= limit <= 20:
        raise ValueError("Page size must be between 1 and 20")
    params = {"row_limit": limit + 1}
    condition = ""
    if after is not None:
        params.update(updated=after.updated_at, created=after.created_at, sid=after.id)
        condition = """
          WHERE s.updated_at < :updated
             OR (s.updated_at = :updated AND s.created_at < :created)
             OR (s.updated_at = :updated AND s.created_at = :created AND s.id < :sid)
        """
    statement = text("""
        SELECT s.id, s.title, s.created_at, s.updated_at, s.revision,
               (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
        FROM sessions s
    """ + condition + """
        ORDER BY s.updated_at DESC, s.created_at DESC, s.id DESC
        LIMIT :row_limit
    """)
    rows = db.execute(statement, params).mappings().all()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = HistoryCursor(last["updated_at"], last["created_at"], last["id"])
    return [dict(row) for row in rows[:limit]], cursor
