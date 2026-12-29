import io
import unittest
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from chatdb.rename import rename_session

from chatdb.preflight import select_answers, utc_naive
from chatdb.schema_v1 import messages, search_outbox


class MigrationTests(unittest.TestCase):
    def test_rename_transaction_in_memory(self):
        # Exercise the unit of work only. SQLite cannot test InnoDB row locks.
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT,"
                                 "created_at DATETIME, updated_at DATETIME, draft_content TEXT,"
                                 "draft_has_images INTEGER, title_edited INTEGER, revision INTEGER)")
            conn.exec_driver_sql("INSERT INTO sessions(id,title,revision) VALUES ('a','old',1)")
            conn.exec_driver_sql("CREATE TABLE search_clock(id INTEGER PRIMARY KEY,revision INTEGER)")
            conn.exec_driver_sql("INSERT INTO search_clock VALUES (1,1)")
            conn.exec_driver_sql("CREATE TABLE search_outbox(session_id TEXT PRIMARY KEY,"
                                 "revision INTEGER,operation TEXT,retry_count INTEGER,"
                                 "next_retry_at DATETIME,created_at DATETIME,last_error TEXT)")
        with Session(engine) as db:
            with self.assertRaises(RuntimeError), db.begin():
                rename_session(db, "a", "temporary", 1)
                raise RuntimeError("simulate failure before commit")
            with db.begin():
                self.assertEqual(db.scalar(text("SELECT title FROM sessions")), "old")
                self.assertEqual(db.scalar(text("SELECT revision FROM search_clock")), 1)
                self.assertEqual(db.scalar(text("SELECT COUNT(*) FROM search_outbox")), 0)
                self.assertEqual(rename_session(db, "a", "new", 1), 2)
            with db.begin():
                self.assertEqual(rename_session(db, "a", "latest", 2), 3)
            with self.assertRaises(ValueError), db.begin():
                rename_session(db, "a", "stale", 2)
            self.assertEqual(db.execute(text("SELECT revision FROM search_outbox")).all(), [(3,)])
            self.assertEqual(db.scalar(text("SELECT title FROM sessions")), "latest")

    def test_offline_schema(self):
        sql = io.StringIO()
        config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"),
                        output_buffer=sql)
        command.upgrade(config, "head", sql=True)
        ddl = sql.getvalue()
        for fragment in ("api_key LONGBLOB", "content LONGTEXT", "DATETIME(6)",
                         "ix_sessions_recent", "ix_outbox_due", "AUTO_INCREMENT",
                         "UNIQUE (session_id, reply_to)", "INSERT INTO search_clock",
                         "FOREIGN KEY(session_id, reply_to)", "utf8mb4"):
            self.assertIn(fragment, ddl)
        self.assertFalse(search_outbox.foreign_keys)
        self.assertTrue(messages.c.reply_to.nullable)

    def test_multiple_sessions_and_late_retry(self):
        rows = [(1, "a", "user", None), (2, "b", "assistant", None),
                (3, "a", "assistant", None), (4, "a", "user", None),
                (5, "a", "assistant", None), (6, "a", "assistant", 1)]
        self.assertEqual(select_answers(rows), ({1: 6, 4: 5}, [2], [3]))

    def test_reject_cross_session_reference(self):
        with self.assertRaises(ValueError):
            select_answers([(1, "a", "user", None), (2, "b", "assistant", 1)])

    def test_normalize_utc(self):
        self.assertEqual(utc_naive("2026-01-01T08:00:00.000123+08:00"),
                         utc_naive("2026-01-01T00:00:00.000123Z"))
        with self.assertRaises(ValueError):
            utc_naive("2026-01-01T00:00:00")
