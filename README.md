<h1 align="center">
  <img src="web/chatprism.svg" width="112" height="112" alt=""><br>
  chatPrism
</h1>

**我实现了 ChatGPT 网页版同款的视觉渲染机制！**

受 [OpenAI 的 Intelligent UI 设计](https://openai.com/zh-Hans-CN/index/how-we-built-intelligent-ui/)启发，我做了 **chatPrism**。它支持我在 ChatGPT 回答中见过的大部分 UI 组件，可以自行部署、接入多种模型。

**DIL 2.0 是一种支持状态绑定的声明式界面描述语言。** 模型可以在同一条回复里用 Markdown 写正文，用 DIL 描述组件布局和数据依赖。用户操作控件时，浏览器只更新受影响的部分。

**几种基础布局，一组可复用的组件，就能组合出截然不同的界面。** 如果需求超出了现有组件的能力，模型还可以在 `<WebApp>` 中直接写 HTML、CSS 和 JavaScript，由浏览器在沙箱 iframe 里运行这个小网页。

![DIL 组件依次飞入，组装成八种界面。切换环湖行程的轮播卡片，步骤条同步前进。打开邮件摘要，通知设置随之更新。展开共读书单，查看下次活动安排。](docs/chat/composition.svg)

**36 个组件 · 11 种图表 · 74 个可查看源码的示例**

[看实际效果](#dil-组件展示)　·　[读详细架构](docs/architecture.md)　·　[如何部署](#如何部署)　·　[看探索记录](#我是怎么一步步摸索出来的)

### 一条回复如何变成界面

浏览器边接收边渲染，交互时在本地更新结果。不同模型共用组件库，新增组件可复用流式解析和状态管理。

<p align="center">
  <a href="docs/architecture.md">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/render-flow-mobile.svg">
      <img src="docs/chat/render-flow.svg" width="800" alt="模型输出 Markdown 与 DIL，服务端通过 SSE 逐段传送，浏览器分块渲染正文和组件。用户操作触发本地状态更新，只重绘相关组件。点击查看详细架构。">
    </picture>
  </a>
</p>

## DIL 组件展示

### 图片搜索 · 三列网格

[![图片检索结果按三列排列。雾林、暮色海岸和沙丘各自带有摄影师署名、标题和构图说明。](docs/chat/dil-photos-grid.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=photos-grid)

### Chart 图表

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-bar">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-bar.png" width="800">
      <img src="docs/chat/dil-chart-bar.png" width="49%" alt="堆叠柱状图 · 每日线上与门店订单">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-line">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-line.png" width="800">
      <img src="docs/chat/dil-chart-line.png" width="49%" alt="折线图 · 每日访问量">
    </picture>
  </a>
  <br>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-pie">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-pie.png" width="800">
      <img src="docs/chat/dil-chart-pie.png" width="49%" alt="饼图 · 时间分配">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-scatter">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-scatter.png" width="800">
      <img src="docs/chat/dil-chart-scatter.png" width="49%" alt="散点图 · 时长与完成量">
    </picture>
  </a>
</p>

### 动画 · 曲柄传动与 TCP 三次握手

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=crank">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-crank.gif" width="800">
      <img src="docs/chat/dil-crank.gif" width="53%" alt="曲柄传动实录。橙色销轴绕圆心转动，连杆带动绿色滑块水平往复。">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=tcp-motion">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-handshake.gif" width="800">
      <img src="docs/chat/dil-handshake.gif" width="45%" alt="TCP 三次握手实录。三个报文依次在客户端与服务端之间传递，两端状态随之改变。">
    </picture>
  </a>
</p>

### SVG · Redis 内存布局与山水插画

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=memory">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-redis.png" width="800">
      <img src="docs/chat/dil-redis.png" width="51%" alt="Redis 7.2 典型 64 位构建的 robj 逻辑布局。位域和 refcount 各占 4 字节，ptr 占 8 字节。">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=distance">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-distance.png" width="800">
      <img src="docs/chat/dil-distance.png" width="47%" alt="近景松林、中景帆船与远处逐渐淡入天色的山峦。">
    </picture>
  </a>
</p>

### 卡片布局 · 交付进度与客流热力图

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=delivery">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-delivery.png" width="800">
      <img src="docs/chat/dil-delivery.png" width="53%" alt="跨列摘要、状态徽章与并排的验收进度卡片。">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=visits">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-visits.png" width="800">
      <img src="docs/chat/dil-visits.png" width="45%" alt="五个工作日的模拟入馆热力图，周二 10 时为 12 人次，周五 16 时为 120 人次。">
    </picture>
  </a>
</p>

### 步骤条与标签页 · 发布进度和阅读计划

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=release-steps">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-release-steps.png" width="800">
      <img src="docs/chat/dil-release-steps.png" width="49%" alt="发布进度 · 纵向步骤条与时间标记">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=reading">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-reading.png" width="800">
      <img src="docs/chat/dil-reading.png" width="49%" alt="本月书单 · 标签页、进度条与折叠面板">
    </picture>
  </a>
</p>

<details>
<summary>更多组件 · 单选组、开关、状态卡片、横向步骤条与轮播</summary>

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=notifications">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-notifications.png" width="800">
      <img src="docs/chat/dil-notifications.png" width="55%" alt="消息通知 · 单选组与邮件开关">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=status-cards">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-status-cards.png" width="800">
      <img src="docs/chat/dil-status-cards.png" width="43%" alt="提示、完成、注意与失败四种状态卡片">
    </picture>
  </a>
</p>

#### 横向步骤条 · 相册制作

[![选片、排版、校对、印刷四个阶段](docs/chat/dil-album-steps.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=album-steps)

#### 卡片轮播 · 一日行程

[![按时间排列的活动与地点](docs/chat/dil-outing.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=outing)

</details>

### 交互组件 · 手冲配方

[![20 克咖啡粉，粉水比 1∶15。勾选闷蒸和第一段后已注水 135 克，占总量的 45%。折线图和清单对应四次注水。](docs/chat/dil-coffee.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=coffee)

### WebApp · 几何万花尺

[![几何万花尺实录。鼠标依次拖动花瓣数和笔尖偏移滑块，曲线从十二瓣变为六瓣，随笔尖移动向外展开，最后回到初始形态。](docs/chat/dil-webapp-spirograph.gif)](http://127.0.0.1:8000/static/dil-showcase.html?answer=webapp-spirograph)

[浏览全部 74 个示例](http://127.0.0.1:8000/static/dil-showcase.html)

## chatPrism 还支持什么

- **图文混排**。Markdown、公式、代码和表格可以穿插在 36 个 DIL 组件之间。内联 SVG 支持动画和放大查看，11 种图表覆盖趋势、分布、占比和流向等场景。
- **本地交互**。同一条消息里的控件可以共同驱动图形、读数和说明。拖动参数、切换选项、暂停演示都无需发起新一轮对话。
- **多轮会话**。历史消息和草稿保存在本地。重新生成会覆盖当前回答，保留后续对话。编辑用户消息并发送后，新回答生成成功时会替换该消息之后的对话。重新打开会话时，浏览器用保存的回答源码重建界面。
- **模型切换**。可保存多组模型、接口地址和密钥，也能连接本地 vLLM。联网配图按需开启。

> [深入阅读渲染架构 →](docs/architecture.md)　从模型输出到浏览器更新，查看消息分块、状态共享、组件目录、局部修复与回归测试。

## 如何部署

### Ubuntu 24.04 一键部署与更新

在 Windows 源码目录双击 `deploy.cmd`，输入 SSH 地址（如 `ubuntu@服务器公网IP`）。以后更新代码后再双击一次。也可用下面的命令。电脑需要 Python 3.10+、OpenSSH 的 ssh 和 scp，服务器需支持 SSH 登录、root 或 sudo、systemd，并能访问 Ubuntu 软件源和 PyPI。首次连接请核对主机指纹。上传和安装分两次连接，使用密码时可能需要输入两次。

~~~powershell
python deploy.py --check
python deploy.py ubuntu@服务器公网IP
python deploy.py ubuntu@服务器公网IP open
~~~

最后一条命令建立 SSH 隧道并打开 [聊天页](http://127.0.0.1:18000/)。双击部署成功后也会自动执行这一步，可能再次提示 SSH 密码。保留窗口，首次使用在设置里填写接口和 API Key。按 Ctrl+C 关闭隧道，服务器继续运行。下次只想访问时直接运行最后一条命令。应用没有用户登录保护，默认只监听服务器的 127.0.0.1:8000。云防火墙只需允许你的 SSH 连接。

- 将 `open` 换成 `status` 查看服务状态，换成 `logs` 跟踪日志（部分账户需要在服务器执行 `sudo journalctl -u chatprism -f`）。自定义端口和密钥可追加 `-p 2222 -i 密钥路径`，也支持 SSH 配置别名。设置 Windows 用户环境变量 `CHATPRISM_SSH` 为 SSH 地址后，双击无需再输入地址。
- 脚本从源码按发布清单上传运行文件，不上传本机的 `.env`、聊天记录或密钥。首次部署创建独立账户、虚拟环境、空白数据库和开机自启的单进程服务。遇到已有的非脚本安装目录或同名 systemd 服务文件时会停止，避免覆盖。
- 服务器当前版本在 `/opt/chatPrism/current`，共享配置在 `/opt/chatPrism/.env`。修改图片搜索等环境设置后执行 `sudo systemctl restart chatprism`。模型分组保存在数据库中，请在网页上修改。
- 更新先安装依赖，再停服复制整个数据目录并切换版本。请避开正在生成回答的时段，保持 SSH 连接，预留一份数据和虚拟环境的额外空间。启动或健康检查失败时自动尝试恢复上一版及其更新前的数据。成功后仅保留当前和上一版，旧版快照不能替代异机备份。备份时停服，保存 `/opt/chatPrism/current/data/` 和 `/opt/chatPrism/.env`，再启动服务。

### 1. 启动服务

需要 Python 3.10 或更高版本。FastAPI 在同一个端口提供页面和 API，前端使用原生 ES 模块及仓库内的依赖，运行应用无需安装 Node.js 或执行前端构建。

本版应用使用 SQLite，首次启动自动创建数据库和分组密钥。

**Windows** 用户可运行 [start.cmd](start.cmd)。脚本会检查依赖，必要时创建虚拟环境并安装依赖，然后在本机的 8000 端口启动服务。

**手动启动**时，在项目根目录运行以下命令。

```bash
python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# Windows PowerShell 请改用 .\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m uvicorn server:app --host 127.0.0.1 --port 8000
```

1. 打开 [组件图鉴](http://127.0.0.1:8000/static/dil-showcase.html#combined)，试着切换天气，或展开任一示例下方的「DIL 源码」。也可以直接阅读[图鉴源文件](web/dil-showcase.html)。
2. 打开 [聊天页](http://127.0.0.1:8000/)，在「设置」中填入接口格式、Base URL、模型和 API Key，保存后即可提问。已有本地推理服务时可切换到本地模式。
3. 试着问「二分查找为什么每次都能排除一半？让我一步步试一下」。日常使用无需记住组件名。想只读文字时，也可以直接说明。

如果部署在其他地址，请将本地链接中的 `http://127.0.0.1:8000` 换成自己的服务地址。

### 2. 接入云端或本地模型

在设置中选择与服务商匹配的接口格式。不同服务对图片输入、思考强度和上下文长度的支持可能不同。

| 接口 | 配置值 |
| --- | --- |
| Anthropic Messages | `anthropic` |
| OpenAI Chat Completions 及兼容接口 | `openai` |
| OpenAI Responses | `openai-response` |
| Google Gemini | `gemini` |

「管理调用分组」支持新建和批量导入。每组保存模型、API Key、Base URL 和接口格式，切换时一起生效。输入框下方可以切换分组、本地模式和思考强度。

本地模式连接 `http://127.0.0.1:8001/v1`。已有 vLLM 环境可参考 [start_vllm.ps1](start_vllm.ps1)，按实际环境调整模型路径、显存相关参数及服务名。让 `VLLM_MODEL_NAME` 与服务公开的模型名一致，需要认证时单独配置 `VLLM_API_KEY`。本地模式不使用云端密钥和云端代理。

### 3. 按需配置环境变量

在项目根目录的 `.env` 中按需设置。日常模型配置可直接通过页面管理。

| 变量 | 用途 |
| --- | --- |
| `SERPER_API_KEY` | 启用网页图片检索，供 `type="web"` 使用 |
| `PEXELS_API_KEY` | 启用图库照片检索，供 `type="stock"` 使用 |
| `UPSTREAM_PROXY_URL` | 显式指定上游 HTTP 代理 |
| `ANTHROPIC_MAX_TOKENS` | 各接口共用的单次最大输出额度，默认 32768 |
| `CHAT_PROVIDER_FORMAT`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL`、`ANTHROPIC_API_KEY` | 首次初始化时的接口与模型设置 |

未配置图片密钥时，可继续使用文字、SVG、图表和本地交互。开启联网图片后，检索词会发送给对应图片服务。即使使用本地模型，联网配图也需要外部请求。

### 4. 备份与发布

- **本地存储**使用 SQLite 数据库 `data/chat.db` 保存消息、草稿、设置和调用分组。分组 API Key 通过 Fernet 加密，密钥文件为 `data/chat.key`。这项加密只覆盖分组密钥，聊天内容与图片仍需自行保护。
- **升级与备份**时请妥善保管数据库和匹配的密钥文件，恢复分组需要两者。较早的备份仍可能含明文。请勿提交 `.env` 或 `data/`。

默认只监听本机地址。使用云端模型时，所需对话内容会发送到选定的上游。若需多人访问，请先配置访问控制并评估会话与配置的共享范围。

在源码仓库中运行 `python package.py` 生成 `dist/chatPrism-release.zip`。发布包按 `package.py` 中的文件清单收录应用、组件图鉴和文档配图，不包含个人配置、数据库和密钥。

## 我是怎么一步步摸索出来的

<details>
<summary>展开探索记录 · 从 F12 到 DIL 2.0</summary>

### 第一步，翻出以前的聊天记录，按下 F12

我把以前和 ChatGPT 聊过的内容翻了出来，专挑那些带图、带卡片、能操作的回答。打开浏览器开发者工具，用元素选择器点到对应的位置，看看每一块到底是怎么显示出来的。

看起来都像一张图，点进去却很不一样。有些能直接找到 `<svg>`，有些是由文字、图标和容器排出来的 HTML 元素，还有些用 `<iframe>` 嵌入了一个小网页。遇到能输入、能点击的模拟器，还能看到 HTML、CSS 和 JavaScript 如何配合。

F12 能让我看到浏览器最后渲染了什么，却看不到模型最初收到了什么指令。网页版也没有给出内部系统提示词。于是我换了个问法，把想弄清楚的机制藏进具体任务里，拿一张图、一段代码、一个操作去追问，再对照页面上实际出现的元素。最开始，我只摸清了几种常见的展示形式。

### 第一版，给每种视觉内容分配一个代码围栏

当时我的想法很直接。既然能分辨出几种展示形式，就让模型在 Markdown 里标明类型，前端读到对应的围栏，再交给各自的渲染器。

| 我想显示的内容 | 当时约定的围栏开头 | 浏览器负责的事 |
| --- | --- | --- |
| 结构图、路径图 | <code>```svg-render</code> | 校验并绘制 SVG |
| 图文卡片、参数面板 | <code>```html-render</code> | 解析布局和控件 |
| 可操作的小应用 | <code>```app-render</code> | 在隔离环境中运行页面 |
| 联网图片 | <code>```image-render</code> | 按检索词取图并排列 |

这套方案很快就能出图，但越做越别扭。每增加一种表现形式，我都要再补一套格式、属性和使用规则。**我当时测下来，最高一次消耗了 1 万多个 token。**

更麻烦的是布局。拿一份手冲配方来说，我想把粉量滑块放在左边，注水清单放在右边，再在下面接一张曲线图。分开写，各块很难共享一个粉量值。全塞进一个小应用，模型又得重新写一遍布局和交互逻辑。我明明只想让几个元素配合起来，却得先决定整段回答该装进哪个围栏。

### 转折点，开始研究一条回答内部怎样组合

我又回到网页版继续追问。图片搜索回来后，谁决定它们怎么排列？画面里的字是图的一部分，还是旁边的文本组件？滑块和图表又如何共享一个值？[后面保留了当时的提问和截图。](#我在网页版里追问了什么)

后来读到 OpenAI 的[《我们如何构建 ChatGPT 的智能界面》](https://openai.com/zh-Hans-CN/index/how-we-built-intelligent-ui/)。打开原文，点一下 **「显示结构」**，再点 **「重播构建过程」**，就能看到一条回答从源码到界面的过程。

<details>
<summary>查看 OpenAI 官方演示 · ChatGPT 如何在图表和表格之间切换</summary>

<p align="center">
  <a href="https://help.openai.com/en/articles/8437071-data-analysis-with-chatgpt"><img width="620" src="https://images.ctfassets.net/j22is2dtoxu1/lbas_img_YAqHArhfgBWGOEsGu8Lyo5X6PPAvhjhQt5_2-ODwPVQ/2a600ce9583711886e7791dc4a68dd8c/lbas_img_YAqHArhfgBWGOEsGu8Lyo5X6PPAvhjhQt5_2-ODwPVQ.gif" alt="ChatGPT 中的交互图表。悬停查看每天的收入，再从图表菜单切换到表格视图。"></a>
  <br>
  <sub>ChatGPT 的图表交互演示，来自 <a href="https://help.openai.com/en/articles/8437071-data-analysis-with-chatgpt">OpenAI 帮助中心</a>。</sub>
</p>

</details>

原文里最打动我的地方，是模型可以用熟悉的 Markdown、JavaScript 和 JSX 组合基础组件。再看手冲配方，我首先考虑的就变成了**哪些元素需要共享同一个粉量值**。

我把这个思路用在 chatPrism 的 DIL 2.0 里。正文讲规则，状态保存粉量，组件负责显示和接收输入。后面的内容还在生成时，浏览器会尽量复用已有控件，保留刚刚调好的数值。

<p align="center">
  <img src="docs/chat/reply-source.svg" width="410" alt="回复源码节选。Markdown 解释粉水比，DIL 声明咖啡粉用量并计算水量，JSX 风格组件绑定滑块和读数。">
  <img src="docs/chat/reply-preview.svg" width="410" alt="渲染效果示意。咖啡粉从 20 克调到 24 克，总注水量从 300 克变为 360 克。">
</p>

同一份手冲配方，把咖啡粉从 **20 克**调到 **24 克**，注水量就从 **300 克**变成 **360 克**。这次计算发生在浏览器里，模型不用重新回答。

### 我在网页版里追问了什么

有一次，ChatGPT 给我画了一张 Redis 结构图。我让它给出对应的 XML，结果发现，**代码里的颜色和刚才看到的图对不上**。屏幕上的效果有多少写在图里，又有多少来自外面的界面？我开始留意这个区别。

我把那段时间围绕 DIL 的六次追问整理到同一页，省略了中间的回答，方便顺着问题看下去。

<p align="center">
  <img src="docs/chat/explore-questions.svg" width="680" alt="六次追问的整理图。什么是 DIL？写 HTML 做可视化也用 DIL 吗？有哪些组件？这张图的 DIL 是什么样的？图片搜索结果如何布局？交互组件怎么画？">
</p>

#### 当时的四张原始截图

我把开发者工具里看到的结构和两份 HTML 源码拿去讨论。下面这次回答把 SVG、原生 HTML 组件和交互应用并排列了出来，正好能看出我最初为什么会想到分开渲染。

[![网页对话原图。根据页面元素与两份 HTML 源码讨论 SVG、原生组件和交互应用。](docs/chat/explore-rendering.png)](docs/chat/explore-rendering.png)

<details>
<summary>原图 2 · Redis 图里的颜色为什么和 XML 对不上？</summary>

![网页对话原图。对照 SVG 与 XML 中的颜色、透明度和边框。](docs/chat/explore-colors.png)

</details>

<details>
<summary>原图 3、4 · 什么是 DIL？DIL 有哪些组件？</summary>

![网页对话原图。询问 DIL 的含义，并比较 Markdown、HTML、SVG 和 JSX。](docs/chat/explore-dil.png)

![网页对话原图。追问组件分类时，回答又对 DIL 这个名称作了修正。](docs/chat/explore-components.png)

</details>

这几次回答里还有个值得保留的矛盾。一次回答把 DIL 说成 ChatGPT 使用的标记语言，另一次又提醒我，OpenAI 公开介绍的是 **Intelligent UI**。我把这些对话当作设计线索。本文所说的 **DIL 2.0** 指的是 chatPrism 实现的协议，具体语法和运行方式可以在[架构文档](docs/architecture.md)里查看。

</details>
