"""Backend tests for DIL 2.0 capability negotiation, DilPrefetchScheduler, metrics, and repair."""
import os
import unittest
from unittest.mock import patch

import httpx

import image_search
import server


class DilServerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        image_search._cache.clear()

    def test_dil_contract_explains_shared_scope_in_every_mode(self):
        prompts = (*server.CHAT_CONTRACTS.values(), server.REPAIR_PROMPTS["dil"])
        for prompt in prompts:
            self.assertIn("同一回复的 DIL 共享根作用域", prompt)
            self.assertIn("变量和 setter 各声明一次", prompt)
            self.assertIn('<scope id="唯一名称">', prompt)

    async def test_capabilities_endpoint_reflects_live_env(self):
        client = httpx.AsyncClient
        async with client(transport=httpx.ASGITransport(app=server.app), base_url="http://test") as api:
            with patch.dict(os.environ, SERPER_API_KEY="", PEXELS_API_KEY=""):
                res = await api.get("/api/capabilities")
                self.assertEqual(res.status_code, 200)
                body = res.json()
                self.assertEqual(body["protocol"], "DIL")
                self.assertEqual(body["version"], "2.0")
                self.assertEqual(body["capabilities"]["images"], {"web": False, "stock": False})
                self.assertTrue(body["capabilities"]["svg"])
                self.assertTrue(body["capabilities"]["interactive"])
                self.assertIn("copyText", body["capabilities"]["actions"])

            with patch.dict(os.environ, SERPER_API_KEY="serper-k", PEXELS_API_KEY="pexels-k"):
                res = await api.get("/api/capabilities")
                self.assertEqual(res.json()["capabilities"]["images"], {"web": True, "stock": True})

    def test_prefetch_scheduler_chunked_streaming_code_isolation_and_budget(self):
        with patch.dict(os.environ, SERPER_API_KEY="web-key", PEXELS_API_KEY="stock-key"):
            sched = image_search.DilPrefetchScheduler(max_prefetch=3)
            stream = (
                "先看普通代码示例：\n"
                "```jsx\n"
                '<AsyncImage query="should be ignored inside code fence" type="web" />\n'
                "```\n\n"
                '<grid columns={2}>\n'
                '  <AsyncImage query="Redis hash table diagram" type="web" count={4} />\n'
                '  <AsyncImage query="Redis hash table diagram" type="web" count={4} />\n'  # duplicate
                '  <AsyncImage query={dynamicQuery} />\n'  # dynamic expr -> skip
                '  <AsyncImage query="Redis skiplist" type="stock" />\n'
                "{#if show}\n"
                '  <AsyncImage query="Eiffel tower" />\n'
                "{:else}\n"
                '  <AsyncImage query="deferred else image" />\n'
                "{/if}\n"
                '  <AsyncImage query="over budget fourth image" />\n'
                "</grid>\n"
            )
            found = []
            # Feed tiny 5-char chunks to verify cross-chunk tag reassembly.
            for i in range(0, len(stream), 5):
                found.extend(sched.feed(stream[i:i + 5]))
            self.assertEqual(
                [(r.query, r.type, r.count) for r in found],
                [
                    ("Redis hash table diagram", "web", 4),
                    ("Redis skiplist", "stock", 5),
                    ("Eiffel tower", "web", 5),
                ],
            )
            self.assertEqual(sched.prefetched_count, 3)

    async def test_prefetch_warms_cache_with_config_isolation(self):
        calls = 0

        def mock_upstream(req):
            nonlocal calls
            calls += 1
            return httpx.Response(200, json={
                "images": [{
                    "thumbnailUrl": "https://images.example.com/thumb.png",
                    "imageUrl": "https://images.example.com/full.png",
                    "link": "https://example.com/post",
                }]
            })

        client = httpx.AsyncClient
        req = image_search.ImageSearch(query="Redis architecture", type="web", count=5)
        with patch.dict(os.environ, SERPER_API_KEY="key-A"), \
                patch.object(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(mock_upstream))):
            ok = await image_search.prefetch_image(req)
            self.assertTrue(ok)
            self.assertEqual(calls, 1)
            # Frontend request immediately hits warmed cache without second upstream call.
            data = await image_search.search_images(req)
            self.assertEqual(calls, 1)
            self.assertEqual(data["images"][0]["credit"], "example.com")

        # Rotating API key changes cache fingerprint -> cache isolated!
        with patch.dict(os.environ, SERPER_API_KEY="key-B"), \
                patch.object(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(mock_upstream))):
            await image_search.search_images(req)
            self.assertEqual(calls, 2)

    def test_dil_metrics_and_localized_repair_with_emoji_offsets(self):
        doc = (
            "说明 🚀\n\n"
            "```jsx\n<box><AsyncImage query=\"code-only\" /></box>\n```\n\n"
            "{@body const [n, setN] = DIL.useState(1)}\n"
            "<box><svg viewBox=\"0 0 100 40\"></svg><Chart type=\"bar\" /><AsyncImage query=\"cat\" /></box>\n\n"
            "结尾"
        )
        m = server.dil_metrics(doc)
        self.assertEqual(m, {
            "dil_states": 1,
            "dil_svg": 1,
            "dil_async_images": 1,
            "dil_charts": 1,
            "dil_boxes": 1,
        })

        start = doc.index("{@body")
        end = doc.rindex("</box>") + len("</box>")
        repair = server.ComponentRepair(start=start, end=end, kind="dil", reason="语法错误")
        span = server.component_span(doc, repair)
        self.assertTrue(span[2].startswith("{@body") and span[2].endswith("</box>"))

        # Even if model accidentally wraps repaired DIL in ```dil fence, server strips it cleanly.
        fixed = server.repaired_answer(doc, span, "dil", "```dil\n<box><title>已修复</title></box>\n```")
        self.assertIn("说明 🚀", fixed)
        self.assertIn("<box><title>已修复</title></box>", fixed)
        self.assertNotIn("```dil", fixed)
        self.assertIn("结尾", fixed)

    def test_default_behavior_is_shared_by_normal_replies_only(self):
        with patch.object(server, "load_dil_catalog", return_value={}):
            fallback, repairs = server.load_contracts()
        shared = (server.RESPONSE_GUIDE, server.ANSWER_STRUCTURE_GUIDE, server.KNOWLEDGE_DEVELOPMENT_GUIDE,
                  server.FORMAT_GUIDE, server.RESPONSE_CHECK)
        for mode in ("compact", "full", "specialized"):
            for prompt in (server.CHAT_CONTRACTS[mode], fallback[mode]):
                self.assertTrue(prompt.startswith(shared[0]))
                self.assertTrue(prompt.endswith(shared[-1]))
                for guide in shared:
                    self.assertEqual(prompt.count(guide), 1)
                for step in ("读者背景", "核心结论", "运作原理", "适用边界"):
                    self.assertIn(step, prompt)
            self.assertTrue(fallback[mode].startswith("你是 Intelligent UI Assistant。"))
            self.assertNotIn("DIL 2.0", fallback[mode])
        for prompt in [*server.REPAIR_PROMPTS.values(), *repairs.values()]:
            for guide in shared:
                self.assertNotIn(guide, prompt)

    def test_media_selection_precedes_dil_and_respects_fallback(self):
        decisions = (server.MEDIA_GUIDE, server.VISUAL_COMPOSITION_GUIDE,
                     server.SVG_CHOICE_GUIDE, server.INTERACTION_CHOICE)
        for prompt in server.CHAT_CONTRACTS.values():
            policy, syntax = prompt.split("DIL 2.0", 1)
            for guide in decisions:
                self.assertEqual(policy.count(guide), 1)
                self.assertNotIn(guide, syntax)
            self.assertIn("Markdown", policy)
            self.assertIn("纯文字", policy)
            self.assertIn("表格", policy)
            self.assertIn("内联 SVG", policy)
            self.assertIn("模拟", policy)
            self.assertIn("可按需组合但不必同时出现", policy)
            self.assertIn("不包代码围栏", syntax)
        web_caps = dict(server.runtime_capabilities(), images={"web": True, "stock": False})
        with patch.object(server, "runtime_capabilities", return_value=web_caps):
            web_modes, _ = server.load_contracts()
        for prompt in web_modes.values():
            policy, syntax = prompt.split("DIL 2.0", 1)
            self.assertIn("用户提到具体实物就优先搜图，即使没问外观", policy)
            self.assertIn('<AsyncImage query="简短公开检索词" type="web"', syntax)
        stock_caps = dict(web_caps, images={"web": False, "stock": True})
        with patch.object(server, "runtime_capabilities", return_value=stock_caps):
            stock_modes, _ = server.load_contracts()
        for prompt in stock_modes.values():
            self.assertNotIn("用户提到具体实物就优先搜图", prompt)
            self.assertIn('type="stock"', prompt)
        for prompt in (*server.REPAIR_PROMPTS.values(), server.conversation_prompt({})):
            for guide in decisions:
                self.assertNotIn(guide, prompt)

    def test_unavailable_features_omit_both_choices_and_syntax(self):
        capabilities = dict(server.runtime_capabilities(), interactive=False, charts=False,
                            images={"web": False, "stock": False})
        with patch.object(server, "runtime_capabilities", return_value=capabilities):
            modes, repairs = server.load_contracts()
        for prompt in [*modes.values(), repairs["dil"]]:
            for unsupported in (server.INTERACTION_CHOICE, "DIL.useState", "<slider", "<tabs", "<accordion", "图表",
                                "<Chart", "<AsyncImage", "imageType=", "用户提到具体实物就优先搜图"):
                self.assertNotIn(unsupported, prompt)
            self.assertIn(server.DIL_SVG_GUIDE, prompt)
        for prompt in modes.values():
            self.assertIn(server.SVG_CHOICE_GUIDE, prompt)

    def test_unavailable_svg_omits_policy_examples_and_schema(self):
        capabilities = dict(server.runtime_capabilities(), svg=False)
        with patch.object(server, "runtime_capabilities", return_value=capabilities):
            modes, repairs = server.load_contracts()
        for prompt in [*modes.values(), repairs["dil"]]:
            self.assertNotIn(server.SVG_CHOICE_GUIDE, prompt)
            self.assertNotIn(server.DIL_SVG_GUIDE, prompt)
            self.assertNotIn("<svg", prompt)

    def test_component_syntax_tracks_catalog(self):
        catalog = server.load_dil_catalog()
        catalog["components"]["display"]["extra-test-tag"] = {"props": ["extra-test-prop"]}
        for mode in server.CHAT_CONTRACTS:
            prompt = server.conversation_prompt(catalog, mode)
            self.assertIn("<extra-test-tag>", prompt)
            self.assertEqual("extra-test-prop" in prompt, mode == "full")
            self.assertEqual("常用属性：" in prompt, mode != "full")
            self.assertIn("card 内边距 padding 对应 4/6/8/10/14px", prompt)
            self.assertIn("gap 和其他容器的 padding 使用 4/6/10/14/18px", prompt)
            if mode == "compact":
                for hint in ("<metric label value delta color variant>", "<slider label min max step unit showValue>",
                             "<grid-item colSpan rowSpan>", "<steps current direction>", "<step title status meta>",
                             "<carousel itemWidth>", "<checkbox label checked lineThrough>",
                             "<radio-group options label direction>", "<switch label checked>",
                             "布局展示组件（组织信息）", "<accordion> 仅放附录"):
                    self.assertIn(hint, prompt)
                self.assertNotIn("<callout", prompt)
                self.assertNotIn("细节进 <accordion>", prompt)
                self.assertNotIn("<accordion-item title defaultOpen>", prompt)
            for tag in catalog["components"]["controls"]:
                self.assertRegex(prompt, rf"<{tag}[ >]")
            for syntax in ("DIL.useState(", "onChange={", "onClick={", "{#if ", "{#each ",
                           "<text>{expr}</text>", "Markdown 是静态的", "共享状态",
                           "驱动图形形变", "可选 unit/xTitle/yTitle/stacked/height",
                           "scatter 为 [x,y]", "sankey 为 [起,终,量]", "gauge 为 [0-100]",
                           "candlestick 为 [开,收,低,高]", "<WebApp", "<icon name=", "完整 Lucide 图标库"):
                self.assertIn(syntax, prompt)

    def test_answer_structure_and_compact_budget(self):
        for rule in ("不设章节", "## 一、主题", "### 1. 子主题", "不强制编号",
                     "有序列表", "并列结构或表格", "图示紧跟", "默认不用分割线"):
            self.assertIn(rule, server.ANSWER_STRUCTURE_GUIDE)
        caps = dict(server.runtime_capabilities(), images={"web": True, "stock": True})
        with patch.object(server, "runtime_capabilities", return_value=caps):
            self.assertLessEqual(len(server.conversation_prompt(server.load_dil_catalog())), 5000)

    def test_visual_hierarchy_and_color_roles(self):
        for prompt in server.CHAT_CONTRACTS.values():
            self.assertEqual(prompt.count(server.VISUAL_COMPOSITION_GUIDE), 1)
            for rule in ("空间、形态、比例和对齐", "领域惯例 > 数据语义 > 类别区分 > 装饰",
                         "类别色仅区分角色", "顺序色板", "发散色板"):
                self.assertIn(rule, prompt)
            self.assertNotIn("主动用彩色 tone", prompt)
            self.assertIn("图能独立回答时可直接以图收尾", prompt)
            self.assertIn("避免逐项复述", prompt)
            self.assertNotIn("闭合后续写正文", prompt)

    def test_clean_svg_contract_presets_and_markers(self):
        for prompt in (*server.CHAT_CONTRACTS.values(), server.REPAIR_PROMPTS["dil"]):
            self.assertIn('独立起行直接输出 <svg viewBox="0 0 W H">，禁止包裹 Markdown 代码围栏。', prompt)
            for syntax in ('tone="blue"', '加 arrow', '加 center', '加 muted', '{:else if ', 'H/V'):
                self.assertIn(syntax, prompt)
        for contract in server.CHAT_CONTRACTS.values():
            self.assertEqual(contract.count(server.DIL_SVG_GUIDE), 1)
            for syntax in ('theme="clean|editorial|ocean|forest|warm|mono"', "url(#dil-arrow)",
                           "#dil-arrow-blue|green|amber|muted|solid", "var(--svg-line)",
                           "var(--svg-arrow)", "强调线用 -accent", "文字用 -ink",
                           "var(--ink)", "var(--surface-subtle)", "不随底色变色",
                           "只留必要的短标签和数值", "按需用 caption", "主标签加粗，辅助标注略小", "仅在边界有意义时加框",
                           'dominant-baseline="central"', "<g>", "目标边界",
                           "加 heading", "加 soft", "加 focus", "单图主色限2–3种"):
                self.assertIn(syntax, contract)
            self.assertNotIn("禁纯白填充", contract)


if __name__ == "__main__":
    unittest.main()
