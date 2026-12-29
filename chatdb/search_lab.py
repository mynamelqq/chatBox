"""Synthetic single-node lab. No access to chat history or credentials in MySQL."""
from .elastic import INDEX, client


def field(analyzer="ik_max_word", search="ik_smart"):
    return {"type": "text", "analyzer": analyzer, "search_analyzer": search,
            "fields": {"part": {"type": "wildcard"}}}


SCHEMA = {
    "settings": {"number_of_shards": 1, "number_of_replicas": 0,
                 "analysis": {"analyzer": {"identifier": {
                     "type": "custom", "tokenizer": "whitespace",
                     "filter": ["word_delimiter_graph", "lowercase"]}}}},
    "mappings": {"dynamic": "strict", "_meta": {"owner": "chatprism-lab-v1"},
                 "properties": {
                     "session_id": {"type": "keyword"}, "title": field(),
                     "updated_at": {"type": "date"}, "revision": {"type": "long"},
                     "deleted": {"type": "boolean"}, "suggest_terms": {"type": "keyword"},
                     "messages": {"type": "nested", "dynamic": "strict", "properties": {
                         "message_id": {"type": "long"}, "role": {"type": "keyword"},
                         "content": field(), "code": field("identifier", "identifier")
                     }}
                 }}
}


def matches(name, term):
    literal = term.replace("\\", "\\\\").replace("*", "\\*").replace("?", "\\?")
    return [{"match": {name: {"query": term, "operator": "and",
                              "boost": 3 if name == "title" else 1}}},
            {"wildcard": {name + ".part": {"value": "*" + literal + "*",
                                          "case_insensitive": True, "boost": 0.25}}}]


def query(value):
    terms = list(dict.fromkeys(value.split()))
    if not terms or len(terms) > 12:
        raise ValueError("请输入 1 到 12 个关键词")
    clauses, same = [], []
    for i, term in enumerate(terms):
        body = {"bool": {"must": [{"bool": {"should": matches("messages.content", term)
                                             + matches("messages.code", term)}}],
                         "should": [{"term": {"messages.role": {"value": "assistant", "boost": 1}}}]}}
        same.append(body)
        nested = {"nested": {"path": "messages", "score_mode": "max", "query": body,
                             "inner_hits": {"name": f"term_{i}", "size": 1,
                                            "highlight": {"fields": {"messages.content": {},
                                                                     "messages.code": {}}}}}}
        clauses.append({"bool": {"should": matches("title", term) + [nested]}})
    return {"_source": ["session_id", "title", "revision"],
            "query": {"bool": {"filter": [{"term": {"deleted": False}}],
                               "must": clauses,
                               "should": [{"nested": {"path": "messages", "score_mode": "max",
                                                      "query": {"bool": {"must": same}}}}]}},
            "highlight": {"fields": {"title": {}}}}


def demo():
    with client() as es:
        path = "/" + INDEX
        status = es.head(path)
        if status.status_code == 404:
            es.put(path, json=SCHEMA).raise_for_status()
        else:
            status.raise_for_status()
        mapping = es.get(path + "/_mapping").raise_for_status().json()[INDEX]["mappings"]
        if mapping.get("_meta") != SCHEMA["mappings"]["_meta"]:
            raise RuntimeError("索引已存在且不属于本练习")
        for analyzer in ("ik_smart", "ik_max_word"):
            tokens = es.post(path + "/_analyze", json={"analyzer": analyzer,
                "text": "向量检索与异步编程"}).raise_for_status().json()["tokens"]
            print(analyzer, [t["token"] for t in tokens])
        examples = [("split", "Python", "异步编程与向量检索"),
                    ("same", "问题", "Python 异步编程"), ("partial", "Python", "基础语法")]
        for i, (sid, question, answer) in enumerate(examples):
            data = {"session_id": sid, "title": "练习 " + sid, "revision": 1,
                    "updated_at": "2026-01-01T00:00:00Z", "deleted": False,
                    "suggest_terms": ["异步编程"] if i < 2 else [],
                    "messages": [{"message_id": 1, "role": "user", "content": question},
                                 {"message_id": 2, "role": "assistant", "content": answer,
                                  "code": "createDilRuntime" if i == 0 else ""}]}
            es.put(path + "/_doc/" + sid, json=data).raise_for_status()
        es.post(path + "/_refresh").raise_for_status()
        for term, expected in [("Python 异步", {"split", "same"}), ("量检", {"split"}),
                               ("ilRun", {"split"}), ("*", set())]:
            hits = es.post(path + "/_search", json=query(term)).raise_for_status().json()["hits"]["hits"]
            ids = [h["_id"] for h in hits]
            print(term, ids)
            if set(ids) != expected:
                raise RuntimeError("召回结果与示例不一致")
            if term == "Python 异步":
                split = next(h for h in hits if h["_id"] == "split")
                snippets = [v["hits"]["hits"][0].get("highlight") for v in split["inner_hits"].values()]
                print("highlights", snippets)
                if ids[0] != "same" or not all(snippets):
                    raise RuntimeError("排序或高亮未通过")


if __name__ == "__main__":
    demo()
