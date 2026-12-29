"""Opt-in InnoDB exercise. Only use an isolated, migrated test database."""

import os
import unittest
import uuid
from datetime import datetime, timezone

from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from chatdb.rename import rename_session
from chatdb.history import history_page
from chatdb.schema_v1 import search_outbox, sessions


class MySQLExercise(unittest.TestCase):
    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_LOCAL") == "1", "Local exercise only")
    def test_import_repeat_and_drift_detection(self):
        from cryptography.fernet import Fernet
        from chatdb.local_test import app_url
        from chatdb.database import create_pool
        from chatdb.migrate import transfer
        from chatdb.schema_v1 import api_profiles, messages, settings
        url = app_url()
        self.assertEqual(url.database, "chatprism_test")
        engine = create_pool(url)
        self.addCleanup(engine.dispose)
        stamp = datetime(2026, 1, 1)
        rows = {
            sessions: [dict(id="sample", title="示例", draft_content="", title_edited=False,
                            draft_has_images=None, created_at=stamp, updated_at=stamp, revision=1)],
            messages: [],
            api_profiles: [dict(id="default", name="学习", model="demo", base_url="",
                                provider_format="openai", api_key=Fernet(Fernet.generate_key()).encrypt(b""))],
            settings: [dict(key="active_profile_id", value="default")],
        }
        with engine.connect() as conn:
            conn.exec_driver_sql("SET SESSION information_schema_stats_expiry=0")
            try:
                self.assertEqual(transfer(conn, rows), "inserted")
                self.assertEqual(transfer(conn, rows), "verified")
                rows[sessions][0]["title"] = "变化"
                with self.assertRaises(ValueError):
                    transfer(conn, rows)
                self.assertEqual(conn.scalar(select(sessions.c.title)), "示例")
            finally:
                conn.rollback()

    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_LOCAL") == "1", "Local exercise only")
    def test_service_and_outbox(self):
        from sqlalchemy.orm import sessionmaker
        from cryptography.fernet import Fernet
        from chatdb.local_test import app_url
        from chatdb.database import create_pool
        from chatdb.schema_v1 import messages
        from chatdb.service import ChatService, Conflict
        url = app_url()
        self.assertEqual(url.database, "chatprism_test")
        engine = create_pool(url)
        self.addCleanup(engine.dispose)
        sid = str(uuid.uuid4())
        with engine.connect() as conn:
            outer = conn.begin()
            try:
                service = ChatService(sessionmaker(conn, join_transaction_mode="create_savepoint"),
                                      Fernet(Fernet.generate_key()))
                service.create(sid, "新对话")
                service.save_draft(sid, "🌍", False, "🌍")
                self.assertEqual(service.draft(sid), ("🌍", False))
                generation = service.prepare(sid, None, "🌍", "🌍", False, "🌍")
                self.assertEqual(service.draft(sid), ("", False))
                service.save_answer(generation, "一", "demo", "openai", "low")
                first_id = service.history(sid)[1]["id"]
                retry = service.prepare(sid, first_id, "", "", False, "")
                service.save_answer(retry, "二", "demo", "openai", "low")
                with self.assertRaises(Conflict):
                    service.save_answer(retry, "过期", "demo", "openai", "low")
                rows = service.history(sid)
                self.assertEqual([r["content"] for r in rows], ["🌍", "二"])
                self.assertEqual(rows[1]["id"], first_id)
                service.rename(sid, "测试")
                service.delete(sid)
                self.assertIsNone(conn.scalar(select(messages.c.id).where(messages.c.session_id == sid)))
                self.assertEqual(conn.scalar(select(search_outbox.c.operation)
                                             .where(search_outbox.c.session_id == sid)), "DELETE")
            finally:
                outer.rollback()
        self.assertEqual(engine.pool.checkedout(), 0)

    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_MYSQL_URL") or
                         os.getenv("CHATPRISM_TEST_LOCAL") == "1", "No isolated MySQL URL")
    def test_rollback_innodb(self):
        if os.getenv("CHATPRISM_TEST_LOCAL") == "1":
            from chatdb.local_test import app_url
            url = app_url()
        else:
            url = make_url(os.environ["CHATPRISM_TEST_MYSQL_URL"])
        self.assertEqual(url.drivername, "mysql+pymysql")
        self.assertEqual(url.database, "chatprism_test")
        engine = create_engine(url, hide_parameters=True, connect_args={"charset": "utf8mb4"})
        self.addCleanup(engine.dispose)
        sid = str(uuid.uuid4())
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        title = select(sessions.c.title).where(sessions.c.id == sid)
        pending = select(search_outbox.c.revision).where(search_outbox.c.session_id == sid)
        with Session(engine) as db:
            try:
                db.execute(sessions.insert().values(id=sid, title="学习", created_at=now,
                                                    updated_at=now, draft_content=""))
                rev = rename_session(db, sid, "索引练习 🔍", 1)
                self.assertEqual(db.scalar(title), "索引练习 🔍")
                self.assertEqual(db.scalar(pending), rev)
            finally:
                db.rollback()
        with Session(engine) as db:
            self.assertIsNone(db.scalar(title))
            self.assertIsNone(db.scalar(pending))

    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_LOCAL") == "1", "Local exercise only")
    def test_history_with_tied_timestamps(self):
        from chatdb.local_test import app_url
        engine = create_engine(app_url(), hide_parameters=True)
        self.addCleanup(engine.dispose)
        ids = sorted([str(uuid.uuid4()) for _ in range(5)], reverse=True)
        stamp = datetime(9998, 1, 1)
        with Session(engine) as db:
            try:
                db.execute(sessions.insert(), [
                    dict(id=sid, title="同一时刻", created_at=stamp, updated_at=stamp,
                         draft_content="") for sid in ids
                ])
                first, cursor = history_page(db, limit=2)
                self.assertIsNotNone(cursor)
                second, cursor = history_page(db, cursor, limit=2)
                self.assertIsNotNone(cursor)
                third, _ = history_page(db, cursor, limit=2)
                self.assertEqual([r["id"] for r in (first + second + third)[:5]], ids)
                self.assertTrue(all(r["message_count"] == 0 for r in first + second))
            finally:
                db.rollback()
        with Session(engine) as db:
            self.assertIsNone(db.scalar(select(sessions.c.id).where(sessions.c.id.in_(ids))))
