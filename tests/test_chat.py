"""Run with python -m unittest discover -s tests. Never import the working database."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import uuid
import unittest
from unittest.mock import patch

import httpx
from cryptography.fernet import Fernet


class ChatTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Keep the shared in-memory database alive across db_connection calls.
        connect = sqlite3.connect
        uri = f"file:{uuid.uuid4().hex}?mode=memory&cache=shared"
        keeper = connect(uri, uri=True)
        self.addCleanup(keeper.close)
        db = patch.object(sqlite3, "connect", lambda path: connect(uri, uri=True))
        db.start()
        self.addCleanup(db.stop)
        path = Path(__file__).resolve().parents[1] / "server.py"
        key_path = path.parent / "data" / "chat.key"
        read_bytes = Path.read_bytes
        master_key = Fernet.generate_key()

        def read_test_key(file):
            if file == key_path:
                return master_key
            return read_bytes(file)

        key_file = patch.object(Path, "read_bytes", read_test_key)
        key_file.start()
        self.addCleanup(key_file.stop)
        spec = importlib.util.spec_from_file_location("test_app", path)
        self.app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, ANTHROPIC_API_KEY="cloud-test", VLLM_API_KEY="", ANTHROPIC_MAX_TOKENS="32768",
                        ANTHROPIC_BASE_URL="https://example.invalid", CHAT_PROVIDER_FORMAT="openai",
                        FIRECRAWL_API_KEY="", UPSTREAM_PROXY_URL="http://proxy.invalid"), patch("dotenv.load_dotenv"), patch.object(Path, "mkdir"):
            spec.loader.exec_module(self.app)
        self.app.DATA_DIR = path.parent
        self.sid = (await self.app.create_session())["id"]
        self.requests = []
        self.options = []
        self.answer = "ok"
        self.frames = None

    def upstream(self, request):
        self.requests.append(request)
        chunks = self.frames or [{"choices": [{"delta": {"content": self.answer}}]}, "[DONE]"]
        body = "".join("data: " + (c if isinstance(c, str) else json.dumps(c)) + "\n\n" for c in chunks)
        return httpx.Response(200, text=body)

    async def send(self, text="", retry=None, images=None, repair=None, edit=False):
        client = httpx.AsyncClient

        def factory(**kwargs):
            self.options.append(kwargs)
            return client(transport=httpx.MockTransport(self.upstream))

        with patch.object(httpx, "AsyncClient", factory):
            stream = await self.app.chat(self.app.ChatRequest(
                session_id=self.sid, content=text, retry_of_message_id=retry, images=images or [], repair=repair,
                edit_message=edit))
            return "".join([frame async for frame in stream.body_iterator])

    def history(self):
        items = json.loads(self.requests[-1].content)["messages"]
        self.assertEqual(items[0], {"role": "system", "content": self.app.BASE_PROMPT})
        return [item["content"] for item in items[1:]]

    def test_visual_catalog(self):
        s = self.app
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        prompt = s.visual_instructions(catalog)
        self.assertIn("DIL 2.0", s.BASE_PROMPT)
        self.assertNotIn("three-render", s.BASE_PROMPT)
        self.assertIn("three-render", s.REPAIR_PROMPTS["three"])
        self.assertIn("DIL 2.0", s.REPAIR_PROMPTS["dil"])
        # Include image search instructions in the prompt budget.
        with patch.dict(os.environ, PEXELS_API_KEY="stock-test", SERPER_API_KEY="web-test"):
            enabled, _ = s.load_contracts()
        dil_catalog = s.load_dil_catalog()
        self.assertIn(s.SVG_DESIGN, prompt)
        self.assertIn(s.SVG_STYLE, prompt)
        self.assertEqual(set(s.CHAT_CONTRACTS), {"compact"})
        self.assertTrue(s.CHAT_CONTRACTS["compact"].startswith("你是 Intelligent UI Assistant。"))
        self.assertTrue(s.CHAT_CONTRACTS["compact"].startswith(s.RESPONSE_GUIDE))
        self.assertIn(s.build_visual_contract(dil_catalog), s.CHAT_CONTRACTS["compact"])
        self.assertIn(s.DIL_SVG_GUIDE, s.CHAT_CONTRACTS["compact"])
        self.assertNotIn("面试", s.CHAT_CONTRACTS["compact"])
        self.assertLessEqual(len(enabled["compact"]), 5100)
        self.assertLessEqual(len(s.CHAT_CONTRACTS["compact"]), 5100)
        self.assertIn("Props schema:", s.REPAIR_PROMPTS["dil"])
        for value in [*catalog["fences"].values(), *catalog["html"]["attributes"].values(),
                      *catalog["app"]["libs"], *catalog["app"]["theme"], *catalog["app"]["utilities"],
                      *catalog["chart"]["types"], *catalog["three"]["shapes"]]:
            self.assertIn(value, prompt)
        self.assertEqual(prompt.count(s.SVG_INSTRUCTIONS), 1)
        del catalog["app"]["libs"]["echarts"]
        self.assertNotIn("echarts", s.visual_instructions(catalog))
        del catalog["fences"]["app"]
        self.assertNotIn("app-render", s.visual_instructions(catalog))

    async def test_image_routing(self):
        client = httpx.AsyncClient
        def upstream(req):
            self.requests.append(req)
            if req.url.host == "api.pexels.com":
                self.assertEqual(req.headers["Authorization"], "photo-key")
                self.assertEqual(req.url.params["per_page"], "5")
                return httpx.Response(200, json={"photos": [{"src": {"medium": "https://images.pexels.com/a"},
                    "url": "https://pexels.com/a", "photographer": "Alice"}]})
            self.assertEqual(str(req.url), "https://google.serper.dev/images")
            self.assertEqual(req.headers["X-API-KEY"], "web-key")
            self.assertEqual(json.loads(req.content), {"q": "Christmas gift box", "num": 5})
            return httpx.Response(200, json={"images": [
                {"thumbnailUrl": "javascript:bad", "link": "https://example.com"},
                {"thumbnailUrl": "https://example.com/a", "imageUrl": "https://example.com/full", "link": "https://example.com/gift"},
                {"thumbnailUrl": "https://example.com/b", "imageUrl": "javascript:bad", "link": "https://example.com/other"}]})

        path = "/api/images/search"
        body = {"query": "Christmas gift box", "count": 5, "type": "stock"}
        async with client(transport=httpx.ASGITransport(app=self.app.app), base_url="http://test") as api:
            with patch.dict(os.environ, PEXELS_API_KEY="photo-key", SERPER_API_KEY=""), \
                    patch.object(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(upstream))):
                self.assertIn("stock", self.app.load_prompts()[0])
                self.assertNotIn("web=", self.app.load_prompts()[0])
                self.assertNotIn("软件截图", self.app.load_prompts()[0])
                for _ in range(2):
                    res = await api.post(path, json=body)
                    self.assertEqual(res.json()["images"][0]["credit"], "Pexels · Alice")
                body["type"] = "web"
                self.assertEqual((await api.post(path, json=body)).status_code, 503)
                os.environ["SERPER_API_KEY"] = "web-key"
                self.assertIn("web=", self.app.load_prompts()[0])
                for prompt in self.app.load_contracts()[0].values():
                    self.assertIn("软件截图", prompt)
                    self.assertIn("<AsyncImage", prompt)
                    self.assertNotIn("EACH deep-dive subsection", prompt)
                    self.assertNotIn("绿植", prompt)
                    self.assertIn("![](url)", prompt)
                    self.assertNotIn("DevTools", prompt)
                    self.assertNotIn("Chrome", prompt)
                res = await api.post(path, json=body)
                first, other = res.json()["images"]
                self.assertEqual(first["credit"], "example.com")
                self.assertEqual(first["original"], "https://example.com/full")
                self.assertNotIn("original", other)
                self.app.validate_gallery({"items": [dict(body, query=str(i), count=12) for i in range(20)]})
                with self.assertRaises(ValueError):
                    self.app.validate_gallery({"items": []})
                for invalid in ({"type": "unknown"}, {"count": 0}, {"query": "  "}):
                    self.assertEqual((await api.post(path, json=body | invalid)).status_code, 422)
                self.assertEqual(len(self.requests), 2)

    def test_general_visual_policy(self):
        s = self.app
        for prompt in s.CHAT_CONTRACTS.values():
            self.assertNotRegex(prompt, "[├└│─]")
            self.assertIn("字符画", prompt)
            self.assertIn("Mermaid", prompt)
            self.assertIn("纯文字", prompt)
            self.assertIn("窄屏", prompt)
            self.assertIn("candlestick", prompt)
            self.assertIn("画空间、结构、路径、过程或比例", prompt)
            self.assertIn("不能则用正文或表格", prompt)
            self.assertIn("省去组件", prompt)
            self.assertEqual(prompt.count(s.SVG_CHOICE_GUIDE), 1)
            self.assertNotRegex(prompt, r"多画图|另画细节|每节配图|每节一图|每个章节都|至少.{0,3}张图")
            self.assertLess(prompt.index(s.MEDIA_GUIDE), prompt.index("DIL 2.0"))
            self.assertEqual(prompt.count(s.RESPONSE_CHECK), 1)
            for topic in ("时序图", "TCP", "JVM", "面试", "DevTools", "Chrome", "pinout", "motherboard"):
                self.assertNotIn(topic, prompt)
        self.assertIn("@keyframes", s.REPAIR_PROMPTS["html"])
        self.assertIn("inline ES2022 <script>", s.REPAIR_PROMPTS["html"])

    def test_inline_composition_is_separate_from_legacy_fences_and_repair(self):
        s = self.app
        with patch.object(s, "load_dil_catalog", return_value={}):
            fallback, repairs = s.load_contracts()
        self.assertNotIn("dil", repairs)
        for mode, prompt in s.CHAT_CONTRACTS.items():
            with self.subTest(mode=mode):
                self.assertIn("DIL 2.0", prompt)
                self.assertNotIn("DIL 2.0", fallback[mode])
                self.assertNotIn(s.MEDIA_GUIDE, fallback[mode])
                self.assertNotIn("-render", prompt)
                self.assertNotIn("-render", fallback[mode])
                for kind, repair in repairs.items():
                    self.assertIn(f"{kind}-render", repair)
                    self.assertNotIn(f"{kind}-render", prompt)
        for prompt in s.REPAIR_PROMPTS.values():
            self.assertNotIn(s.MEDIA_GUIDE, prompt)
            self.assertNotIn(s.SVG_CHOICE_GUIDE, prompt)
            self.assertNotIn(s.KNOWLEDGE_DEVELOPMENT_GUIDE, prompt)

    def test_missing_legacy_catalog_does_not_disable_dil(self):
        s = self.app
        read_text = Path.read_text
        legacy = s.WEB_DIR / "render/catalog.json"

        def read_current(path, *args, **kwargs):
            if path == legacy:
                raise FileNotFoundError(path)
            return read_text(path, *args, **kwargs)

        with patch.object(Path, "read_text", read_current), self.assertLogs(s.logger, level="WARNING"):
            prompts, repairs = s.load_contracts()
        self.assertEqual(prompts, s.CHAT_CONTRACTS)
        self.assertEqual(repairs, {"dil": s.REPAIR_PROMPTS["dil"]})

    def test_prompt_capabilities_and_template_regressions(self):
        s = self.app
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        for stock, web in (("", ""), ("key", ""), ("", "key"), ("key", "key")):
            with self.subTest(stock=bool(stock), web=bool(web)), patch.dict(
                os.environ, PEXELS_API_KEY=stock, SERPER_API_KEY=web
            ):
                modes, repairs = s.load_contracts()
                self.assertEqual("image" in repairs, bool(stock or web))
                for mode, prompt in modes.items():
                    self.assertEqual("stock=" in prompt, bool(stock))
                    self.assertEqual("web=" in prompt, bool(web))
                    self.assertEqual("软件截图" in prompt, bool(web))
                    self.assertEqual("<AsyncImage " in prompt, bool(stock or web))
                    self.assertNotIn("Reserve searches", prompt)
                    self.assertNotIn("unique searches/answer", prompt)
                    self.assertNotIn("1–6 items", prompt)
                    for forced in ("separate `image-render` row", "regroup earlier photos", "each main option its own item",
                                   "Use single for detail", "checkable lists with live progress"):
                        self.assertNotIn(forced, prompt)
                    if web and stock:
                        self.assertLess(prompt.index("web="), prompt.index("stock="))
                    if web:
                        self.assertIn(s.SVG_CHOICE_GUIDE, prompt)
                        self.assertNotIn("motherboard", prompt.lower())
                    self.assertEqual("不要声称看过搜索结果" in prompt, bool(stock or web))
                    for forced in ("include BOTH", "live 0/N", "layout=list", "per English query",
                                   "Treat a bare topic as", "give each core mechanism a subsection"):
                        self.assertNotIn(forced, prompt)
        is_file = Path.is_file
        with patch.object(Path, "is_file", lambda path: path.name != "acorn.js" and is_file(path)):
            modes, repairs = s.load_contracts()
        self.assertNotIn("app", repairs)
        for prompt in modes.values():
            self.assertNotIn("app-render", prompt)
            self.assertNotIn(s.INTERACTION_GUIDE, prompt)
            self.assertIn(s.RESPONSE_CHECK, prompt)

    def test_fallback_keeps_answer_policy_without_unavailable_components(self):
        s = self.app
        with patch.object(Path, "read_text", side_effect=OSError("missing catalog")), \
                self.assertLogs(s.logger, level="WARNING"):
            modes, repairs = s.load_contracts()
        self.assertEqual(repairs, {})
        prompt = modes["compact"]
        self.assertIn(s.RESPONSE_GUIDE, prompt)
        self.assertIn(s.FORMAT_GUIDE, prompt)
        self.assertNotIn(s.DIL_SVG_GUIDE, prompt)
        self.assertIn(s.RESPONSE_CHECK, prompt)
        for unavailable in (s.INTERACTION_GUIDE, "image-render", "app-render", "three-render", "html-render"):
            self.assertNotIn(unavailable, prompt)

    def test_layout_choices_are_not_worked_examples(self):
        s = self.app
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        with patch.dict(os.environ, PEXELS_API_KEY="stock-test", SERPER_API_KEY="web-test"):
            modes, repairs = s.load_contracts()
        self.assertEqual(set(repairs), set(catalog["fences"]) | {"dil"})
        for name, prompt in {**modes, **repairs}.items():
            with self.subTest(name=name):
                # Syntax only. Never seed a subject, a drawing or a filled-in layout.
                self.assertEqual(s.component_counts(prompt), {})
                if name in modes:
                    self.assertIn(s.DIL_SVG_GUIDE, prompt)
                    self.assertNotIn('<native viewBox', prompt)
                    self.assertNotIn('<strip>', prompt)
                for template in (catalog["html"]["example"], catalog["app"]["example"],
                                 '<section', 'data-ui="comparison"', 'comparison>section',
                                 'main.ui-panel.ui-stack', '月销量', '圆锥与球', '每人30元',
                                 '"layout":"list"', '通常3–5节', '优先水平', '0 0 520 260', '0 0 340 270'):
                    self.assertNotIn(template, prompt)
                if name in modes:
                    self.assertIn("目标边界", prompt)
                    self.assertIn("var(--svg-blue-fill)", prompt)
                else:
                    self.assertIn("preserving the original layout", prompt)
                    self.assertNotIn(s.SVG_DIRECTION, prompt)
                if name == "image":
                    for layout in ("single", "list", "row", "grid", "hero", "masonry", "carousel"):
                        self.assertIn(layout, prompt)
        self.assertIn("No script/", repairs["svg"])
        self.assertIn("No inline events", repairs["app"])
        self.assertIn("objects", repairs["three"])

    def test_answer_depth_is_independent_of_visual_mode(self):
        s = self.app
        for mode, prompt in s.CHAT_CONTRACTS.items():
            with self.subTest(mode=mode):
                self.assertIn(s.KNOWLEDGE_DEVELOPMENT_GUIDE, prompt)
                self.assertIn("读者背景", prompt)
                self.assertIn("运作原理", prompt)
                self.assertIn("设计取舍", prompt)
                self.assertIn("例子", prompt)
                self.assertIn("事实、推断和示例", prompt)
                self.assertNotIn("uiTimeline", prompt)
                self.assertNotIn("发动机", prompt)
                self.assertNotIn("redis", prompt.lower())
                self.assertNotIn("明确小问题", prompt)
                self.assertNotIn("MySQL", prompt)
                self.assertNotIn("InnoDB", prompt)

    async def test_illustrations_use_one_generation_with_shared_prompt(self):
        s = self.app
        self.answer = "正文\n\n```svg-render\n<svg viewBox=\"0 0 640 100\"><title>示意</title></svg>\n```\n" * 3
        for mode in ("compact", "full"):
            s.runtime_settings["visual_mode"] = mode
            for question in ("讲解内部结构和变化过程", "怎样辨认外观？", "展示一下动画效果", "只用文字回答"):
                with self.subTest(mode=mode, question=question):
                    self.sid = (await s.create_session())["id"]
                    before = len(self.requests)
                    await self.send(question)
                    self.assertEqual(len(self.requests), before + 1)
                    payload = json.loads(self.requests[-1].content)
                    self.assertTrue(payload["stream"])
                    self.assertEqual(payload["messages"], [
                        {"role": "system", "content": s.BASE_PROMPT},
                        {"role": "user", "content": question},
                    ])

    async def test_legacy_visual_settings_keep_one_generation(self):
        s = self.app
        s.runtime_settings["visual_mode"] = "auto"
        updated = await s.quick_settings(s.QuickSettings(two_stage_svg=True))
        self.assertFalse(updated.two_stage_svg)
        self.assertEqual(updated.visual_mode, "compact")
        self.answer = '正文\n```svg-render\n<diagram><node>A</node></diagram>\n```\n结尾'
        client = httpx.AsyncClient
        with patch.object(httpx, "AsyncClient", lambda **_: client(transport=httpx.MockTransport(self.upstream))):
            stream = await s.chat(s.ChatRequest(session_id=self.sid, content="解释内部结构",
                                                visual_mode="auto", two_stage_svg=True))
            frames = "".join([frame async for frame in stream.body_iterator])
        self.assertIn("event: done", frames)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.history(), ["解释内部结构"])
        self.assertEqual((await s.session_messages(self.sid))[-1]["content"], self.answer)

    async def test_legacy_visual_modes_always_use_compact(self):
        s = self.app
        self.assertIn(s.APP_LAYOUT, s.REPAIR_PROMPTS["app"])
        self.assertIn("uiSteps(", s.REPAIR_PROMPTS["app"])
        self.assertIn("ui-actions", s.REPAIR_PROMPTS["app"])
        self.assertIn("ui-reset", s.REPAIR_PROMPTS["app"])
        self.assertNotIn('type="checkbox" checked', s.BASE_PROMPT)
        for key in s.SVG_COMPACT_KEYS:
            self.assertIn(s.SVG_RULES[key], s.REPAIR_PROMPTS["svg"])
        for mode in ("compact", "specialized", "full"):
            saved = await s.update_settings(s.SettingsUpdate(visual_mode=mode, provider_format="openai",
                base_url=s.runtime_settings["base_url"], model=s.runtime_settings["model"]))
            self.assertEqual(saved.visual_mode, "compact")
            self.assertNotIn("visual_mode", s.runtime_settings)
            await self.send("同一问题")
            prompt = json.loads(self.requests[-1].content)["messages"][0]["content"]
            self.assertEqual(prompt, s.BASE_PROMPT)
            self.assertTrue(prompt.startswith(s.RESPONSE_GUIDE))
            self.assertEqual(prompt.count("简体中文"), 1)
            self.assertNotIn("three-render", prompt)
            self.assertNotIn("Controls and media:", prompt)
            self.assertNotIn("Props schema:", prompt)

    def test_closed_component_counts(self):
        example = "````markdown\n```svg-render\n<svg/>\n```\n````\n"
        card = "~~~html-render\r\n<p>正文</p>\r\n~~~\r\n"
        text = example + card * 2 + "```chart-render\n{}\n```\n"
        partial = "```app-render\n<main>"
        self.assertEqual(self.app.component_counts(text + partial), {"html":2, "chart":1})
        repair = self.app.ComponentRepair(start=len(text), kind="app", reason="未闭合")
        self.assertEqual(self.app.component_span(text + partial, repair)[2], "<main>")

    def test_response_metrics_separate_prose_code_and_components(self):
        code = "~~~text\nroot\n └── leaf\n~~~"
        example = "````markdown\n```svg-render\n<svg/>\n```\n````"
        diagram = "~~~svg-render\r\n<svg/>\r\n~~~"
        partial = "```app-render\n<html>"
        answer = "\n".join(["正文", code, example, diagram, partial])
        self.assertEqual(self.app.response_metrics(answer), {
            "component_fences":{"svg":1}, "tree_blocks":1, "text_blocks":1, "prose_chars":6,
            "code_chars":len(code + example), "component_chars":len(diagram + partial)
        })

    def test_text_fences_distinct_from_commands_and_nested_examples(self):
        answer = "\n".join([
            "~~~\nplain\n~~~", "``` TXT\ntext\n```", "~~~PlainText\r\nvalue\r\n~~~",
            "```bash\necho hello\n```", "````markdown\n```text\nexample\n```\n````",
        ])
        metrics = self.app.response_metrics(answer)
        self.assertEqual(metrics["text_blocks"], 3)
        self.assertEqual(metrics["tree_blocks"], 0)

    def test_svg_alternate_close_preserves_following_blocks(self):
        repair = self.app.ComponentRepair(start=0, kind="svg", reason="格式")
        for closing in ("", "\r\n~~~"):
            first = "~~~svg-render\r\n<svg>\r\n</svg-render>" + closing
            text = first + "\r\n正文\r\n~~~app-render\r\n<main/>\r\n~~~"
            self.assertEqual(self.app.component_counts(text), {"svg": 1, "app": 1})
            _, stop, source = self.app.component_span(text, repair)
            self.assertEqual(text[stop:].strip().splitlines()[0], "正文")
            self.assertEqual(source.strip(), "<svg>\r\n</svg-render>")
        self.assertEqual(self.app.component_counts("~~~app-render\n</svg-render>"), {})

    def test_visual_id_survives_repair(self):
        for kind, old, new in [
            ("chart", '{"id":"usage"}', '{"series":[{"data":[1]}]}'),
            ("image", '{"id":"usage"}', '{"type":"web","query":"ocean"}'),
            ("svg", '<svg id="usage"></svg>', '<svg viewBox="0 0 10 10"></svg>'),
        ]:
            result = self.app.repaired_answer(old, (0,len(old),old), kind, f"~~~{kind}-render\n{new}\n~~~")
            self.assertIn('"usage"', result)

    def test_visual_catalog_fallback(self):
        for invalid in ("", "null", '{"fences":{}}'):
            with patch.object(Path, "read_text", return_value=invalid):
                prompt, repairs = self.app.load_prompts()
                self.assertEqual(repairs, {})
                self.assertIn(self.app.RESPONSE_GUIDE, prompt)
                self.assertIn(self.app.FORMAT_GUIDE, prompt)
                self.assertNotIn("app-render", prompt)

    async def test_same_rendering_guidance_for_every_conversation(self):
        s = self.app
        for question in ("你好", "为什么地球会有四季？", "How do these parts work together?",
                         "只用文字回答", "做个三维交互应用", "继续调整", "画一张折线图"):
            with self.subTest(question=question):
                await self.send(question)
                messages = json.loads(self.requests[-1].content)["messages"]
                self.assertEqual(messages[0], {"role": "system", "content": s.BASE_PROMPT})
                self.assertEqual(messages[-1]["content"], question)
        self.assertIn("简体中文", s.BASE_PROMPT)
        self.assertIn("图注和控件", s.BASE_PROMPT)
        self.assertIn("纯文字", s.BASE_PROMPT)
        self.assertIn("viewBox", s.BASE_PROMPT)

    async def test_component_repair(self):
        s = self.app
        prefix = "📊 保留\n~~~html-render\n<p>保留</p>\n~~~\n"
        bad = "~~~chart-render\n{}\n~~~"
        self.answer = prefix + bad + "\n结尾"
        await self.send("做图表")
        original = (await s.session_messages(self.sid))[-1]
        repair = {"kind":"chart", "start":len(prefix), "reason":"缺少序列"}
        self.answer = '~~~chart-render\n{"type":"bar","labels":["A"],"series":[{"data":[1]}]}\n~~~'
        self.assertIn("event: done", await self.send(retry=original["id"], repair=repair))
        messages = await s.session_messages(self.sid)
        self.assertEqual(messages[-1]["content"], prefix + self.answer + "\n结尾")
        self.assertEqual(messages[-2]["content"], original["content"])
        history = json.loads(self.requests[-1].content)["messages"]
        self.assertEqual(len(history), 2)
        self.assertEqual(history[0]["content"], s.REPAIR_PROMPTS["chart"])
        self.assertNotIn("保留", history[-1]["content"])
        self.assertIn("缺少序列", history[-1]["content"])
        self.answer = bad + "\n~~~app-render\n1\n~~~"
        self.assertIn("event: error", await self.send(retry=original["id"], repair=repair))
        self.assertEqual(await s.session_messages(self.sid), messages)

    async def test_stop_cancels_upstream_and_saves_partial_answer(self):
        s = self.app
        rid = uuid.uuid4()
        args = dict(session_id=self.sid, request_id=rid)
        partial = "已生成的正文\n<Dil"
        closed = asyncio.Event()

        class SlowUpstream(httpx.AsyncByteStream):
            async def __aiter__(self):
                chunk = {"choices": [{"delta": {"content": partial}}]}
                yield f"data: {json.dumps(chunk)}\n\n".encode()
                await asyncio.Event().wait()

            async def aclose(self):
                closed.set()

        client = httpx.AsyncClient
        transport = httpx.MockTransport(lambda _: httpx.Response(200, stream=SlowUpstream()))
        async with client(transport=httpx.ASGITransport(app=s.app), base_url="http://test") as api:
            with patch.object(httpx, "AsyncClient", lambda **kw: client(transport=transport)):
                response = await s.chat(s.ChatRequest(**args, content="生成正文"))
                frames = response.body_iterator
                self.assertEqual(json.loads((await asyncio.wait_for(anext(frames), 2))[6:])["text"], partial)
                self.assertEqual((await api.post(f"/api/chat/wrong-session/{rid}/stop")).status_code, 404)
                for _ in range(2):
                    self.assertEqual((await api.post(f"/api/chat/{self.sid}/{rid}/stop")).status_code, 200)
                terminal = 'event: done\ndata: {"cancelled":true}\n\n'
                self.assertEqual(await asyncio.wait_for(anext(frames), 2), terminal)
                with self.assertRaises(StopAsyncIteration):
                    await anext(frames)
                self.assertTrue(closed.is_set())
                resumed = await s.chat(s.ChatRequest(**args, resume_from=1))
                self.assertEqual([frame async for frame in resumed.body_iterator], [terminal])
        messages = await s.session_messages(self.sid)
        self.assertEqual([m["content"] for m in messages], ["生成正文", partial])
        self.assertEqual(messages[-1]["reply_to"], messages[0]["id"])

    async def test_stop_before_producer_starts_leaves_only_question(self):
        s = self.app
        rid = uuid.uuid4()
        with patch.object(httpx, "AsyncClient", side_effect=AssertionError("upstream must not start")):
            response = await s.chat(s.ChatRequest(session_id=self.sid, request_id=rid, content="立即停止"))
            await s.stop_chat(self.sid, rid)
            self.assertEqual([frame async for frame in response.body_iterator],
                             ['event: done\ndata: {"cancelled":true}\n\n'])
        self.assertEqual([m["content"] for m in await s.session_messages(self.sid)], ["立即停止"])

    async def test_resume_svg_without_repeating_generation(self):
        s = self.app
        parts = ["```svg-render\n<svg ", 'viewBox="0 0 20 20"><circle r="5"/></svg>\n```']
        self.frames = [{"choices": [{"delta": {"content": part}}]} for part in parts] + ["[DONE]"]
        rid = uuid.uuid4()
        args = dict(session_id=self.sid, request_id=rid)
        client = httpx.AsyncClient
        with patch.object(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(self.upstream))):
            response = await s.chat(s.ChatRequest(**args, content="draw"))
            first = await anext(response.body_iterator)
            self.assertEqual(json.loads(first[6:])["text"], parts[0])
            await response.body_iterator.aclose()
            resumed = await s.chat(s.ChatRequest(**args, resume_from=1))
            frames = [frame async for frame in resumed.body_iterator]
            self.assertEqual(json.loads(frames[0][6:])["text"], parts[1])
            self.assertEqual(frames[1:], ["event: done\ndata: {}\n\n"])
            last = await s.chat(s.ChatRequest(**args, resume_from=2))
            self.assertEqual([frame async for frame in last.body_iterator], frames[1:])
            for sid, cursor in [(self.sid, 99), ("other", 0)]:
                with self.assertRaises(s.HTTPException) as error:
                    await s.chat(s.ChatRequest(session_id=sid, request_id=rid, resume_from=cursor))
                self.assertEqual(error.exception.status_code, 410)
            with self.assertRaises(s.HTTPException) as error:
                await s.chat(s.ChatRequest(**args, content="draw"))
            self.assertEqual(error.exception.status_code, 409)
            s.expire_stream((self.sid, rid), s.streams[(self.sid, rid)])
            with self.assertRaises(s.HTTPException):
                await s.chat(s.ChatRequest(**args, resume_from=0))
        self.assertEqual(len(self.requests), 1)
        self.assertEqual([m["content"] for m in await s.session_messages(self.sid)], ["draw", "".join(parts)])

    async def test_web_settings_and_isolation(self):
        s = self.app
        self.assertFalse(s.settings_view().web_available)
        await self.send("no key")
        self.assertNotIn("tools", json.loads(self.requests[-1].content))
        s.FIRECRAWL_API_KEY = "test-firecrawl"
        self.assertTrue(s.settings_view().web_available)
        self.assertTrue(s.settings_view().web_enabled)
        self.assertNotIn(s.FIRECRAWL_API_KEY, s.settings_view().model_dump_json())
        await s.quick_settings(s.QuickSettings(web_enabled=False))
        s.runtime_settings["web_enabled"] = True
        s.initialize_database()
        self.assertFalse(s.settings_view().web_enabled)
        await self.send("offline")
        self.assertNotIn("tools", json.loads(self.requests[-1].content))
        await s.quick_settings(s.QuickSettings(web_enabled=True, local_enabled=True))
        self.assertFalse(s.settings_view().web_available)
        await self.send("local")
        self.assertNotIn("tools", json.loads(self.requests[-1].content))
        for fmt in ("anthropic", "gemini"):
            s.runtime_settings.update(provider_format=fmt, local_enabled=False)
            self.assertFalse(s.settings_view().web_available)

    async def test_web_search_replay_and_scrape(self):
        s = self.app
        s.FIRECRAWL_API_KEY = "test-firecrawl"
        args = dict(session_id=self.sid, request_id=uuid.uuid4())
        url = "https://example.org/doc"
        answer = "资料 [[web:1]]"
        models = []

        def mock(req):
            data = json.loads(req.content)
            if req.url.host == "api.firecrawl.dev":
                self.assertEqual(req.headers["authorization"], "Bearer test-firecrawl")
                if req.url.path == "/v2/search":
                    self.assertEqual(data["sources"], ["web"])
                    result = {"web": [{"title": "文档", "url": url + "#heading", "description": "摘要"},
                                      {"url": url}, {"url": "javascript:bad()"}]}
                    if data["query"] == "second":
                        result["web"].append({"url": "https://example.org/another"})
                else:
                    self.assertEqual(req.url.path, "/v2/scrape")
                    self.assertEqual(data["url"], url)
                    result = {"markdown": "article content"}
                return httpx.Response(200, json={"success": True, "data": result})
            self.assertEqual(req.headers["authorization"], "Bearer cloud-test")
            models.append(data)
            if len(models) == 1:
                self.assertEqual([x["function"]["name"] for x in data["tools"]], ["web_search", "web_scrape"])
                self.frames = [
                    {"choices": [{"delta": {"tool_calls": [
                        {"index": 0, "id": "a", "function": {"name": "web_search", "arguments": '{"query":"'}},
                        {"index": 1, "id": "b", "function": {"name": "web_search", "arguments": '{"query":"second"}'}}
                    ]}}]},
                    {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": 'first"}'}}]},
                                  "finish_reason": "tool_calls"}]}]
            elif len(models) == 2:
                self.assertEqual([m["tool_call_id"] for m in data["messages"][-2:]], ["a", "b"])
                self.frames = [{"choices": [{"delta": {"tool_calls": [{"id": "c", "index": 0,
                    "function": {"name": "web_scrape", "arguments": json.dumps({"url": url})}}]},
                    "finish_reason": "tool_calls"}]}]
            else:
                self.assertIn("article content", data["messages"][-1]["content"])
                self.frames = [{"choices": [{"delta": {"content": answer}, "finish_reason": "stop"}]}]
            return self.upstream(req)

        client = httpx.AsyncClient
        with patch.object(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(mock))):
            response = await s.chat(s.ChatRequest(**args, content="search"))
            frames = [frame async for frame in response.body_iterator]
            resume = await s.chat(s.ChatRequest(**args, resume_from=1))
            self.assertEqual([frame async for frame in resume.body_iterator], frames[1:])
        self.assertEqual(len(models), 3)
        self.assertTrue(frames[-1].startswith("event: done"), frames)
        self.assertEqual(len(frames), 4)
        self.assertNotIn("article content", "".join(frames))
        sources = json.loads(frames[1][6:])["web"]["sources"]
        self.assertEqual([x["url"] for x in sources], [url, "https://example.org/another"])
        s.FIRECRAWL_API_KEY = ""
        stored = (await s.session_messages(self.sid))[-1]
        self.assertEqual(stored["web"]["sources"], sources)
        self.assertEqual(stored["content"], answer)
        self.frames = None
        await self.send(retry=stored["id"])
        self.assertNotIn("web", (await s.session_messages(self.sid))[-1])

    async def test_web_responses_direct_read(self):
        s = self.app
        s.FIRECRAWL_API_KEY = "test-firecrawl"
        s.runtime_settings["provider_format"] = "openai-response"
        call = {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "web_scrape", "arguments": ""}
        reasoning = {"type": "reasoning", "id": "rs_1", "summary": []}
        self.frames = [{"type": "response.output_item.done", "output_index": 0, "item": reasoning},
                       {"type": "response.output_item.added", "output_index": 1, "item": call},
                       {"type": "response.function_call_arguments.delta", "output_index": 1, "delta": '{"url":'},
                       {"type": "response.function_call_arguments.delta", "output_index": 1, "delta": '"https://example.org/"}'},
                       {"type": "response.completed"}]
        upstream = self.upstream

        def mock(req):
            if req.url.host == "api.firecrawl.dev":
                self.assertEqual(req.url.path, "/v2/scrape")
                return httpx.Response(200, json={"success": True, "data": {"markdown": "secret page text"}})
            data = json.loads(req.content)
            self.assertEqual(data["tools"][1]["name"], "web_scrape")
            if self.requests:
                self.assertEqual(data["input"][-3], reasoning)
                self.assertEqual(data["input"][-1]["call_id"], "call_1")
                self.assertEqual(data["input"][-1]["type"], "function_call_output")
                self.assertIn("secret page text", data["input"][-1]["output"])
                self.frames = [{"type": "response.output_text.delta", "delta": "summary"},
                               {"type": "response.completed"}]
            return upstream(req)

        with patch.object(self, "upstream", mock):
            result = await self.send("summarize")
        self.assertIn("event: done", result)
        self.assertNotIn("secret page text", result)
        self.assertIsNone((await s.session_messages(self.sid))[-1]["web"]["search"])

    async def test_web_scrape_truncation_and_turn_limit(self):
        tools = self.app.web_tools
        turn = tools.WebTurn("unused")
        limit = tools.MAX_PAGE_CHARS
        first = "甲" * (limit - 200) + "。"
        pages = ["简短正文", first + "\n\n" + "后文" * limit, "乙" * limit, "丙" * limit]
        with patch.object(turn, "fetch", side_effect=[{"markdown": text} for text in pages]) as fetch:
            results = [await turn.execute(None, "web_scrape", json.dumps({"url": f"https://example.org/{i}"}))
                       for i in range(5)]
        self.assertEqual(fetch.call_count, 4)
        self.assertEqual(results[0]["markdown"], pages[0])
        self.assertEqual(results[1]["markdown"], first)
        self.assertEqual(results[2]["markdown"], pages[2])
        self.assertEqual([r["truncated"] for r in results[:4]], [False, True, False, True])
        self.assertEqual(turn.truncated_pages, 2)
        self.assertEqual(sum(len(r["markdown"]) for r in results[:4]), tools.MAX_TURN_PAGE_CHARS)
        self.assertIn("error", results[4])
        self.assertIsNone(turn.metadata()["search"])
        self.assertNotIn("markdown", str(turn.metadata()))

    async def test_web_combined_result_budget_for_both_protocols(self):
        tools = self.app.web_tools
        for responses in (False, True):
            turn = tools.WebTurn("unused")
            model = {"input": []} if responses else {"messages": []}
            adapter = tools.ToolRound(responses)
            hits = [{"url": f"https://example.org/{i}/" + "x" * 1800,
                     "description": "长摘要" * 200} for i in range(6)]
            with patch.object(turn, "fetch", side_effect=[{"web": hits}, {"markdown": '引"\\文' * 5000},
                                                        {"markdown": "🙂" * 9000}]) as fetch:
                search = await turn.execute(None, "web_search", '{"query":"test"}')
                self.assertEqual(len(search["results"]), 6)
                adapter.append_result(model, {"call_id":"s"}, search)
                for i in range(2):
                    result = await turn.execute(None, "web_scrape", json.dumps({"url": hits[i]["url"]}))
                    adapter.append_result(model, {"call_id":str(i)}, result)
                    if turn.exhausted:
                        break
                self.assertTrue(turn.exhausted)
                self.assertTrue(result["truncated"])
                self.assertLess(len(result["markdown"]), tools.MAX_PAGE_CHARS)
                count = fetch.call_count
                self.assertIn("error", await turn.execute(None, "web_search", '{"query":"again"}'))
                self.assertEqual(fetch.call_count, count)
            outputs = ([item["output"] for item in model["input"]] if responses
                       else [item["content"] for item in model["messages"]])
            self.assertEqual(sum(map(len, outputs)), tools.MAX_RESULT_CHARS - turn.result_chars)
            self.assertLessEqual(sum(map(len, outputs)), tools.MAX_RESULT_CHARS)
            self.assertEqual(json.loads(outputs[-1]), result)

    async def test_web_search_budget_preserves_ui_and_complete_urls(self):
        tools = self.app.web_tools
        turn = tools.WebTurn("unused")
        turn.result_chars = 800
        hits = [{"url": f"https://example.org/{i}", "description": "摘" * 300} for i in range(6)]
        with patch.object(turn, "fetch", return_value={"web": hits}):
            result = await turn.execute(None, "web_search", '{"query":"test"}')
        self.assertTrue(result["truncated"])
        self.assertTrue(turn.exhausted)
        self.assertLessEqual(len(tools.result_json(result)), 800)
        self.assertEqual(len(turn.metadata()["sources"]), 6)
        self.assertEqual(result["results"][0]["url"], hits[0]["url"])
        self.assertLess(len(result["results"]), 6)

    async def test_web_limits_and_failure(self):
        tools = self.app.web_tools
        turn = tools.WebTurn("private-key")
        for url in ("file:///tmp/a", "https://localhost", "http://127.0.0.1", "http://[::1]",
                    "http://192.168.1.1", "https://user:pwd@example.com", "https://0x7f000001"):
            self.assertIsNone(tools.public_url(url))
        with patch.object(turn, "fetch", side_effect=httpx.ReadTimeout("private-key")) as fetch:
            invalid = await turn.execute(None, "web_scrape", '{"url":"http://localhost"}')
            self.assertIn("error", invalid)
            fetch.assert_not_called()
            for _ in range(10):
                result = await turn.execute(None, "web_search", '{"query":"web"}')
                self.assertNotIn("private-key", str(result))
            self.assertEqual(fetch.call_count, tools.MAX_CALLS - 1)
            self.assertEqual(turn.metadata()["search"], "failed")

    async def test_web_gateway_rejection_uses_plain_chat(self):
        self.app.FIRECRAWL_API_KEY = "test-firecrawl"
        original = self.upstream

        def mock(req):
            if "tools" in json.loads(req.content):
                return httpx.Response(400, json={"error": {"message": "Tools are not supported"}})
            return original(req)

        with patch.object(self, "upstream", mock):
            response = await self.send("hello")
        self.assertIn("本次回答未联网", response)
        self.assertIn("event: done", response)
        self.assertEqual(self.history(), ["hello"])
        self.assertTrue(self.app.settings_view().web_enabled)

    async def test_web_repair_preserves_sources_without_tools(self):
        s = self.app
        s.FIRECRAWL_API_KEY = "test-firecrawl"
        prefix = "📌 数据 [[web:1]]\n"
        self.answer = prefix + "~~~chart-render\n{}\n~~~"
        await self.send("chart")
        original = (await s.session_messages(self.sid))[-1]
        web = {"search":"ok", "sources":[{"id":1, "url":"https://example.org/", "searched":True}]}
        with s.db_connection() as db:
            db.execute("UPDATE messages SET web_metadata=? WHERE id=?", (json.dumps(web), original["id"]))
        self.answer = '~~~chart-render\n{"type":"bar","labels":["A"],"series":[{"data":[1]}]}\n~~~'
        result = await self.send(retry=original["id"], repair={"kind":"chart","start":len(prefix),"reason":"empty"})
        self.assertIn("event: done",result)
        self.assertNotIn("tools",json.loads(self.requests[-1].content))
        repaired = (await s.session_messages(self.sid))[-1]
        self.assertEqual(repaired["content"],prefix+self.answer)
        self.assertEqual(repaired["web"],web)

    async def test_web_responses_completed_and_budget(self):
        s = self.app
        s.FIRECRAWL_API_KEY = "test-firecrawl"
        s.runtime_settings["provider_format"] = "openai-response"
        upstream = self.upstream
        calls = []

        def mock(req):
            if req.url.host == "api.firecrawl.dev":
                calls.append(req)
                return httpx.Response(200, json={"success":True,"data":{"web":[{"url":"https://example.org"}]}})
            if len(self.requests) < s.web_tools.MAX_ROUNDS:
                self.frames = [{"type":"response.completed","response":{"output":[{
                    "type":"function_call", "name":"web_search", "arguments":'{"query":"example"}',
                    "call_id":f"search_{len(self.requests)}"}]}}]
            else:
                self.assertNotIn("tools", json.loads(req.content))
                self.frames = [{"type":"response.output_text.delta","delta":"完成 [[web:1]]"},
                               {"type":"response.completed"}]
            return upstream(req)

        with patch.object(self, "upstream", mock):
            response = await self.send("search")
        self.assertEqual(len(calls),1)
        self.assertIn("event: done", response)
        self.assertEqual(response.count('"web":'),1)
        rows = await s.session_messages(self.sid)
        self.assertEqual(len(rows[-1]["web"]["sources"]),1)
        s.FIRECRAWL_API_KEY = ""
        s.runtime_settings["provider_format"] = "openai"
        self.frames = None
        await self.send("follow-up")
        self.assertIn("https://example.org/",self.history()[-2])
        self.assertNotIn("[[web:",self.history()[-2])

    async def test_local_isolation(self):
        self.app.runtime_settings["local_enabled"] = True
        self.assertIn("event: done", await self.send("local"))
        self.assertEqual(self.history(), ["local"])
        self.assertIsNone(self.options[-1]["proxy"])
        self.assertNotIn("authorization", self.requests[-1].headers)
        self.assertEqual(self.requests[-1].url.host, "127.0.0.1")
        self.app.LOCAL_API_KEY = "local-test"
        await self.send("again")
        self.assertEqual(self.requests[-1].headers["authorization"], "Bearer local-test")
        self.app.runtime_settings["local_enabled"] = False
        await self.send("cloud")
        self.assertEqual(self.requests[-1].headers["authorization"], "Bearer cloud-test")
        self.assertEqual(self.options[-1]["proxy"], "http://proxy.invalid")

    async def test_toolbar_preferences(self):
        s = self.app
        await s.quick_settings(s.QuickSettings(local_enabled=True))
        settings = await s.quick_settings(s.QuickSettings(thinking_level="high"))
        self.assertTrue(settings.local_enabled)
        self.assertEqual(settings.local_model_name, s.LOCAL_MODEL_NAME)
        self.assertEqual(s.runtime_settings["api_key"], "cloud-test")
        profile = await s.create_profile(s.ProfileCreate(
            name="second", api_key="second-key", model="second-model", base_url="https://second.invalid"))
        settings = await s.activate_profile(profile.id, cloud=True)
        self.assertFalse(settings.local_enabled)
        s.initialize_database()
        self.assertFalse(s.runtime_settings["local_enabled"])
        self.assertEqual(s.runtime_settings["thinking_level"], "high")
        self.assertEqual(s.runtime_settings["api_key"], "second-key")

    async def test_migrate_plaintext_profile_keys_and_keep_active_profile(self):
        s = self.app
        with s.db_connection() as db:
            db.execute("UPDATE api_profiles SET api_key = 'old-default-key' WHERE id = 'default'")
            db.execute(
                "INSERT INTO api_profiles VALUES (?, ?, ?, ?, ?, ?)",
                ("work", "工作", "legacy-work-key", "work-model", "https://example.invalid", "openai"),
            )
            db.execute("INSERT INTO settings VALUES ('api_key', 'legacy-copy')")
            db.execute("UPDATE settings SET value = 'work' WHERE key = 'active_profile_id'")

        s.initialize_database()
        self.assertEqual(s.runtime_settings["api_key"], "legacy-work-key")
        self.assertEqual([(p.id, p.name, p.active) for p in await s.list_profiles()],
                         [("default", "默认分组", False), ("work", "工作", True)])
        await self.send("use migrated key")
        self.assertEqual(self.requests[-1].headers["Authorization"], "Bearer legacy-work-key")

        def stored_keys():
            with s.db_connection() as db:
                self.assertIsNone(db.execute(
                    "SELECT value FROM settings WHERE key IN ('api_key', 'profile_key_cleanup_pending')"
                ).fetchone())
                return dict(db.execute("SELECT id, api_key FROM api_profiles"))

        migrated = stored_keys()
        self.assertTrue(all(isinstance(token, bytes) for token in migrated.values()))
        s.initialize_database()
        self.assertEqual(stored_keys(), migrated)
        await s.activate_profile("default")
        self.assertEqual(s.runtime_settings["api_key"], "old-default-key")
        await s.update_settings(s.SettingsUpdate(model="edited", base_url="https://example.invalid",
                                                provider_format="openai", api_key="updated-key"))
        created = await s.create_profile(s.ProfileCreate(
            name="new", model="new", api_key="new-key", base_url="https://example.invalid",
        ))
        self.assertTrue(all(isinstance(token, bytes) for token in stored_keys().values()))
        s.initialize_database()
        self.assertEqual(s.runtime_settings["api_key"], "updated-key")
        await s.activate_profile(created.id)
        self.assertEqual(s.runtime_settings["api_key"], "new-key")

    async def test_migrate_settings_only_key_into_default_profile(self):
        s = self.app
        with s.db_connection() as db:
            db.execute("DELETE FROM api_profiles")
            db.execute("INSERT INTO settings VALUES ('api_key', 'settings-only-key')")
        s.initialize_database()
        self.assertEqual(s.runtime_settings["api_key"], "settings-only-key")
        with s.db_connection() as db:
            self.assertIsNone(db.execute("SELECT value FROM settings WHERE key = 'api_key'").fetchone())
            self.assertIsInstance(db.execute("SELECT api_key FROM api_profiles").fetchone()[0], bytes)

    async def test_missing_or_wrong_master_key_preserves_existing_ciphertext(self):
        s = self.app
        with s.db_connection() as db:
            original = db.execute("SELECT api_key FROM api_profiles").fetchone()[0]
        with patch.object(Path, "read_bytes", side_effect=FileNotFoundError):
            with self.assertRaisesRegex(RuntimeError, "请恢复原密钥文件"):
                s.initialize_database()
        with patch.object(Path, "read_bytes", return_value=Fernet.generate_key()):
            with self.assertRaisesRegex(RuntimeError, "无法解密分组 API Key"):
                s.initialize_database()
        with s.db_connection() as db:
            self.assertEqual(db.execute("SELECT api_key FROM api_profiles").fetchone()[0], original)

    async def test_delete_profile_by_id(self):
        s = self.app
        active, other = [await s.create_profile(s.ProfileCreate(
            name=name, model=name, base_url="http://localhost:3788/v1"
        )) for name in ("first", "second")]
        await s.activate_profile(active.id, cloud=True)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=s.app), base_url="http://test") as api:
            self.assertEqual((await api.delete("/api/profiles/" + other.id)).status_code, 200)
            self.assertEqual(s.runtime_settings["active_profile_id"], active.id)
            self.assertEqual(s.runtime_settings["model"], active.model)
            self.assertEqual((await api.delete("/api/profiles/" + other.id)).status_code, 404)
            self.assertEqual((await api.delete("/api/profiles/" + active.id)).status_code, 200)
            self.assertEqual((await api.delete("/api/profiles/default")).status_code, 400)
        self.assertEqual([p.id for p in await s.list_profiles() if p.active], ["default"])
        with s.db_connection() as db:
            self.assertEqual(db.execute("SELECT value FROM settings WHERE key='active_profile_id'").fetchone()[0], "default")

    async def test_loopback_profile(self):
        s = self.app
        s.runtime_settings["local_enabled"] = True
        profile = await s.create_profile(s.ProfileCreate(name="local", model="demo", base_url="localhost:3788/v1"))
        await s.activate_profile(profile.id, cloud=True)
        self.assertIn("event: done", await self.send("hello"))
        req = self.requests[-1]
        self.assertEqual(str(req.url), "http://localhost:3788/v1/chat/completions")
        self.assertNotIn("authorization", req.headers)
        self.assertIsNone(self.options[-1]["proxy"])
        self.assertNotIn("reasoning_effort", json.loads(req.content))
        self.assertNotIn("chat_template_kwargs", json.loads(req.content))
        with self.assertRaises(s.HTTPException):
            await s.create_profile(s.ProfileCreate(name="remote", model="demo", base_url="https://localhost.example/v1"))

    async def test_origin_change(self):
        s = self.app
        with self.assertRaises(s.HTTPException):
            await s.create_profile(s.ProfileCreate(name="n", model="m", api_key="test"))
        change = s.SettingsUpdate(model="m", base_url="https://other.invalid", provider_format="openai")
        with self.assertRaises(s.HTTPException):
            await s.update_settings(change)
        self.assertEqual(s.runtime_settings["base_url"], "https://example.invalid")
        change.api_key = "replacement"
        await s.update_settings(change)
        self.assertEqual(s.runtime_settings["api_key"], "replacement")

    async def test_retry_old_and_retry_again(self):
        s = self.app
        for question in ("A", "B"):
            self.answer = question + "1"
            await self.send(question)
        first = (await s.session_messages(self.sid))[1]
        self.answer = "A2"
        await self.send(retry=first["id"])
        self.assertEqual(self.history(), ["A"])
        rows = await s.session_messages(self.sid)
        self.assertEqual([m["content"] for m in rows], ["A", "A2", "B", "B1"])
        self.assertEqual(rows[1]["id"], first["id"])
        self.answer = "A3"
        await self.send(retry=rows[1]["id"])
        self.assertEqual(self.history(), ["A"])
        await self.send("C")
        self.assertEqual(self.history(), ["A", "A3", "B", "B1", "C"])

    async def test_edit_message_replaces_tail_only_on_success(self):
        for question in ("A", "B", "C"):
            self.answer = question + "1"
            await self.send(question)
        before = await self.app.session_messages(self.sid)
        question_id = before[2]["id"]
        self.answer = ""
        self.assertIn("event: error", await self.send("D", retry=question_id, edit=True))
        self.assertEqual(await self.app.session_messages(self.sid), before)
        self.answer = "D1"
        self.assertIn("event: done", await self.send("D", retry=question_id, edit=True))
        self.assertEqual(self.history(), ["A", "A1", "D"])
        rows = await self.app.session_messages(self.sid)
        self.assertEqual([row["content"] for row in rows], ["A", "A1", "D", "D1"])
        self.assertEqual(rows[-1]["reply_to"], question_id)

    async def test_whitespace_only_stream(self):
        self.answer = " \r\n\t"
        result = await self.send("test")
        self.assertIn("event: error", result)
        self.assertNotIn("event: done", result)
        with self.app.db_connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM messages WHERE role='assistant'").fetchone()[0], 0)

    async def test_gateway_error(self):
        self.upstream = lambda request: httpx.Response(500, headers={"x-request-id": "req_test"}, json={
            "reason": "MODEL_NOT_AVAILABLE", "message": "model not available",
            "metadata": {"reason": "model: xai/grok-4.6 not available"},
        })
        with patch.object(self.app, "MAX_PROVIDER_ATTEMPTS", 1):
            result = await self.send("Hi")
        for value in ("event: error", "无法使用该模型", "xai/grok-4.6", "500", "req_test"):
            self.assertIn(value, result)
        self.assertNotIn("event: done", result)
        nested = httpx.Response(401, json={"error": {"message": "invalid cloud-test"}})
        self.assertIn("invalid ***", self.app.upstream_error_detail(nested, "cloud-test"))

    async def test_streams(self):
        samples = {
            "openai": ({"choices": [{"delta": {"content": "hello"}}]},
                       {"choices": [{"finish_reason": "length"}]}, "[DONE]"),
            "openai-response": ({"type": "response.output_text.delta", "delta": "hello"},
                                {"type": "response.incomplete", "response": {"incomplete_details": {"reason": "max_output_tokens"}}},
                                {"type": "response.completed", "response": {"status": "completed"}}),
            "anthropic": ({"type": "content_block_delta", "delta": {"text": "hello"}},
                          {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}},
                          {"type": "message_stop"}),
            "gemini": ({"candidates": [{"content": {"parts": [{"text": "hello"}]}}]},
                       {"candidates": [{"finishReason": "MAX_TOKENS"}]},
                       {"candidates": [{"finishReason": "STOP"}]}),
        }
        for provider, (start, limit, end) in samples.items():
            self.app.runtime_settings["provider_format"] = provider
            for frames in ([start], [limit, end], [start, {"error": {"message": "bad"}}, end], [start, "bad json", end]):
                with self.subTest(provider=provider, frames=frames):
                    self.frames = frames
                    result = await self.send("question")
                    self.assertIn("event: error", result)
                    self.assertNotIn("event: done", result)
                    self.assertEqual((await self.app.session_messages(self.sid))[-1]["role"], "user")
            self.frames = [start, limit, end]
            result = await self.send("long question")
            self.assertIn("event: done", result)
            self.assertIn("已保存部分回答", result)
            self.assertEqual((await self.app.session_messages(self.sid))[-1]["content"], "hello")
            self.frames = [start, end]
            self.assertIn("event: done", await self.send("question"))
            self.assertEqual((await self.app.session_messages(self.sid))[-1]["content"], "hello")
            payload = json.loads(self.requests[-1].content)
            if provider == "gemini":
                instruction = payload["systemInstruction"]["parts"][0]["text"]
            elif provider == "anthropic":
                instruction = payload["system"]
            elif provider == "openai-response":
                instruction = payload["instructions"]
            else:
                instruction = payload["messages"][0]["content"]
            self.assertIn("DIL 2.0", instruction)
            self.assertEqual(instruction, self.app.BASE_PROMPT)
            instruction = self.app.REPAIR_PROMPTS["svg"]
            for token in ('viewBox', 'x y w h', 'standalone standard <svg>', 'shared grid', '*caption*'):
                self.assertIn(token, instruction)
            self.assertNotIn("fill-opacity=", instruction)
            self.assertNotIn("font-size=", instruction)

    async def test_context_window_preserves_turns_and_storage(self):
        await self.send("old")
        await self.send("recent")
        upstream = self.upstream
        def count_or_chat(request):
            if request.url.path.endswith("/responses/input_tokens"):
                items = json.loads(request.content)["input"]
                self.assertEqual(items[0]["content"], self.app.BASE_PROMPT)
                return httpx.Response(200, json={"input_tokens": 201000 if len(items) > 4 else 190000})
            return upstream(request)

        self.upstream = count_or_chat
        question = "x" * 200000
        self.assertIn("最早的 1 轮", await self.send(question))
        self.assertEqual(self.history(), ["recent", "ok", question])
        self.assertEqual(json.loads(self.requests[-1].content)["max_tokens"], 32768)
        self.assertEqual(len(await self.app.session_messages(self.sid)), 6)

    async def test_context_boundary_by_provider(self):
        s = self.app
        question = "问" * 70000
        for provider, local, suffix, field in [
            ("anthropic", False, "/messages/count_tokens", "input_tokens"),
            ("gemini", False, ":countTokens", "totalTokens"),
            ("openai-response", False, "/responses/input_tokens", "input_tokens"),
            ("openai", True, "/tokenize", "count"),
        ]:
            self.sid = (await s.create_session())["id"]
            s.runtime_settings.update(provider_format=provider, local_enabled=local, thinking_level="high")
            upstream = ChatTests.upstream
            def count_or_chat(request):
                if request.url.path.endswith(suffix):
                    self.assertIn(question, request.content.decode())
                    return httpx.Response(200, json={field: 200000})
                return upstream(self, request)

            self.upstream = count_or_chat
            self.frames = {
                "anthropic": [{"type": "content_block_delta", "delta": {"text": "ok"}}, {"type": "message_stop"}],
                "gemini": [{"candidates": [{"content": {"parts": [{"text": "ok"}]}, "finishReason": "STOP"}]}],
                "openai-response": [{"type": "response.output_text.delta", "delta": "ok"},
                                    {"type": "response.completed", "response": {"status": "completed"}}],
            }.get(provider)
            self.assertIn("event: done", await self.send(question))
            payload = json.loads(self.requests[-1].content)
            if provider == "gemini":
                self.assertEqual(payload["generationConfig"]["maxOutputTokens"], 32768)
            elif provider == "openai-response":
                self.assertEqual(payload["max_output_tokens"], 32768)
            else:
                self.assertEqual(payload["max_tokens"], 32768)
            if provider == "anthropic":
                self.assertEqual(payload["thinking"]["budget_tokens"], 9216)

    async def test_full_input_keeps_configured_output(self):
        self.app.MAX_TOKENS = 62768
        def count_or_chat(request):
            if request.url.path.endswith("/responses/input_tokens"):
                return httpx.Response(200, json={"input_tokens": 200000})
            return ChatTests.upstream(self, request)

        self.upstream = count_or_chat
        self.assertIn("event: done", await self.send("x" * 200000))
        self.assertEqual(json.loads(self.requests[-1].content)["max_tokens"], 62768)

    async def test_local_reserves_full_output(self):
        self.app.MAX_TOKENS = 62768
        self.app.runtime_settings["local_enabled"] = True
        def count_or_chat(request):
            if request.url.path.endswith("/tokenize"):
                count = 199377 if len(json.loads(request.content)["messages"]) > 2 else 199376
                return httpx.Response(200, json={"count": count})
            return ChatTests.upstream(self, request)

        self.upstream = count_or_chat
        await self.send("old")
        self.assertIn("最早的 1 轮", await self.send("x" * 200000))
        self.assertEqual(json.loads(self.requests[-1].content)["max_tokens"], 62768)

    async def test_context_fallback_rejects_oversized_question(self):
        self.upstream = lambda request: httpx.Response(404)
        self.assertIn("请缩短消息", await self.send("问" * 210000))
        self.assertEqual(len(await self.app.session_messages(self.sid)), 1)

    async def test_context_limit_and_thinking_budgets(self):
        self.app.runtime_settings["provider_format"] = "anthropic"
        self.frames = [{"type": "content_block_delta", "delta": {"text": "partial"}},
                       {"type": "message_delta", "delta": {"stop_reason": "model_context_window_exceeded"}}]
        self.assertIn("上下文上限", await self.send("long"))
        self.assertEqual((await self.app.session_messages(self.sid))[-1]["content"], "partial")
        for level, budget in [("medium", 6144), ("high", 9216)]:
            payload = self.app.anthropic_payload("claude-sonnet-4", [], level)
            self.assertEqual(payload["thinking"]["budget_tokens"], budget)
            self.assertEqual(payload["max_tokens"], 32768)

    async def test_limit_with_final_text_and_continuation(self):
        self.frames = [{"choices": [{"delta": {"content": "最后一段"}, "finish_reason": "length"}]}]
        self.assertIn("已保存部分回答", await self.send("long"))
        self.assertEqual(json.loads(self.requests[-1].content)["max_tokens"], 32768)
        self.frames = None
        await self.send("继续")
        self.assertEqual(self.history(), ["long", "最后一段", "继续"])

    async def test_history_pages_have_stable_order_and_total(self):
        s = self.app
        for _ in range(44):
            await s.create_session()
        with s.db_connection() as db:
            db.execute("UPDATE sessions SET created_at = '2026-01-01'")
            expected = [row[0] for row in db.execute("SELECT id FROM sessions ORDER BY id DESC")]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=s.app), base_url="http://test") as api:
            ids = []
            for offset, size in [(0, 20), (20, 20), (40, 5), (45, 0)]:
                result = await api.get("/api/sessions", params={"offset": offset})
                self.assertEqual(result.headers["X-Total-Count"], "45")
                self.assertEqual(len(result.json()), size)
                ids.extend(item["id"] for item in result.json())
            self.assertEqual(ids, expected)
            self.assertEqual((await api.get("/api/sessions?offset=-1")).status_code, 422)

    async def test_chat_clears_only_submitted_draft(self):
        s = self.app
        image = s.ImageAttachment(media_type="image/png", data="YWJj")
        draft = s.SessionDraft(content="  下一条  ", images=[image])
        await s.update_session_draft(self.sid, draft)
        await self.send("上一条")
        self.assertEqual(await s.get_session_draft(self.sid), draft)
        await self.send(draft.content, images=draft.images)
        self.assertEqual(await s.get_session_draft(self.sid), s.SessionDraft())
        self.assertEqual((await s.session_messages(self.sid))[-2]["content"], "下一条")

    async def test_json_and_images(self):
        s = self.app
        image = s.ImageAttachment(media_type="image/png", data="YWJj")
        envelope = s.serialize_user_content("caption", [image])
        for text in ('{"version":1,"foo":42}', envelope):
            await s.update_session_draft(self.sid, s.SessionDraft(content=text))
            self.assertEqual((await s.get_session_draft(self.sid)).content, text)
            self.answer = text
            await self.send(text)
            self.assertEqual(self.history()[-1], text)
            self.assertEqual([m["content"] for m in (await s.session_messages(self.sid))[-2:]], [text, text])
        await self.send("image", images=[image])
        self.assertEqual((await s.session_messages(self.sid))[-2]["images"], [image.model_dump()])

    async def test_migration(self):
        s = self.app
        image = s.ImageAttachment(media_type="image/png", data="YWJj")
        blob = s.serialize_user_content("photo", [image])
        with s.db_connection() as db:
            db.execute("ALTER TABLE messages DROP COLUMN reply_to")
            db.execute("ALTER TABLE messages DROP COLUMN has_images")
            db.execute("ALTER TABLE sessions DROP COLUMN draft_has_images")
            db.execute("UPDATE sessions SET draft_content = ?", (blob,))
            for role, content in [("user", blob), ("assistant", '{"version":1,"foo":42}')]:
                db.execute("INSERT INTO messages(session_id,role,content,created_at) VALUES(?,?,?,?)",
                           (self.sid, role, content, s.now_iso()))
        s.initialize_database()
        s.initialize_database()
        self.assertEqual((await s.get_session_draft(self.sid)).images, [image])
        rows = await s.session_messages(self.sid)
        self.assertEqual(rows[0]["images"], [image.model_dump()])
        self.assertEqual(rows[1]["content"], '{"version":1,"foo":42}')
        await self.send(retry=rows[1]["id"])
        self.assertEqual(len(self.history()), 1)

    async def test_openai_response_protocol(self):
        s = self.app
        self.assertEqual(s.normalize_base_url("https://api.example.com/v1/responses"), "https://api.example.com/v1")
        profile = await s.create_profile(s.ProfileCreate(
            name="resp-local", api_key="", model="gpt-5",
            base_url="http://127.0.0.1:8080/v1/responses", provider_format="openai-response",
        ))
        self.assertEqual(profile.provider_format, "openai-response")
        self.assertEqual(profile.base_url, "http://127.0.0.1:8080/v1")

        s.runtime_settings.update(
            provider_format="openai-response",
            base_url="https://example.invalid",
            api_key="cloud-test",
            model="gpt-5",
            thinking_level="high",
            local_enabled=False,
        )
        image = s.ImageAttachment(media_type="image/png", data="YWJj")
        self.frames = [
            {"type": "response.output_text.delta", "delta": "hi "},
            {"type": "response.output_text.delta", "delta": "there"},
            {"type": "response.completed", "response": {"status": "completed", "usage": {"input_tokens": 10, "output_tokens": 2}}},
        ]
        result = await self.send("describe", images=[image])
        self.assertIn("event: done", result)
        req = self.requests[-1]
        self.assertEqual(req.url.path, "/v1/responses")
        self.assertEqual(req.headers["authorization"], "Bearer cloud-test")
        payload = json.loads(req.content)
        self.assertEqual(payload["model"], "gpt-5")
        self.assertEqual(payload["instructions"], s.BASE_PROMPT)
        self.assertEqual(payload["max_output_tokens"], 32768)
        self.assertEqual(payload["reasoning"], {"effort": "high"})
        self.assertEqual(payload["input"], [{
            "role": "user",
            "content": [
                {"type": "input_text", "text": "describe"},
                {"type": "input_image", "image_url": "data:image/png;base64,YWJj"},
            ],
        }])
        self.assertEqual((await s.session_messages(self.sid))[-1]["content"], "hi there")

        self.frames = [{"type": "response.failed", "response": {"error": {"message": "rate limited"}}}]
        err_result = await self.send("again")
        self.assertIn("event: error", err_result)
        self.assertIn("rate limited", err_result)
