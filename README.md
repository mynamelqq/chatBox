# 留白 · 多轮 AI 对话

一个由 FastAPI 同时提供页面和聊天接口的单体应用，支持 Anthropic、OpenAI 兼容接口和 Gemini。只需启动一个 Python 服务，API Key 始终保存在服务端。

会话和消息持久化保存在项目目录的 `data/chat.db` SQLite 数据库中。每个会话可以包含多轮消息，重启服务后仍然保留。

在新对话中首次输入文字或添加图片时，会自动建立会话。未发送的文字和图片作为草稿保存在同一数据库中；切换会话或刷新页面后重新打开该会话，会恢复草稿。

用户和助手消息下方有复制与重试图标。重试会根据该消息对应的用户提问生成一条新回答，保留原有对话内容和未发送草稿。

点击顶部的“设置”或“配置接口”可打开设置抽屉。接口设置同样持久化到 SQLite，包括接口格式、Base URL、模型、API Key 和思考强度。思考强度提供 `low`、`medium`、`high` 三档。

可以为模型与 API Key 建立多个命名分组，在输入框下方直接切换，也可通过设置中的“调用分组”切换。点击“管理分组 · 新建 / 导入”可打开弹窗，新建分组、直接粘贴 JSON 或选择 JSON 文件批量导入，格式为 `[{"name":"工作账号","api_key":"sk-...","model":"模型名","base_url":"https://api.example.com","provider_format":"openai"}]`。已有设置首次启动时会成为“默认分组”。切换分组会同时切换模型、API Key、Base URL 和接口格式。新建与导入时必须提供 base_url，provider_format 默认为 openai。更换协议、主机或端口时需重新填写 API Key。修改当前分组后点击“保存设置”即可更新它。

在设置中打开“使用本地模型”后，聊天会请求本地 vLLM 的 `http://127.0.0.1:8001/v1`。可使用 `start_vllm.ps1` 启动模型服务；当前环境若提示缺少 vLLM 编译扩展或没有 CUDA，需要先安装匹配硬件的 vLLM 版本。

本地请求直连，不使用云端代理或密钥。如本地服务需要认证，可单独配置环境变量 `VLLM_API_KEY`。页面中的模型路径只保存为偏好，实际加载的路径由启动脚本决定。

## 使用界面

助手可在回答中用 `svg-render` 代码块逐步绘制图形。普通 `svg` 代码块保留源码。示例、渲染流程、安全边界和排查方法见 [SVG 渲染组件原理与维护报告](docs/svg-rendering.md)。

新对话的输入框居中，开始聊天后固定在底部。Enter 发送，Shift + Enter 换行。输入框内切换模型分组、本地模式和思考强度会立即保存，对后续请求生效。抽屉中修改地址、密钥等字段后需点击“保存设置”。

桌面右栏显示提问目录。宽度不超过 1200px 时，使用顶部“目录”跳转。宽度不超过 900px 时，点击“历史”查看会话或新建对话。

## 对话与升级

启动时自动为 SQLite 添加消息关联和图片标记。重试会保留所有回答，并在原提问下显示版本。后续上下文取每个问题的最新成功回答，保留后面的其他问答。旧记录没有关联 ID，按此前最近的用户提问归组，无法可靠还原过去跨轮重试的归属。旧图片与完全相同结构的纯文本按图片读取，新消息和草稿用独立字段区分。

所有接口共用 `.env` 中的 `ANTHROPIC_MAX_TOKENS`，默认单次输出额度为 32768 token。修改后重启服务生效。如果模型拒绝该额度，请调低此值。使用固定思考预算的 Anthropic 模型，中、高两档分别最多分配 6144 和 9216 token 用于思考。

上游明确报告长度或上下文达到上限时，应用会保存已收到的正文。可以发送“继续”接着写。如果上下文已满，建议新建会话并贴入末段。连接意外中断或上游报错时，部分文本仅供展开查看，不写入历史。

运行 `python -m unittest discover -s tests -v` 可在临时数据库和模拟上游上执行回归测试。

## 安装与配置

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
```

打开 `.env`，把 `ANTHROPIC_API_KEY` 替换成真实密钥。默认模型为 `claude-sonnet-4-20250514`，也可以通过 `ANTHROPIC_MODEL` 替换成你账号可用的 Anthropic 模型。

默认允许模型生成响应最长等待 180 秒。若使用代理服务响应更慢，可在 `.env` 中增大 `ANTHROPIC_READ_TIMEOUT`；连接超时和读取超时是分开配置的。

## 启动

```powershell
uvicorn server:app --reload --port 8000
```

访问 `http://localhost:8000`。页面和接口来自同一个 Python 服务，不需要 Node.js，也没有跨域配置。

Windows 上也可以双击 `start.cmd`：首次运行会创建虚拟环境并安装依赖，之后直接启动服务。需要先安装 Python 3.10 或更新版本。API Key 可在页面顶部的设置中填写。

## 打包

运行 `python package.py`，生成 `dist/chatBox-release.zip`。压缩包包含启动脚本、服务代码、页面和依赖清单；不会包含本机的 `.env`、`data/chat.db` 或虚拟环境。解压后运行 `start.cmd`，再访问 `http://localhost:8000`。

## 接口

- `GET /`：聊天页面
- `GET /api/health`：健康检查与当前模型
- `POST /api/chat`：接收 `session_id`、`content`、可选的 `images` 或 `retry_of_message_id`，通过 SSE 返回文本和 done 或 error 事件
- `GET /api/sessions`：获取历史会话
- `POST /api/sessions`：创建会话
- `GET /api/sessions/{id}/messages`：获取会话消息
- `GET/PUT /api/sessions/{id}/draft`：读取或保存未发送的文字与图片
- `DELETE /api/sessions/{id}`：删除会话及其消息
