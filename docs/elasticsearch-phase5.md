# 第五课　从搜索词到会话里的匹配位置

接续[第四课](elasticsearch-phase4.md)。这一课使用原来的 chatprism_sessions_v1，不用重新导入。目标是让用户输入几个记得的词，找到一段对话，再回到当时提问或回答的位置。

**想读懂 search.py，建议直接从[第 7 节的完整例子](#walkthrough)开始，再做[第 8 节的本机练习](#practice)。** 前六节用于查阅操作方法、接口和 Kibana 查询。

## 1. 先操作，再读代码

打开 ChatPrism，点击侧栏的“搜索会话”，或者按 Ctrl + K（Mac 使用 Command + K）。窄屏顶部有“搜索”按钮。

1. 输入 MyS，观察候选词和结果。点击候选词继续搜索。
2. 输入 Python 异步，观察同一会话里两个词是否可以出现在不同消息。
3. 按上下方向键选中结果，按 Enter 打开。定位条的 ↑ 和 ↓ 在匹配位置之间循环，点击“返回搜索”查看之前选中的会话。
4. 输入关键词后加一个空格，观察与已输入词关联的候选。清空输入框不会发出全库查询。
5. 按 Esc 关闭。当前页面内重新打开会保留查询、已加载页、候选、选中项和滚动位置。“刷新结果”会从第一页重查。刷新整个网页后状态清空，浏览器不持久化搜索词。

## 2. 一次查询经过哪些层

| 位置 | 阅读入口 | 作用 |
| --- | --- | --- |
| [web/search.js](../web/search.js) | schedule、load | 等输入停顿 220 毫秒，跳过输入法组词过程，取消旧请求 |
| [server.py](../server.py) | search_sessions | Pydantic 检查输入，在工作线程执行同步查询 |
| [chatdb/search.py](../chatdb/search.py) | keywords、query | 生成 Elasticsearch Query DSL |
| 同上 | elastic_page、basic_page | 读取正式索引，必要时回退到主库 |
| 同上 | summarize、complete | 返回摘要、命中词、消息 ID 和补全候选 |
| [web/app.js](../web/app.js) | openSession | 等待草稿保存，按 ID 获取完整历史，即使侧栏尚未翻到该会话 |
| [web/search.js](../web/search.js) | marked、locate、move | 安全地显示摘要并导航到实际渲染后的文字 |

浏览器只调用 ChatPrism 服务，不接触 Elasticsearch 密钥。使用 POST 携带查询正文，避免把关键词放进访问日志的 URL。响应带有 Cache-Control: no-store。

## 3. 用 PowerShell 调用接口

将端口改为正在运行的 ChatPrism 端口。8001 是这次开发验证使用的端口，5601 属于 Kibana，9100 属于 Elasticsearch。

~~~powershell
$body = @{query="Python 异步"; offset=0} | ConvertTo-Json
$page = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8001/api/search" -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
$page.engine
$page.suggestions
$page.results | Select-Object title,role,snippet,best_id,message_ids
$page.next_offset
~~~

每次返回最多 12 个会话。下一页传回 next_offset，值为 null 时停止。最多输入 160 个字符、12 个关键词。结果按相关性排序，更新时间和会话 ID 决定同分顺序。翻页采用 from/size，受 10000 条窗口限制，并发写入时不是固定快照。

## 4. 为什么 AND 放在会话层

假设标题为“编程笔记”，消息 1 只写了 Python，消息 2 只写了异步。两个词都必须出现，但不必在同一条消息中。为每个词分别构造一个 nested，再把两个条件放到根文档的 must 中。

下面是教学用的简化查询，可在 Kibana Dev Tools 执行。它只检查正文，完整实现还包含标题、代码、片段和权重。

~~~http
GET chatprism_sessions_v1/_search
{
  "_source": ["title", "session_id"],
  "query": {
    "bool": {
      "filter": [{"term": {"deleted": false}}],
      "must": [
        {"nested": {"path": "messages", "query": {"match": {"messages.content": "Python"}}}},
        {"nested": {"path": "messages", "query": {"match": {"messages.content": "异步"}}}}
      ]
    }
  }
}
~~~

试着把两个 match 放进同一个 nested 的 bool.must，比较召回的会话。这时只有同一条消息包含两个词才能命中。

完整实现中每个词可通过 match 或 wildcard 命中。前者使用 IK 或代码标识符分词器，后者匹配 .part 字段的连续片段。星号、问号和反斜杠按用户输入的字面含义转义。标题、AI、提问分别使用 3、2、1 的权重，同一条消息包含全部关键词有额外加分。权重影响相关性，不保证标题命中永远排在第一。

## 5. 补全、摘要和定位

补全从第一页已经符合会话级 AND 的会话里提取，范围包括标题、提问、AI 正文，排除单独提取的 AI 代码字段。按来源权重和出现的会话数排序，同一会话重复一个词只计算一次，最多返回六个候选。输入 Python 异 时保留 Python，扩展最后的“异”。末尾空格代表开始补下一个词。中文采用限长连续文字，可能截取半句话。候选受第一页样本限制，没有单独维护全库词典。

ES 负责召回和排序。服务端从每个会话挑选一段摘要，优先展示含关键词的消息，再考虑覆盖词数与角色。仅标题命中时返回标题。字面匹配不到整个词时，通过 _analyze 获取查询分词。返回的 snippet 和 marks 都是普通文本。前端通过 textContent、文本节点和 mark 构造高亮，因此原文中的 HTML 不会作为脚本执行。

定位时先按消息 ID 缩小范围，再在渲染后的文字中建立 Range，用 CSS Highlight API 着色。这样能跨越代码语法高亮生成的多个 span，也不会改写消息或重建交互组件。画布图表、折叠内容等可能没有可定位的文字节点，这时定位到所属消息。只命中标题时定位到顶部标题。

## 6. 一致性与降级

每页查询后，服务端批量读 MySQL 当前 revision。已经删除或版本不符的 ES 文档会被过滤，因此同步期间可能暂时少于 12 条。Outbox 完成同步、ES 刷新后点击“刷新结果”即可重查。已打开的搜索弹窗保留原有快照。

ES 超时、部分分片失败、凭据不可用或索引不存在时自动切换到 MySQL。MySQL 使用 LOCATE、LOWER 和 EXISTS 做候选筛选，再复用第四课的正文提取器验证可见文本。此时按更新时间排序，只支持字面连续片段，不能完全复现分词与相关性。跨 Markdown 标记的词也可能被原文预筛选漏掉。降级仍依赖本地 Node.js，较大数据量会增加扫描成本。空结果本身不触发降级。下一次查询会再次尝试 ES。

<a id="walkthrough"></a>

## 7. 跟着一个例子读完 search.py

**第一次读建议从文件末尾的 [search()](../chatdb/search.py#L251) 开始。** 先看它把工作交给了谁，暂时跳过前面的多层字典。记住三个问题就够了。

| 问题 | 谁负责 | 结果 |
| --- | --- | --- |
| 哪些会话值得看，先看哪个？ | ES 执行 `query()` 构造的查询，`elastic_page()` 检查版本 | 一页会话文档 |
| 每个会话展示哪段文字？ | Python 的 `summarize()` | 每个会话最多一张结果卡片 |
| 用户接下来可能想输入什么？ | Python 的 `complete()` | 第一页最多 6 个候选 |

这里有三次不同的排序。ES 给**会话**排序，摘要函数在**一个会话内部**挑片段，补全函数对**多个会话里的候选词**累计分数。理解这个区别，就能解释为什么标题让某条会话排到第一，卡片上却显示了一段 AI 回答。

### 7.1 准备一份可以手算的数据

搜索框输入 `Python 异步`。假设整个索引只有下面这个会话，MySQL 里的版本也是 8。本文用短 ID 方便阅读。

~~~json
{
  "session_id": "A",
  "title": "Python 笔记",
  "revision": 8,
  "updated_at": "2026-01-02T00:00:00Z",
  "deleted": false,
  "messages": [
    {"message_id": 11, "role": "user", "content": "Python 怎么用？"},
    {"message_id": 12, "role": "assistant", "content": "可以从异步编程开始。", "code": "await task()"}
  ]
}
~~~

两个词分布在不同消息中。先猜三个答案：能否搜到？卡片显示哪一句？为什么点击结果后可以切换到标题？

下面是按当前函数得到的示例响应。可以读完本章再回来对照。

~~~json
{
  "engine": "elasticsearch",
  "results": [{
    "id": "A",
    "title": "Python 笔记",
    "updated": "2026-01-02T00:00:00Z",
    "snippet": "可以从异步编程开始。",
    "role": "assistant",
    "best_id": 12,
    "message_ids": [null, 11, 12],
    "marks": ["python", "异步"]
  }],
  "suggestions": ["Python 异步编程开始"],
  "next_offset": null
}
~~~

`best_id` 决定先跳到哪条消息。`message_ids` 列出所有命中的位置所属的消息，其中 `null` 代表标题。`marks` 是前端需要查找的文字。同一条消息内重复三次 Python，ID 只出现一次，浏览器仍可找到三处。

### 7.2 总入口 search() 和变量对照

[server.py](../server.py#L1150) 接到 `POST /api/search` 后，调用 `transaction(search_history, service.factory, payload.query, payload.offset)`。`search_history` 是导入 `search` 时起的别名。下面把异常分支和分页细节略去，展示正常路径的等价阅读顺序。

~~~python
terms = keywords(value)
with live_client() as es:
    docs, more, tokens = elastic_page(make, es, terms, offset)
results = [summarize(doc, terms, tokens) for doc in docs]
suggestions = complete(docs, value) if offset == 0 else []
~~~

| 变量 | 本例的值或含义 | 为什么要保留 |
| --- | --- | --- |
| `make` | SQLAlchemy 的 Session 工厂 | 每次 `with make() as db` 都可短暂访问 MySQL |
| `es` | 带证书校验和密钥的 HTTP 客户端 | 请求 `/_search` 和必要的 `/_analyze` |
| `value` | `"Python 异步"` | 原始大小写和末尾空格对补全有意义 |
| `terms` | `["python", "异步"]` | 规范化后的搜索条件 |
| `offset` | `0` | 已跳过的结果数，第二页为 12 |
| `docs` | `[会话 A 的完整搜索文档]` | 摘要和补全共用这一页 |
| `more` | `False` | 没有取到第 13 条 |
| `tokens` | `{}` | 本例所有词都能在原文中连续找到，无需再次分词 |

`keywords()` 的 `value.split()` 按空白切开，`lower()` 统一大小写，`dict.fromkeys(...)` 按首次出现顺序去重。因此 `" Python  PYTHON 异步 "` 得到两个词。接口限制原文长度为 1～160 个字符，后端还要求去重后有 1～12 个词。纯空白会被拒绝。前端在提交前按未去重的词数检查上限。

**这里有两次切词。** Python 先按空格确定用户明确输入了几组条件。随后 ES 的分析器再处理每一组内部的词项。例如 `数据库性能优化` 在 Python 里只有一组，而 `数据库 性能 优化` 有三组。后者允许三个词分布在三条不同消息中。

### 7.3 先读 field()，再读 query()

[`field(name, word)`](../chatdb/search.py#L29) 只生成一个 Python 字典。直到 `elastic_page()` 调用 `es.post` 时才访问 ES。以 `field("messages.content", "python")` 为例，展开后是下面的查询片段。

~~~json
{
  "bool": {
    "should": [
      {"match": {"messages.content": {"query": "python", "operator": "and"}}},
      {"wildcard": {"messages.content.part": {
        "value": "*python*", "case_insensitive": true, "boost": 1.5
      }}}
    ]
  }
}
~~~

- `match` 使用字段的搜索分析器。标题和正文使用 `ik_smart`，代码使用 `identifier`。`operator: and` 约束这一次分析得到的词项，匹配范围限于当前字段。可用第三课的 `_analyze` 实验查看实际词项。
- `wildcard` 查同一份原文的 `.part` 子字段。输入 `yth` 变成 `*yth*`，可以命中 Python。代码先转义反斜杠、星号和问号，再在两端加星号，所以输入一个星号只查含字面星号的文字。
- 这一层 `bool` 只有 `should`，至少匹配一个分支。两者同时命中时都能贡献分数。`boost: 1.5` 只调整 wildcard 分支，并不保证任意一次片段匹配都排在分词命中前面。

**为什么保留两条路径？** 假设某次分析把“数据库性能优化”拆成“数据库、性能、优化”，那么“优化数据库的查询性能”可以通过分词命中，却没有完整的连续子串。反过来，`yth` 在 Python 的词项中可能不存在，却可以通过片段命中。实际分词以该索引的分析结果为准。

### 7.4 把 query() 的嵌套字典画成树

[`query(terms, offset)`](../chatdb/search.py#L44) 对每个词重复构造相同的结构。先把 `field(...)` 当作“在一个字段查一个词”，其余层次就容易读了。

~~~text
根文档 = 一个会话
├─ filter  只保留 deleted=false，不计分
├─ must    下面每一组都要满足
│  ├─ python → dis_max 取以下两条路径的较高分
│  │  ├─ title 查 python，乘 3
│  │  └─ nested 进入 messages，取最高分的一条消息
│  │     └─ function_score 给 AI 消息乘 2，用户消息保持原分
│  │        └─ content 或 code 查 python
│  └─ 异步   → 同样构造一组，允许命中另一条消息
└─ should  多词时才添加
   └─ 如果存在同一条消息包含全部关键词，额外加 1 分
~~~

对照源码中的临时变量逐个看。

| 名称 | 保存什么 | 在例子中如何起作用 |
| --- | --- | --- |
| `body` | 当前词在一条消息的正文或代码中的查法 | 消息 11 命中 python，消息 12 命中异步 |
| `weighted` | 给 `body` 增加角色权重 | 消息 12 的分数乘 2 |
| `title` | 当前词的标题查询 | 标题中的 python 获得 3 倍权重 |
| `must` | 每个词一条 `dis_max` 查询 | 两组都成立，会话 A 被召回 |
| `same` | 收集所有词各自的 `body` | 用于额外检查能否在一条消息里同时满足 |
| `extra` | 同消息奖励 | 例子中没有奖励，不影响入选 |

注意同名的 `should` 在不同位置有不同作用。外层已经有 `must` 和 `filter`，其 `should` 默认可以一条都不满足。把 `extra` 移入 `must` 就会误删例子中的会话。`same` 在同一个 nested 内检查，允许一个词在正文，另一个词在该消息的代码中。

**手算一次排序。** 假设 python 的标题基础分是 2、用户消息基础分是 4，异步的 AI 正文基础分是 3。先忽略 ES 内部的浮点细节。

~~~text
python 这一组 = max(2 × 3, 4 × 1) = 6
异步   这一组 = 3 × 2             = 6
同消息奖励                         = 0
示意总分                           = 12
~~~

这是教学假设值。真实基础分受分词、词频、字段长度等因素影响。`score_mode: max` 先在消息之间选最高分，默认 `dis_max` 再在标题和消息之间选最高分。因此同一个词在标题和五条消息里都出现，不会把这六个分数全部相加。最后按 `_score` 降序、`updated_at` 降序、`session_id` 升序排列。

### 7.5 elastic_page() 为什么查完 ES 还要查 MySQL

[`elastic_page()`](../chatdb/search.py#L185) 负责执行查询、检查版本、按需取得分词。按网络请求的先后顺序来看。

**第一步，读 ES。** `response["hits"]` 是包含结果总数等信息的对象，第二个 `["hits"]` 才是命中列表。每一项的 `_source` 是第四课写入的会话文档。正式搜索会读入这页完整文档，浏览器只收到摘要等必要字段。

**第二步，一次 SQL 批量核对整页。** `s` 是 SQLAlchemy 的 sessions 表对象。假设当前页有 A、B、C，下面展示等价的 SQL 逻辑。

~~~sql
SELECT id, revision FROM sessions WHERE id IN ('A', 'B', 'C');
~~~

| 会话 | ES revision | MySQL 当前值 | 处理 |
| --- | ---: | ---: | --- |
| A | 8 | 8 | 保留 |
| B | 4 | 5 | 已更新，暂时隐藏旧结果 |
| C | 3 | 查不到 | 已删除，丢弃 |

`dict(...all())` 将两列结果变成 `{"A": 8, "B": 5}`。查 C 时 `current.get("C")` 得到 `None`。这一步能剔除读到的旧版本，无法找回 ES 还没收录的新会话。MySQL 检查结束后仍可能发生新修改。这就是第四课最终一致性在读取端的体现。

**第三步，按需补充分词。** 这行双重 `any` 可以从内向外读。

~~~python
if any(not any(word in text.lower() for _, _, text, _ in fields(d)) for d in docs):
~~~

它相当于问“这一页里，有没有至少一个会话，在它的所有字段里都找不到这个完整词？”只要存在一个，程序便为该词分别请求 `ik_smart` 和 `identifier`，每种一次，供整页复用。`summarize()` 再按单个会话判断是否需要使用这些词项。本例两个词都能直接找到，所以只有一次 ES 搜索和一次 MySQL 版本查询。若有 K 个词需要补充分词，会再发送 2 × K 次分析请求。

**分页细节。** `PAGE = 12`，实际取 13 条。第 13 条只用来判断还有没有下一页。下一页从偏移量 12 开始，因此不会跳过第 13 条。版本校验、摘要过滤都在截取前 12 条之后进行，不会自动补齐。某页只有 9 张卡片仍可能有下一页。`next_offset` 同时检查下一次请求是否会超过 10000 的窗口。

### 7.6 fields() 和 field() 只差一个字母，职责完全不同

`field()` 向 ES 描述怎样查一个字段。拿到结果之后，[`fields(doc)`](../chatdb/search.py#L95) 用 `yield` 每次交出一行，供 Python 循环使用。将本例传给 `list(fields(doc))` 会得到下面四行。

~~~python
[
    (None, "title",     "Python 笔记",         3),
    (11,   "user",      "Python 怎么用？",      1),
    (12,   "assistant", "可以从异步编程开始。", 2),
    (12,   "code",      "await task()",        2),
]
~~~

每行依次是消息 ID、来源、文本和权重。标题用 `None`，序列化成 JSON 后是 `null`。正文和代码共用消息 ID。`for _, _, text, _ in fields(doc)` 里的下划线只是变量名，表示只关心第三列。

### 7.7 summarize() 怎样决定哪一句最适合展示

[`summarize()`](../chatdb/search.py#L107) 每次只处理一个会话。读这段时把 `best`、`found`、`ids` 分别想成“当前最好的摘要”“所有需要着色的词”“所有命中的消息 ID”。

1. 先找完整子串。某个词在整个会话里都找不到时，才尝试 `tokens` 中的分词。正文和标题用 `ik_smart`，代码用 `identifier`。同一字段包含该组全部分词才会记为命中。
2. 每个字段内，`hits` 是命中的不同词的集合。`found.update(hits)` 汇总到整个会话，`ids` 按遍历顺序去重。
3. `lower.index(w)` 只取每个词**第一次**出现的位置。以每个位置为起点，统计后面 100 个字符内包含多少个这样的起点。取最密集的一处，平手选较早的位置。
4. 向前最多保留 42 个字符。窗口长度取 150 和“最长命中词长度加 60”中的较大值。截断的一端用省略号提示。
5. 比较候选片段的四元组，保留最大的一条。Python 从左到右比较，只有前一项相等才比较后一项。

~~~python
score = (
    mid is not None,                       # 消息优先于标题
    sum(w in snippet.lower() for w in terms),  # 片段包含几个完整查询词
    weight,                                # 来源权重
    len(hits),                             # 该字段内命中的不同词项数
)
~~~

用本例手算一次。

| 候选 | 四元组 | 比较过程 |
| --- | --- | --- |
| 标题 | `(False, 1, 3, 1)` | 第一项输给消息，即使标题权重为 3 |
| 提问 11 | `(True, 1, 1, 1)` | 与回答的前两项相同 |
| 回答 12 | `(True, 1, 2, 1)` | 第三项胜出，成为摘要 |
| 代码 | 无 | 没命中，不参选 |

所以 `best_id = 12`，但 `message_ids = [null, 11, 12]`。如果把提问改为“Python 异步怎么用？”，提问覆盖两个完整词，会在第二项胜出。完全同分时保留先遍历到的片段，因为源码使用严格大于号。

**这里的高亮与第三课有何不同？** 第三课演示了 ES 的 `inner_hits.highlight`。第五课正式查询自己读取 `_source`，由 Python 截取纯文本，前端再画高亮。两者不会逐字等价。比如正文里同一个词出现十次，摘要窗口只参考它的第一次出现，进入会话后浏览器会重新枚举可见匹配。如果 Python 无法在任何字段重现命中，函数返回 `None`，最终列表会过滤它。

### 7.8 complete() 怎样利用上下文

[`complete()`](../chatdb/search.py#L148) 接收的是已匹配的第一页文档和原始输入，使用 Python 正则和 `Counter`，当前没有调用 ES 的 completion suggester，也没有请求 AI。

| 输入 | `prefix` 保留部分 | `tail` 待扩展部分 | 行为 |
| --- | --- | --- | --- |
| `Py` | 空 | `Py` | 从本页找 Python 等更长的串 |
| `Python 异` | `Python` | `异` | 保留第一个词，扩展第二个词 |
| `Python `（末尾有空格） | `Python` | 空 | 从 Python 相关会话找下一个词 |

上下文来自**先筛会话，再找候选**。本例的 Python 在提问中，异步在回答中，两者无需相邻。候选也可以来自标题。代码行在此处跳过。

以 `Python 异` 为例，`re.escape(tail)` 让输入按普通字符匹配。后缀允许 1～36 个指定英文、数字或符号字符，或者 1～6 个汉字。于是“可以从异步编程开始。”会得到“异步编程开始”，拼接后显示“Python 异步编程开始”。这解释了为什么有些候选看起来像半句话。正则没有识别中文词界，也不会自动判断语义。

`seen` 只在一个会话内有效。同一候选在标题、提问和回答各出现一次，记录最大权重 `max(3, 1, 2) = 3`。若第二个会话只在回答出现，`counts.update(seen)` 再加 2，总分为 5。`spelling` 记住第一次看到的大小写。最后去掉过长或词数超限的候选，最多保留 6 个。翻页时返回空候选列表，页面继续保留第一页的候选。

### 7.9 basic_page() 怎样在没有 ES 时继续搜索

[`basic_page()`](../chatdb/search.py#L217) 的第一步是找可能相关的会话 ID。将 SQLAlchemy 的循环展开，本例大致对应以下 SQL。`s` 和 `m` 是这里为说明逻辑使用的表别名。

~~~sql
SELECT s.id
FROM sessions AS s
WHERE
  (LOCATE('python', LOWER(s.title)) > 0 OR EXISTS (
    SELECT 1 FROM messages AS m
    WHERE m.session_id = s.id AND LOCATE('python', LOWER(m.content)) > 0
  ))
  AND
  (LOCATE('异步', LOWER(s.title)) > 0 OR EXISTS (
    SELECT 1 FROM messages AS m
    WHERE m.session_id = s.id AND LOCATE('异步', LOWER(m.content)) > 0
  ))
ORDER BY s.updated_at DESC, s.id ASC;
~~~

`LOCATE` 找不到时返回 0。`EXISTS` 只要求存在一条符合条件的消息。循环里每次给 `stmt` 追加 `where` 就多一组 AND，每一组都可以由不同消息满足。用 `LOCATE` 时，百分号和下划线都按普通字符处理。

**为什么 SQL 查完还要再检查？** MySQL 保存的是原始内容。某个词可能只存在于附件编码、链接地址或组件内部表达式里。程序先取候选 ID，每 24 个交给 [sync.py 的 documents()](../chatdb/sync.py) 生成和索引相同结构的可搜索文档，然后逐个验证。

~~~python
all(any(word in part for part in parts) for word in terms)
~~~

从内往外念就是“对每个词，至少有一个字段包含它”。验证通过后才扣减 `offset`，收集到第 13 个有效会话就能判断还有下一页。降级路径返回空的 `tokens`，后面的摘要和补全仍可复用。

### 7.10 出问题时从哪里查

| 观察到的现象 | 先检查什么 |
| --- | --- |
| ES 正常返回 0 条，为什么不去 MySQL 再查？ | `search()` 只在指定异常出现时降级。成功的空结果是正常响应 |
| 还能聊天，但弹窗显示 MySQL 基础搜索 | 检查本机凭据、证书、连接及 `Search fallback` 日志。ES 返回超时标志或分片失败也会触发降级 |
| 搜索彻底失败 | 正常路径也需要 MySQL 做版本校验。主库故障无法靠切换到主库解决。降级提取 AI 内容还依赖 Node.js |
| 明明设置了 2 秒，为什么等待更久？ | 2 秒是 ES 搜索请求体的 timeout。HTTP 搜索配置为 3 秒，附加分析请求各为 2 秒，另有 SQL 和降级处理时间 |
| 新会话暂时搜不到 | 检查第四课的 Outbox、ES 刷新和版本差异，再点击“刷新结果” |
| 卡片摘要和标题命中位置不同 | 先看 `best_id`，再比较 `message_ids` 和 `marks`，最后到浏览器查看实际渲染文字 |

<a id="practice"></a>

## 8. 在本机逐步验证，不需要连接数据库

在项目根目录的 Python 控制台执行。下列函数只构造查询和处理内存中的教学数据，不会发送 ES 请求或改动历史会话。

~~~python
import json
from chatdb.search import keywords, field, query, fields, summarize, complete

doc = {
    "session_id": "A", "title": "Python 笔记", "revision": 8,
    "updated_at": "2026-01-02T00:00:00Z", "deleted": False,
    "messages": [
        {"message_id": 11, "role": "user", "content": "Python 怎么用？"},
        {"message_id": 12, "role": "assistant", "content": "可以从异步编程开始。",
         "code": "await task()"},
    ],
}
value = "Python 异步"
terms = keywords(value)
print(terms)
print(list(fields(doc)))
print(json.dumps(field("messages.content", "python"), ensure_ascii=False, indent=2))
print(json.dumps(query(terms, 0), ensure_ascii=False, indent=2))
print(summarize(doc, terms))
print(complete([doc], value))
~~~

建议每次只改一处，先预测再运行。

1. 把 `value` 改成 `"Python "` 并重新执行从 `terms = ...` 开始的代码。观察搜索关键词与补全末尾空格的区别。
2. 将提问改为 `doc["messages"][0]["content"] = "Python 异步怎么用？"`，再调用 `summarize(doc, ["python", "异步"])`。预期 `best_id` 从 12 变成 11。
3. 运行 `summarize(doc, ["await"])` 和 `complete([doc], "awa")`。前者命中代码，后者返回空列表。
4. 比较 `query(["python"], 0)` 和 `query(["python", "异步"], 12)`，找到 `must`、`should`、`from` 和 `size`。想看真实查询时，将打印出的整个 JSON 放到 Kibana 的 `GET chatprism_sessions_v1/_search` 下一行。查询会读取真实会话，不会自动插入本节的样例。

## 9. 回归练习

在项目根目录运行。测试库选项要求已初始化 chatprism_test。浏览器选项需要 Python Playwright、本机 Chrome 和已运行的 ChatPrism，浏览器测试的会话与查询均使用模拟响应。

~~~powershell
$env:CHATPRISM_TEST_LOCAL="1"
$env:CHATPRISM_SEARCH_UI="http://127.0.0.1:8001"
python -B -m unittest discover -s tests -p "test_search*.py"
~~~

阅读 [test_search.py](../tests/test_search.py) 的 test_mysql 和 test_timeout，观察怎样在不关闭正式 ES 的情况下验证降级。再读 [test_search_ui.py](../tests/test_search_ui.py)，对照浏览器里的选中项和高亮位置。练习时可以把同一个词写入两条测试消息，检查切换顺序与返回状态。
