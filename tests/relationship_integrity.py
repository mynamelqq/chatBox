"""Read-only browser audit for stored diagrams. Requires Python Playwright and Chrome."""

import argparse
import ast
import json
import re
import sqlite3
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


def stored_reader():
    """Reuse the application's content and fence rules without starting it or migrating SQLite."""
    source = ast.parse((ROOT / "server.py").read_text(encoding="utf-8"))
    functions = {"parse_stored_content", "markdown_fences"}
    body = [
        node for node in source.body
        if isinstance(node, ast.FunctionDef) and node.name in functions
        or isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "SUPPORTED_IMAGE_TYPES"
            for target in node.targets
        )
    ]
    namespace = {"json": json, "re": re}
    exec(compile(ast.Module(body=body, type_ignores=[]), "server.py", "exec"), namespace)
    return namespace["parse_stored_content"], namespace["markdown_fences"]


def figures(db, ids):
    parse, fences = stored_reader()
    with sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True) as connection:
        for mid in ids:
            row = connection.execute(
                "SELECT content, has_images FROM messages WHERE id=? AND role='assistant'", (mid,)
            ).fetchone()
            if row is None:
                raise ValueError(f"Assistant message {mid} was not found")
            text, _ = parse(*row)
            index = 0
            for kind, _, start, end in fences(text):
                if kind == "svg":
                    index += 1
                    yield {"message": mid, "figure": index,
                           "source": text[start:end.start()].strip() if end else None}


def check_lengths(values, declared, unit):
    """Compare explicitly declared field lengths, total and alignment in the same unit."""
    if any(n < 0 for n in values) or declared < 0 or unit <= 0:
        raise ValueError("Invalid size or alignment")
    total = sum(values)
    return {"field_sum": total, "declared": declared, "matches": total == declared,
            "sum_aligned": total % unit == 0, "declared_aligned": declared % unit == 0}


def main():
    from playwright.sync_api import sync_playwright

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ids", metavar="MESSAGE_ID", type=int, nargs="+")
    parser.add_argument("--db", default=ROOT / "data/chat.db", type=Path)
    args = parser.parse_args()
    samples = list(figures(args.db, args.ids))
    probe = (ROOT / "tests/relationship_probe.js").read_text(encoding="utf-8")

    def serve(route):
        url = urlsplit(route.request.url)
        if url.netloc != "diagram-audit.invalid":
            return route.abort()
        if url.path == "/":
            return route.fulfill(content_type="text/html", body="<meta charset=utf-8>")
        if not url.path.startswith("/static/"):
            return route.abort()
        path = (WEB / url.path.removeprefix("/static/")).resolve()
        if path.suffix != ".js" or not path.is_relative_to(WEB) or not path.is_file():
            return route.abort()
        route.fulfill(path=str(path), content_type="application/javascript")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page()
            page.route("**/*", serve)
            page.goto("http://diagram-audit.invalid/")
            rows = page.evaluate(probe, samples)
        finally:
            browser.close()
    print(json.dumps(rows, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
