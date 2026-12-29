# 第四课　从 MySQL 构建 Elasticsearch 会话索引

本课接续[第三课](elasticsearch-phase3.md)。MySQL 的 chatprism 库保存完整会话，Elasticsearch 的 chatprism_sessions_v1 保存可以重新计算的搜索文档。导入不会清空 MySQL。查询接口、自动补全、搜索弹窗和 MySQL 搜索降级留给后续课程。

## 1. 先读懂一次改名

沿着以下调用顺序读代码。

1. [service.py](../chatdb/service.py) 的 rename 开启事务，用行锁保护会话。其他会话可以独立读取。
2. [rename.py](../chatdb/rename.py) 的 mark_changed 锁住 search_clock 的单行计数器，得到递增 revision，更新会话并写 search_outbox。改名和记任务一起提交，异常时一起回滚。全局计数器便于处理删除再创建，也会串行化分配版本的过程。
3. search_outbox 以 session_id 为主键。连续三次改名只留最后一个任务。它记录需要重算的会话，不保存历史操作流水。删除时任务仍然存在，因为该表没有指向 sessions 的级联外键。
4. [sync.py](../chatdb/sync.py) 的 drain 取出到期任务，用一次 LEFT JOIN 读取会话和消息。关闭数据库会话后才运行解析器、请求 ES，因此网络等待期间不持有业务行锁。
5. bulk 用会话 ID 做 ES 文档 ID，用 MySQL revision 做外部版本。finish 仅在 session_id 和 revision 都匹配时确认任务。每个批次逐项检查响应，HTTP 200 仍可能有单项失败。
6. [server.py](../server.py) 在 FastAPI lifespan 启动后台循环，空闲时约每两秒检查一次。同步 SQL、Node 和 HTTP 在工作线程运行。应用关闭时队列保留，下次启动继续消费。

发送提问、提交最终回答、覆盖旧回答、重命名、创建和删除会话都经过这条路径。草稿导致标题或更新时间变化时也会触发同步。草稿字段不参与投影，但由草稿自动生成的会话标题会进入索引。流式中间文本不写入索引。

## 2. 为什么重复投递不会覆盖新回答

假设任务 A 读取版本 7，用户又改名，事务提交版本 8。

| 发生顺序 | 保护机制 |
| --- | --- |
| A 写完 ES，准备清理任务时 MySQL 已是 8 | 带 revision=7 的 DELETE 匹配零行，8 仍待处理 |
| 8 先写入，7 后到达 | external_gte 拒绝较旧版本 |
| ES 已写成功，进程在确认前退出 | 下一次以相同 ID 和版本重放，结果保持一致 |
| 版本 9 删除会话，旧的全量导入稍后到达 | 写入仅含 ID、版本、deleted=true 和空消息的文档，继续拒绝过期写入 |

这套机制提供至少一次投递与最终一致性。ES 写入成功后还要等待刷新才能被搜索到。所有后续业务查询都要过滤 deleted=false。删除标记会占用少量空间，不能直接用索引总文档数当会话数，nested 消息也会产生内部文档。

失败时保留任务，按 2、4、8 秒逐步退避，最长 300 秒。新变更会重置重试。凭据加载失败等轮询异常由后台循环约 15 秒后再试。日志仅记录错误类型或失败数。直接用 SQL 改业务表会绕开 Outbox，开发新写入口时必须在原事务中调用 mark_changed。

## 3. 从原文得到搜索文档

[project.mjs](../chatdb/project.mjs) 从标准输入读取一批 AI 原文，复用 web/render/protocol.js、markdown-it、DIL 解析器和 Acorn。Node 只读本地模块，不执行 AI 生成的表达式。普通代码进入 code，正文与组件静态标签进入 content。图表字面量中的标题、分类、系列名可提取。动态表达式的计算结果、实际交互状态不收录。条件分支中的静态文字可能同时出现。旧 HTML 和 SVG 仅做文本近似提取，不运行页面脚本。

含图提问只取附件信封的 text。消息 ID 和角色保留在 nested 数组中，便于后续定位。API 分组、密钥、图片附件、模型配置都不作为索引字段。聊天正文仍可能包含用户自行输入的敏感信息，应像保护主库一样保护本地 ES。

## 4. 全量导入和日常运维

本机已完成初始化。使用项目 Python 环境和 Node.js 24，确保启动服务的 Windows 用户能读取凭据，且 PATH 能找到 node。连接 E 盘 HTTPS 9100、校验 http_ca.crt，索引依赖 IK。正式密钥只针对 chatprism_sessions_v1，有效期 90 天。首次配置或轮换时运行以下命令，在本机窗口输入 elastic 密码。

~~~powershell
python -B -m chatdb.elastic --live
~~~

密钥保存在 Windows 凭据管理器的 ChatPrism/Elasticsearch/localhost:9100/sessions。环境变量 CHATPRISM_ES_SYNC_KEY 优先于本机凭据。练习密钥不能代替正式密钥。轮换后旧密钥仍需在 ES 端撤销或等待到期。CHATPRISM_ES_SYNC=0 可暂停后台消费，重启应用生效，不影响业务事务记任务。

~~~powershell
# 首次导入或重新生成现存会话，随后消费到期任务并核对
python -B -m chatdb.sync full

# 只消费到期任务并核对，不跳过退避时间
python -B -m chatdb.sync drain

# 刷新搜索视图，逐条核对文档内容、外部版本、有效总数与队列
python -B -m chatdb.sync audit
~~~

full 每次按主键取 40 个会话，不使用大 OFFSET。它允许在线写入，扫描游标后方的新记录由 Outbox 补上。它不会清空索引、修改已有 mapping 或猜测哪些孤立文档应删除。若误删索引，后台会保留任务，需要重新执行 full。若有人绕过业务层删除 MySQL 记录导致 ES 多出文档，先核查差异，不能以清空主库解决。修改分词方案需要另建新版本索引和对应授权。

首次验收为 mysql=541、messages=1155、active=541、different=0、pending=0。前两项随使用变化。对账期间若发生写入，可能读到两个时刻的状态，稍等后重新核对。different 比较的是重新提取的文档与 ES，提取规则本身另用样例测试验证。

## 5. 练习与排障

在 MySQL 中执行只读查询，观察任务数量与错误类型。

~~~sql
SELECT operation, retry_count, last_error, COUNT(*) AS tasks,
       MIN(next_retry_at) AS next_attempt_utc
FROM search_outbox
GROUP BY operation, retry_count, last_error;

SELECT COUNT(*) AS conversations, MAX(revision) AS newest FROM sessions;
SELECT role, COUNT(*) AS messages FROM messages GROUP BY role;
~~~

若队列一直不降，检查服务是否运行、Node 路径、证书、密钥有效期以及索引是否存在。单批解析或网络请求失败时整批重试，持续失败时检查超大消息和解析超时。不要手动删除未完成的队列记录。

~~~powershell
$env:CHATPRISM_TEST_LOCAL="1"
python -B -m unittest discover -s tests -p test_sync.py
~~~

测试使用 chatprism_test 和外层回滚事务，模拟 ES 超时、批量部分失败、重试、改名竞争和删除。阅读 [test_sync.py](../tests/test_sync.py) 的 race 函数，尝试解释去掉确认条件中的 revision 后为什么最新标题会丢失。
