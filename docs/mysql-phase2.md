# 第二课：同步访问 MySQL，迁移已有会话

这节课从“把会话标题改为旅行计划”开始。读完后，你应该能解释一个请求在哪里拿到连接，谁决定提交或回滚，以及为什么模型输出几分钟也不会一直占着连接。

**本机已完成正式切换。日常使用直接启动应用即可，无需重复导入。** 旧的 `data/chat.db` 是切换时的快照。之后的消息、草稿、配置只保存在 MySQL。不要用旧库覆盖新库。

## 1. 沿一个请求读代码

```text
PATCH /api/sessions/{id}
  server.py             校验标题，调度到工作线程
    ChatService.rename  开启事务，锁定会话
      repository        根据主键取出会话
      rename_session    ORM 修改标题，mark_changed 分配序号
        原生 SQL         写入或合并 search_outbox 任务
    退出事务             成功提交，异常回滚，归还连接
  FastAPI               返回标题或错误
```

| 阅读顺序 | 文件 | 关注点 |
| --- | --- | --- |
| 1 | [server.py](../server.py) | 找到 lifespan、transaction 和 rename_session。HTTP 层接收参数，数据库操作集中交给同步方法。 |
| 2 | [database.py](../chatdb/database.py) | 每个服务进程持有一个 Engine。sessionmaker 是创建工作会话的工厂。 |
| 3 | [service.py](../chatdb/service.py) | 每个业务方法使用一次 factory.begin()。调用方收到成功结果前，事务已经提交。 |
| 4 | [repository.py](../chatdb/repository.py) | 查看 conversation、history 和 page。查询函数复用已有 Session，不在查询内部提交。 |
| 5 | [rename.py](../chatdb/rename.py) | 比较 ORM 的属性赋值与 text() 的参数化 SQL。二者共用同一个事务。 |

数据库表 sessions 中的一行代表用户的一段聊天。SQLAlchemy Session 代表一次数据库工作单元。打开一个聊天页面会触发多个请求，各请求可以用不同的数据库 Session。

### 一次改名会改哪些数据

假设会话版本为 18，全局时钟为 30，用户将标题改为“旅行计划”。服务先锁会话，再锁时钟行，分配序号 31。会话标题、手动改名标志、会话修订号、时钟和同步任务一起提交。改名不会让旧会话跳到历史列表顶部。

如果在 flush 之后、同步任务写入前发生异常，数据库会回滚整个事务。flush 只负责把变更发到数据库。测试中的主动异常可以验证这一点。

删除会话时，外键级联删除其消息。同步任务没有依赖会话表的外键，所以 DELETE 任务会保留。当前阶段只写任务，Elasticsearch 消费程序尚未接入。首次建索引仍需全量读取迁入的历史会话。

## 2. 为什么异步路由可以调用同步驱动

[连接池](../chatdb/database.py)默认常驻容量为 5，额外允许 5 个临时连接，取连接最多等待 8 秒。这是每个服务进程的上限。空闲连接可以复用，每次借出前检查是否存活。

FastAPI 的 async 路由通过 run_in_threadpool 调度整个同步方法。创建 Session、执行 SQL、提交或回滚都在同一个工作线程完成。不要把 Session 从一个工作线程传给另一个线程。

| 时刻 | 工作 | 是否持有数据库连接 |
| --- | --- | --- |
| 发送消息 | prepare 锁定会话、保存提问、清除已提交的草稿、读取上下文 | 是 |
| 等待模型 | 使用内存中的上下文构造请求，SSE 持续返回增量 | 否 |
| 回答完成 | save_answer 重新锁定会话，核对原提问和旧回答，写入答案和同步任务 | 是 |
| 渲染回复 | 浏览器重新获取保存后的消息 | 只在读取期间占用 |

重新生成保留原消息 ID，替换这一条回答。若另一请求已更新同一回答，旧请求保存时会发现内容变化并拒绝覆盖。普通首次回答被用户停止时仍可保存已有片段。重试、局部修复取消或截断时保留原回答。

## 3. 正式库准备和数据迁移

| 用途 | 库 | 本机账号 |
| --- | --- | --- |
| 开发练习 | chatprism_test | chatprism_app |
| 应用日常运行 | chatprism | chatprism_runtime |

两个账号的随机密码分别存放在 Windows 凭据管理器中。root 仅用于本机初始化。应用的生产连接由 [production_url](../chatdb/database.py) 创建。跨主机部署时用 CHATPRISM_DATABASE_URL 指定受限账号的 mysql+pymysql 连接，CHATPRISM_KEY_PATH 指向原有密钥。不要打印连接串、密钥、聊天正文或图片数据。

### 迁移演练顺序

以下是复现路径。只在迁移新环境时执行。导入前停止旧应用写入，备份 SQLite 与对应的 chat.key。先安装 requirements.txt 中的依赖。目标库必须为已建表的空库，或内容与导入快照完全一致。

| 步骤 | 入口 | 如何判断通过 |
| --- | --- | --- |
| 1 | `python -B -m chatdb.preflight` | 只读检查无日志的静止 SQLite 快照，核对长度、时间、消息归属和旧版本清单。 |
| 2 | `python -B -m chatdb.local_test --main` | Windows 本机窗口一次性请求 root 口令，建立正式库、Alembic 表结构和受限业务账号。省略 --main 仅初始化测试库。 |
| 3 | `python -B -m chatdb.migrate rehearse` | 写入正式空库，在同一事务中逐行比对后回滚。自增计数器可能前进，业务行不会保留。 |
| 4 | `python -B -m chatdb.migrate apply` | 核对目标库没有冲突数据，再导入、提交并回读。 |
| 5 | `python -B -m chatdb.migrate verify` | 仅比较两边的业务数据。应在恢复正常写入前执行。 |
| 6 | 启动应用 | 验证历史分页、图片、设置和当前分组。切换之后以 MySQL 为准。 |

[迁移程序](../chatdb/migrate.py)使用 SQLite 只读事务读取同一快照。每批最多 50 行，同一 MySQL 事务提交。重复导入时如果目标已有业务数据，只比较，不清表也不覆盖。数据有分歧时会停止。应用写入新记录后再次 verify 报差异属于预期情况。

此实现面向本机现有数据库。当前会把归一化数据放在内存中完成比对，批量写入不会降低源数据的全部内存占用。更大规模的数据库需要改为按主键分段读取和校验。

### 本次迁移的对账结果

| 数据 | 原始值 | 迁入结果 |
| --- | ---: | ---: |
| 会话 | 540 | 540 |
| 消息 | 1,165 | 1,153 |
| 设置 | 9 | 9 |
| API 分组 | 13 | 13 |
| 图片 | 44 | 44 |

- 共 581 条提问、571 条有提问的最新版回答、1 条独立回答。原库的 12 条旧版回答保留在 SQLite 备份中。缺少 reply_to 时按同一会话的前一个提问归组。消息 1030 没有前置提问，独立保留。
- 旧库中 12 个空草稿仍标记为含图。按实际内容回放均为空，迁移保留原字段。不能仅通过标志位统计图片。
- 迁入时将带时区的时间转换为 UTC 并保留微秒。按原历史页规则计算活动时间，有草稿时取会话更新时间，否则取最后一条消息时间，无消息时取创建时间。接口返回 27 页的顺序与旧库一致。
- API 分组保留原密文，迁移前逐个验证解密和活动分组引用。MySQL 表没有 SQLite 的 rowid，列表按默认分组在前、其余按 ID 排列，可能与旧列表插入顺序不同。

## 4. 亲手读懂执行计划

现有网页按 offset 和 limit 翻页。试着执行下面两条只读查询，观察 type、key、rows 和 Extra。不要为了得出特定结果强制使用索引。

```sql
EXPLAIN SELECT id, title FROM sessions
ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 20;

EXPLAIN SELECT id, updated_at, created_at FROM sessions
ORDER BY updated_at DESC, created_at DESC, id DESC LIMIT 20;
```

本机第一次查询的计划是 ALL，估计检查 540 行并排序。第二次查询只用复合索引里的三个字段，选用了 ix_sessions_recent，向后扫描，估计读取 20 行。rows 是估计值，不能把它当成实测耗时。

实际的 page 查询先取本页 ID，再按主键获取标题，通过 uq_messages_session_id 统计消息数。外层排序仍然存在，第一页处理的是 20 行。深分页仍需跳过前面的记录，可以与[上一课的游标分页](../chatdb/history.py)对照。

## 5. 回归练习与回退边界

在 IDE 的测试配置中将 CHATPRISM_TEST_LOCAL 设为 1，再从项目根目录运行 `python -B -m unittest discover -s tests -p "test_mysql*.py" -v`。实库练习使用独立测试账号和外层回滚。测试库应为空。不要用正式库运行这些练习。

1. 在 [实库测试](../tests/test_mysql_live.py) 的 test_service_and_outbox 中打断点。观察第二次重试为什么会触发 Conflict。
2. 在 delete 之后检查 messages 和 search_outbox。解释为什么消息已经删除，任务仍然存在。
3. 在 test_import_repeat_and_drift_detection 中观察第二次导入与修改示例标题后的区别。检查异常发生后原值是否保留。

**回退边界**　首次开放 MySQL 写入之前，可以保留原快照并使用旧版应用。开放写入后，应先停止写入、备份 MySQL 和密钥，再核对新增及已修改的数据。直接切回旧 SQLite 会丢失切换后的更改。若主库连接异常，先核查 MySQL 服务、Windows 用户和运行账号权限。程序不会自动改写旧库。
