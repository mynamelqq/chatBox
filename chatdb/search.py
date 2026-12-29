"""Search current conversations, returning plain text only."""
# 对照 docs/elasticsearch-phase5.md 第 7 节，从文件末尾的 search() 开始读。
# ES 对会话排序，summarize() 在每个会话里挑摘要，complete() 从第一页选出补全词。
from collections import Counter
import logging
import re
import httpx

from sqlalchemy import select, func, or_

from .elastic import live_client
from .sync import documents, PATH
from .schema_v1 import sessions as s, messages as m

log = logging.getLogger(__name__)
PAGE = 12


def keywords(value):
    # 第 7.2 节。先按空白切分，再转小写并按首次出现顺序去重。
    # "Python PYTHON 异步" 得到 ["python", "异步"]，每个词都要在会话中找到。
    # 原始 value 留给 complete()，因为末尾空格会改变补全方式。
    terms = list(dict.fromkeys(t.lower() for t in value.split()))
    if not 1 <= len(terms) <= 12:
        raise ValueError("请输入 1 到 12 个关键词")
    return terms


def field(name, word):
    # 第 7.3 节。这里构造一个字段的查询字典，实际发送请求的是 elastic_page()。
    # 先转义用户输入中的反斜杠、星号和问号，再由程序在两端加 *。
    # 例如 ysq 变成 *ysq*，能在 MySQL 中找到连续片段，大小写可不同。
    literal = word.replace("\\", "\\\\").replace("*", "\\*").replace("?", "\\?")
    # 这一层只有 should，至少一个分支要命中。两个分支都命中时分数相加。
    return {"bool": {"should": [
        # match 在当前字段内要求全部分词命中。标题和正文用 ik_smart，代码用 identifier。
        {"match": {name: {"query": word, "operator": "and"}}},
        # .part 是同一份文本的 wildcard 子字段。1.5 只调整这条分支的得分。
        {"wildcard": {name + ".part": {"value": "*" + literal + "*",
                                        "case_insensitive": True, "boost": 1.5}}}
    ]}}


def query(terms, offset):
    # 第 7.4 节。根文档是一个会话，messages 中的每条消息是独立的 nested 文档。
    # 用 "Python 异步" 跟踪两轮循环。提问 11 写了 Python，回答 12 写了异步。
    #
    # 会话级 bool
    # ├─ filter     排除已删除的会话
    # ├─ must       每个关键词各有一组条件，所有组都要满足
    # │  ├─ python  标题或任一消息命中
    # │  └─ 异步    标题或任一消息命中，允许和 python 分布在不同消息中
    # └─ should     多词时，若同一条消息满足所有词，再加 1 分
    #
    # must 收集每个词在整个会话中的查询。same 只收集每个词在单条消息中的查询。
    must, same = [], []
    for word in terms:
        # ① 单条消息内，正文或代码至少命中一处。每个 field() 又包含分词和片段两种查法。
        # 这里的 should 只有两个分支，正文和代码都命中时可累加分数。
        body = {"bool": {"should": [field("messages.content", word), field("messages.code", word)]}}
        # 保存未加角色权重的条件，供循环结束后检查同一条消息能否命中全部词。
        same.append(body)
        # ② function_score 先执行 body，再根据角色调整分数。
        # 这里的 filter 只决定是否应用权重。AI 回答乘 2，用户提问保留原分。
        weighted = {"function_score": {"query": body, "functions": [
            {"filter": {"term": {"messages.role": "assistant"}}, "weight": 2}]}}
        # ③ 标题属于会话根文档，直接查询。boost 将标题这一路的分数乘 3。
        title = field("title", word)
        title["bool"]["boost"] = 3
        # ④ 从内向外读下面的字典。
        # nested 进入 messages，逐条执行 weighted。score_mode=max 取最高的消息分。
        # dis_max 比较标题分和最高消息分，默认只取较高者，作为当前词的得分。
        # 例如标题基础分 2、提问基础分 4，则 python 得分为 max(2 × 3, 4 × 1) = 6。
        # 每轮向外层 must 放入一个独立的 nested 查询，所以不同词可以命中不同消息。
        must.append({"dis_max": {"queries": [title, {"nested": {
            "path": "messages", "score_mode": "max", "query": weighted}}]}})
    extra = []
    if len(terms) > 1:
        # ⑤ 这里把所有 body 放进同一个 nested 内的 must，要求同一条消息满足所有词。
        # 例如正文写了 Python，代码里有异步，也算同条命中。
        # constant_score 用 filter 检查条件，命中就给整个会话固定加 1 分。
        # 示例中两个词分散在消息 11 和 12，仍能搜到会话，只是没有这 1 分。
        extra.append({"constant_score": {"boost": 1, "filter": {"nested": {
            "path": "messages", "query": {"bool": {"must": same}}}}}})
    # ⑥ 外层 filter 只筛选，must 要求每个词都命中并累加各组得分。
    # 外层已有 must 和 filter，所以 should 默认可选。把 extra 放进 must 会漏掉跨消息命中。
    # 按总分降序排，同分时优先最近更新的会话，再按会话 ID 升序打破平局。
    # 每页展示 12 条，多取第 13 条判断是否还有下一页。timeout 是 ES 端的搜索时限。
    return {"query": {"bool": {"filter": [{"term": {"deleted": False}}],
                              "must": must, "should": extra}},
            "sort": ["_score", {"updated_at": "desc"}, {"session_id": "asc"}],
            "from": offset, "size": PAGE + 1, "timeout": "2s"}


def fields(doc):
    # 第 7.6 节。field() 构造 ES 查询，fields() 遍历已取回的会话。
    # yield 每次交出一组 (消息 ID, 来源, 文本, 权重)，供摘要和补全复用。
    # 标题用 None 表示，返回浏览器时变成 null。正文和代码共用同一个消息 ID。
    yield None, "title", doc["title"], 3
    for msg in doc["messages"]:
        weight = 2 if msg["role"] == "assistant" else 1
        yield msg["message_id"], msg["role"], msg["content"], weight
        if msg.get("code"):
            yield msg["message_id"], "code", msg["code"], weight


def summarize(doc, terms, tokens=None):
    # 第 7.7 节。每个会话只选一段摘要。best 保存当前最优片段，
    # found 汇总高亮词，ids 按遍历顺序记录所有可跳转的消息和标题。
    best, found, ids = None, set(), []
    # tokens 是整页共用的分词结果。只有当前会话所有字段都找不到完整词时才用分词。
    missing = {w for w in terms if tokens and w in tokens and
               not any(w in t.lower() for _, _, t, _ in fields(doc))}
    for mid, role, text, weight in fields(doc):
        lower = text.lower()
        hits = {w for w in terms if w in lower}
        for word in missing:
            # 例如“数据库性能优化”可能分成三个词。三个词都出现在本字段才算命中。
            parts = tokens[word]["identifier" if role == "code" else "ik_smart"]
            if parts and all(p in lower for p in parts):
                hits.update(parts)
        if not hits:
            continue
        found.update(hits)
        if mid not in ids:
            ids.append(mid)
        # 每个命中词只取首次出现的位置。以各位置为起点，选后面 100 个字符内
        # 命中起点最多的一处。positions 已排序，平手时 max 保留较早的起点。
        positions = sorted(lower.index(w) for w in hits)
        start = max(positions, key=lambda p: sum(p <= n < p + 100 for n in positions))
        left = max(start - 42, 0)
        # 保留前文，遇到长关键词时扩大窗口。省略号提示哪一端被截断。
        right = left + max(150, max(map(len, hits)) + 60)
        snippet = ("…" if left else "") + text[left:right].strip() + ("…" if right < len(text) else "")
        # Python 从左到右比较元组。先选消息，再比片段覆盖的完整查询词数、
        # 来源权重和整个字段命中的词项数。完全同分时保留先遇到的片段。
        score = (mid is not None, sum(w in snippet.lower() for w in terms), weight, len(hits))
        if best is None or score > best[0]:
            best = (score, mid, role, snippet)
    if not best:
        return None
    # best_id 决定首次跳转位置。marks 长词在前，方便浏览器优先标记重叠的长词。
    return dict(id=doc["session_id"], title=doc["title"], updated=doc["updated_at"],
                snippet=best[3], role=best[2], best_id=best[1], message_ids=ids,
                marks=sorted(found, key=lambda w: (-len(w), w)))


def complete(docs, value):
    # 第 7.8 节。只从第一页命中的会话中提取候选，所以前面的词已经限定了上下文。
    # "Python 异" 保留 Python，扩展“异”。"Python " 末尾有空格，开始补下一个词。
    words = value.split()
    tail = "" if value[-1].isspace() else words.pop()
    prefix = " ".join(words)
    counts, spelling = Counter(), {}
    # 正则按字面匹配 tail，后接最多 36 个指定英文、数字或符号字符，或 6 个汉字。
    # 中文按连续字符截取，例如从“异步编程开始”得到整个短语。
    suffix = r"(?:[a-zA-Z0-9_+#.-]{1,36}|[\u3400-\u9fff]{1,6})"
    pattern = re.compile(re.escape(tail) + suffix, re.I)
    previous = {w.lower() for w in words}
    for doc in docs:
        # 每个会话单独计分。跳过 AI 代码字段，保留标题、提问和回答正文。
        seen = {}
        for _, role, text, weight in fields(doc):
            if role == "code":
                continue
            for match in pattern.finditer(text):
                term = match.group().rstrip(".-")
                key = term.lower()
                # 排除没有扩展的词和已输入的词。补新词时还会排除单字符及纯数字。
                if len(term) <= len(tail) or key in previous:
                    continue
                if not tail and (len(term) < 2 or term.isdigit()):
                    continue
                spelling.setdefault(key, term)
                # 同一候选在标题和回答里都出现时，只记最高权重 3。首次拼写用于展示。
                seen[key] = max(seen.get(key, 0), weight)
                if len(seen) >= 100:
                    break
        # Counter.update 会把各会话的权重相加。另一个会话的回答再命中，总分就变成 5。
        counts.update(seen)
    choices = [(prefix + " " + spelling[k]).strip() for k, _ in counts.most_common()]
    return [x for x in choices if len(x) <= 160 and len(x.split()) <= 12][:6]


def elastic_page(make, es, terms, offset):
    # 第 7.5 节。请求体里的 2 秒是 ES 搜索时限，HTTP 客户端另设 3 秒超时。
    response = es.post(PATH + "/_search", json=query(terms, offset), timeout=3).raise_for_status().json()

    # 即使 HTTP 成功，超时或部分分片失败也可能只返回部分结果，交给 search() 降级。
    if response.get("timed_out") or response["_shards"]["failed"]:
        raise RuntimeError("Partial search")
    # 外层 hits 包含总数等信息，内层 hits 是命中列表。_source 保存完整会话文档。
    # 先截取前 12 条，再核对版本。第 13 条留给下一页，过滤掉的条目不会补齐。
    hits = response["hits"]["hits"]
    docs = [h["_source"] for h in hits[:PAGE]]
    # 一次 SQL 查询得到整页的 {会话 ID: 当前版本}，避免逐条访问数据库。
    with make() as db:
        current = dict(db.execute(select(s.c.id, s.c.revision).where(
            s.c.id.in_([d["session_id"] for d in docs]))).all())
    # 已删除的会话查不到 ID，刚修改的会话可能版本不同。两者都暂时过滤掉。
    # 这次校验只能剔除旧结果，刚写入但还没进入 ES 的会话要等同步后再查。
    docs = [d for d in docs if current.get(d["session_id"]) == d["revision"]]
    tokens = {}
    for word in terms:
        # 内层 any 检查一个会话的所有字段。外层 any 检查整页是否有会话缺少完整子串。
        # 分词命中时可能发生这种情况，例如“优化数据库的性能”匹配“数据库性能优化”。
        if any(not any(word in text.lower() for _, _, text, _ in fields(d)) for d in docs):
            # 每个需要补充分词的词发两次分析请求，结果供这一页的摘要共享。
            tokens[word] = {}
            for analyzer in ("ik_smart", "identifier"):
                result = es.post(PATH + "/_analyze", json={"analyzer": analyzer, "text": word},
                                 timeout=2).raise_for_status().json()
                tokens[word][analyzer] = [t["token"].lower() for t in result["tokens"] if t["token"]]
    return docs, len(hits) > PAGE, tokens


def basic_page(make, terms, offset):
    # 第 7.9 节。MySQL 降级只查连续子串，按更新时间排序。
    # 每次追加 where 都增加一个 AND 条件。每个词可以出现在标题或任意一条消息里。
    # LOCATE 找不到时返回 0，百分号和下划线按普通字符处理。
    stmt = select(s.c.id)
    for word in terms:
        exists = select(m.c.id).where(m.c.session_id == s.c.id,
                                      func.locate(word, func.lower(m.c.content)) > 0).exists()
        stmt = stmt.where(or_(func.locate(word, func.lower(s.c.title)) > 0, exists))
    stmt = stmt.order_by(s.c.updated_at.desc(), s.c.id)
    with make() as db:
        ids = db.scalars(stmt).all()
    docs = []
    for pos in range(0, len(ids), 24):
        # 原始消息可能包含附件编码或组件属性。每批 24 个会话复用同步时的文字提取规则。
        batch = ids[pos:pos+24]
        projected = documents(make, batch)
        for sid in batch:
            if sid not in projected:
                continue
            doc = projected[sid]
            parts = [t.lower() for _, _, t, _ in fields(doc)]
            # 内层 any 允许命中任一字段，外层 all 要求每个关键词都命中。
            # 只对通过复核的会话扣减 offset，避免原文中的无效命中占用分页名额。
            if all(any(word in part for part in parts) for word in terms):
                if offset:
                    offset -= 1
                else:
                    docs.append(doc)
                if len(docs) > PAGE:
                    return docs[:PAGE], True, {}
    return docs, False, {}


def search(make, value, offset=0):
    # 第 7.2 节。先校验输入，再选择查询路径。两条路径共用摘要、补全和分页返回格式。
    terms = keywords(value)
    try:
        try:
            client = live_client()
        except Exception as exc:
            raise RuntimeError("Search credentials unavailable") from exc
        with client as es:
            docs, more, tokens = elastic_page(make, es, terms, offset)
        engine = "elasticsearch"
    except (httpx.HTTPError, OSError, RuntimeError, ValueError, KeyError, ImportError) as exc:
        # 指定的异常触发降级。正常的空结果直接返回，下次搜索会再次尝试 ES。
        log.warning("Search fallback: %s", type(exc).__name__)
        docs, more, tokens = basic_page(make, terms, offset)
        engine = "mysql"
    # Python 无法重现任何命中时，summarize 返回 None，下面会过滤掉这条结果。
    # 补全仅在首页计算。下一页仍要多取 1 条，因此先检查是否超出 10000 条窗口。
    results = [summarize(d, terms, tokens) for d in docs]
    return dict(engine=engine, results=[r for r in results if r],
                suggestions=complete(docs, value) if not offset else [],
                next_offset=offset + PAGE if more and offset + 2 * PAGE + 1 <= 10000 else None)
