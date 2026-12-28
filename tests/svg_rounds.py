"""Replay saved raw model responses in Chrome. No model calls or database writes."""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

import relationship_integrity as audit

FOLDER = audit.ROOT / "docs" / "svg-round"
FEATURES = {
    "value": r"<(?:node|cell|item)\b[^>]*\svalue\s*=",
    "edge": r"<link\b|\s(?:children|next|parent)\s*=|\sconnect\s*=\s*['\"](?:next|both)['\"]",
    "parent": r"<(?:item|node|cell|group)\b[^>]*\sparent\s*=",
    "next": r"<(?:item|node|cell|group)\b[^>]*\snext\s*=",
    "sharedUnits": r"<(?:column|group)\b[^>]*\sunits\s*=",
    "spans": r"<strip\b[^>]*\sspans\s*=",
    "refs": r"\brefs\s*=",
    "collection": r"<collection\b", "native": r"<(?:native|svg)\b",
    "both": r"""\bconnect\s*=\s*['"]both['"]""",
    "units": r"\bunits\s*=", "children": r"\bchildren\s*=",
    "offset": r"\boffset\s*=", "span": r"\bspan\s*=",
    "forward": r"""\bdirection\s*=\s*['"]forward['"]""",
    "share": r"<diagram\b[^>]*\sshare\s*=",
    "view": r"<diagram\b[^>]*\sview\s*=",
    "graph": r"""<(?:diagram|group)\b[^>]*\slayout\s*=\s*['"]graph['"]""",
    "path": r"<diagram\b[^>]*\spath\s*=",
    **{name: r"<(?:row|column|group|grid|strip|diagram)\b[^>]*\s"+name+r"\s*="
       for name in ("order","members","sum","subsetOf")},
}

def samples(names=None):
    _, fences = audit.stored_reader()
    if names is None:
        names = ["answers", *(f"round{i}" for i in range(1,22))]
    for n, name in enumerate(names):
        path = FOLDER / (name + ".json")
        if not path.exists():
            continue
        data = json.loads(path.read_text(encoding="utf8"))
        for row in data["answers"]:
            answer = row.get("answer") or ""
            figures = [f for f in fences(answer) if f[0] == "svg"]
            for index, (_, _, start, end) in enumerate(figures, 1):
                source = answer[start:end.start()].strip() if end else None
                yield dict(message=row["mid"], round=n, figure=index, source=source)

def evaluate(page, widths=(640, 340), names=None, adaptive=False):
    probe = (audit.ROOT/"tests/relationship_probe.js").read_text(encoding="utf8")
    inputs = list(samples(names))
    rows = []
    for width in widths:
        results = page.evaluate(probe, [dict(s, width=width, adaptive=adaptive) for s in inputs])
        for sample, result in zip(inputs, results, strict=True):
            source = sample["source"] or ""
            row = {k: sample[k] for k in ("round", "message", "figure")}
            row.update(width=width, features=[k for k,v in FEATURES.items() if re.search(v,source)])
            ids=set(re.findall(r"""\sid=["']([\w-]+)["']""",source))
            for target in re.findall(r"""<link\b[^>]*\sto=["']([^"']+)["']""",source):
                parts=re.split(r"[,\s]+",target.strip())
                if len(parts)>1 and all(p.split(".")[0] in ids for p in parts):
                    row["features"].append("multi")
                    break
            rows.append(row)
            if adaptive:
                row["displayWidth"]=result.get("displayWidth")
            if "error" in result:
                row["error"] = result["error"]
                continue
            v = result["visual"]
            row["title"] = result["title"]
            row["medianPx"] = v.get("medianPx")
            row["facts"] = v["facts"]
            row.update({k: len(v[k]) for k in ("occluded","lineText","crossings","clipped","collisions")})
            row.update({k: v[k] for k in ("expected","rendered","expectedArrows","arrows")})
            row["conflicts"] = (v.get("routing") or {}).get("conflicts",0)
            row["missing"] = abs(v["expected"]-v["rendered"])+abs(v["expectedArrows"]-v["arrows"])
            for key in ("materialized","bindings","unused","view","share","checks","graphLayouts","implicit","derived"):
                values = (v.get("routing") or {}).get(key)
                if values:
                    row[key] = values
    return rows

def main():
    from playwright.sync_api import sync_playwright
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--width",nargs="+",type=int,default=[640,340])
    parser.add_argument("--adaptive",action="store_true")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--protocol",choices=["A","B","C"],help="Replay only one three-round comparison group")
    group.add_argument("--geometry",choices=list("ABCDEF"),help="Replay a saved geometry experiment")
    group.add_argument("--p0",choices=list("ABCD"),help="Replay effort and context comparison")
    group.add_argument("--p123",choices=list("MH"),help="Replay complete native protocol after P1-P3")
    args = parser.parse_args()

    def serve(route):
        u = urlsplit(route.request.url)
        if u.netloc != "diagram-audit.invalid":
            return route.abort()
        if u.path == "/":
            return route.fulfill(content_type="text/html",body="<meta charset=utf-8>")
        path = (audit.WEB/u.path.removeprefix("/static/")).resolve()
        if path.suffix != ".js" or not path.is_relative_to(audit.WEB) or not path.is_file():
            return route.abort()
        route.fulfill(path=str(path), content_type="application/javascript")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page()
            page.route("**/*",serve)
            page.goto("http://diagram-audit.invalid/")
            names=None
            if args.protocol or args.geometry or args.p0 or args.p123:
                prefix = ("p123-"+args.p123 if args.p123 else "p0-"+args.p0 if args.p0 else
                          "geometry-"+args.geometry if args.geometry else "protocol-"+args.protocol)
                names=["", *(f"{prefix}{i}" for i in range(1,4))]
                if args.geometry=="E":
                    names=["","round19","round20","round21"]
                if not all((FOLDER/(name+".json")).is_file() for name in names[1:]):
                    parser.error("Missing saved protocol responses")
            print(json.dumps(evaluate(page,args.width,names,args.adaptive),ensure_ascii=False))
        finally:
            browser.close()

if __name__ == "__main__":
    main()
