"""SQL operations. Transaction boundaries belong to ChatService."""
from datetime import datetime, timezone
from sqlalchemy import select, func, text
from .rename import Conversation
from .schema_v1 import messages, sessions, settings, api_profiles


def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(value):
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.isoformat()


def conversation(db, sid, lock=False):
    row = db.get(Conversation, sid, with_for_update=lock)
    if row is None:
        raise LookupError("会话不存在。")
    return row


def page(db, offset, limit):
    total = db.scalar(select(func.count()).select_from(sessions))
    rows = db.execute(text("""
        SELECT s.id, s.title, s.created_at, s.updated_at,
               (SELECT COUNT(*) FROM messages WHERE session_id=s.id) AS message_count
        FROM (
            SELECT id, updated_at, created_at FROM sessions
            ORDER BY updated_at DESC, created_at DESC, id DESC
            LIMIT :limit OFFSET :offset
        ) AS p JOIN sessions AS s ON s.id = p.id
        ORDER BY p.updated_at DESC, p.created_at DESC, p.id DESC
    """), {"limit": limit, "offset": offset}).mappings()
    result = []
    for row in rows:
        item = dict(row)
        for field in ("created_at", "updated_at"):
            stamp = item[field]
            item[field] = iso(datetime.fromisoformat(stamp) if isinstance(stamp, str) else stamp)
        result.append(item)
    return total, result


def history(db, sid):
    rows = db.execute(select(messages).where(messages.c.session_id == sid)
                      .order_by(messages.c.id)).mappings()
    # A late answer can have a larger ID than the next question.
    turns = {}
    previous = None
    for record in rows:
        item = dict(record)
        item["created_at"] = iso(item["created_at"])
        if item["role"] == "user":
            previous = item["id"]
            turns[previous] = [item]
        else:
            item["reply_to"] = item["reply_to"] or previous
            group = turns.get(item["reply_to"])
            if group is None:
                turns[item["id"]] = [item]
            else:
                group[1:] = [item]
    return [item for group in turns.values() for item in group]


def preference_values(db):
    return dict(db.execute(select(settings)).tuples().all())


def save_preferences(db, changes):
    for key, value in sorted(changes.items()):
        if key == "api_key":
            raise ValueError("Credentials belong in encrypted profiles")
        result = db.execute(settings.update().where(settings.c.key == key)
                            .values(value=str(value)))
        if not result.rowcount:
            db.execute(settings.insert().values(key=key, value=str(value)))


def profile(db, pid):
    row = db.execute(select(api_profiles).where(api_profiles.c.id == pid)
                     .with_for_update()).mappings().one_or_none()
    if row is None:
        raise LookupError("分组不存在。")
    return dict(row)
