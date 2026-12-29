import json

from chatdb.search import keywords, query

terms = keywords("spring redis")

dsl = query(terms, 0)

print(
    json.dumps(
        dsl,
        ensure_ascii=False,
        indent=2
    )
)