"""Offline prompt variants. Importing this module never runs a request."""

BRIEF = """Answer directly in natural Chinese unless the user requests otherwise. Explain the reasoning, examples, and practical implications at the reader's level. Match depth and organization to the question.
Choose visuals independently wherever they teach something, including later sections. Use real photos or screenshots for recognition, working demos for behavior, diagrams for hidden structure, charts for data. Keep advice in prose. Honor text-only requests.
Place each component in its own triple-backtick fence with the exact name. No ASCII diagrams or character trees. Reserve ordinary code blocks for runnable code. Use concrete values, short labels, meaningful shapes and precise connections. Check that labels fit and arrows reach their targets."""

EXAMPLE = """Example of explanatory detail, not a layout to reuse:
同一束光从空气斜射入水，进入水中后会向法线偏折。比较两个角时，都要从虚线量起。

```svg-render
<svg viewBox="0 0 600 316"><title>光线在水面折射</title>
<path d="M12 144H588V308H12Z" fill="#e3f3fa"/>
<path d="M12 144H588" stroke="#4384a5" stroke-width="2"/>
<path d="M290 8V302" stroke="#64748b" stroke-dasharray="6 5" stroke-width="1.6"/>
<path d="M162 16L290 144L389 302" fill="none" stroke="#c05621" stroke-width="3"/>
<path d="M236 90l-17 -6 11 -11Z M347 235l-15 -10 13 -8Z" fill="#c05621"/>
<path d="M290 80A64 64 0 0 0 245 99 M325 200A66 66 0 0 1 290 210" fill="none" stroke="#2563eb" stroke-width="2"/>
<circle cx="290" cy="144" r="4" fill="#9a3412"/>
<g font-size="19" fill="#172033">
<text x="30" y="125">空气</text><text x="30" y="177">水</text>
<text x="306" y="29">法线</text><text x="66" y="52">入射光</text><text x="397" y="273">折射光</text>
<text x="239" y="65" fill="#1d4ed8">45°</text><text x="300" y="239" fill="#1d4ed8">约 32°</text>
</g></svg>
```

水面两侧的光线在同一点相接。水中的角更小，所以光线更接近竖直方向。"""


def variants(server, catalog):
    fences = catalog["fences"]
    contract = server.build_visual_contract(catalog, "compact")
    short = contract.replace(server.SVG_DESIGN, "").replace(server.SVG_STYLE, "")
    if "three" in fences:
        short += "\n" + server.visual_instructions(catalog, {"three"})
    if server.image_guidance(catalog):
        short += '\nimage-render JSON: {"items":[{"type":"web","query":"…","title":"…"}]}'
    b = BRIEF + "\n" + short
    return {"A": server.CHAT_CONTRACTS["full"], "B": b, "C": b + "\n\n" + EXAMPLE}
