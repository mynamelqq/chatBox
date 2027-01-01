<h1 align="center">
  <img src="web/chatprism.svg" width="112" height="112" alt=""><br>
  chatPrism
</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

**I built a way to render interactive answers like the ones you see in ChatGPT on the web.**

Inspired by [OpenAI’s work on Intelligent UI](https://openai.com/index/how-we-built-intelligent-ui/), I built **chatPrism**, a self-hosted chat platform that works with multiple models. It supports most of the UI components I’ve seen in ChatGPT responses.

**DIL 2.0 is a declarative language for building interfaces with state bindings.** In a single response, the model can write prose in Markdown and use DIL to describe how components fit together and which data they depend on. When you interact with a control, the browser updates only the parts that depend on it.

**A few layouts and a set of reusable components can produce very different interfaces.** When the built-in components can’t cover a task, the model can write HTML, CSS, and JavaScript directly inside `<WebApp>`. The browser runs the resulting page in a sandboxed iframe.

![DIL components fly into place to form eight interfaces. The step indicator follows a lakeside itinerary as you browse the carousel. Turning on email digests updates notification settings. Expanding the reading list reveals the next book club meeting.](docs/chat/composition.svg)

**36 components · 11 chart types · 74 examples with source code**

[Explore the examples](#dil-component-gallery) · [Read the architecture guide](docs/architecture.md) · [Deploy chatPrism](#deployment) · [Read the development story](#how-i-built-chatprism)

### How a response becomes an interface

The browser renders each part of the response as it arrives and handles interactions locally. All models use the same component library. New components can reuse the existing streaming parser and state management system.

<p align="center">
  <a href="docs/architecture.md">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/render-flow-mobile.svg">
      <img src="docs/chat/render-flow.svg" width="800" alt="The model generates Markdown and DIL. The server streams them over SSE, and the browser renders blocks of text and components. User actions update local state and redraw only the affected components. Click for the full architecture guide.">
    </picture>
  </a>
</p>

## DIL component gallery

### Image search in a three-column grid

[![Three search results show a misty forest, a coast at dusk, and sand dunes. Each includes a photographer credit, a title, and notes on composition.](docs/chat/dil-photos-grid.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=photos-grid)

### Charts

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-bar">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-bar.png" width="800">
      <img src="docs/chat/dil-chart-bar.png" width="49%" alt="Stacked bar chart of daily online and in-store orders.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-line">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-line.png" width="800">
      <img src="docs/chat/dil-chart-line.png" width="49%" alt="Line chart of daily visits.">
    </picture>
  </a>
  <br>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-pie">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-pie.png" width="800">
      <img src="docs/chat/dil-chart-pie.png" width="49%" alt="Pie chart showing how time is spent.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=chart-scatter">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-chart-scatter.png" width="800">
      <img src="docs/chat/dil-chart-scatter.png" width="49%" alt="Scatter plot of time spent versus work completed.">
    </picture>
  </a>
</p>

### Animations of a slider-crank mechanism and the TCP three-way handshake

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=crank">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-crank.gif" width="800">
      <img src="docs/chat/dil-crank.gif" width="53%" alt="An orange crank pin rotates around the center. A connecting rod moves the green slider back and forth horizontally.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=tcp-motion">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-handshake.gif" width="800">
      <img src="docs/chat/dil-handshake.gif" width="45%" alt="Three TCP messages travel between client and server in sequence, changing the state at each end.">
    </picture>
  </a>
</p>

### SVG illustrations of Redis memory layout and a mountain landscape

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=memory">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-redis.png" width="800">
      <img src="docs/chat/dil-redis.png" width="51%" alt="Logical layout of robj in a typical 64-bit Redis 7.2 build. The bit fields and refcount each occupy 4 bytes, and ptr occupies 8 bytes.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=distance">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-distance.png" width="800">
      <img src="docs/chat/dil-distance.png" width="47%" alt="Pines in the foreground, a sailboat in the middle distance, and mountains fading into the sky.">
    </picture>
  </a>
</p>

### Card layouts for delivery progress and visitor traffic

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=delivery">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-delivery.png" width="800">
      <img src="docs/chat/dil-delivery.png" width="53%" alt="A summary spans multiple columns above status badges and side-by-side cards tracking acceptance progress.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=visits">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-visits.png" width="800">
      <img src="docs/chat/dil-visits.png" width="45%" alt="Heatmap of simulated visits over five weekdays, with 12 visits at 10 a.m. on Tuesday and 120 at 4 p.m. on Friday.">
    </picture>
  </a>
</p>

### Steps and tabs for release progress and reading plans

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=release-steps">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-release-steps.png" width="800">
      <img src="docs/chat/dil-release-steps.png" width="49%" alt="Release progress shown as vertical steps with timestamps.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=reading">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-reading.png" width="800">
      <img src="docs/chat/dil-reading.png" width="49%" alt="This month’s reading list with tabs, progress bars, and collapsible panels.">
    </picture>
  </a>
</p>

<details>
<summary>More components · Radio buttons, switches, status cards, horizontal steps, and a carousel</summary>

<p align="center">
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=notifications">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-notifications.png" width="800">
      <img src="docs/chat/dil-notifications.png" width="55%" alt="Notification preferences with radio buttons and an email switch.">
    </picture>
  </a>
  <a href="http://127.0.0.1:8000/static/dil-showcase.html?answer=status-cards">
    <picture>
      <source media="(max-width: 640px)" srcset="docs/chat/dil-status-cards.png" width="800">
      <img src="docs/chat/dil-status-cards.png" width="43%" alt="Four status cards for information, success, warning, and failure.">
    </picture>
  </a>
</p>

#### Horizontal steps for creating a photo album

[![Four stages of album production, from photo selection and layout to proofreading and printing.](docs/chat/dil-album-steps.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=album-steps)

#### A carousel for a day trip

[![Activities and locations in chronological order.](docs/chat/dil-outing.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=outing)

</details>

### Interactive pour-over coffee recipe

[![A recipe uses 20 g of coffee and a 1:15 coffee-to-water ratio. With the bloom and first pour checked off, 135 g of water has been added, or 45% of the total. The chart and checklist track all four pours.](docs/chat/dil-coffee.png)](http://127.0.0.1:8000/static/dil-showcase.html?answer=coffee)

### WebApp · Interactive spirograph

[![Sliders adjust the petal count and pen offset. The curve changes from twelve petals to six, expands outward as the pen moves, and returns to its original shape.](docs/chat/dil-webapp-spirograph.gif)](http://127.0.0.1:8000/static/dil-showcase.html?answer=webapp-spirograph)

[Browse all 74 examples](http://127.0.0.1:8000/static/dil-showcase.html)

## What else can chatPrism do?

- **Combine text and visuals.** Mix Markdown, equations, code, and tables with 36 DIL components. Inline SVG supports animation and zooming. The 11 chart types cover trends, distributions, proportions, flows, and more.
- **Respond to input locally.** Controls in the same message can update graphics, readouts, and explanations together. Drag a slider, switch options, or pause a demo without sending another message.
- **Manage conversations.** chatPrism saves conversations and drafts locally. Regenerating an answer replaces it and preserves later messages. When you edit and resend a message, a successful new answer replaces the conversation that followed it. Reopening a conversation rebuilds the interface from the saved response source.
- **Switch models.** Save multiple profiles with different models, endpoints, and API keys, or connect to a local vLLM server. Enable online image search as needed.

> [Explore the rendering architecture →](docs/architecture.md) Follow a response from model output to browser updates, including message segmentation, shared state, the component catalog, targeted repairs, and regression tests.

## Deployment

### 1. Start the server

You’ll need Python 3.10 or later. FastAPI serves the web interface and API on the same port. The frontend uses native ES modules and dependencies included in the repository, so you can run the app without installing Node.js or building the frontend.

This version uses MySQL 8.0 and synchronous SQLAlchemy. Before starting the server, follow the [database setup and migration guide](docs/mysql-phase2.md). Keep the old SQLite file as a migration snapshot. The server stops during startup if the application database or the original encryption key for existing profiles is missing.

**On Windows**, once the database is ready, run [start.cmd](start.cmd). The script checks dependencies, creates a virtual environment and installs dependencies if needed, then starts the server locally on port 8000.

**To start the server manually**, run these commands from the project root.

```bash
python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# On Windows PowerShell, use .\.venv\Scripts\Activate.ps1 instead
python -m pip install -r requirements.txt
python -m uvicorn server:app --host 127.0.0.1 --port 8000
```

1. Open the [component showcase](http://127.0.0.1:8000/static/dil-showcase.html#combined). Try changing the weather or expanding the **DIL source** (DIL 源码) section under any example. You can also [read the showcase source](web/dil-showcase.html).
2. Open the [chat page](http://127.0.0.1:8000/). In **Settings** (设置), enter the API format, base URL, model, and API key. Save your settings and ask a question. If you already run a local inference server, switch to local mode.
3. Try asking “Why can binary search rule out half the remaining items at each step? Let me try it step by step.” You don’t need to know component names. For a text-only answer, just ask for one.

If you deploy elsewhere, replace `http://127.0.0.1:8000` in the local links with your server address.

### 2. Connect a cloud or local model

In Settings, select the API format your provider uses. Support for image input, reasoning effort, and context length varies by provider.

| API | Configuration value |
| --- | --- |
| Anthropic Messages | `anthropic` |
| OpenAI Chat Completions and compatible APIs | `openai` |
| OpenAI Responses | `openai-response` |
| Google Gemini | `gemini` |

Use **Manage API profiles** (管理调用分组) to create profiles or import them in bulk. Switching profiles applies the saved model, API key, base URL, and API format together. The controls below the message box let you switch profiles, toggle local mode, and adjust reasoning effort.

Local mode connects to `http://127.0.0.1:8001/v1`. If you already use vLLM, adapt the model path, GPU memory settings, and service name in [start_vllm.ps1](start_vllm.ps1) to your environment. Set `VLLM_MODEL_NAME` to the model name exposed by the server. If authentication is required, set `VLLM_API_KEY` separately. Local mode bypasses the cloud API key and cloud proxy.

### 3. Configure optional environment variables

Set these variables as needed in the `.env` file at the project root. You can manage everyday model settings in the web interface.

| Variable | Purpose |
| --- | --- |
| `FIRECRAWL_API_KEY` | Enables web search and single-page retrieval through Firecrawl. Leave it blank to hide the web search control. Restart the server after changing it. |
| `SERPER_API_KEY` | Enables web image search for `type="web"` |
| `PEXELS_API_KEY` | Enables stock photo search for `type="stock"` |
| `UPSTREAM_PROXY_URL` | Specifies an HTTP proxy for upstream requests |
| `ANTHROPIC_MAX_TOKENS` | Sets the maximum output tokens per response across all API formats. Defaults to 32,768 |
| `CHAT_PROVIDER_FORMAT`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `ANTHROPIC_API_KEY` | Supply the initial API and model settings on first launch |

Text, SVG, charts, and local interactions work without image search keys. When online image search is enabled, search terms go to the corresponding image provider. These requests leave your machine even when you use a local model.

#### Web search

With Firecrawl configured, the **Web search** (联网搜索) switch appears in the message box when you select an OpenAI Chat Completions or Responses endpoint that supports tool calls. The switch is on by default and applies to all conversations. Turning it off disables both search and single-page retrieval. Built-in local mode, Anthropic, and Gemini continue to work as before.

The model sends search terms or public URLs to Firecrawl’s cloud service as needed and uses the results to answer your question. Each response allows up to six tool calls over at most four rounds. A single search returns up to six pages. Avoid submitting URLs containing keys, login credentials, or private information.

The model receives up to 6,000 characters of body text per page and 16,000 across all pages per response. The total for successful results, including snippets, titles, URLs, and JSON formatting, is capped at 24,000 characters. The server tries to cut long pages at paragraph, line, or sentence boundaries near the limit and flags incomplete content for the model. These limits count characters, not tokens. The server’s `web_done` log entry records total result characters, body text characters, and the number of truncated pages.

Expand **Searched** (已搜索) to see the combined list of unique pages. Hover over a citation or focus it with the keyboard to preview a snippet, or click to open the source. Fetching a URL directly doesn’t display a search notice. Saved answers retain source URLs, titles, and snippets but omit full page text. The browser requests each site’s icon and falls back to its initial if the icon is unavailable.

### 4. Backups and releases

- **Local storage.** chatPrism stores messages, drafts, settings, and API profiles in the `chatprism` MySQL database. It encrypts profile API keys with Fernet using the key in `data/chat.key`. This encryption covers only profile API keys. Protect chat content and images separately.
- **Upgrades and backups.** Keep the database and its matching key file safe in separate locations. You need both to restore profiles. Migration requires encrypted profile keys in the old database. Earlier backups may still contain plaintext keys. After migration, chatPrism writes new messages only to MySQL. Keep `.env` and `data/` out of version control.

By default, the server listens only on localhost. When you use a cloud model, chatPrism sends the necessary conversation context to your chosen provider. Before allowing multiple users to connect, configure access controls and review which conversations and settings they will share.

Run `python package.py` from the repository root to create `dist/chatPrism-release.zip`. The file list in `package.py` determines which application files, showcase assets, and documentation images go into the archive. The archive excludes personal settings, databases, and keys.

## How I built chatPrism

<details>
<summary>From F12 to DIL 2.0</summary>

### I started by opening old chats and pressing F12

I went through my old ChatGPT conversations looking for answers with illustrations, cards, and interactive elements. I opened the browser’s developer tools and used the element picker to see how each piece appeared on the page.

Several things that looked like images turned out to have very different structures. Some had an `<svg>` element. Others were arrangements of text, icons, and HTML containers. Some embedded a small web page in an `<iframe>`. In simulations with buttons and input fields, I could see how HTML, CSS, and JavaScript worked together.

F12 showed me what the browser ultimately rendered. The instructions the model originally received were still a mystery, and the web app didn’t expose its internal system prompt. So I started asking follow-up questions about specific tasks. I’d pick a diagram, a snippet of code, or an interaction and compare the answer with the elements I could inspect on the page. At first, I could only identify a few common ways of displaying content.

### My first version used a code fence for each kind of visual

The idea was simple. The model would label each kind of visual in Markdown, and the frontend would read the fence and dispatch its contents to the corresponding renderer.

| What I wanted to show | Opening fence | What the browser did |
| --- | --- | --- |
| Structure and path diagrams | <code>```svg-render</code> | Validate and draw SVG |
| Cards with images and text, parameter panels | <code>```html-render</code> | Parse layouts and controls |
| Interactive mini apps | <code>```app-render</code> | Run a page in an isolated environment |
| Images from the web | <code>```image-render</code> | Fetch and arrange images by search term |

I got visuals working quickly, but each new format meant another set of properties and rules for the model to learn. **My most expensive test used over 10,000 tokens.**

Layout was an even bigger headache. For a pour-over recipe, I wanted a slider for the coffee dose on the left, a pour checklist on the right, and a line chart underneath. Separate blocks made it hard to share the dose. Putting everything in a mini app meant the model had to write the layout and interaction logic all over again. I just wanted a few elements to work together, yet my first decision had to be which fence would hold the entire answer.

### The turning point was looking at how elements fit together within one answer

I went back to ChatGPT on the web with more questions. Once image search returns results, what decides how to arrange them? Is a label part of the drawing or a separate text component? How do a slider and a chart share a value? [I’ve included the questions and screenshots below.](#what-i-asked-chatgpt-on-the-web)

Then I read OpenAI’s article on [how it built Intelligent UI for ChatGPT](https://openai.com/index/how-we-built-intelligent-ui/). In the interactive demo, reveal the structure and replay the build to watch the source turn into an interface.

<details>
<summary>Watch OpenAI’s demo of switching between a chart and a table in ChatGPT</summary>

<p align="center">
  <a href="https://help.openai.com/en/articles/8437071-data-analysis-with-chatgpt"><img width="620" src="https://images.ctfassets.net/j22is2dtoxu1/lbas_img_YAqHArhfgBWGOEsGu8Lyo5X6PPAvhjhQt5_2-ODwPVQ/2a600ce9583711886e7791dc4a68dd8c/lbas_img_YAqHArhfgBWGOEsGu8Lyo5X6PPAvhjhQt5_2-ODwPVQ.gif" alt="Hover over the interactive chart in ChatGPT to see daily revenue, then switch to a table from the chart menu."></a>
  <br>
  <sub>Interactive chart demo from the <a href="https://help.openai.com/en/articles/8437071-data-analysis-with-chatgpt">OpenAI Help Center</a>.</sub>
</p>

</details>

What stuck with me was that a model could combine basic components using familiar Markdown, JavaScript, and JSX. When I returned to the pour-over recipe, my first question became **which elements need to share the same coffee dose?**

I applied that idea in chatPrism’s DIL 2.0. The prose explains the recipe, the state holds the dose, and the components display values and accept input. While the rest of the answer streams in, the browser tries to reuse existing controls and preserve the values you’ve just set.

<p align="center">
  <img src="docs/chat/reply-source.svg" width="410" alt="Response source. Markdown explains the coffee-to-water ratio. DIL declares the dose and calculates the water amount. JSX-style components bind the slider and readout to those values.">
  <img src="docs/chat/reply-preview.svg" width="410" alt="Rendered preview. Increasing the coffee dose from 20 g to 24 g raises the total water from 300 g to 360 g.">
</p>

In this recipe, increasing the coffee dose from **20 g** to **24 g** raises the water amount from **300 g** to **360 g**. The browser handles the calculation locally, so the model doesn’t need to answer again.

### What I asked ChatGPT on the web

Once, ChatGPT drew a diagram of a Redis data structure for me. When I asked for the corresponding XML, **the colors in the code didn’t match the diagram I’d just seen**. How much of what I saw came from the drawing itself, and how much came from the surrounding interface? I started paying closer attention to that distinction.

I collected six of my follow-up questions about DIL on one page, leaving out the answers so you can follow the thread.

<p align="center">
  <img src="docs/chat/explore-questions.svg" width="680" alt="What is DIL? Do HTML visualizations also use DIL? Which components are available? What would the DIL for this diagram look like? How are image search results arranged? How do you draw interactive components?">
</p>

#### Four original screenshots

I shared the structure I’d seen in developer tools and two HTML source files with ChatGPT. The answer below compares SVG, native HTML components, and interactive apps side by side. It’s easy to see why I initially gave each one its own renderer.

[![Original conversation comparing SVG, native components, and interactive apps based on page elements and two HTML source files.](docs/chat/explore-rendering.png)](docs/chat/explore-rendering.png)

<details>
<summary>Screenshot 2 · Why did the colors in the Redis diagram differ from the XML?</summary>

![Original conversation comparing colors, opacity, and borders in the SVG and XML.](docs/chat/explore-colors.png)

</details>

<details>
<summary>Screenshots 3 and 4 · What is DIL, and which components does it have?</summary>

![Original conversation asking what DIL means and comparing Markdown, HTML, SVG, and JSX.](docs/chat/explore-dil.png)

![When asked about component categories, ChatGPT revises its earlier explanation of the term DIL.](docs/chat/explore-components.png)

</details>

One inconsistency in those answers is worth keeping in view. One response described DIL as a markup language used by ChatGPT. Another pointed out that OpenAI publicly describes its work as **Intelligent UI**. I treated those conversations as design clues. In this README, **DIL 2.0** refers to the protocol implemented by chatPrism. The [architecture guide](docs/architecture.md) explains its syntax and runtime behavior.

</details>
