import json
import os
import unittest
import uuid
from unittest.mock import patch

import httpx
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from chatdb import sync
from chatdb.database import create_pool
from chatdb.service import ChatService


class Projection(unittest.TestCase):
    def test_attachment(self):
        raw = json.dumps(dict(version=1, text="提问", images=[{"data":"secret"}]))
        self.assertEqual(sync.question(raw, True), "提问")
        self.assertEqual(sync.question(raw, None), "提问")
        self.assertEqual(sync.question(raw, False), raw)
        self.assertEqual(sync.question("invalid", True), "")

    def test_static(self):
        source = ('正文🌍 **加粗** [链接](https://hidden.test)\n'
                  '~~~js\ncreateDilRuntime()\n~~~\n'
                  '<Chart title="销量" labels={["一月","二月"]} series={[{name:"苹果",data:[1,2]}]} />\n'
                  '<text>{secret.value}</text>')
        doc, = sync.extract([source])
        for term in ("正文🌍", "加粗", "链接", "销量", "一月", "苹果"):
            self.assertIn(term, doc["content"])
        self.assertNotIn("secret", doc["content"])
        self.assertNotIn("hidden", doc["content"])
        self.assertIn("createDilRuntime()", doc["code"])

    def test_partial_bulk(self):
        def respond(request):
            lines = request.content.splitlines()
            self.assertEqual(json.loads(lines[0])["index"]["version_type"], "external_gte")
            return httpx.Response(200, json={"items": [
                {"index":{"_id":"a","status":201}},
                {"index":{"_id":"b","status":429,"error":{"type":"busy"}}}]})
        with httpx.Client(base_url="https://example.invalid",
                          transport=httpx.MockTransport(respond)) as es:
            self.assertEqual(sync.bulk(es, {"a":{"revision":1},"b":{"revision":2}}), {"b":"busy"})

    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_LOCAL") == "1", "Isolated MySQL only")
    def test_delivery(self):
        from chatdb.local_test import app_url
        url = app_url()
        self.assertEqual(url.database, "chatprism_test")
        engine = create_pool(url)
        self.addCleanup(engine.dispose)
        sid = str(uuid.uuid4())
        with engine.connect() as conn:
            outer = conn.begin()
            try:
                make = sessionmaker(conn, join_transaction_mode="create_savepoint")
                service = ChatService(make, None)
                service.create(sid, "初始")
                service.rename(sid, "修改")
                lookup = select(sync.q).where(sync.q.c.session_id == sid)
                def pending():
                    return conn.execute(lookup).one_or_none()
                def deliver():
                    return sync.drain(make, None, ids=[sid])
                with patch.object(sync, "ensure"), patch.object(sync, "bulk") as send:
                    send.side_effect = TimeoutError("never log me")
                    with self.assertRaises(TimeoutError):
                        deliver()
                    self.assertEqual(pending().last_error, "TimeoutError")
                    self.assertEqual(pending().retry_count, 1)
                    self.assertEqual(deliver(), 0)
                    send.side_effect = None
                    send.return_value = {}
                    with patch.object(sync, "now", return_value=pending().next_retry_at):
                        deliver()
                    self.assertIsNone(pending())
                    service.save_draft(sid, "private", False, "draft")
                    def race(es, docs):
                        self.assertNotIn("private", str(docs))
                        service.rename(sid, "最新")
                        return {}
                    send.side_effect = race
                    deliver()
                    self.assertIsNotNone(pending())
                    send.side_effect = None
                    deliver()
                    self.assertEqual(send.call_args.args[1][sid]["title"], "最新")
                    self.assertIsNone(pending())
                    service.delete(sid)
                    deliver()
                    tombstone = send.call_args.args[1][sid]
                    self.assertTrue(tombstone["deleted"])
                    self.assertNotIn("title", tombstone)
                    self.assertIsNone(pending())
            finally:
                outer.rollback()
