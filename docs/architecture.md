# chatPrism 渲染架构与 DIL 2.0

[返回项目首页](../README.md) · [运行项目](../README.md#如何部署) · [查看组件图鉴源码](../web/dil-showcase.html)

chatPrism 把一条助手回复作为状态共享的边界。服务端提供模型可用的组件说明，浏览器解析同一份回复源码并处理交互。下面沿一次请求追踪信息的流向。

```mermaid
flowchart TD
    A["组件目录与宿主能力"] --> B["FastAPI · 构建提示词"]
    B --> C["模型 · Markdown 与 DIL"]
    C --> D["服务端 · 接收增量"]
    D -->|SSE| E["浏览器 · 消息分块"]
    D -->|保存源码| F[("MySQL · InnoDB")]
    F -->|历史回放| E
    D -. 静态图片预取 .-> G["图片服务"]
    E --> H["Markdown 渲染"]
    E --> I["DIL 解析与求值"]
    I --> J["按节点键更新界面"]
    J -->|控件事件| K["消息内共享状态"]
    K -->|重算依赖项| I
```

## 一条回答如何渲染

1. **生成说明。** [server.py](../server.py) 读取组件目录和宿主能力，构建各模式的提示词。普通回答在一次生成中混排 Markdown 和 DIL，图形不需要额外一轮模型调用。
2. **流式显示。** `POST /api/chat` 将上游增量统一为 SSE。[分块器](../web/render/protocol.js)区分正文、源码围栏和顶层 DIL，尚未确定边界的末块会随新文本重新解析。
3. **原位更新。** [渲染器](../web/dil/renderer.js)和[运行时](../web/dil/runtime.js)追踪状态依赖，按节点键更新 DOM，尽量保留流式输入期间的值与焦点。遇到暂时不完整的表达式时，可以继续显示上一帧。
4. **保存与修复。** [同步数据库服务](mysql-phase2.md)在 MySQL 中保存回答源码。历史回放和实时回复使用同一渲染入口，重新打开会话时从源码重建组件。临时控件状态不会自动写回原文。组件报错时可针对相应源码区间发起修复，保留其余内容。

DIL 将模型输出视为不可信输入。[表达式解释器](../web/dil/expr.js)使用 Acorn 解析，限制原型访问和执行预算。[SVG 校验器](../web/svg/validate.js)检查元素与属性，[宿主动作](../web/dil/actions.js)限制复制文本、重置作用域等操作。Shadow DOM 用于隔离样式。

旧会话中的 `svg-render`、`html-render`、`chart-render`、`image-render`、`app-render` 和 `three-render` 围栏仍支持回放与局部修复。新回答默认使用 Markdown 和 DIL。组件目录不可用时，系统提示回退到 Markdown。

## DIL 设计

### 为什么要给回答设计一门语言

我想让模型能自由组合图文，又不必每次从头写样式和事件处理。比如上面的光伏实验和手冲配方，内容相差很远，却都可以用滑块、图表和几个读数组合起来。把这些基础组件做好，同一套渲染器就能处理许多事先没有设计过的回答。

这也是我从 [OpenAI 的 Intelligent UI 设计](https://openai.com/zh-Hans-CN/index/how-we-built-intelligent-ui/) 中借鉴的思路。原文介绍了 Markdown、JSX 和 JavaScript 的组合，以及服务端编译器、客户端运行时和跨平台原生渲染器如何协作。

chatPrism 采用了自己的领域特定语言（DSL）和浏览器实现。服务端告诉模型当前能用哪些组件，转发文本并预取资源。浏览器解析 DIL，用受限表达式计算状态，按需更新 DOM。

### 用几行源码连接输入和结果

[首页](../README.md)的配方图解只摘了关键语句。下面是可复制的最小示例，包含滑块范围、状态声明和更新事件。实际回答里的 DIL 独立起行，直接与 Markdown 混排。

```jsx
{@body const [grams, setGrams] = DIL.useState(20)}
{@body const water = grams * 15}
<card gap="md">
  <title>手冲配方</title>
  <slider label="咖啡粉" min={10} max={40} step={1} unit=" g"
          value={grams} onChange={setGrams} showValue />
  <metric label="总注水量" value={water + " g"} />
</card>
```

- **状态**由 `DIL.useState` 声明。同一条回答中，即使两个 DIL 块之间隔了一段 Markdown，也能共享状态。需要隔离时可使用 `<scope>`。
- **派生值**由表达式计算。把 20 克改为 24 克，水量就从 300 克变为 360 克。需要随输入改变的文字也写进组件，普通 Markdown 保持静态。
- **布局和外观**由组件默认值承担。模型可以用 `grid` 声明最小列宽，用 `gap` 控制间距。渲染器负责窄屏换行，并减少卡片内部重复的边框。
- **条件与重复**使用 `{#if}` 和 `{#each}`。需要动画时，可用 `DIL.useTime()` 或 `DIL.useTimeline()` 把时间绑定到 SVG 图元。

### 组件与呈现能力

[组件目录](../web/dil/catalog.json)声明了 33 个组件，分为以下四组。模型按需组合，纯文字回答可以完全不使用组件。

| 类别 | 数量 | 可以做什么 |
| --- | ---: | --- |
| 布局 | 10 | 用行、列、网格、跨列项、卡片和轮播组织信息 |
| 展示 | 8 | 用标题、图注、徽章、Lucide 图标、提示框、指标和进度条表达层次 |
| 控件 | 11 | 通过滑块、分段选择、开关、输入框、标签页和折叠项操作内容 |
| 媒体 | 4 | 用 `svg` 绘图、`Chart` 显示数据、`AsyncImage` 和 `AsyncImageGroup` 加载图片 |

**文字与表格**支持 Markdown、KaTeX 公式和代码高亮。数值列可自动右对齐，显式对齐优先。长表格支持固定表头，还可以展开查看或复制为制表符分隔的文本。

**图形与数据**支持内联 SVG、内置箭头、六种配色主题和放大查看。图表复用本地 ECharts，覆盖折线、柱状、饼图、环形、雷达、散点、热力、桑基、矩形树图、仪表盘和 K 线共 11 种类型。

**图片**支持按检索词异步加载，并以网格或轮播组织多图。配置图片服务后，服务端可以在文本生成期间预取静态图片请求，客户端负责资源调度和去重。

## 从一次拖动看状态更新

以配方里的滑块为例，输入值从 20 变为 24 时，`onChange` 调用 `setGrams`。运行时重新计算依赖 `grams` 的 `water`，渲染器把读数更新为 360 g。其间不需要调用聊天接口。

如果模型还在生成下一段，[分块器](../web/render/protocol.js)会复用边界已确定的前缀，重新判断末块。相邻的 DIL 结构可能合并，所以同一块的起始偏移和节点键需要保持稳定。流结束后会用完整源码重新解析。移除块时释放控制器，移除整条消息时释放共享运行时。

### 组件失败时如何定位

1. 对照助手原文和分块区间，确认出错位置属于顶层 DIL。代码围栏中的示例应保留为代码。
2. 在 [DIL 控制器](../web/dil/renderer.js) 中检查解析诊断、作用域和求值结果，再核对 [DOM 适配器](../web/dil/components.js) 与主题。流式临时补全的标签不写回数据库。
3. 发起局部修复时，浏览器把 UTF-16 偏移换算成 Unicode 码点。服务端校验原始消息和半开区间 `[start, end)`，再替换对应片段。回归时应覆盖 emoji、多个块和截断标签。

### 选择组件说明的详细程度

「设置 → 视觉提示词」决定发给模型的组件说明有多详细。三档使用相同的回答深度原则。

| 模式 | 适用情况 |
| --- | --- |
| `compact`（默认） | 日常对话，包含组件名称和常用属性 |
| `specialized` | 需要更详细的控件和媒体属性 |
| `full` | 调试组件行为，查看完整属性和枚举 |

要检查服务实际生成的提示词，可运行 `python server.py export-prompt --mode compact --stdout`。修改组件目录或环境配置后重启服务，在 [能力接口](http://127.0.0.1:8000/api/capabilities)检查当前可用功能。

## 开发与验证

| 入口 | 说明 |
| --- | --- |
| [组件图鉴源码](../web/dil-showcase.html) | 查看演示数据、DIL 源码和挂载方式 |
| [组件目录](../web/dil/catalog.json) · [默认标签](../web/dil/catalog.js) | 核对标签、属性、枚举与能力 |
| [消息分块](../web/render/protocol.js) · [DIL 解析](../web/dil/parser.js) | 跟踪流式边界与语法 |
| [组件适配](../web/dil/components.js) · [主题样式](../web/dil/theme.css) | 调整控件、响应式布局和视觉层级 |
| [渲染原则](rendering-principles.md) · [视觉渲染说明](visual-rendering.md) | 了解设计背景和历史协议 |

运行浏览器回归需要 Node.js、Playwright 和 Chromium。导入 server.py 不会连接业务库。启动 FastAPI 生命周期时会读取 MySQL 配置，实库测试使用独立的 chatprism_test。

```bash
python -m unittest discover -s tests -p "test_chat.py"
python -m unittest discover -s tests -p "test_dil_server.py"
node tests/test_dil_p0.cjs
node tests/test_dil_p1.cjs
node tests/test_dil.cjs
node tests/test_visual_layout.cjs
```
