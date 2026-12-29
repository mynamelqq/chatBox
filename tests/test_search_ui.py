"""Opt-in browser regression against a local ChatPrism server; synthetic history only."""
import os
import unittest


@unittest.skipUnless(os.getenv("CHATPRISM_SEARCH_UI"), "Set CHATPRISM_SEARCH_UI to the local URL")
class SearchUI(unittest.TestCase):
    def test_navigation(self):
        from playwright.sync_api import sync_playwright
        base = os.environ["CHATPRISM_SEARCH_UI"].rstrip("/")
        self.assertTrue(base.startswith(("http://localhost:", "http://127.0.0.1:")))
        title = "会话"
        text = "测试 Python 与 python <img src=x onerror=bad()>"
        row = dict(id="old", title=title, updated="2026-01-02T00:00:00Z", snippet=text,
                   role="user", best_id=123, message_ids=[123], marks=["python"])
        errors = []
        def route(req):
            url = req.request.url
            if not url.startswith(base + "/"):
                return req.abort()
            path = url[len(base):].split("?")[0]
            if path == "/api/search":
                return req.fulfill(json=dict(engine="mysql", results=[row], suggestions=["Python"],
                                             next_offset=None))
            if path == "/api/sessions":
                return req.fulfill(json=[])
            if path == "/api/sessions/old/messages":
                return req.fulfill(json=[dict(id=123, role="user", content=text, images=[])])
            if path == "/api/sessions/old/draft":
                return req.fulfill(json=dict(content="", images=[]))
            if req.request.method != "GET":
                return req.abort()
            return req.continue_()
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome")
            page = browser.new_page()
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.route("**/*", route)
            page.set_default_timeout(6000)
            page.goto(base)
            page.wait_for_selector(".session-empty")
            page.keyboard.press("Control+k")
            page.fill("#find-query", "Py")
            page.click("#find-terms button")
            page.wait_for_selector(".find-row")
            self.assertEqual(page.locator(".find-row mark").count(), 2)
            self.assertEqual(page.locator(".find-row img").count(), 0)
            self.assertIn("MySQL", page.inner_text("#find-engine"))
            page.keyboard.press("Enter")
            page.wait_for_selector("#find-nav")
            self.assertEqual(page.inner_text("#find-count"), "1 / 2")
            page.click("#find-next")
            self.assertEqual(page.inner_text("#find-count"), "2 / 2")
            page.click("#find-return")
            self.assertEqual(page.input_value("#find-query"), "Python")
            page.keyboard.press("Escape")
            page.wait_for_selector("#chat-search", state="hidden")
            page.set_viewport_size({"width":375, "height":720})
            page.click("#find-mobile")
            self.assertEqual(page.input_value("#find-query"), "Python")
            self.assertLessEqual(page.locator("#chat-search").bounding_box()["width"], 375)
            self.assertEqual(errors, [])
            browser.close()
