# 聊天消息可视化技术框架报告

## 0. DIL 2.0：AI Native UI Runtime（默认主力机制）

在保留原有 6 类 `-render` 围栏完全兼容历史消息的基础上，`chatPrism` 新增了统一的无围栏声明式界面运行时 **DIL 2.0**（位于 `web/dil/`）：

| 层次 | 核心模块 | 职责 |
| --- | --- | --- |
| Protocol Layer | `web/dil/catalog.json`、`web/dil/catalog.js`、`web/dil/parser.js`、`GET /api/capabilities` | 四层能力协议与动态能力协商；四层防误判无围栏拆分；`Streaming AST → Committed AST` 双阶段确定性解析；UTF-16/码点双向偏移转换 |
| Runtime & Security | `web/dil/expr.js`、`web/dil/graph.js`、`web/dil/runtime.js` | L1/L2/L3 安全分层；基于本地 Acorn 的纯 AST 子集解释器（零 `eval` / `new Function`）；显式依赖图与环检测；作用域状态三态生命周期（`Active`/`Suspended`/`Disposed`） |
| Renderer & Components | `web/dil/renderer.js`、`web/dil/components.js`、`web/dil/theme.css` | 6 步更新事务（异常回滚保留上一帧）+ Keyed VNode Diff；共享 Shadow DOM 样式表；内联响应式 `<svg>`、细粒度刷新 `<Chart>`、`<AsyncImage>`、`<carousel>`、`<tabs>`、`<accordion>` 与交互控件 |
| Resource & Action | `web/dil/resources.js`、`web/dil/actions.js`、`image_search.py` | 前端 `DilResourceScheduler`（优先级、取消、去重、预算）+ 服务端 `DilPrefetchScheduler`（SSE 旁路预热与配置指纹缓存隔离）；`ActionRegistry` 宿主权限执行 |
| Observability | `web/dil/telemetry.js`、`server.py` (`dil_metrics`) | 首可见/首可交互耗时、解析/编译/更新耗时、状态保留率、DOM 复用率、安全拦截与组件级诊断 |

复测新增命令：
```sh
python -B -m unittest discover -s tests -p "test_dil_server.py" -v
node tests/test_dil_p0.cjs
node tests/test_dil_p1.cjs
node tests/test_dil.cjs
```

## 1. 交付范围（传统 6 类围栏与兼容边界）

同一条助手消息可以交替出现 Markdown、静态卡片、矢量图、统计图和可操作的网页应用。服务端继续传输和保存原始 Markdown。图形、页面实例和用户操作只存在于浏览器中。原生 JavaScript 管理消息列表，SVG 继续用 Vue Reactivity。没有新增数据库表、SSE 事件、构建工具或运行服务。

| 需求 | 围栏 | 浏览器呈现 | 生成中 | 历史打开 |
| --- | --- | --- | --- | --- |
| 自定义布局、视觉效果、动画、内联交互 | `html-render` | div 内的 Shadow DOM（无 iframe，支持受限内联脚本） | 首次约 32 ms，后续约 64 ms 合并预览，闭合后启用交互 | 自动重建 |
| 精确连线、结构图 | `svg-render` | Data URL 图片 | 校验可闭合的快照 | 按当前主题重建 |
| 统计图 | `chart-render` | 本地 ECharts | 按有效数据点更新同一图表 | 接近视口再加载 |
| 三维几何 | `three-render` | 沙箱中运行本地 Three.js | 通过专用消息端口追加已校验的物体 | 接近视口再加载 |
| 图片组 | `image-render` | 图片和来源链接 | 本地预排标题与占位图，定稿后搜索 | 接近视口再加载 |
| 输入、计算、算法模拟 | `app-render` | 原生 sandbox iframe | 渐进预览，闭合后启用交互 | 接近视口再加载 |
| 示例源代码 | 普通 html、js、css、svg 等 | pre/code | 追加文字 | 显示原文 |

仅助手正文的显式围栏启用上述能力。用户输入、带引用前缀的示例和外层普通代码围栏内的样例不会启动应用。渲染器不会把静态块升级为应用。

同一显示帧内的 SSE 片段合并处理，结束时立即提交。数据预览由 [previewData](../web/render/normalize.js) 扫描字符串、注释和嵌套边界，在完整值之后临时闭合数组和对象。末尾数字等分隔符确认后才绘制。三维预览只接受完整物体。最终校验始终读取原文。浏览器回归见 [test_stream_preview.cjs](../tests/test_stream_preview.cjs)。

## 2. 从模型到浏览器

正文和组件由同一次模型请求流式返回。模型根据每个知识点选择媒介，服务端保留原始围栏，浏览器负责解析与渲染。旧客户端传入 `visual_mode: "auto"` 时使用精简提示词，旧的 `two_stage_svg` 字段不再启用额外请求。

```text
web/render/catalog.json ──→ server.py 生成 VISUAL_INSTRUCTIONS
         │                      ↓
         │              云端三种接口 / 本地模型
         │                      ↓
         │              SSE 文本帧 → SQLite 保留原文
         ↓                      ↓
浏览器校验规则 ← web/app.js 收到累积文本或历史消息
                       ↓
           render/protocol.js 识别围栏与阶段
                       ↓
           render/registry.js 创建并复用对应实例
                 ├─ html/render.js
                 ├─ svg/render.js
                 ├─ render/chart.js
                 ├─ render/three.js
                 ├─ render/markdown.js
                 └─ app-frame/frame.js
```

[能力清单](../web/render/catalog.json) 记录协议版本、围栏、标签、属性、枚举、限制、示例和可选库。服务端启动时将其与 SVG 绘图规范组合。Anthropic 使用 system，Gemini 使用 systemInstruction，OpenAI 兼容接口和本地模型使用首条 system 消息。前端单独验证每个块。模型提示只负责引导生成。清单加载失败时浏览器保留旧 SVG 和普通代码展示。

[分块器](../web/render/protocol.js) 识别 DIL、反引号和波浪线围栏，保留起止位置、源码、类型和 drawing、final、incomplete 阶段。流式追加时复用已确定边界的前缀。最后一个 DIL 块需等待后续内容确认是否合并，最后一个 SVG 围栏仍需检查后续图注。结束时对完整原文重新分块。`request_id` 与 `resume_from` 负责同一轮补帧。临时回答保留在原消息节点上，历史同步时只关联唯一匹配的新增助手消息，再按消息 ID 复用。

`window.__dilMetrics()` 中的 `statePreservationAttempts` 统计声明同步前已有且应保留的状态槽，`statePreservationHits` 统计同步后引用和值都保持不变的次数。没有样本时 `statePreservationRate` 返回 `null`。控件焦点、选区和节点复用另由浏览器测试验证。

普通对话、追问和整条重试使用所选模式的提示词。三档共用英文核心指令，默认用简体中文回答，图内标签和控件也遵循用户的语言要求。短追问结合上下文理解，宽泛的学习问题按读者水平展开。翻译、改写、纯文本和指定格式的请求优先遵循交付要求。

三档都先列出可用组件的协议，再给出回答策略。多部分回答先点明结论及关键条件，按读者要解决的问题组织二级标题。同一问题的并列对象放在一起，必要时用三级标题展开。中文二级标题已有数字序号时，页面将其显示为中文序号，子标题保留原编号。正文和历史记录不改写。

解释、分析、建议和规划默认鼓励图文穿插。每幅图应帮助读者看出关系、差异或变化，相关解释就近呈现。没有固定图数、章节顺序或布局。用户可以通过操作观察因果关系时，鼓励模型生成交互演示。普通 Markdown 表格不计作图。

联网图片由客户端独立检索，模型看不到检索结果。仅启用图库时，提示词只建议通用场景照片。启用网页图片后，辨认实物和界面优先用照片或截图。将每个对象的说明放在对应的图片项中，方便就近阅读和比较。图注支持换行、强调和行内代码，禁止嵌入 HTML、图片及链接。来源链接由宿主提供。图解用于补充照片难以呈现的抽象关系或内部机制。没有可用图片服务或缺少应用校验器时，服务端停用对应的修复提示。「修复组件」只使用目标类型的协议和局部修复要求。

服务端的 `chat_done` 日志用 `component_fences` 统计每次输出中各类已闭合组件的数量，跳过外层普通代码块内的示例。评估时筛选 `repair=False`，按分组 ID（`profile`）、模型、思考档位和视觉模式比较相同问题。系统提示词的摘要 `prompt_id` 用于区分同名模式下不同版本的提示词。数量不代表组件通过前端校验或确实有助于理解。

日志将 `output_chars` 拆成围栏外文字 `prose_chars`、组件源码 `component_chars` 和普通代码 `code_chars`。后两项含围栏标记及未闭合内容。图片说明等组件中的文字计入组件源码。

`text_blocks` 统计未标语言或标为 `text`、`txt`、`plaintext` 的普通围栏。`tree_blocks` 统计普通围栏中出现树枝字符的块数。两项可重叠，不能相加。检查原文时区分用户需要复制的原样输出、重复的字段说明和需要绘图的结构关系。统计只用于诊断，不改写回答或触发额外调用。

点击「修复组件」后，前端发送原回答 ID、组件类型、Unicode 码点偏移和诊断。服务端从当前会话取回原文，跳过普通源码围栏中的嵌套例子。只向当前模型发送原问题文字、诊断与目标源码，要求返回单一同类型围栏。截断、未修改、围栏不匹配等情况不写入。通过基础检查后仅替换目标区间并新增回答版本。浏览器对新版本再次执行组件校验，仍有错误时可继续修复。

历史图表、图片检索、三维和应用由 IntersectionObserver 在距离视口 800px 内首次启动。滚走时不销毁，以保留操作状态。回放搜图时要滚过全部组件，区分模型输出的检索项、浏览器实际请求和最终加载的图片。公式、代码高亮、静态图标和三维依赖按需加载。内置三维视图在操作与容器尺寸变化时重绘。

[加载状态](../web/render/loading.js)独立于画面更新。六类组件在预览下方显示呼吸圆点，不占正文行高。阶段文字仅供屏幕阅读器读取，启用减少动态效果时圆点保持静止。组件就绪、失败或销毁时移除圆点，错误信息仍以文字显示。

实例接口为 `element`、`update(block)`、`destroy()`。块类型或起点改变时销毁旧实例。重试产生独立版本。支持 `moveBefore` 的浏览器能在消息重排时保留 iframe。旧浏览器移动活动 iframe 时会重新建立沙箱和通信通道，操作状态会重置。

## 3. 组件格式示例

本节和能力清单中的成品示例用于开发与回归测试。系统提示词只提供字段、可用图元、交互接口和渲染限制。模型根据读者的观察目标选择构图、布局、颜色和交互方式。修复请求优先保留原有设计。

### 三维场景

```three-render
{"title":"圆锥与球","objects":[{"shape":"cone","position":[-1,0,0]},{"shape":"sphere","position":[1,0,0],"color":"#18765d"}]}
```

最多 100 个对象，形状可选 box、sphere、cone、cylinder、torus、octahedron。position、scale、rotation 为三元数组，旋转单位是弧度。颜色写成六位十六进制。自定义动画可使用 `app-render` 和 `<html data-libs="three">`，脚本直接引用全局 THREE，不提供 OrbitControls 或远程资源。

### 可切换静态卡片

```html-render
<div data-ui="tabs">
  <section><h3>本周</h3><div data-ui="metric">已完成<strong>8 项</strong></div></section>
  <section><h3>下周</h3><p>计划完成 10 项</p></section>
</div>
```

将 tabs 换为 accordion 即可折叠。宿主在定稿后创建控件，卡片无需脚本。comparison 和 pros-cons 按子项分列。比较时按差异选择形式，路径与结构可用图解，属性逐项对应可用表格，简短观点可直接写成正文。避免仅为增加图数将正文拆成两张卡片。quote、source、rating、tree 分别用于引用、来源、评级文字和层级列表。diff 使用 del 和 ins 区分删除与新增内容。

### 原生图表

```chart-render
{"type":"bar","title":"月销量","labels":["一月","二月","三月"],"series":[{"name":"销量","data":[20,35,50]}]}
```

`line`、`bar`、`radar`、`heatmap` 可以有多组数据，热力图每组一行。雷达图至少三个维度。`pie`、`donut`、`treemap` 用一组非负数。`gauge` 用一个 0 到 100 的百分数。`scatter` 每项为 [x,y]。`candlestick` 每项为 [开,收,低,高]。`sankey` 的 labels 是节点名，每项为 [起点下标,终点下标,流量]，下标从 0 开始，禁止环路。最多 16 组，每组最多 1000 项。浏览器仅从已校验字段构造配置。

正文使用 markdown-it 15.2.0，禁用原始 HTML 和图片加载。KaTeX 0.19.1 的 WOFF2 字体已内嵌在本地 CSS，highlight.js 11.13.0 使用常用语言包。对应许可在 web/vendor。运行 `node tests/test_p0.cjs` 可用 Playwright 与 Chromium 验证这些能力。

### 静态进度

```html-render
<div data-ui="card">
  <div data-ui="row">
    <span data-ui="icon" data-name="activity"></span>
    <strong>处理进度</strong>
    <span data-ui="spacer"></span>
    <span data-ui="badge" data-color="success">80%</span>
  </div>
  <progress data-ui="progress" value="80" max="100"></progress>
  <span data-ui="caption">已完成 8 项，共 10 项</span>
</div>
```

模型选择标签、内容、排列和属性。[theme.css](../web/html/theme.css) 提供 32 种 `data-ui` 样式。原生 HTML 表格、引用、列表也可以直接使用。

| 用途 | data-ui | 写法 |
| --- | --- | --- |
| 分组与布局 | card、box、row、column、grid | 卡片、容器、横排、纵排和网格。间距每级 4px，网格支持 1 至 4 列 |
| 文本与指标 | text、heading、caption、code、badge、stat | 正文、标题、注释、代码、徽标和关键数值 |
| 进度 | progress | 用 progress 标签，data-variant 可选 bar 或 ring。box 内放 2 至 4 个 ring 可组成同心环 |
| 辅助元素 | divider、spacer、icon、arrow | 分隔线、弹性留白、本地图标和箭头 |
| 时间线 | timeline | ol 内每个 li 表示一个事件，时间写在正文里 |
| 编号步骤 | steps | ol 内的 li 自动编号 |
| 静态任务清单 | checklist | ul 内的 li 用 data-state 标明 done 或 pending，文字写明状态，勾选标记不可点击 |
| 提示框 | callout | aside 配合 data-color 表示提示级别 |
| 键值详情 | facts | dl 内交替放 dt 和 dd，容器宽度不超过 300px 时上下排列 |
| 横向条形对比 | bars | ul 内每个 li 按顺序放名称、数值和 progress，各项使用相同的 max |

下面的发布摘要演示了六种可独立使用的组合。静态块随内容自然展开，长卡片与聊天正文一起纵向滚动。

```html-render
<section data-ui="column" data-gap="4">
  <dl data-ui="facts"><dt>版本</dt><dd>2.1</dd><dt>环境</dt><dd>预发布</dd></dl>
  <ol data-ui="timeline"><li>09:00 开始构建</li><li>09:15 部署完成</li></ol>
  <ul data-ui="bars">
    <li><span>接口测试</span><strong>20/20</strong><progress aria-label="接口测试通过数" value="20" max="20" data-color="success"></progress></li>
    <li><span>界面测试</span><strong>16/20</strong><progress aria-label="界面测试通过数" value="16" max="20"></progress></li>
  </ul>
  <aside data-ui="callout" data-color="warning">还有 4 项界面测试未通过，暂缓发布。</aside>
  <ul data-ui="checklist"><li data-state="done">已备份配置</li><li data-state="pending">待复查失败用例</li></ul>
  <strong>复查步骤</strong>
  <ol data-ui="steps"><li>核对失败截图</li><li>修复后重新运行测试</li></ol>
</section>
```

[分词器](../web/html/parse.js) 在字符串上跟踪引号、标签栈和闭合边界。每次预览重新解析累计片段，保留完整顶层节点和嵌套 div 布局里已经闭合的子项。第二条进度的属性只收到一半时，第一条仍在原位置。定稿时由浏览器在独立文档的惰性 template 内解析，支持标准 HTML 实体、未加引号的属性和可省略的结束标签。解析节点不会直接挂载。更新按节点比较，未变的子树保留。

[校验器](../web/html/validate.js) 逐节点创建安全副本。陌生容器只保留可用子项。内联普通 `<script>` 在定稿阶段提取，不直接挂载到 DOM，外部脚本、模块脚本、内联 `on*` 事件、嵌套页面、资源和导航能力不会带入副本。无效属性单独忽略，无法解释的进度显示占位，避免显示错误比例。没有可用内容、围栏残缺、超出结构限制时才显示错误提示。上限为 128 KiB、24 层、1,000 个节点，脚本上限 4 段共 32 KiB，流式阶段按分词计数。

复杂图文排版、界面原型、CSS 动效与内联交互组件可用 `html-render`。模型在片段的 `<style>` 中写 `@keyframes` 和交互样式，直接编写自定义 `<button>`、`<input>`、`<select>` 等控件，并通过受限的内联 `<script>` 实现状态管理、动画播放控制（播放/暂停/重播）、动态修改组件内容和自定义事件交互，无需 iframe。流式阶段仅预览静态 HTML 与 CSS，围栏闭合后由 [沙箱运行器](../web/html/sandbox.js) 使用本地 Acorn 做 ES2022 语法与静态 AST 安全检查、动态属性键校验与循环步数限制，并在仅限当前 Shadow DOM 的安全 DOM 门面内执行脚本。平台统一接管定时器、动画帧与事件监听器的生命周期清理，以及异常隔离与修复提示。

旧消息中的 `data-control="replay|pause|resume"` 与 `data-motion="group"` 仍保留渲染兼容，新的系统提示词不再介绍这些专用动画控制协议，由模型通过 `html-render` 的自定义按钮与受限脚本或 `app-render` 自主实现。

[样式过滤](../web/html/styles.js) 用未挂载的 CSSOM 解析简写、注释和各条声明。片段逐帧过滤关键帧，支持本地 CSS 变量与常见交互伪类/属性选择器，忽略资源地址、固定定位、越界选择器和其他 @ 规则。安全样式保留在 Shadow DOM 内。网格按展开后的行、列分别限制为 64 条轨道。窄屏下样式表中的 2–4 列等宽卡片自动转为单列，保留带行标的网格和多周热力图。每块最多处理 160 条样式规则，含关键帧。iframe 在独立沙箱内使用更宽的样式范围，允许媒体查询，保留 CSP。无效的样式和普通属性局部忽略，危险的应用标记和不完整的脚本仍阻止应用启动。

### SVG 图解

```svg-render
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 54" fill="currentColor">
  <title>模型输出</title>
  <rect x="40" y="8" width="260" height="38" rx="7" fill="#0d9488" fill-opacity=".1" stroke="#0d9488"/>
  <text x="170" y="32" text-anchor="middle" font-size="13" font-weight="600">模型输出</text>
</svg>
```

[SVG 专项报告](svg-rendering.md) 说明快照生成、XML 校验、颜色注入、图片解码、图注。竖图允许随正文展开至 1200px，其余图形按视口和聊天区高度约束。没有 Blob URL 需要回收。

声明式图解可在由多行组成的 `column` 上设置 `align="tracks"`。各行里具有相同 `identity` 的元素共享横向位置，缺项自然留空。由多列组成的 `row` 可用同样的方法对齐纵向位置。每行或每列也可包在单独的 `group` 里。相同身份的节点和单元默认使用相同色调，单个元素仍可覆盖色调。对齐尊重每条行列的原顺序，顺序冲突时保留独立排布。

```svg-render
<diagram title="两轮读数">
  <column align="tracks">
    <row><node identity="a">A · 12</node><node identity="c">C · 24</node></row>
    <row><node identity="a">A · 13</node><node>B · 19</node><node identity="c">C · 25</node></row>
  </column>
</diagram>
```

相邻字段、内部包含和对齐可以直接用布局表达。确实需要画线时，用独立的 `id` 指定端点。`relation="same"` 默认绘制无箭头虚线，`relation="maps-to"` 默认绘制无箭头实线。两者都不参与自动分层，显式指定的连线方向仍然有效。原生 SVG 继续支持自由构图。

省略 `align="tracks"` 和 `identity` 时，渲染器也会尝试用上述两种关系对齐相邻行或列里的明确端点。会影响元素顺序、造成同一行重叠，或需要移动手工定位元素时，保留各自的布局。连续字段带不参与这项推断。

逻辑对象可在根级 `collection` 中用 `item id="…"` 定义一次，再用 `<use ref="…"/>` 放进各行或列。引用同一对象的实例自动共享对齐身份。定义只被实例化一次时可以用定义 ID 寻址。同一定义有多个实例时，需要用对应实例的独立 `id` 作为端点。给行或列设置 `connect="next"`，才会按声明的顺序连接相邻实例。显式连线会覆盖同向的自动连线。

```svg-render
<diagram title="结构示意">
  <collection id="parts">
    <item id="a">A</item><item id="b">B</item><item id="c">C</item>
  </collection>
  <column>
    <row connect="next"><use ref="a"/><use ref="c"/></row>
    <row connect="next"><use ref="a"/><use ref="b"/><use ref="c"/></row>
  </column>
</diagram>
```

只有声明的实例才会绘制。渲染器不会补出缺失的层、对象或跨层引用。用于教学的假设数据应在标题或图注中注明是示意。

### 交互模拟

```app-render
<!doctype html>
<html data-libs="tailwind lucide">
<head><title>成员分数</title></head>
<body>
  <div class="flex items-center gap-2 flex-wrap">
    <i data-lucide="database"></i>
    <label for="score">成员 A</label>
    <input id="score" type="number" value="10">
    <button>更新</button><output>10</output>
  </div>
  <script>
    const score = document.querySelector("#score");
    document.querySelector("button").onclick = () => {
      document.querySelector("output").textContent = score.value;
    };
  </script>
</body>
</html>
```

[文档校验](../web/app-frame/validate.js) 接受一个完整 html 根、可选 head 和一个 body。head 只接受 UTF-8 字符集、标题和内嵌样式。脚本只能是 body 的直接子节点，统一按原顺序移到内容之后。Acorn 按 ES2022 检查语法。文档上限 256 KiB、2,000 个分词计数单位、32 层和 12 段脚本。语法合法不代表行为安全。

交互文档可以使用 `ui-stack`、`ui-row`、`ui-grid`、`ui-field` 排列内容，用 `ui-title`、`ui-caption` 和 `ui-status` 设置文字层次与反馈区。主题变量与类名见 [能力清单](../web/render/catalog.json)。默认样式放在低优先级 CSS 层，应用可以按需覆盖。

交互组件由模型在同一个 `app-render` 中定义图形、控件和 JavaScript 逻辑。流式预览只显示静态初态，围栏闭合后才在沙箱中运行脚本。独立的静态图用 `svg-render`，可以穿插在正文中。

分步演示可在图下放置 `<div class="ui-steps"></div>`，在正文末尾的脚本中调用 `uiSteps(总步数, draw)`。总步数为正整数。组件从第 1 步开始，提供上一步、进度、下一步和末步重播。每次调用 `draw(i)` 都应按当前步号重建完整画面和说明，以便回退时恢复原状。多个演示可分别把各自的导航容器元素作为第三个参数传入。

默认沿用聊天页的 #fcfcfc 底色、字体和正文左右边界。用 `ui-header` 排列标题和次要操作，`ui-result` 和 `ui-value` 突出结果，`ui-actions` 放置按钮组。普通工具随正文排版，正文后的大型图表可以利用两侧留白。手机端字段按可用宽度换行。历史应用自身声明的内部样式仍优先于默认组件样式。

首次预览按约 32 ms 合并更新，空布局等待可见内容。已有预览后按约 80 ms 合并更新。预览期间以呼吸圆点表示生成中，正式 iframe 首次有效测量后移除。模型被引导先输出精简样式与首屏 HTML，后续分区样式和正文一起更新。分词器临时补齐 html、body、main、section 等布局容器，保留已完成的内容。半截标签和不完整属性等待后续文本。已校验的 HTML 与样式进入只读 iframe，预览只加载宿主通信脚本和所需的本地样式、图标。模型脚本及 ECharts 留到定稿。宿主通过专用端口将后续布局发给预览页，在沙箱内部比较和更新节点。布局和样式均未改变时不重绘。预览控件不能输入，默认结果来自模型写入的初始 HTML。纯 JavaScript 绘制的内容须等定稿。

应用中的本地 form 可以监听 submit。沙箱不授予 allow-forms，宿主桥在 iframe 内拦截提交按钮，完成输入校验后仅派发本地 submit 事件。禁止 action、formaction 及实际网络提交。

完整文档和围栏校验通过后，保留只读预览，在相同宽度下加载独立的交互 iframe。收到首次有效测量后再移除预览，同时启用正式控件。截断或校验失败时销毁预览并显示错误提示。流式末尾只有结束围栏时等待换行或正常 done。截断警告不会触发末行自动启动。新回答和历史消息中已明确闭合并通过校验的应用在挂载时自动启动一次，后续文字和重连续传不替换 srcdoc。切换会话、刷新或删除实例后，操作结果丢弃。再次运行从原始 HTML 开始。历史只保存 Markdown，不接收应用状态快照。

高度测量覆盖正文和直接子元素，跳过固定定位浮层与工具提示。连续变化合并后读取最新布局。宽度变化时重新计算，连续跟随视口等量增长时抑制反馈循环。用户操作时同宽内最多保留 96px 的缩短空间，缓解聊天底部的滚动跳动。

## 4. 沙箱权限和边界

- [宿主页](../web/index.html) 用 `frame-src 'none'` 限制 URL 导航。应用由宿主创建 srcdoc，sandbox 仅授予 allow-scripts，不授予同源、弹窗、表单提交、顶层导航或下载权限。禁用摄像头、麦克风、定位、剪贴板等能力，引用策略为 no-referrer。
- [文档外壳](../web/app-frame/frame.js) 在首段脚本之前设置 CSP。default-src、connect-src、frame-src、object-src、base-uri、form-action 和 worker-src 全部设为 none。图片仅 data，样式仅内嵌，脚本按装配后的内容计算 SHA-256 哈希。哈希约束批准执行的代码文本，无法评判代码意图。
- [通信桥](../web/app-frame/bridge.js) 检查来源窗口、opaque origin、随机挑战值和唯一端口。握手后使用 MessageChannel，子页只报告尺寸和异常，宿主发送主题和停止信号，另向只读预览实例发送已校验的布局。应用高度从 160px 起随内容调整，不按视口高度截断。10 秒内未收到首次尺寸、脚本异常或再次导航加载都会停止应用。宿主不传递密钥、对话历史、文件或 API 代理。
- 浏览器需提供 Web Crypto、srcdoc、sandbox、MessageChannel 等能力。建议 localhost 或 HTTPS。普通局域网 HTTP 可能无法启动应用。原生浏览器防护无法提供可证明的全通道断网或 CPU、内存硬配额。握手超时也无法可靠中止占满主线程的脚本。不要把这个功能当成面向任意敌对程序的独立执行服务。

设计依据见 [HTML 沙箱导航规则](https://html.spec.whatwg.org/multipage/browsing-the-web.html#allowed-by-sandboxing-to-navigate)、[CSP 规范](https://www.w3.org/TR/CSP3/) 和 [postMessage 来源检查](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)。

## 5. 本地资源和发布

| 发行包 | 版本 | 随包文件与用途 |
| --- | --- | --- |
| acorn | 8.15.0 | dist/acorn.mjs 作为 acorn.js，校验应用脚本时动态导入 |
| tailwindcss | 2.2.19 | 从 dist/utilities.min.css 提取 25 个工具类，见 [tailwind.css](../web/vendor/tailwind.css) |
| lucide-static | 0.468.0 | 22 个本地 SVG 收入 icons.json，静态布局用 mask，应用用 data-lucide 与 createIcons 适配器 |
| echarts | 6.0.0 | dist/echarts.min.js，图表及声明 echarts 的应用使用 |
| three | 0.160.1 | build/three.min.js，三维视图及声明 three 的应用使用 |

发行包通过 npm 的 SHA-512 integrity 校验。第三方许可及 ECharts NOTICE 位于 [web/vendor](../web/vendor)。应用选择库时只能填写清单中的名称，浏览器从当前站点读取固定资源，不需要 CDN。Tailwind 和 Lucide 均为子集。ECharts 需要显式设置容器高度。

新增能力时同步更新清单、校验器、主题或装配代码、示例测试和 [package.py](../package.py) 的 FILES。重启服务并刷新前端，确保模型说明和浏览器规则来自同一版本。关闭应用功能可移除清单 fences 中的 app 项，并同步部署前后端。

## 6. 验收和复测

### 结构语义完整率

[关系完整性离线验收](relationship-integrity-audit.md)记录了三条固定历史回答的逐图检验。无需重新调用模型。

测试前为每题列出图里必须能看出的对象、关系和状态。一项只有在图中能辨认且表达正确时才记通过。正文提到但图里没画、端点指错、不同图里的同一示例互相矛盾，都不计为通过。分开记录 SVG 编译通过率、结构语义完整率、生成耗时和模型是否采用实例语法。示意数据要说明假设，不应被当作实际观测。

| 试题 | 四项检查 |
| --- | --- |
| 跳表 | 多层索引、底层完整有序序列、跨层身份一致、各层前向指针可读 |
| B+ 树 | 父子指针明确、分裂前后及父分隔键、叶子链可追踪、范围查询路径可追踪 |
| TCP 首部 | 固定字段按线序及正确行列排列、字段位宽和控制位正确、固定头与选项填充及载荷有清楚边界、首部长度示例自洽 |

| 范围 | 结果 |
| --- | --- |
| [后端](../tests/test_chat.py) | 覆盖三种云端格式、本地模型、能力清单、续传、重试、截断、统一提示词与局部修复 |
| [组件浏览器回归](../tests/test_p1.cjs) | 覆盖本地依赖、三维操作、选项卡与折叠、组件修复和长会话按需加载 |
| [SVG 浏览器回归](../tests/test_svg.cjs) | 通过。覆盖渐进图形、图注、无工具栏展示、主题、历史和销毁 |
| [混排浏览器回归](../tests/test_visual.cjs) | 通过。覆盖 iframe 渐进预览、节点复用、脚本延迟启动、未闭合属性、非法输入、CRLF、尾行围栏、历史自动加载、键盘操作、移动视口、本地依赖与实例销毁 |
| 交互状态 | 成员 A 从 10 改为 75，断线、补帧和历史同步后仍为 75。刷新后自动回到 10。重试旧问题产生独立应用，重排后分别保留 10 和 75 |
| 网络与权限 | Chromium 147.0.7727.57 拦截 Fetch、XHR、WebSocket、外部脚本、图片、样式、弹窗、表单和顶层导航。对照测试中仅有子页策略时自身导航到达模拟端点，加入宿主页 frame-src 后该请求被拦截 |

复测使用 Python 项目依赖和开发用 Playwright、Chromium。命令如下。

```sh
python -B -m unittest discover -s tests -v
node tests/test_svg.cjs
node tests/test_visual.cjs
```

浏览器测试使用 [本地路由夹具](../tests/chat_fixture.cjs) 和模拟 SSE。未调用真实收费模型，未验证其他浏览器或低配置设备。模型能否持续输出高质量布局仍需真实对话评估。
