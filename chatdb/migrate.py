"""One-shot import into a fresh schema. Compare every persisted field before commit."""
import argparse
import base64
import json
import sqlite3
from contextlib import closing

from sqlalchemy import select, text

from .database import ROOT, create_pool, profile_key
from .preflight import inspect_source, select_answers, utc_naive
from .schema_v1 import sessions, messages, api_profiles, settings, search_clock, search_outbox

TABLES = (settings, api_profiles, sessions, messages)
SOURCE = ROOT / "data" / "chat.db"


def count_images(content, flag):
    if flag == 0 or not content.startswith("{"):
        return 0
    try:
        obj = json.loads(content)
    except ValueError:
        obj = None
    if not (isinstance(obj, dict) and obj.get("version") == 1 and
            set(obj) == {"version", "images", "text"} and isinstance(obj["images"], list)):
        if flag:
            raise ValueError("图文消息结构异常")
        return 0
    for image in obj["images"]:
        if not base64.b64decode(image["data"], validate=True):
            raise ValueError("空图片")
    return len(obj["images"])


def snapshot(source, cipher):
    summary = inspect_source(source)
    answers, _, _ = select_answers(source.execute(
        "SELECT id, session_id, role, reply_to FROM messages ORDER BY id"))
    parents = {a: q for q, a in answers.items()}
    skipped = set(summary["superseded_ids"])
    rows = {table: [] for table in TABLES}
    for table in (settings, api_profiles):
        rows[table] = [dict(row) for row in source.execute(f"SELECT * FROM {table.name} ORDER BY rowid")]
    prefs = {r["key"]: r["value"] for r in rows[settings]}
    profiles = {r["id"] for r in rows[api_profiles]}
    if "default" not in profiles or prefs.get("active_profile_id") not in profiles:
        raise ValueError("缺少活动分组或默认分组")
    for profile in rows[api_profiles]:
        cipher.decrypt(profile["api_key"]).decode("utf-8")

    activity = {}
    images = 0
    for item in source.execute("SELECT * FROM messages ORDER BY id"):
        if item["id"] in skipped:
            continue
        row = dict(item)
        row["created_at"] = utc_naive(row["created_at"])
        sid = row["session_id"]
        activity[sid] = max(activity.get(sid, row["created_at"]), row["created_at"])
        row["reply_to"] = parents.get(row["id"])
        if row["role"] == "user":
            images += count_images(row["content"], row["has_images"])
        rows[messages].append(row)
    summary["empty_flagged_drafts"] = 0
    for item in source.execute("SELECT * FROM sessions ORDER BY id"):
        row = dict(item)
        row["created_at"] = utc_naive(row["created_at"])
        row["updated_at"] = (utc_naive(row["updated_at"]) if row["draft_content"]
                             else activity.get(row["id"], row["created_at"]))
        row["revision"] = 1
        if row["draft_has_images"] and not row["draft_content"]:
            summary["empty_flagged_drafts"] += 1
        images += count_images(row["draft_content"], row["draft_has_images"])
        rows[sessions].append(row)
    summary["images"] = images
    for table, records in rows.items():
        if any(set(row) != set(table.c.keys()) for row in records):
            raise ValueError(f"未处理的字段变更: {table.name}")
    return rows, summary


def verify(conn, rows):
    for table in TABLES:
        key = list(table.primary_key.columns)[0].name
        expected = {row[key]: row for row in rows[table]}
        for actual in conn.execute(select(table)).mappings():
            if expected.pop(actual[key], None) != dict(actual):
                raise ValueError(f"{table.name} 数据不匹配，请核查源库和目标库")
        if expected:
            raise ValueError(f"{table.name} 缺少记录")
    maximum = max((row["id"] for row in rows[messages]), default=0)
    next_id = conn.scalar(text("SELECT AUTO_INCREMENT FROM information_schema.TABLES "
                               "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='messages'"))
    if not next_id or next_id <= maximum:
        raise ValueError("消息自增序号错误")


def transfer(conn, rows, verify_only=False):
    clock = conn.execute(select(search_clock.c.revision).with_for_update()).scalar_one()
    populated = any(conn.execute(select(table).limit(1)).first() for table in (*TABLES, search_outbox))
    if not populated and not verify_only:
        if clock != 0:
            raise ValueError("非空历史库，禁止自动导入")
        for table in TABLES:
            for start in range(0, len(rows[table]), 50):
                conn.execute(table.insert(), rows[table][start:start+50])
        conn.execute(search_clock.update().values(revision=1))
    verify(conn, rows)
    return "verified" if populated or verify_only else "inserted"


def run(mode):
    engine = create_pool()
    try:
        with closing(sqlite3.connect(SOURCE.as_uri() + "?mode=ro", uri=True)) as src:
            src.row_factory = sqlite3.Row
            src.execute("PRAGMA query_only = ON")
            src.execute("BEGIN")
            rows, summary = snapshot(src, profile_key())
            with engine.connect() as conn:
                conn.exec_driver_sql("SET SESSION information_schema_stats_expiry=0")
                conn.commit()
                with conn.begin() as tx:
                    status = transfer(conn, rows, verify_only=mode == "verify")
                    if mode == "rehearse":
                        tx.rollback()
                if mode == "apply":
                    verify(conn, rows)
            print(json.dumps(dict(mode=mode, status=status, **summary)))
    finally:
        engine.dispose()


if __name__ == "__main__":
    from dotenv import load_dotenv
    load_dotenv(ROOT / ".env")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("rehearse", "apply", "verify"))
    run(parser.parse_args().mode)
