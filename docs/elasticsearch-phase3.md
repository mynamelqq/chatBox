# 第三课：用三条会话理解 Elasticsearch

先读 [连接模块](../chatdb/elastic.py)，再读 [练习索引和查询](../chatdb/search_lab.py)。本课只使用合成数据，独立运行，不依赖模型服务。MySQL 仍负责保存真实业务记录。

## 连接与认证

本机服务使用 https://localhost:9100。客户端读取安装目录的 config/certs/http_ca.crt 来验证服务端证书。可通过 CHATPRISM_ES_CA 设置其他证书路径。未认证请求返回 401 表示服务已应答且要求身份验证。

首次在 Windows 本机运行模块 chatdb.elastic，弹窗接收 elastic 密码，只用它申请 90 天有效的练习密钥。密钥按索引名授权，放入当前用户的 Windows 凭据管理器。已有单独签发的练习密钥时，可用 CHATPRISM_ES_API_KEY 注入。不要把管理员密码或 API Key 放进前端、日志或测试文件。

## 从表到文档

运行模块 chatdb.search_lab，首次创建 chatprism_sessions_lab_v1，之后重复写入三个固定 ID。仅在单机练习中使用一个主分片、零副本。该练习会保留数据，方便复查。

| MySQL 数据 | 索引字段 | 用途 |
| --- | --- | --- |
| sessions.id | session_id / keyword | 标识一条会话 |
| sessions.title | title / text | 中文标题检索 |
| messages | messages / nested | 保持消息 ID、角色和内容的对应关系 |
| 代码 | messages.code | 按驼峰拆词，并用 part 子字段匹配中段 |
| 版本与删除状态 | revision、deleted | 预留同步版本，过滤删除标记 |

正文入库用 ik_max_word，查询用 ik_smart。运行时先打印同一短语在两种分析器下的 token。分词结果不保证覆盖所有中段，所以额外保留 wildcard 子字段。输入的星号、问号和反斜杠先按字面转义。

## 为什么 AND 要放在会话层

| 会话 | 用户提问 | AI 回答 | 搜索 Python 异步 |
| --- | --- | --- | --- |
| same | 问题 | Python 异步编程 | 命中，同条消息加分 |
| split | Python | 异步编程与向量检索 | 命中，分布在两条消息 |
| partial | Python | 基础语法 | 排除 |

逐个阅读 query() 的 must 列表。每个关键词都可以匹配标题或任一消息。若把所有词塞进同一个 nested 条件，split 将被漏掉。额外的 should 为同一消息包含全部词的情况加分。inner_hits 可以返回匹配的消息与高亮片段。前端接入时需要安全渲染片段，不能直接插入 HTML。

练习还检查“量检”和“ilRun”是否分别命中“向量检索”和 createDilRuntime。星号不应匹配全部文档。片段查询只检验召回，实际界面的片段定位和补全留给后续阶段。

## 验证

- 离线运行 `python -B -m unittest discover -s tests -p test_search_lab.py`，检查查询结构和字面转义。
- 实机运行 `python -B -m chatdb.search_lab`，检查索引创建、IK 分词、查询排序及跨消息高亮。练习中显式刷新索引以便马上查询，批量导入阶段再统一管理刷新。
- 对照 [第二课](mysql-phase2.md) 思考一个问题：会话改名后，如果 Elasticsearch 离线，为什么仍然可以在 MySQL 提交新标题？
