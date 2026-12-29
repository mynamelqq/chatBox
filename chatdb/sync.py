"""MySQL is authoritative. Only the sync worker acknowledges outbox rows."""
import argparse
import asyncio
from copy import deepcopy
from datetime import timedelta
import json
import logging
from pathlib import Path
import subprocess

from sqlalchemy import select, func

from .database import create_pool, factory
from .elastic import live_client, LIVE
from .repository import now
from .schema_v1 import sessions as s, messages as m, search_outbox as q
from .search_lab import SCHEMA

PATH = "/" + LIVE
MAPPING = deepcopy(SCHEMA)
OWNER = {"owner": "chatprism-sessions-v1"}
MAPPING["mappings"]["_meta"] = OWNER
log = logging.getLogger(__name__)


def ensure(es, create=False):
    res = es.get(PATH + "/_mapping")
    if create and res.status_code == 404:
        es.put(PATH, json=MAPPING).raise_for_status()
        return
    if res.raise_for_status().json()[LIVE]["mappings"].get("_meta") != OWNER:
        raise RuntimeError("Unexpected index owner")


def question(value, images):
    if images is False:
        return value
    try:
        obj = json.loads(value)
    except (ValueError, RecursionError):
        obj = None
    if (isinstance(obj, dict) and obj.get("version") == 1 and
            isinstance(obj.get("images"), list) and obj["images"]):
        return obj["text"] if isinstance(obj.get("text"), str) else ""
    return "" if images else value


def extract(values):
    if not values:
        return []
    result = subprocess.run(["node", str(Path(__file__).with_name("project.mjs"))],
        input=json.dumps(values, ensure_ascii=False).encode(), capture_output=True,
        timeout=60, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return json.loads(result.stdout)


def documents(make, ids):
    # A single statement reads parents and messages at the same snapshot.
    stmt = (select(s.c.id, s.c.title, s.c.updated_at, s.c.revision, m.c.id.label("mid"),
                   m.c.role, m.c.content, m.c.has_images)
            .select_from(s.outerjoin(m, s.c.id == m.c.session_id))
            .where(s.c.id.in_(ids)).order_by(s.c.id, m.c.id))
    with make() as db:
        rows = db.execute(stmt).all()
    docs, answers = {}, []
    for r in rows:
        if r.id not in docs:
            docs[r.id] = dict(session_id=r.id, title=r.title, revision=r.revision,
                              updated_at=r.updated_at.isoformat()+"Z", deleted=False, messages=[])
        if r.mid is None:
            continue
        msg = dict(message_id=r.mid, role=r.role)
        docs[r.id]["messages"].append(msg)
        if r.role == "user":
            msg["content"] = question(r.content, r.has_images)
        else:
            answers.append((msg, r.content))
    parts = extract([value for _, value in answers])
    for (msg, _), part in zip(answers, parts, strict=True):
        msg.update(part)
    return docs


def bulk(es, docs):
    if not docs:
        return {}
    lines = []
    for sid, doc in docs.items():
        lines.extend([json.dumps({"index": {"_id": sid, "version": doc["revision"],
                                           "version_type": "external_gte"}}),
                      json.dumps(doc, ensure_ascii=False)])
    reply = es.post(PATH + "/_bulk", content=("\n".join(lines)+"\n").encode(),
                    headers={"Content-Type": "application/x-ndjson"}).raise_for_status().json()
    failures = {}
    for sid, item in zip(docs, reply["items"], strict=True):
        result = item["index"]
        if result["_id"] != sid:
            raise RuntimeError("Unexpected bulk response")
        if result["status"] not in (200, 201):
            failures[sid] = result.get("error", {}).get("type", "BulkFailure")
    return failures


def finish(make, event, error=None):
    where = (q.c.session_id == event.session_id) & (q.c.revision == event.revision)
    with make.begin() as db:
        if error:
            delay = min(300, 2 ** min(9, event.retry_count + 1))
            db.execute(q.update().where(where).values(retry_count=q.c.retry_count + 1,
                last_error=error[:512], next_retry_at=now()+timedelta(seconds=delay)))
        else:
            db.execute(q.delete().where(where))


def drain(make, es, limit=20, ids=None):
    stmt = select(q).where(q.c.next_retry_at <= now())
    if ids is not None:
        stmt = stmt.where(q.c.session_id.in_(ids))
    with make() as db:
        events = db.execute(stmt.order_by(q.c.next_retry_at, q.c.revision).limit(limit)).all()
    if not events:
        return 0
    try:
        ensure(es)
        docs = documents(make, [e.session_id for e in events])
        for e in events:
            if e.operation == "DELETE":
                docs[e.session_id] = dict(session_id=e.session_id, revision=e.revision,
                                          deleted=True, messages=[])
            elif docs.get(e.session_id, {}).get("revision") != e.revision:
                docs.pop(e.session_id, None)
        failures = bulk(es, docs)
    except Exception as exc:
        for e in events:
            finish(make, e, type(exc).__name__)
        raise
    for e in events:
        if e.session_id in docs:
            finish(make, e, failures.get(e.session_id))
    if failures:
        log.warning("Search bulk failed for %d sessions", len(failures))
    return len(events)


def tick(make):
    with make() as db:
        if db.scalar(select(q.c.session_id).where(q.c.next_retry_at <= now()).limit(1)) is None:
            return 0
    with live_client() as es:
        return drain(make, es)


async def worker(make, stop):
    while not stop.is_set():
        try:
            delay = 0.2 if await asyncio.to_thread(tick, make) else 2
        except Exception as exc:
            log.warning("Search sync unavailable: %s", type(exc).__name__)
            delay = 15
        try:
            await asyncio.wait_for(stop.wait(), delay)
        except asyncio.TimeoutError:
            pass


def pages(make):
    after = None
    while True:
        stmt = select(s.c.id).order_by(s.c.id).limit(40)
        if after is not None:
            stmt = stmt.where(s.c.id > after)
        with make() as db:
            ids = db.scalars(stmt).all()
        if not ids:
            return
        yield documents(make, ids)
        after = ids[-1]


def audit(make, es):
    es.post(PATH + "/_refresh").raise_for_status()
    total = messages = mismatches = 0
    for docs in pages(make):
        if not docs:
            continue
        items = es.post(PATH + "/_mget", json={"ids": list(docs)}).raise_for_status().json()["docs"]
        for (sid, doc), item in zip(docs.items(), items, strict=True):
            total += 1
            messages += len(doc["messages"])
            if item.get("_source") != doc or item.get("_version") != doc["revision"]:
                mismatches += 1
    count = es.post(PATH + "/_count", json={"query": {"term": {"deleted": False}}}
                    ).raise_for_status().json()["count"]
    with make() as db:
        pending = db.scalar(select(func.count()).select_from(q))
    print(dict(mysql=total, messages=messages, active=count, different=mismatches, pending=pending))
    if mismatches or total != count or pending:
        raise RuntimeError("Index has not converged")


def run(make, es, action):
    ensure(es, action == "full")
    if action == "full":
        for docs in pages(make):
            failures = bulk(es, docs)
            if set(failures.values()) - {"version_conflict_engine_exception"}:
                raise RuntimeError(sorted(set(failures.values())))
    if action != "audit":
        while drain(make, es):
            pass
    audit(make, es)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["full", "drain", "audit"])
    args = parser.parse_args()
    engine = create_pool()
    try:
        if engine.url.database != "chatprism":
            raise RuntimeError("Expected chatprism business database")
        with live_client() as client:
            run(factory(engine), client, args.action)
    finally:
        engine.dispose()
