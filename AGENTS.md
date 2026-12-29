# ChatPrism 开发指南

## 项目目标与约束

ChatPrism 是面向多种问题的通用聊天平台，交互体验参考 ChatGPT 网页版。优先保证回答准确、图示关系正确、内容易读、交互稳定。由模型根据上下文选择正文、图解和交互组件，浏览器负责可靠地呈现。

- 修改文件禁止使用终端工具。使用文件编辑或补丁工具，终端可用于只读检查。
- 遇到坏例，先用最小样例复现，定位到协议、解析、状态、布局、资源或校验层，再修复通用机制并补回归测试。禁止针对单个问题微调提示词、堆示例或按用户问题关键词分流。发现此类特判时移除并恢复通用逻辑。协议标签识别、围栏解析和安全白名单应保留。
- 永远不引入 `two_stage_svg`。一次正常回答即可混排 Markdown 和 DIL。流式预览和最终提交处理同一份输出，不追加绘图请求。

## DIL 2.0 主路径

排查时沿同一条助手消息跟踪原文、分块区间、运行时和 DOM。历史消息与实时回复共用渲染入口。

1. **生成契约**　`server.py` 的 `load_contracts()` 在模块加载时构建 `CHAT_CONTRACTS` 和 `REPAIR_PROMPTS`。`build_visual_contract()` 用 `web/dil/catalog.json`、`dil_instructions()` 和宿主能力生成说明。模式只影响组件说明的详细程度。`compact` 是默认模式，`full` 包含完整属性，`specialized` 补充控件和媒体属性，旧值 `auto` 映射到 `compact`。回答深度由问题决定。描述 SVG 能传达的关系，由模型判断是否使用及放置位置，不规定配图数量和章节模板。修改目录或宿主配置后重启服务，检查生成的契约。浏览器另从 `/api/capabilities` 获取当前能力。
2. **传输与保存**　`/api/chat` 将上游增量统一为 SSE 的 `data: {"text": ...}`，以 `event: done` 或 `event: error` 通知结果。保留助手回答源码供回放和修复，勿将渲染后的 DOM 或临时补全的标签写回消息。
3. **分块**　`web/app.js` 的 `renderMarkdown()` 调用 `web/render/protocol.js` 的 `splitMessageBlocks()`，内部用 `splitMarkdown()` 分块。顶层 DIL 独立起行，最多缩进三个空格，不包代码围栏。`web/dil/parser.js` 的 `consumeTopLevelDilConstruct()` 识别白名单标签、`{@body ...}`、`{#if ...}`、`{#each ...}` 等结构。仅隔空白的相邻结构合并成一个 `dil` 块。顶层代码围栏里的示例保持代码，容器内部的围栏和公式随子树处理。流中只缓存边界已确定的前缀。追加内容仍可能与末块合并时须重新分块，结束时对完整原文重新解析。
4. **挂载**　`web/render/registry.js` 将 `dil` 分派到 `web/dil/components.js` 的 `createDilBlock()`。同一消息内的 DIL 块共享一个 `createDilRuntime()`，各块独立持有 Shadow DOM、控制器和基于起始偏移的块 ID。样式见 `web/dil/theme.css`。保持块类型、起点与节点 key 稳定，避免每个分片重建控件。
5. **更新**　`web/dil/renderer.js` 的 `createTransactionalDilController()` 调用 `parseDil()`，收集作用域声明并同步 `@body`，由 `runtime.js` 与 `graph.js` 管理状态和依赖。响应式 effect 求值生成 VNode，`patchVNodeList()` 按 key 更新 DOM。流式解析遇到致命错误时保留上一帧，最终提交时报告诊断。检查从流式到结束时输入值、焦点和节点身份能否保留。移除块时释放控制器，移除消息时释放共享运行时。

## 修改渲染机制

- **新增组件或属性**　同时核对 `web/dil/catalog.json`、服务端契约生成、`web/dil/catalog.js` 的同步默认集合、解析器、VNode 求值、`components.js` 适配器和主题。分块及控制器直接使用 `DEFAULT_DIL_TAGS` 和 `DEFAULT_SVG_TAGS`，只更新 JSON 不会启用新标签。新增发布文件还要加入 `package.py` 的 `FILES`。
- **安全边界**　模型输出视为不可信输入。声明式组件只接受受支持的属性和样式，内联 SVG 复用 `web/svg/validate.js` 的元素与属性检查。表达式由 `expr.js` 用 Acorn 解析并受限解释，保留原型访问限制和执行预算，禁止 `eval` 与 `new Function`。宿主操作经 `actions.js` 注册、校验参数并执行权限策略。Shadow DOM 只隔离样式。
- **资源与能力**　`<Chart>` 复用 `web/render/chart.js`。图片能力开启时，普通回答由 `image_search.py` 的 `DilPrefetchScheduler` 旁路预取静态 `<AsyncImage>`，前端 `resources.js` 调度和去重。检查能力缺失、重复请求、并发预算和资源失败时的降级。服务端预取不能阻塞文本流。
- **局部修复**　组件用 `render-failure` 上报诊断。DIL 修复请求携带 `retry_of_message_id`、`kind="dil"` 和原文区间 `[start, end)`。浏览器将 UTF-16 偏移经 `utf16ToCodePoint()` 转为 Python 使用的 Unicode 码点。服务端 `component_span()` 校验范围，`repaired_answer()` 仅替换目标片段。用含 emoji、多个块和截断标签的样例检查前后文完整性。
- **兼容性**　`web/render/catalog.json` 管理旧围栏协议。保留历史 `svg-render`、`html-render`、`chart-render`、`image-render`、`app-render`、`three-render` 的解析、渲染和局部修复。普通回答的系统预设只介绍 Markdown 和 DIL，DIL 目录不可用时回退到 Markdown。旧围栏说明仅供 `legacy_repair_prompts()` 构造对应的修复请求。排查内联 SVG 时先看 DIL 适配器。

## 服务端与数据

- Python 3.10+，FastAPI 同端口提供 `web/` 和 `/api/*`。前端使用原生 ES 模块及本地依赖，无需打包构建。DIL 的响应式状态使用 `web/vendor/vue-reactivity.js`。
- SQLite 位于 `data/chat.db`。导入 `server.py` 会调用 `initialize_database()`，迁移在这里用 `PRAGMA table_info` 和幂等增列完成。含图消息使用 `serialize_user_content()` / `parse_stored_content()`。重试只截断发给模型的历史，保留数据库原消息。
- `runtime_settings` 统一管理运行配置，持久化到 `settings` 和 `api_profiles`。切换调用分组只换密钥和模型。密钥留在服务端，勿提交 `.env` 或记录敏感信息。配置项参考 `.env.example`，代理使用 `UPSTREAM_PROXY_URL`，httpx 禁用环境代理继承。
- 修改流式协议时核对 Anthropic、OpenAI、Gemini 的请求、分片解析、瞬时错误重试和 SSE 错误处理。本地模式走 OpenAI 兼容接口 `http://127.0.0.1:8001/v1`，使用 `VLLM_MODEL_NAME` 和 `chat_template_kwargs.enable_thinking`。
- `web/app.js` 通过 `PUT /api/sessions/{id}/draft` 防抖保存草稿。首条草稿或消息自动生成最多 32 字符的标题，尊重 `title_edited`。

## 运行与回归

常用入口如下。启动、测试和发布可能写入环境、数据库或构建产物，执行时遵守文件修改约束。

| 用途 | 命令 |
| --- | --- |
| 开发服务 | `uvicorn server:app --reload --port 8000` |
| Windows 一键启动 | `start.cmd` |
| 本地 vLLM | `./start_vllm.ps1` |
| 发布到 `dist/ChatPrism-release.zip` | `python package.py` |
| DIL 服务端能力、预取、指标与修复 | `python -m unittest discover -s tests -p "test_dil_server.py"` |
| DIL 核心回归 | `node tests/test_dil_p0.cjs` 和 `node tests/test_dil_p1.cjs` |
| 浏览器端到端回归（需 Playwright 与 Chromium） | `node tests/test_dil.cjs` |

按改动范围补测 `tests/test_chat.py`、`tests/test_stream_preview.cjs` 和相关旧组件测试。对流式问题，比较同一源码整段加载、分片到达和历史回放的结果，覆盖半截表达式、跨块状态、流中操作及最终提交。参考 `docs/rendering-principles.md` 和 `docs/visual-rendering.md`，遇到描述差异先核对实际调用路径。
