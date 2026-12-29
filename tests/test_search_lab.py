import unittest
from chatdb.search_lab import SCHEMA, query, matches


class SearchLabTests(unittest.TestCase):
    def test_cross_message_and(self):
        body = query("Python 异步 Python")["query"]["bool"]
        self.assertEqual(len(body["must"]), 2)
        for clause in body["must"]:
            nested = clause["bool"]["should"][-1]["nested"]
            self.assertEqual(nested["path"], "messages")
        self.assertEqual(body["filter"], [{"term": {"deleted": False}}])

    def test_wildcards_are_literal(self):
        self.assertEqual(matches("title", "*?")[1]["wildcard"]["title.part"]["value"],
                         r"*\*\?*")

    def test_strict_mapping(self):
        mapping = SCHEMA["mappings"]
        self.assertEqual(mapping["dynamic"], "strict")
        self.assertEqual(mapping["properties"]["messages"]["type"], "nested")
        with self.assertRaises(ValueError):
            query(" ")
