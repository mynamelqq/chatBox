"""Synchronous learning example. The caller owns the transaction."""

from datetime import datetime, timezone

from sqlalchemy import select, text
from sqlalchemy.orm import Session, registry

from .schema_v1 import search_clock, sessions

mapper = registry()


@mapper.mapped
class Conversation:
    __table__ = sessions


def rename_session(db: Session, session_id: str, title: str, expected_revision: int):
    title = title.strip()
    if not title or len(title) > 80:
        raise ValueError("Title must contain 1 to 80 characters")
    item = db.scalar(select(Conversation).filter_by(id=session_id)
                     .with_for_update().execution_options(populate_existing=True))
    if item is None:
        raise LookupError("Conversation not found")
    if item.revision != expected_revision:
        raise ValueError("Conversation changed")
    item.title, item.title_edited = title, True
    return mark_changed(db, item)


def mark_changed(db: Session, item: Conversation, operation="UPSERT"):
    """Called with the conversation locked, or newly inserted in this transaction."""
    session_id = item.id
    clock = db.execute(select(search_clock.c.revision)
                       .where(search_clock.c.id == 1).with_for_update()).scalar_one()
    revision = max(clock, item.revision) + 1
    db.execute(search_clock.update().where(search_clock.c.id == 1).values(revision=revision))
    item.revision = revision
    db.flush()
    # All writers acquire the session lock first. Preserve the original enqueue time.
    params = dict(sid=session_id, rev=revision, operation=operation,
                  now=datetime.now(timezone.utc).replace(tzinfo=None))
    result = db.execute(text("""
        UPDATE search_outbox SET revision=:rev, operation=:operation,
            retry_count=0, next_retry_at=:now, last_error=NULL
        WHERE session_id=:sid
    """), params)
    if result.rowcount == 0:
        db.execute(text("""
            INSERT INTO search_outbox
                (session_id, revision, operation, retry_count, next_retry_at, created_at)
            VALUES (:sid, :rev, :operation, 0, :now, :now)
        """), params)
    return revision
