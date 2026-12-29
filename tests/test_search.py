import os
import unittest
from unittest.mock import patch, Mock

import httpx

from chatdb.search import search, keywords, query, summarize, complete, elastic_page


def example():
    return dict(session_id="a", title="Python 教程", updated_at="2026-01-01T00:00:00Z",
                revision=2, messages=[
        dict(message_id=1, role="user", content="Python 异步如何使用？"),
        dict(message_id=2, role="assistant", content="异步编程 <img onerror=bad>",
             code="createDilRuntime()")])


class SearchTests(unittest.TestCase):
    def test_literals_and_session_and(self):
        clauses = query(keywords("Python python *?"), 0)["query"]["bool"]["must"]
        self.assertEqual(len(clauses), 2)
        title, message = clauses[1]["dis_max"]["queries"]
        self.assertEqual(title["bool"]["boost"], 3)
        self.assertEqual(title["bool"]["should"][1]["wildcard"]["title.part"]["value"], r"*\*\?*")
        self.assertIn("nested", message)
        for bad in ("  ", " ".join(str(n) for n in range(13))):
            with self.assertRaises(ValueError):
                keywords(bad)

    def test_preview_and_code(self):
        hit = summarize(example(), ["异步"])
        self.assertEqual(hit["best_id"], 2)
        self.assertEqual(hit["message_ids"], [1, 2])
        self.assertIn("异步", hit["snippet"])
        self.assertEqual(summarize(example(), ["ilrun"])["role"], "code")
        self.assertEqual(summarize(example(), ["教程"])["role"], "title")
        self.assertIsNone(summarize(example(), ["不存在"]))

    def test_analyzed_only(self):
        parts = {"异步-编程": {"ik_smart": ["异步", "编程"], "identifier": []}}
        hit = summarize(example(), ["异步-编程"], parts)
        self.assertEqual(hit["message_ids"], [2])

    def test_suggestions(self):
        self.assertIn("Python", complete([example()], "py"))
        self.assertIn("Python 异步编程", complete([example()], "Python 异"))
        self.assertFalse(complete([example()], "create"))
        self.assertIn("Python 异步编程", complete([example()], "Python "))

    def test_ignore_old_revision(self):
        make = Mock()
        make.return_value.__enter__ = Mock(return_value=Mock())
        make.return_value.__exit__ = Mock(return_value=False)
        make.return_value.__enter__.return_value.execute.return_value.all.return_value = [("a", 3)]
        es = Mock()
        es.post.return_value.raise_for_status.return_value.json.return_value = {
            "_shards": {"failed": 0}, "hits": {"hits": [{"_source": example()}]}}
        self.assertEqual(elastic_page(make, es, ["python"], 0)[0], [])

    def test_timeout(self):
        with patch("chatdb.search.live_client") as client, patch("chatdb.search.basic_page") as basic:
            client.return_value.__enter__.return_value.post.side_effect = httpx.ReadTimeout("timeout")
            basic.return_value = ([example()], False, {})
            result = search(None, "异步")
            self.assertEqual(result["engine"], "mysql")
            self.assertEqual(result["results"][0]["best_id"], 2)

    @unittest.skipUnless(os.getenv("CHATPRISM_TEST_LOCAL") == "1", "Isolated MySQL only")
    def test_mysql(self):
        from chatdb.database import create_pool
        from chatdb.local_test import app_url
        from chatdb.service import ChatService
        from sqlalchemy.orm import sessionmaker
        import uuid
        url = app_url()
        self.assertEqual(url.database, "chatprism_test")
        engine = create_pool(url)
        self.addCleanup(engine.dispose)
        with engine.connect() as conn, patch("chatdb.search.live_client", side_effect=OSError):
            tx = conn.begin()
            try:
                make = sessionmaker(conn, join_transaction_mode="create_savepoint")
                service = ChatService(make, None)
                sid = str(uuid.uuid4())
                service.create(sid, "测试")
                gen = service.prepare(sid, None, "Python", "Python", False, "测试")
                service.save_answer(gen, "异步编程\n~~~js\ncreateDilRuntime()\n~~~", "demo", "openai", "low")
                hit = search(make, "python 异步 ilrun")["results"][0]
                self.assertEqual(hit["id"], sid)
                self.assertEqual(len(hit["message_ids"]), 2)
                self.assertFalse(search(make, "python %")["results"])
            finally:
                tx.rollback()
