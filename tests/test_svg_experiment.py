import asyncio
import json
import unittest

from svg_experiment import PLAN, extract_svg, illustrate


class DiagramExperiment(unittest.IsolatedAsyncioTestCase):
    async def test_order_review_and_partial_failure(self):
        calls = []

        async def generate(system, payload):
            if system == PLAN:
                return "Intro\n[[draw: first]]\nBody\n[[draw: broken]]\n[[draw: last]]"
            data = json.loads(payload)
            brief = data["brief"]
            calls.append(brief)
            if brief == "broken":
                raise TimeoutError
            if brief == "first":
                await asyncio.sleep(.01)
            title = "corrected" if "feedback" in data else brief
            return f'<svg viewBox="0 0 640 200"><title>{title}</title></svg>'

        async def review(brief, svg):
            return "Check label" if ">first<" in svg else None

        result = await illustrate("question", generate, "protocol", review=review)
        self.assertEqual(result["errors"], [None, "TimeoutError", None])
        self.assertEqual(calls.count("first"), 2)
        self.assertNotIn("[[draw", result["c"])
        self.assertLess(result["c"].index("corrected"), result["c"].index("Body"))
        self.assertLess(result["c"].index("Body"), result["c"].index("last"))

    def test_invalid_viewbox(self):
        self.assertTrue(extract_svg(
            '```svg-render\n<svg viewBox="0 0 640 100"><title>demo</title></svg-render>\n```'
        ).endswith("</svg>"))
        for box in ("0 0 0 640 420", "0 0 640 0", "0 0 nan 100"):
            with self.assertRaises(ValueError):
                extract_svg(f'<svg viewBox="{box}"><title>demo</title></svg>')
