# 第一课：给会话改名，为什么要同时写两张业务表？

用户把“学习”改成“索引练习 🔍”后，会话列表需要立刻显示新标题。搜索服务可能正在重启。要让它恢复后知道该更新哪条记录，就要在保存标题时一起保存同步任务。

本课是独立实验。应用在[第二课](mysql-phase2.md)切换到 MySQL。导入 chatdb 不会导入 server.py，也不会启动应用、建表或导入用户数据。

## 先看一笔事务

打开 [rename.py](../chatdb/rename.py)，沿着 rename_session 阅读。同步版使用 SQLAlchemy Session，调用者用一次事务包住以下步骤。

1. 按会话 ID 锁定记录，比较页面看到的 revision 和数据库当前值。相同才允许覆盖。
2. 锁定 search_clock 的唯一一行并分配更大的序号。这个序号也会给以后的搜索任务使用。导入时应将时钟设为至少等于已导入的最大修订号。
3. ORM 修改标题、手动改名标志和修订号。flush 将更新发给数据库，此时仍可以回滚。手动改名不改变聊天的活动时间。
4. 用同一个 Session 执行带参数的 SQL。已有任务就更新版本，没有就插入。两次快速改名只留下最后一个版本。后台确认任务时需同时匹配会话 ID 和版本号。
5. 由调用者提交。若中途抛异常，标题、时钟和待同步任务都回滚。等待模型或 Elasticsearch 时不得持有这些行锁。

先预测改名两次后会有几条任务，再读 [内存回归测试](../tests/test_mysql_phase1.py)。尝试解释为什么过期的页面不能覆盖第三版标题。内存测试只检验事务边界，行锁行为要在 MySQL 验证。

## 表和查询

[初始表结构](../chatdb/schema_v1.py) 供 [Alembic 首次迁移](../migrations/versions/0001_mysql.py) 使用。以后新增版本时保留初始定义，另写迁移。目标为 MySQL 8.0.17 及以上、InnoDB、utf8mb4。时间统一存 UTC DATETIME(6)，接口返回时恢复 UTC 时区。

| 表 | 设计理由 |
| --- | --- |
| sessions | 保存标题、草稿和修订号。历史列表按活动时间、创建时间、ID 稳定排序。 |
| messages | LONGTEXT 容纳图文消息。联合外键限制同一会话内的提问关联。非空的提问 ID 在会话内唯一，防止生成第二版。提问角色仍由业务层校验。 |
| api_profiles | LONGBLOB 原样存储已有密文。密钥文件单独保管，不进入索引或日志。 |
| settings | 用配置名作主键。校验当前分组 ID 能指向迁入的分组。 |
| search_clock | 短事务内分配全局序号。并发高时观察此行的锁等待。 |
| search_outbox | 每个会话最多一条任务。没有指向 sessions 的外键，以便会话删除后仍能同步删除事件。 |

在隔离测试库中用只读查询观察执行计划。关注 key、rows 和 Extra，并比较少量与大量测试数据下的选择。

```sql
EXPLAIN SELECT id, title FROM sessions
ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 20;

EXPLAIN SELECT id, role FROM messages
WHERE session_id = 'demo' ORDER BY id LIMIT 50;

EXPLAIN SELECT session_id, revision FROM search_outbox
WHERE next_retry_at <= UTC_TIMESTAMP(6)
ORDER BY next_retry_at, revision LIMIT 50;
```

第一个查询要求 updated_at 表示列表活动时间。现有 server.py 在草稿非空时取会话更新时间，否则取最后一条消息时间或会话创建时间。正式迁移前按这个规则回填并核对分页顺序，草稿清空时也要重新计算。

## 第二个练习：五条记录的时间完全相同

[history_page](../chatdb/history.py) 用手写 SQL 按更新时间、创建时间和 ID 倒序排列。每页两条时读取三条，第三条表示还有下一页。游标保存第二条的三个排序值。下一次只取排序落在它之后的记录。

假设五条记录时间相同且 ID 从大到小为 E、D、C、B、A。第一页返回 E、D。如果仅以更新时间作为游标，第二页会漏掉 C、B、A。加入 ID 后，接下来两页依次返回 C、B 和 A。实库测试用随机 ID 模拟这个场景，结束后回滚。跨请求期间若会话活动时间改变，列表顺序也可能改变，应刷新列表。

## 分开验证离线设计和真实数据库

依赖清单在 [requirements-mysql.txt](../requirements-mysql.txt)。使用独立 Python 环境。下面的离线检查只输出结果，预检应对静止的 SQLite 快照运行，不可对正在写入的文件使用 immutable。

```text
python -B -m alembic upgrade head --sql
python -B -m chatdb.preflight
python -B -m unittest discover -s tests -p test_mysql_phase1.py -v
```

预检按 ID 升序归组。显式 reply_to 优先，老回答回退到同会话前一条提问。只保留最后保存的回答。无前置提问的独立回答单列保留，不猜测关联。原库始终不改。预检只检查密文字段的存储类型，正式迁移仍需验证密钥可解密、附件完整、传输大小限制和用户配置。

## 本机测试库和账号

Windows 本机可在 IDE 中运行模块 chatdb.local_test。它仅连接 127.0.0.1:3306，在本机窗口请求一次 root 密码，借助 Alembic 初始化 chatprism_test。建表不会导入聊天数据。遇到同名的未知账号或非预期表时先停止检查。MySQL DDL 不能依赖业务事务回滚。

业务账号为 chatprism_app@localhost。程序生成随机口令，交给当前用户的 Windows 凭据管理器。应用通过 chatdb.local_test.app_url() 获取 SQLAlchemy URL，禁止打印包含密码的连接串。切换 Windows 用户不会自动继承凭据。

| 授权对象 | 允许操作 |
| --- | --- |
| sessions、messages、settings、api_profiles、search_outbox | SELECT、INSERT、UPDATE、DELETE |
| search_clock | SELECT、UPDATE |
| alembic_version、其他数据库 | 不授予业务权限 |

在 IDE 的测试运行配置中设 CHATPRISM_TEST_LOCAL=1，启用 Windows 凭据模式。测试通过业务账号连接。建表等管理动作独立执行，不要给应用配置 root。

其他环境也可以分别设置 CHATPRISM_MYSQL_URL（迁移连接）和 CHATPRISM_TEST_MYSQL_URL（测试业务连接），格式为 mysql+pymysql://用户名:已编码口令@127.0.0.1:3306/chatprism_test。不要把真实连接串写入仓库。

[实库测试](../tests/test_mysql_live.py) 仅在启用本机凭据或设置测试连接时运行。它创建临时会话、改名、核对任务并回滚，最后从新会话确认没有遗留记录。运行入口为 python -B -m unittest discover -s tests -p test_mysql_live.py -v。跳过测试表示实库尚未验证。
