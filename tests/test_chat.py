"""Run with python -m unittest discover -s tests. Never import the working database."""
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import uuid
import unittest
from unittest.mock import patch

import httpx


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
        spec = importlib.util.spec_from_file_location("test_app", path)
        self.app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, ANTHROPIC_API_KEY="cloud-test", VLLM_API_KEY="", ANTHROPIC_MAX_TOKENS="32768",
                        ANTHROPIC_BASE_URL="https://example.invalid", CHAT_PROVIDER_FORMAT="openai",
                        UPSTREAM_PROXY_URL="http://proxy.invalid"), patch("dotenv.load_dotenv"), patch.object(Path, "mkdir"):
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

    async def send(self, text="", retry=None, images=None, repair=None):
        client = httpx.AsyncClient

        def factory(**kwargs):
            self.options.append(kwargs)
            return client(transport=httpx.MockTransport(self.upstream))

        with patch.object(httpx, "AsyncClient", factory):
            stream = await self.app.chat(self.app.ChatRequest(
                session_id=self.sid, content=text, retry_of_message_id=retry, images=images or [], repair=repair))
            return "".join([frame async for frame in stream.body_iterator])

    def history(self):
        items = json.loads(self.requests[-1].content)["messages"]
        self.assertEqual(items[0], {"role": "system", "content": self.app.BASE_PROMPT})
        return [item["content"] for item in items[1:]]

    def test_visual_catalog(self):
        s = self.app
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        prompt = s.visual_instructions(catalog)
        for kind, fence in catalog["fences"].items():
            if kind == "three":
                self.assertNotIn(fence, s.BASE_PROMPT)
            else:
                self.assertIn(fence, s.BASE_PROMPT)
        self.assertIn("three-render", s.REPAIR_PROMPTS["three"])
        # Include image search instructions in each mode's prompt budget.
        with patch.dict(os.environ, PEXELS_API_KEY="stock-test", SERPER_API_KEY="web-test"):
            enabled, _ = s.load_contracts()
        for mode, limit in {"compact": 7000, "full": 9700, "specialized": 8800}.items():
            self.assertTrue(s.CHAT_CONTRACTS[mode].startswith(s.RESPONSE_GUIDE))
            self.assertIn(s.build_visual_contract(catalog, mode), s.CHAT_CONTRACTS[mode])
            self.assertIn(s.SVG_DESIGN, s.CHAT_CONTRACTS[mode])
            self.assertIn(s.SVG_STYLE, s.CHAT_CONTRACTS[mode])
            self.assertNotIn("面试", s.CHAT_CONTRACTS[mode])
            self.assertLess(len(enabled[mode]), limit)
            self.assertLess(len(s.CHAT_CONTRACTS[mode]), limit)
            for name in (*catalog["html"]["controls"], *catalog["html"]["bindings"]):
                self.assertIn(name, s.CHAT_CONTRACTS[mode])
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
                self.assertNotIn("screenshot", self.app.load_prompts()[0])
                for _ in range(2):
                    res = await api.post(path, json=body)
                    self.assertEqual(res.json()["images"][0]["credit"], "Pexels · Alice")
                body["type"] = "web"
                self.assertEqual((await api.post(path, json=body)).status_code, 503)
                os.environ["SERPER_API_KEY"] = "web-key"
                self.assertIn("web=", self.app.load_prompts()[0])
                for prompt in self.app.load_contracts()[0].values():
                    self.assertIn("screenshot", prompt)
                    self.assertIn('```image-render\n', prompt)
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
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        for prompt in s.CHAT_CONTRACTS.values():
            self.assertIn("multiple actual render blocks", prompt)
            self.assertEqual(prompt.count(s.DIAGRAM_GUIDE), 1)
            self.assertIn("each distinct mechanism", s.DIAGRAM_GUIDE)
            self.assertIn("Use exact fence names", prompt)
            self.assertIn('data-ui="tree" on a div containing nested ul/li', prompt)
            self.assertIn('data-ui="facts" on a dl with dt/dd', prompt)
            self.assertNotRegex(prompt, "[├└│─]")
            self.assertTrue(prompt.endswith(s.RESPONSE_CHECK))
            self.assertIn("No ASCII art, Unicode trees or text diagrams", prompt)
            self.assertIn("No text, plaintext or unlabeled fences for explanations", prompt)
            self.assertIn("runnable code or exact output", prompt)
            self.assertIn("Group related commands", prompt)
            self.assertEqual(prompt.count(s.INTERACTION_GUIDE), 1)
            self.assertIn("does not illustrate a mechanism", prompt)
            self.assertNotIn('data-ui="comparison"', prompt)
            self.assertNotIn("HTML并排对照", prompt)
            self.assertNotIn("并排卡片", prompt)
            self.assertIn("candlestick", prompt)
            self.assertIn("respect text-only", prompt.lower())
            self.assertIn(catalog["fences"]["app"], prompt)
            self.assertIn("680px and narrow screens", prompt)
            self.assertIn("step 1=initial", prompt)
            self.assertEqual(prompt.count(s.EDITORIAL_GUIDE), 1)
            self.assertIn("## for distinct main questions", prompt)
            self.assertIn("### only for subtopics", prompt)
            self.assertIn("tables to compare shared criteria", prompt)
            self.assertEqual(prompt.count(s.RESPONSE_CHECK), 1)
            self.assertLess(prompt.index("Component reference"), prompt.index(s.EDITORIAL_GUIDE))
            self.assertLess(prompt.index(s.EDITORIAL_GUIDE), prompt.index(s.INTERACTION_GUIDE))
            for topic in ("时序图", "TCP", "JVM", "面试", "DevTools", "Chrome", "pinout", "motherboard"):
                self.assertNotIn(topic, prompt)
        for prompt in s.REPAIR_PROMPTS.values():
            self.assertNotIn(s.ANSWER_GUIDE, prompt)
            self.assertNotIn(s.EDITORIAL_GUIDE, prompt)
            self.assertNotIn(s.RESPONSE_CHECK, prompt)
        del catalog["fences"]["app"]
        del catalog["app"]
        for mode in s.CHAT_CONTRACTS:
            prompt = s.conversation_prompt(catalog, mode)
            self.assertNotIn("app-render", prompt)
            self.assertNotIn(s.INTERACTION_GUIDE, prompt)
            self.assertIn("staged static diagrams", prompt)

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
                    self.assertEqual("screenshot" in prompt, bool(web))
                    self.assertEqual(prompt.count("```image-render\n"), int(bool(web)))
                    self.assertNotIn("Reserve searches", prompt)
                    self.assertNotIn("unique searches/answer", prompt)
                    self.assertNotIn("1–6 items", prompt)
                    for forced in ("separate `image-render` row", "regroup earlier photos", "each main option its own item",
                                   "Use single for detail", "checkable lists with live progress"):
                        self.assertNotIn(forced, prompt)
                    if web:
                        self.assertLess(prompt.index(s.build_visual_contract(catalog, mode)), prompt.index("```image-render\n"))
                        example = json.loads(prompt.split("```image-render\n")[1].split("\n```")[0])
                        s.validate_gallery(example)
                        self.assertNotIn("layout", example)
                        self.assertEqual(example["items"][0]["type"], "web")
                        self.assertIn("description", example["items"][0])
                        self.assertIn("abstract relationships", prompt)
                        self.assertNotIn("motherboard", prompt.lower())
                    self.assertEqual("Never claim to have seen results" in prompt, bool(stock or web))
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
        self.assertIn(s.SVG_INSTRUCTIONS, prompt)
        self.assertIn(s.RESPONSE_CHECK, prompt)
        for unavailable in (s.INTERACTION_GUIDE, "image-render", "app-render", "three-render", "html-render"):
            self.assertNotIn(unavailable, prompt)

    def test_layout_choices_are_not_worked_examples(self):
        s = self.app
        catalog = json.loads((s.WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        with patch.dict(os.environ, PEXELS_API_KEY="stock-test", SERPER_API_KEY="web-test"):
            modes, repairs = s.load_contracts()
        self.assertEqual(set(repairs), set(catalog["fences"]))
        for name, prompt in {**modes, **repairs}.items():
            with self.subTest(name=name):
                # Syntax only. Never seed a subject, a drawing or a filled-in layout.
                self.assertEqual(s.component_counts(prompt), {"image": 1, "svg": 1} if name in modes else {})
                if name in modes:
                    svg = prompt.split("```svg-render\n")[1].split("\n```")[0]
                    self.assertEqual(svg, '<svg viewBox="0 0 640 H"><title>…</title>…</svg>')
                    self.assertIn("including after the overview", prompt)
                    self.assertIn("skip the duplicate", prompt)
                    schema = json.loads(prompt.split("```image-render\n")[1].split("\n```")[0])
                    for field in ("query", "title", "description"):
                        self.assertRegex(schema["items"][0][field], r"^<[^<>]+>$")
                for template in (catalog["html"]["example"], catalog["app"]["example"],
                                 '<section', 'data-ui="comparison"', 'comparison>section',
                                 'main.ui-panel.ui-stack', '月销量', '圆锥与球', '每人30元',
                                 '"layout":"list"', '通常3–5节', '优先水平', '0 0 520 260', '0 0 340 270'):
                    self.assertNotIn(template, prompt)
                if name in modes:
                    self.assertIn("top-to-bottom", prompt)
                    self.assertIn("Layout follows subject", prompt)
                    self.assertIn("Match composition/color", prompt)
                else:
                    self.assertIn("preserving the original layout", prompt)
                    self.assertNotIn(s.SVG_DIRECTION, prompt)
                if name in modes or name == "image":
                    for layout in ("single", "list", "row", "grid", "hero", "masonry", "carousel"):
                        self.assertIn(layout, prompt)
        self.assertIn("No script/", repairs["svg"])
        self.assertIn("No inline events", repairs["app"])
        self.assertIn("objects", repairs["three"])

    def test_answer_depth_is_independent_of_visual_mode(self):
        s = self.app
        for mode, prompt in s.CHAT_CONTRACTS.items():
            with self.subTest(mode=mode):
                self.assertIn("Even a short topic", prompt)
                self.assertIn("requested language, scope and format", prompt)
                self.assertIn("explicit output constraint", prompt)
                self.assertIn("concrete examples", prompt)
                self.assertIn("important limits and what to do next", prompt)
                self.assertIn("invented evidence", prompt)
                self.assertIn("never assume prior globals", prompt)
                self.assertNotIn("uiTimeline", prompt)
                self.assertNotIn("发动机", prompt)
                self.assertNotIn("redis", prompt.lower())
                self.assertNotIn("明确小问题", prompt)
                self.assertNotIn("MySQL", prompt)
                self.assertNotIn("InnoDB", prompt)

    async def test_visual_modes(self):
        s = self.app
        for prompt in [*s.CHAT_CONTRACTS.values(), s.REPAIR_PROMPTS["app"]]:
            self.assertIn(s.APP_LAYOUT, prompt)
            self.assertIn("ui-actions", prompt)
            self.assertIn("ui-reset", prompt)
            self.assertIn("uiSteps(", prompt)
        self.assertNotIn('type="checkbox" checked', s.BASE_PROMPT)
        for key in s.SVG_COMPACT_KEYS:
            for prompt in [*s.CHAT_CONTRACTS.values(), s.REPAIR_PROMPTS["svg"]]:
                self.assertIn(s.SVG_RULES[key], prompt)
        for mode in ("compact", "specialized", "full"):
            saved = await s.update_settings(s.SettingsUpdate(visual_mode=mode, provider_format="openai",
                base_url=s.runtime_settings["base_url"], model=s.runtime_settings["model"]))
            self.assertEqual(saved.visual_mode, mode)
            with s.db_connection() as db:
                self.assertEqual(db.execute("SELECT value FROM settings WHERE key='visual_mode'").fetchone()[0],mode)
            await self.send("同一问题")
            prompt = json.loads(self.requests[-1].content)["messages"][0]["content"]
            self.assertEqual(prompt, s.CHAT_CONTRACTS[mode])
            self.assertTrue(prompt.startswith("Write in natural Simplified Chinese"))
            self.assertEqual(prompt.count("natural Simplified Chinese"), 1)
            self.assertEqual("three-render" in prompt, mode != "compact")
            self.assertEqual("three" in prompt.lower(), mode != "compact")
            self.assertEqual("3D" in prompt, mode != "compact")
            self.assertEqual("classes flex" in prompt, mode != "compact")
            self.assertEqual(s.SVG_CONTRACT in prompt, mode == "full")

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
                self.assertIn(self.app.SVG_INSTRUCTIONS, prompt)
                self.assertIn(self.app.SVG_DIRECTION, prompt)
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
        self.assertIn("Begin with the answer", s.BASE_PROMPT)
        self.assertIn("Write in natural Simplified Chinese", s.BASE_PROMPT)
        self.assertIn("including labels and controls", s.BASE_PROMPT)
        self.assertIn("text-only", s.BASE_PROMPT)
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
        self.assertEqual([m["content"] for m in rows], ["A", "A1", "A2", "B", "B1"])
        self.assertEqual(rows[2]["version"], 2)
        self.answer = "A3"
        await self.send(retry=rows[2]["id"])
        self.assertEqual(self.history(), ["A"])
        await self.send("C")
        self.assertEqual(self.history(), ["A", "A3", "B", "B1", "C"])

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
            else:
                instruction = payload["messages"][0]["content"]
            self.assertIn("svg-render", instruction)
            self.assertEqual(instruction, self.app.BASE_PROMPT)
            instruction = self.app.REPAIR_PROMPTS["svg"]
            for token in ('viewBox', 'x y w h', 'data-node', 'neutral|normal|focus|warn', '*caption*'):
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
            }.get(provider)
            self.assertIn("event: done", await self.send(question))
            payload = json.loads(self.requests[-1].content)
            if provider == "gemini":
                self.assertEqual(payload["generationConfig"]["maxOutputTokens"], 32768)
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
