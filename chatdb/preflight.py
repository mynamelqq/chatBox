"""Read-only inventory of a quiescent SQLite source. Never imports server.py."""

import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .schema_v1 import api_profiles, messages, sessions, settings


def utc_naive(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("Timestamp has no timezone")
    return stamp.astimezone(timezone.utc).replace(tzinfo=None)


def select_answers(rows):
    """Rows are (id, session_id, role, reply_to) in ascending message ID order."""
    previous, questions, answers = {}, {}, {}
    standalone, superseded = [], []
    for mid, sid, role, parent in rows:
        if role == "user":
            if parent is not None:
                raise ValueError(f"User message {mid} cannot link to a question")
            questions[mid] = sid
            previous[sid] = mid
        elif role == "assistant":
            question = parent if parent is not None else previous.get(sid)
            if question is None:
                standalone.append(mid)
                continue
            if questions.get(question) != sid:
                raise ValueError(f"Invalid question reference in message {mid}")
            if question in answers:
                superseded.append(answers[question])
            answers[question] = mid
        else:
            raise ValueError(f"Invalid role in message {mid}")
    return answers, standalone, sorted(superseded)


def inspect_source(db):
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("Broken SQLite foreign key")
    counts = {}
    for table in (sessions, messages, settings, api_profiles):
        name = table.name
        counts[name] = db.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0]
        source_fields = {r[1] for r in db.execute(f"PRAGMA table_info({name})")}
        for col in table.columns:
            if name == "sessions" and col.name == "revision":
                continue
            if col.name not in source_fields:
                raise ValueError(f"Missing column {name}.{col.name}")
            length = getattr(col.type, "length", None)
            if length and db.execute(
                f'SELECT 1 FROM {name} WHERE length("{col.name}") > ? LIMIT 1',
                (length,),
            ).fetchone():
                raise ValueError(f"Excess length in {name}.{col.name}")
    for (stamp,) in db.execute(
        "SELECT created_at FROM sessions UNION ALL SELECT updated_at FROM sessions "
        "UNION ALL SELECT created_at FROM messages"
    ):
        utc_naive(stamp)
    if db.execute("SELECT 1 FROM api_profiles WHERE typeof(api_key) != 'blob'").fetchone():
        raise ValueError("Unencrypted profile keys need migration before import")
    if db.execute("SELECT 1 FROM settings WHERE key = 'api_key'").fetchone():
        raise ValueError("Legacy key in settings needs migration before import")
    answers, standalone, skipped = select_answers(db.execute(
        "SELECT id,session_id,role,reply_to FROM messages ORDER BY id"
    ))
    return dict(source=counts, expected_messages=counts["messages"] - len(skipped),
                answered_questions=len(answers), standalone_ids=standalone,
                superseded_ids=skipped)


def audit(path):
    path = path.resolve(strict=True)
    for suffix in ("-wal", "-journal"):
        if Path(str(path) + suffix).exists():
            raise ValueError("Use a consistent offline SQLite snapshot without pending journals")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        return inspect_source(db)


if __name__ == "__main__":
    print(json.dumps(audit(Path("data/chat.db")), indent=2))
