"""A small Anthropic Messages API proxy built with FastAPI."""

import asyncio
import base64
import json
import logging
import os
import re
import sqlite3
import uuid
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import quote, unquote, urlsplit

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from image_search import image_rule, search_images, validate_gallery

load_dotenv()

API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
API_BASE_URL = os.getenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com").rstrip("/")
MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-4-20250514")
LOCAL_MODEL_PATH = os.getenv("VLLM_MODEL_PATH", r"F:\AAA model\Qwen3___5-9B")
LOCAL_MODEL_NAME = os.getenv("VLLM_MODEL_NAME", "Qwen3___5-9B")
MAX_TOKENS = int(os.getenv("ANTHROPIC_MAX_TOKENS", "32768"))
MAX_INPUT_TOKENS = 200_000
LOCAL_CONTEXT_WINDOW = 262_144  # Qwen3.5-9B max_position_embeddings
CONNECT_TIMEOUT = float(os.getenv("ANTHROPIC_CONNECT_TIMEOUT", "15"))
READ_TIMEOUT = float(os.getenv("ANTHROPIC_READ_TIMEOUT", "180"))
WRITE_TIMEOUT = float(os.getenv("ANTHROPIC_WRITE_TIMEOUT", "30"))
POOL_TIMEOUT = float(os.getenv("ANTHROPIC_POOL_TIMEOUT", "15"))
# Set this to a local HTTP proxy (for example Clash Verge: http://127.0.0.1:7890).
# An explicit proxy is more reliable than inheriting Windows system proxy settings.
UPSTREAM_PROXY_URL = os.getenv("UPSTREAM_PROXY_URL", "").strip() or None
MESSAGES_URL = f"{API_BASE_URL}/messages" if API_BASE_URL.endswith("/v1") else f"{API_BASE_URL}/v1/messages"
BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "chat.db"
TRANSIENT_STATUS_CODES = {429, 500, 502, 503, 504}
MAX_PROVIDER_ATTEMPTS = 3
MAX_IMAGES_PER_MESSAGE = 4
MAX_IMAGE_BYTES = 5 * 1024 * 1024
SUPPORTED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}
ProviderFormat = Literal["anthropic", "openai", "gemini"]
INITIAL_PROVIDER_FORMAT = os.getenv("CHAT_PROVIDER_FORMAT", "anthropic")
LOCAL_API_KEY = os.getenv("VLLM_API_KEY", "").strip()
PROFILE_DEFAULT_FORMAT: ProviderFormat = "openai"

logger = logging.getLogger("uvicorn.error")

SVG_RULES = {
    "canvas": '透明<svg viewBox="0 0 520 260">(简图0 0 340 270)，首项title，按内容调宽高，留足字宽，复杂图分层。',
    "relations": '根据要解释的关系构图，突出重点，相关内容就近分组，比较项保持尺度与位置一致。标签避开连线，图后附*一句简短图注*。',
    "nodes": '可选节点例<g data-node="focus"><rect x="24" y="44" width="140"/><text>名称</text><text>属性</text></g>。neutral(灰)/normal(蓝)/focus(绿)/warn(橙)单/双行高38/52自动居中，仅节点内text省略坐标；分区用region设height顶留36。其他图形优先用原生SVG自由构图。',
    "edges": '优先正交折线(H/V)或直连框边，避障折线。例<path d="M164 70H220 M215 65L220 70L215 75" fill="none" stroke="#64748b"/>。XML转义&和<。',
    "security": '禁脚本/事件/动画/图片/外链/style/class/文档声明。',
    "format": '独立 ```svg-render 围栏，逐组闭合。原生展示属性，仅图内 url(#id)。',
    "elements": 'svg title desc g rect circle ellipse line path polyline polygon text tspan defs marker linearGradient radialGradient stop',
    "review": '核对节点对齐、连线方向、文字边界。图注紧接闭合围栏另起一行。',
}
SVG_COMPACT_KEYS = ("canvas", "relations", "nodes", "edges", "security")
SVG_CONTRACT = "\n".join(SVG_RULES.values())
SVG_INSTRUCTIONS = "svg-render " + SVG_CONTRACT
SVG_DESIGN = (
    "【SVG构图】按知识内容选择视觉语言，避免把所有图画成同款矩形框流程图："
    "层级结构用分层/嵌套区域；因果机制用主干、分支、汇聚与虚线反馈回路；"
    "数量变化用等比例条带、面积或前后对照；时间演进用时间轴/阶段截面；"
    "原理与函数用坐标轴、曲线、交点、参考虚线与阴影；空间关系用几何分区与标注；"
    "状态变化并排展示初态、操作与结果并保持参照对齐。仅独立对象才用节点框，鼓励用原生SVG图元自由构图。"
)
SVG_STYLE = (
    "【SVG视觉规范】规整网格、稳定中轴与均衡留白；主节点、普通节点和辅助说明拉开层级。"
    "连线用柔和中性色（如#64748b/#94a3b8），避免粗重纯黑箭头；优先水平/垂直正交折线，减少无必要斜线。"
    "实线表主关系，虚线表反馈、参考或间接关系；低饱和浅底填充，同语义同色；"
    "数量变化用长度/面积/位置编码，不只在框里写数字；重要反馈、分支和变化必须直接画在图中，不能只写在图注里。"
)
APP_LAYOUT = (
    "主图可用main直属canvas或内嵌svg[viewBox]，宽度自适应，桌面端标签约14–16px。内嵌SVG仅基础图元，显式设置位置，样式写head，事件在body末尾脚本绑定。"
    "交互优先支持用户调整条件并即时观察图形、数值和原因变化：连续变量用滑块，离散情景用.ui-actions按钮，开关用复选框。"
    '仅当需要跟踪过程与中间状态时，在图下放<div class="ui-steps"></div>并调用内置uiSteps(步数,draw)提供前进/回退/重播：'
    "draw(i)按第i步(1起)完整重绘图和说明，步数按实际操作计，初态作为第1步的背景，不另占一步；回退撤销后续变化，重播恢复第1步。"
    "首屏直接展示有意义的默认状态，不为后续步骤留大片空白。id唯一，首次加载和每次操作都同步更新图形、状态及原因，清除过时标记。"
)
ANSWER_GUIDE = (
    "【回答目标】准确理解用户真实意图，提供清晰、充分、有洞察力且有实际价值的回答。遵守用户指定的语言、格式、详略和任务范围，结合上下文自主选择回答深度。\n"
    "按任务类型主动调整深度：\n"
    "• 简单事实、直接操作或明确小问题：简洁直答，多问逐项回应。\n"
    "• 概念理解类：讲清定义、本质、原理、具体例子和易错点。\n"
    "• 复杂机制类：建立整体框架，拆解关键环节，解释因果关系、运行过程、条件变化和适用边界。\n"
    "• 系统学习、零基础入门或多概念综合讲解：按一堂完整入门课的标准充分展开，主动补齐必要背景、核心理论、定量关系、现实案例与理解验证；不因追求简洁而省略重要知识、关键推导或中间过程。\n"
    "• 分析与决策类：给出判断依据、方案比较、关键取舍、风险与可执行建议。\n"
    "避免重复表达和无关扩展；区分事实、推断、假设和教学示例，标明影响结论的假设，不编造数据、来源或操作结果。"
)
STRUCTURE_GUIDE = (
    "【内容规划】回答复杂问题前，先明确用户最终需要理解什么、具备什么能力，据此规划完整知识结构与视觉呈现位置；直接输出组织好的回答，不展示内部规划。\n"
    "先建立整体认识，再按知识依赖逐层深入。多个核心概念应分别充分讲解，必要时设独立小节，概览表不能替代后续深入解释。\n"
    "按需灵活运用：从生活场景或实际问题建直觉 → 用具体数字、案例和过程推演解释原理 → 过渡到专业术语、理论模型或公式并解释各变量含义 → 改变条件比较结果 → 串联完整因果体系 → 补充现实案例、反例、常见误区与适用边界。\n"
    "系统学习类回答以读者能独立解释、应用和验证为完成标准：核心知识充分展开后再总结，适合时主动提供学习路线/清单、交互实验或带解析的知识自测（勿在题干后直接剧透答案）。\n"
    "根据内容自然安排章节与层级，避免机械套用固定模板。中文分节用「## 一、标题」，步骤用数字列表，表格用于横向比较。"
)
VISUAL_GUIDE = (
    "【视觉决策】用户要求纯文字、字符画、源码或指定格式时按要求输出。其余情况把图形、数据展示和交互组件作为重要表达方式：\n"
    "凡能明显降低理解成本、建立直觉、突出差异、帮助探索或验证结论的内容，主动使用可渲染组件；即使文字已能讲清或即使已有表格，也可通过视觉或交互提升理解效率与操作体验。禁止用ASCII字符画、空格对齐连线或普通代码块代替可渲染图形，真实代码示例照常保留。\n"
    "按内容特征选择最合适的组件：\n"
    "• 整体架构、组成关系、因果链、反馈循环、空间布局 → SVG图解。\n"
    "• 前后变化、多种情景、关键指标、数量差异 → HTML对比卡片、指标、比例条或结构化布局。\n"
    "• 数据趋势、周期示意（标明教学示意）、分布占比与数值关系 → Chart图表。\n"
    "• 存在可调参数、公式或数值推演 → 优先用HTML滑块/输入与实时计算，让用户亲自验证。\n"
    "• 多变量联动、条件切换、动态模拟或自定义反馈 → 完整交互应用，同时展示控件、结果和变化原因。\n"
    "• 需要跟踪过程与中间状态（如算法执行、状态转换） → 可前进、回退和重播的分步演示。\n"
    "• 学习路线与执行计划 → 交互清单；知识检验 → 带即时反馈与解析的自测组件。\n"
    "复杂或系统讲解通常包含多个独立视觉机会（整体框架与反馈、关键数值对比、公式/参数探索、趋势周期、现实案例与学习验证）。"
    "面对零基础系统学习或多概念综合长文，应主动在对应章节穿插约3–6处不同形态的互补组件（按主题范围自然增减，不要只画一张关系图和一个简单计算器就结束）；"
    "前文已有图解不影响后续章节配新组件，每处承担明确表达任务，避免重复和纯装饰。"
)
DESIGN_GUIDE = (
    "【视觉设计】以清晰、现代、精致的知识型界面为目标。图前自然引出观察目标，图后解读关键发现。正文须独立讲清关键推理与结论，不把必要解释只藏在交互步骤、折叠区或图注里。\n"
    "图文共用名称、数值和单位（结果数字须直接附带单位）。主次靠字号、字重、留白、线宽、局部浅底色与强调色区分，同一回答中相同概念保持一致的色彩与视觉语义；避免整图同等细线或全员套框。\n"
    "数值对照优先突出结果、变化幅度和对比关系，善用并排卡片、比例条、大号数字与简短说明。\n"
    "交互组件不仅完成计算，还要承担解释、对照与探索：提供有意义的默认状态、初始基线与动态对比条/情景快捷切换，操作后实时更新图形、数值颜色与动态结论；避免仅通过轮换高亮或替换文字制造假交互。\n"
    "优先适配桌面端约680px正文宽度并兼顾窄屏，长标签留足字宽，避免连线穿字、截断和多余空白，过密时分层。"
)
FORMAT_GUIDE = (
    r"【技术协议】Markdown，公式用 \(…\) 或 \[…\]，代码标语言。图形使用下列可用组件，每个组件独立三反引号围栏，"
    "首行标完整类型名，末行单独闭合。直接输出可运行的完整内容，不留占位符，不展示协议说明。"
    "输出前核对是否已用实际组件呈现难点，检查标签、数据、脚本和围栏。"
)
RESPONSE_GUIDE = "\n".join((ANSWER_GUIDE, STRUCTURE_GUIDE, VISUAL_GUIDE, DESIGN_GUIDE, FORMAT_GUIDE))
RESPONSE_CHECK = (
    "生成前在内部核对："
    "1.是否完整覆盖核心问题及必要背景；2.关键概念是否分别独立讲透；3.是否用例子、数字或案例建立直觉；"
    "4.系统/复杂讲解是否已在多个章节覆盖互补组件（而非仅配一两处），且图形未退化成千篇一律的矩形框；"
    "5.计算与交互组件是否带单位、有基线对照与动态解释，且读者不操作也能读懂主干；"
    "6.是否有重要问题被一句话带过；7.图形、数据、公式、脚本与围栏是否完整正确。只输出面向用户的最终回答。"
)


def html_signature(html, detailed=False):
    attrs, controls = html["attributes"], html["controls"]

    def names(kind):
        return "|".join(k for k, v in controls.items() if v == kind)

    if not detailed:
        return "\n".join([
            "HTML片段，禁脚本/事件/表单/外链/定位/@；data-ui=card grid row comparison metric caption stat badge progress bars steps checklist callout facts tabs accordion(>section>h3+内容)。",
            "对照用comparison>section，步骤用steps>li，指标用metric>span+strong，说明用caption。"
            "div[data-control]内写标签，data-key为变量，data-value为初值："
            + names("range") + "(min/max/step默认" + "/".join(str(html["range"][k]) for k in ("min","max","step")) + ") "
            + names("options") + '(data-options="甲|乙",0起) ' + names("flag") + "(0|1) " + names("action") + "(无key)。",
            "绑定：" + " ".join(f"{k}={v}" for k, v in html["bindings"].items()),
            '例：<section data-ui="card"><h3>净增速计算器</h3>'
            '<div data-control="slider" data-key="rate" data-min="0" data-max="15" data-step="0.5" data-value="3">名义增长率（%）</div>'
            '<div data-control="slider" data-key="cost" data-min="0" data-max="15" data-step="0.5" data-value="5">价格变动（%）</div>'
            '<div data-ui="comparison"><section><div data-ui="metric"><span>近似净增速（%）</span><strong data-calc="rate-cost"></strong></div></section>'
            '<section><div data-ui="metric"><span>万元基数年增量（元）</span><strong data-calc="round(10000*rate/100)"></strong></div></section></div>'
            '<div data-control="reset">重置</div></section>',
        ])

    lines = [
        "HTML片段，禁脚本/事件/表单/外链/定位/@规则。",
        "data-ui=" + attrs["data-ui"],
        f'row/grid(data-min-width?:{html["minWidth"][0]}..{html["minWidth"][1]}) badge(data-color) icon(data-name) '
        f'progress(value,max,data-variant?:{attrs["data-variant"].replace(" ","|")}) tabs/accordion>section>h3+内容',
        'div[data-control]写标签，data-key=变量，data-value=初值；'
        + names("range") + "(data-min/max/step默认" + "/".join(str(html["range"][k]) for k in ("min","max","step")) + ") "
        + names("options") + '(data-options="甲|乙",0起) ' + names("flag") + '(0|1) ' + names("action") + '(无key)',
        " ".join(f"{k}={v}" for k,v in html["bindings"].items()),
        "tags=" + html["tags"], "textOnly=" + html["textOnly"],
        *(f"{k}={v}" for k,v in attrs.items() if k != "data-ui"),
        "role=" + html["roles"],
        "timeline/steps>li，checklist>li[data-state]，facts>dt+dd，bars>li>span+strong+progress，comparison/pros-cons>section",
        f'局部样式，字号{html["fontSizePx"]}px，Grid每轴≤{html["maxGridTracks"]}轨，禁自定义变量。',
        html["example"],
    ]
    return "\n".join(lines)


def visual_instructions(catalog: dict, selected: set[str] | None = None) -> str:
    """Generate the model contract from the same catalog used by the browser."""
    fences = {k: v for k, v in catalog["fences"].items() if selected is None or k in selected}
    html, app = catalog["html"], catalog["app"]
    vendor = WEB_DIR / "vendor"
    rules = [
        "独立组件围栏，按阅读顺序闭合。适应容器宽度，信息不重复。",
    ]
    if "image" in fences:
        rules.append(image_rule(fences["image"]))
    if "svg" in fences:
        rules.append(SVG_INSTRUCTIONS.replace("svg-render", fences["svg"]))
        rules.append(SVG_DESIGN)
        rules.append(SVG_STYLE)
    if "three" in fences:
        three = catalog["three"]
        rules.append(f"交互三维几何用 ```{fences['three']}，仅写 JSON。shape 可选 " +
                     " ".join(three["shapes"]) + "，position、scale、rotation 为 xyz 三元数组，旋转用弧度，颜色 #rrggbb。例 " +
                     json.dumps(three["example"], ensure_ascii=False))
    rules.append(r"公式用行内 \( ... \) 或独立行 \[ ... \]，代码块标明语言。")
    if "chart" in fences and "chart" in catalog:
        chart = catalog["chart"]
        rules.extend([
            f"数据图优先用 ```{fences['chart']}，仅写 JSON，type 可选 " + " ".join(chart["types"]),
            "例 " + json.dumps(chart["example"], ensure_ascii=False),
            "折线和柱图可设 unit、xTitle、yTitle，stacked 为布尔值。标题和单位使用简短文本。",
            "labels 为分类，series 各组 data 与分类等长。pie/donut/treemap 用一组非负数，gauge 用单个百分数，"
            "candlestick 每项 [开,收,低,高]。scatter 省略 labels，每项 [x,y]。heatmap 每组为一行。"
            "sankey 用一组，labels 为节点名，每项 [起点下标,终点下标,流量]，从0开始且无环。",
        ])
    if "html" in fences:
        rules.append(fences["html"] + " " + html_signature(html, detailed=True))
    if "app" in fences and (vendor / "acorn.js").is_file():
        rules.extend([
            fences["app"] + " 完整HTML。html[lang?,data-libs?]，库名空格分隔。head仅charset/title/style。"
            "body无属性，按序闭合，预填初值。末尾无属性script，ES2022。表单阻止默认提交。",
            "禁内联事件、网络、导航、外链、存储、嵌套页面、动态执行代码。",
            APP_LAYOUT,
            "展示标签及 " + app["tags"],
            "class style title role data-* aria-* " + app["attributes"],
            "input.type=" + app["inputTypes"] + " inputmode=" + app["inputModes"],
            "CSS变量 " + " ".join(app["theme"]),
            "class " + " ".join(app["utilities"]),
        ])
        for name, (version, filename) in app["libs"].items():
            path = vendor / filename
            if not path.is_file():
                continue
            if name == "three":
                api = "三维场景用全局 THREE，使用本地几何体、灯光与透视相机，按容器设置画布尺寸；无外部资源或 OrbitControls"
            elif name == "tailwind":
                api = "工具类 " + " ".join(app["tailwindClasses"])
            elif name == "lucide":
                api = "用 i 的 data-lucide 属性，名称 " + html["attributes"]["data-name"] + "，动态内容调用 lucide.createIcons()"
            else:
                api = "统计图表可用 echarts.init(有明确高度的容器).setOption(配置)"
            rules.append(f"{name} {version} {api}")
        rules.append("最小交互例 " + app["example"])
    return "\n".join(rules)


def build_visual_contract(catalog: dict, mode: str = "compact") -> str:
    """Build only the component fence routing and technical contract for a visual mode."""
    fences = catalog["fences"]
    rules = []
    if "app" in fences and (WEB_DIR / "vendor/acorn.js").is_file():
        rules.append(f"分步演示或自定义交互用 {fences['app']}，同一演示的绘图、控件和脚本放在同一围栏，不嵌套围栏。")
    else:
        rules.append("交互应用不可用，需要演示时改用分阶段静态图解。")
    for kind, purpose in (("svg", "静态图解"), ("html", "结构化展示和参数计算"), ("chart", "数据图与趋势示意")):
        if kind in fences:
            rules.append(f"{purpose}用 {fences[kind]}。")
    if mode != "specialized":
        fences = {k:v for k,v in fences.items() if k != "three"}
        app = catalog["app"]
        catalog = {**catalog, "fences": fences, "app": {
            **app, "libs": {k:v for k,v in app["libs"].items() if k != "three"}
        }}
    if mode == "full":
        return "\n".join([*rules, visual_instructions(catalog)])
    if mode == "specialized":
        selected = {"app", "chart", "three"}
        rules.append(visual_instructions(catalog, selected))
        fences = {key: value for key, value in fences.items() if key not in selected}
    if "image" in fences:
        rules.append(image_rule(fences["image"]))
    if "svg" in fences:
        rules.append(f"{fences['svg']}：" + "".join(SVG_RULES[k] for k in SVG_COMPACT_KEYS))
        rules.append(SVG_DESIGN)
        rules.append(SVG_STYLE)
    if "app" in fences and (WEB_DIR / "vendor/acorn.js").is_file():
        libs = [name for name, (_, file) in catalog["app"]["libs"].items() if (WEB_DIR / "vendor" / file).is_file()]
        rules.append(
            fences["app"] + ' 完整HTML，head可含style，body末尾无属性script。'
            '布局用main.ui-panel.ui-stack，按需选.ui-header、.ui-grid、.ui-row、.ui-caption、.ui-status、.ui-reset。'
            '禁内联事件/网络/导航/存储/eval，HTML非空标签须闭合。'
            + APP_LAYOUT + "html[data-libs]空格选 " + " ".join(libs)
        )
    if "chart" in fences:
        chart = catalog["chart"]
        rules.append(fences["chart"] + " JSON {type,title?,labels?,series:[{name?,data:[]}]} type=" +
                     "|".join(chart["types"]) + "。分类等长，散点[x,y]，热图行组，桑基[源,终,值]，仪表%，K线[开,收,低,高]，线柱加unit/xTitle/yTitle/stacked。")
    if "html" in fences:
        rules.append(fences["html"] + " " + html_signature(catalog["html"]))
    return "\n".join(rules)


def conversation_prompt(catalog: dict, mode: str = "compact") -> str:
    """Combine response strategy with the visual technical contract."""
    return "\n".join((RESPONSE_GUIDE, build_visual_contract(catalog, mode), RESPONSE_CHECK))


def load_contracts() -> tuple[dict[str, str], dict[str, str]]:
    try:
        catalog = json.loads((WEB_DIR / "render/catalog.json").read_text(encoding="utf-8"))
        if catalog.get("version") != 1 or not catalog.get("fences"):
            raise ValueError("组件清单缺失或版本不匹配")
        repairs = {
            kind: visual_instructions(catalog, {kind}) +
            "\n只修复指定组件。返回一个相同类型的完整围栏，不添加解释，保留原意、数据和原有组件 id。"
            for kind in catalog["fences"]
        }
        return {mode: conversation_prompt(catalog, mode) for mode in ("compact", "full", "specialized")}, repairs
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return {"compact": "\n".join((RESPONSE_GUIDE, "仅静态图解可用，需要演示时分阶段绘制。",
                                      SVG_INSTRUCTIONS, RESPONSE_CHECK))}, {}


def load_prompts():
    contracts, repairs = load_contracts()
    return contracts["compact"], repairs


CHAT_CONTRACTS, REPAIR_PROMPTS = load_contracts()
BASE_PROMPT = CHAT_CONTRACTS["compact"]


def normalize_base_url(value: str) -> str:
    """Normalize a provider base URL to its host or /v1 root."""
    url = value.strip().rstrip("/")
    if re.match(r"^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:/|$)", url, re.I):
        url = "http://" + url
    for suffix in ("/chat/completions", "/messages", ":generateContent", ":streamGenerateContent"):
        if url.endswith(suffix):
            url = url[: -len(suffix)].rstrip("/")
    return url


LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def provider_origin(url: str) -> tuple:
    try:
        parts = urlsplit(url)
        if (parts.scheme in ("http", "https") and parts.hostname and parts.username is None
                and not parts.query and not parts.fragment and "\\" not in url):
            return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        pass
    raise HTTPException(status_code=422, detail="请填写完整的 HTTP 或 HTTPS 接口地址，不含凭据、查询参数或片段。")


def validate_images(images: list["ImageAttachment"]) -> None:
    for image in images:
        if image.media_type not in SUPPORTED_IMAGE_TYPES:
            raise HTTPException(status_code=422, detail="仅支持 JPEG、PNG、GIF 或 WebP 图片。")
        try:
            raw = base64.b64decode(image.data, validate=True)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="图片数据格式无效。") from exc
        if not raw or len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=422, detail="单张图片不能超过 5MB。")


def serialize_user_content(text: str, images: list["ImageAttachment"]) -> str:
    if not images:
        return text
    return json.dumps(
        {"version": 1, "text": text, "images": [image.model_dump() for image in images]},
        ensure_ascii=False,
        separators=(",", ":"),
    )


def parse_stored_content(value: str, has_images: bool | None = None) -> tuple[str, list[dict[str, str]]]:
    # NULL marks legacy rows where only the original attachment envelope is identifiable.
    if has_images == 0:
        return value, []
    try:
        decoded = json.loads(value)
    except (TypeError, ValueError, RecursionError):
        return value, []
    if not isinstance(decoded, dict) or decoded.get("version") != 1:
        return value, []
    text = decoded.get("text", "")
    images = decoded.get("images", [])
    if (set(decoded) != {"version", "text", "images"} or not isinstance(text, str)
            or not isinstance(images, list) or not images):
        return value, []
    safe_images = [
        image for image in images
        if isinstance(image, dict)
        and isinstance(image.get("media_type"), str)
        and image["media_type"] in SUPPORTED_IMAGE_TYPES
        and isinstance(image.get("data"), str)
    ]
    return (text, safe_images) if len(images) == len(safe_images) else (value, [])


def conversation_rows(connection: sqlite3.Connection, session_id: str, *, latest_only=False) -> list[dict]:
    """Group answers by question. Older databases only recorded chronological order."""
    rows = connection.execute(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY id", (session_id,)
    )
    turns = {}
    previous = None
    for row in rows:
        item = dict(row)
        if item["role"] == "user":
            previous = item["id"]
            turns[previous] = [item]
        else:
            question = item["reply_to"] or previous
            item["reply_to"] = question
            turns.setdefault(question, []).append(item)
    result = []
    for turn in turns.values():
        if latest_only and len(turn) > 2:
            result.extend((turn[0], turn[-1]))
        else:
            if len(turn) > 2:
                for version, answer in enumerate(turn[1:], 1):
                    answer["version"] = version
                    answer["version_count"] = len(turn) - 1
            result.extend(turn)
    return result


def provider_history(rows: list[dict], provider_format: ProviderFormat) -> list[dict[str, object]]:
    history: list[dict[str, object]] = []
    for row in rows:
        text, images = parse_stored_content(row["content"], row.get("has_images") if row["role"] == "user" else False)
        if provider_format == "gemini":
            parts: list[dict[str, object]] = []
            if text:
                parts.append({"text": text})
            parts.extend(
                {"inline_data": {"mime_type": image["media_type"], "data": image["data"]}}
                for image in images
            )
            history.append({"role": "model" if row["role"] == "assistant" else "user", "parts": parts})
            continue
        if provider_format == "anthropic":
            content: list[dict[str, object]] = []
            if text:
                content.append({"type": "text", "text": text})
            content.extend(
                {"type": "image", "source": {"type": "base64", "media_type": image["media_type"], "data": image["data"]}}
                for image in images
            )
        else:
            content = []
            if text:
                content.append({"type": "text", "text": text})
            content.extend(
                {"type": "image_url", "image_url": {"url": f"data:{image['media_type']};base64,{image['data']}"}}
                for image in images
            )
        history.append({"role": row["role"], "content": content if (images or provider_format == "anthropic") else text})
    return history


async def count_input(client, url, headers, payload, provider, local):
    if local:
        endpoint = url.removesuffix("/v1/chat/completions") + "/tokenize"
        body = {key: payload[key] for key in ("model", "messages", "chat_template_kwargs")}
        field = "count"
    elif provider == "anthropic":
        endpoint = url + "/count_tokens"
        body = {key: value for key, value in payload.items() if key != "max_tokens"}
        field = "input_tokens"
    elif provider == "gemini":
        endpoint = url.split(":streamGenerateContent")[0] + ":countTokens"
        model = unquote(endpoint.rsplit("/models/", 1)[1].removesuffix(":countTokens"))
        body = {"generateContentRequest": {**payload, "model": "models/" + model}}
        field = "totalTokens"
    else:
        endpoint = url.removesuffix("/chat/completions") + "/responses/input_tokens"
        items = []
        for message in payload["messages"]:
            content = message["content"]
            if isinstance(content, list):
                content = [{"type": "input_text", "text": part["text"]} if "text" in part else
                           {"type": "input_image", "image_url": part["image_url"]["url"]} for part in content]
            items.append({"role": message["role"], "content": content})
        body = {"model": payload["model"], "input": items}
        field = "input_tokens"
    try:
        response = await client.post(endpoint, headers=headers, json=body)
        response.raise_for_status()
        count = response.json().get(field)
        if type(count) is int and count > 0:
            return count
    except (httpx.HTTPError, ValueError, AttributeError):
        pass
    logger.warning("Token count unavailable for %s, estimating input size", provider)
    return None


async def fit_context(client, url, headers, payload, provider, local, instructions):
    key = "contents" if provider == "gemini" else "messages"
    prefix = 1 if provider == "openai" else 0
    system, history = payload[key][:prefix], payload[key][prefix:]
    starts = [i for i, item in enumerate(history) if item["role"] == "user"]
    input_limit = MAX_INPUT_TOKENS
    if local:
        input_limit = min(input_limit, LOCAL_CONTEXT_WINDOW - payload["max_tokens"])
        if input_limit <= 0:
            raise StreamFailure("配置的最大输出额度已达到本地模型的上下文上限。")

    def message_parts(item):
        parts = item.get("parts", item.get("content"))
        return [{"text": parts}] if isinstance(parts, str) else parts

    # Short text requests need no extra round trip. Count UTF-8 bytes plus template overhead.
    size = len(instructions.encode()) + 64
    for item in history:
        size += 16 + sum(len(part["text"].encode()) if "text" in part else input_limit
                         for part in message_parts(item))
        if size > input_limit:
            break
    else:
        return 0

    def estimate(item):
        total = 16
        for part in message_parts(item):
            if "text" not in part:
                total += 4096
                continue
            value = part["text"]
            ascii_chars = len(value.encode("ascii", "ignore"))
            total += (ascii_chars + 2) // 3 + (len(value) - ascii_chars) * 2
        return total

    # Find the longest suffix starting at a user question. Never cut a message or image.
    low, high = 0, len(starts) - 1
    index = 0
    best = None
    estimates = None
    while low <= high:
        offset = starts[index]
        payload[key] = system + history[offset:]
        used = None if estimates is not None else await count_input(client, url, headers, payload, provider, local)
        if used is None:
            if estimates is None:
                estimates = [estimate(item) for item in history]
            used = estimate({"content": instructions}) + sum(estimates[offset:])
        if used <= input_limit:
            best = index
            high = index - 1
        else:
            low = index + 1
        index = (low + high) // 2
    if best is None:
        raise StreamFailure(f"当前问题和系统提示超出 {input_limit:,} token 输入额度，请缩短消息或减少图片。")
    payload[key] = system + history[starts[best]:]
    return best


def anthropic_payload(model: str, history: list[dict[str, object]], thinking_level: str) -> dict[str, object]:
    payload: dict[str, object] = {"model": model, "max_tokens": MAX_TOKENS, "messages": history}
    # Claude 5 uses adaptive thinking and effort instead of a token budget.
    if model.lower().startswith("claude-") and any(
        model.lower().startswith(f"claude-{family}-5") for family in ("opus", "sonnet", "haiku", "fable", "mythos")
    ):
        payload["thinking"] = {"type": "adaptive"}
        payload["output_config"] = {"effort": thinking_level}
    elif thinking_level != "low":
        budget_ratio = {"medium": 0.55, "high": 0.9}[thinking_level]
        # Reserve the extra output capacity for visible text.
        budget_cap = {"medium": 6144, "high": 9216}[thinking_level]
        budget_tokens = min(budget_cap, max(1024, int(MAX_TOKENS * budget_ratio)))
        payload["max_tokens"] = max(MAX_TOKENS, budget_tokens + 512)
        payload["thinking"] = {"type": "enabled", "budget_tokens": budget_tokens}
    return payload


def gemini_stream_url(base_url: str, model: str) -> str:
    """Build the Gemini streaming endpoint from a host or v1beta base URL."""
    base = normalize_base_url(base_url).rstrip("/")
    if "/models/" in base:
        base = base.split("/models/", 1)[0]
    version_root = base if base.endswith("/v1beta") else f"{base}/v1beta"
    return f"{version_root}/models/{quote(model, safe='-._')}:streamGenerateContent?alt=sse"


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1)


class ImageAttachment(BaseModel):
    media_type: str
    data: str = Field(min_length=1, max_length=MAX_IMAGE_BYTES * 4 // 3 + 16)
    name: str = Field(default="图片", max_length=240)


class ComponentRepair(BaseModel):
    start: int = Field(ge=0)
    kind: Literal["svg", "html", "app", "chart", "three", "image"]
    reason: str = Field(max_length=256)


VisualMode = Literal["compact", "full", "specialized"]


class ChatRequest(BaseModel):
    session_id: str
    visual_mode: VisualMode | None = None
    request_id: uuid.UUID | None = None
    resume_from: int | None = Field(default=None, ge=0)
    content: str = ""
    images: list[ImageAttachment] = Field(default_factory=list, max_length=MAX_IMAGES_PER_MESSAGE)
    retry_of_message_id: int | None = Field(default=None, ge=1)
    repair: ComponentRepair | None = None


class SessionCreate(BaseModel):
    title: str = Field(default="新对话", min_length=1, max_length=80)


class SessionRename(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class SessionDraft(BaseModel):
    content: str = ""
    images: list[ImageAttachment] = Field(default_factory=list, max_length=MAX_IMAGES_PER_MESSAGE)


class ChatResponse(BaseModel):
    message: Message


class SettingsUpdate(BaseModel):
    visual_mode: VisualMode | None = None
    local_enabled: bool = False
    local_model_path: str = Field(default=LOCAL_MODEL_PATH, max_length=500)
    provider_format: ProviderFormat
    base_url: str = Field(min_length=1, max_length=300)
    api_key: str | None = Field(default=None, max_length=500)
    model: str = Field(min_length=1, max_length=160)
    thinking_level: Literal["low", "medium", "high"] = "medium"


class QuickSettings(BaseModel):
    local_enabled: bool | None = None
    thinking_level: Literal["low", "medium", "high"] | None = None


class SettingsView(BaseModel):
    visual_mode: VisualMode
    local_model_name: str = LOCAL_MODEL_NAME
    local_enabled: bool
    local_model_path: str
    provider_format: ProviderFormat
    base_url: str
    api_key_masked: str
    model: str
    thinking_level: Literal["low", "medium", "high"]
    active_profile_id: str


class ProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    api_key: str = Field(default="", max_length=500)
    model: str = Field(min_length=1, max_length=160)
    base_url: str | None = Field(default=None, max_length=300)
    provider_format: ProviderFormat | None = None


class ProfileView(BaseModel):
    id: str
    name: str
    model: str
    api_key_masked: str
    base_url: str
    provider_format: ProviderFormat
    active: bool


runtime_settings = {
    "local_enabled": False,
    "local_model_path": LOCAL_MODEL_PATH,
    "provider_format": INITIAL_PROVIDER_FORMAT if INITIAL_PROVIDER_FORMAT in ("anthropic", "openai", "gemini") else "anthropic",
    "base_url": normalize_base_url(API_BASE_URL),
    "api_key": API_KEY,
    "model": MODEL,
    "thinking_level": "medium",
    "visual_mode": "compact",
    "active_profile_id": "default",
}


class FrontendFiles(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        # Revalidate first-party modules together, including nested ES imports.
        if "vendor" not in Path(path).parts and Path(path).suffix in {".js", ".css", ".json"}:
            response.headers["Cache-Control"] = "no-cache"
        return response


app = FastAPI(title="留白 Chat API", version="0.1.0")
app.post("/api/images/search")(search_images)
app.mount("/static", FrontendFiles(directory=WEB_DIR), name="static")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def db_connection():
    DATA_DIR.mkdir(exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    with db_connection() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                draft_content TEXT NOT NULL DEFAULT '',
                title_edited INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                model TEXT,
                provider_format TEXT,
                thinking_level TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session
                ON messages(session_id, id);
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS api_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                api_key TEXT NOT NULL,
                model TEXT NOT NULL,
                base_url TEXT NOT NULL DEFAULT '',
                provider_format TEXT NOT NULL DEFAULT 'openai'
            );
            """
        )
        if "draft_content" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN draft_content TEXT NOT NULL DEFAULT ''")
        message_columns = {row["name"] for row in connection.execute("PRAGMA table_info(messages)")}
        for column in ("model", "provider_format", "thinking_level"):
            if column not in message_columns:
                connection.execute(f"ALTER TABLE messages ADD COLUMN {column} TEXT")
        if "title_edited" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN title_edited INTEGER NOT NULL DEFAULT 0")
        if "draft_has_images" not in {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}:
            connection.execute("ALTER TABLE sessions ADD COLUMN draft_has_images INTEGER")
        for column in ("has_images", "reply_to"):
            if column not in message_columns:
                connection.execute(f"ALTER TABLE messages ADD COLUMN {column} INTEGER")
        profile_columns = {row["name"] for row in connection.execute("PRAGMA table_info(api_profiles)")}
        if "base_url" not in profile_columns:
            connection.execute("ALTER TABLE api_profiles ADD COLUMN base_url TEXT")
        if "provider_format" not in profile_columns:
            connection.execute("ALTER TABLE api_profiles ADD COLUMN provider_format TEXT")
        defaults = {
            "local_enabled": str(runtime_settings["local_enabled"]),
            "local_model_path": runtime_settings["local_model_path"],
            "provider_format": runtime_settings["provider_format"],
            "base_url": runtime_settings["base_url"],
            "api_key": runtime_settings["api_key"],
            "model": runtime_settings["model"],
            "thinking_level": runtime_settings["thinking_level"],
            "visual_mode": runtime_settings["visual_mode"],
            "active_profile_id": runtime_settings["active_profile_id"],
        }
        for key, value in defaults.items():
            connection.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (key, value))
        stored = connection.execute("SELECT key, value FROM settings").fetchall()
        for row in stored:
            if row["key"] in runtime_settings:
                runtime_settings[row["key"]] = row["value"] == "True" if row["key"] == "local_enabled" else row["value"]
        connection.execute(
            "UPDATE api_profiles SET base_url = ? WHERE base_url IS NULL OR base_url = ''",
            (runtime_settings["base_url"],),
        )
        connection.execute(
            "UPDATE api_profiles SET provider_format = ? "
            "WHERE provider_format IS NULL OR provider_format NOT IN ('anthropic', 'openai', 'gemini')",
            (runtime_settings["provider_format"],),
        )
        connection.execute(
            "INSERT OR IGNORE INTO api_profiles (id, name, api_key, model, base_url, provider_format) VALUES (?, ?, ?, ?, ?, ?)",
            ("default", "默认分组", runtime_settings["api_key"], runtime_settings["model"],
             runtime_settings["base_url"], runtime_settings["provider_format"]),
        )
        active = connection.execute(
            "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = ?",
            (runtime_settings["active_profile_id"],),
        ).fetchone()
        if active is None:
            runtime_settings["active_profile_id"] = "default"
            active = connection.execute(
                "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = 'default'"
            ).fetchone()
        runtime_settings["api_key"], runtime_settings["model"] = active["api_key"], active["model"]
        runtime_settings["base_url"] = active["base_url"] or runtime_settings["base_url"]
        runtime_settings["provider_format"] = active["provider_format"] or runtime_settings["provider_format"]


initialize_database()


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "provider": runtime_settings["provider_format"], "model": runtime_settings["model"]}


def masked_key(key: str) -> str:
    if not key:
        return "未设置"
    return f"{key[:4]}{'•' * min(max(len(key) - 4, 4), 12)}"


def settings_view() -> SettingsView:
    return SettingsView(
        local_enabled=bool(runtime_settings["local_enabled"]),
        local_model_path=runtime_settings["local_model_path"],
        provider_format=runtime_settings["provider_format"],
        base_url=runtime_settings["base_url"],
        api_key_masked=masked_key(runtime_settings["api_key"]),
        model=runtime_settings["model"],
        thinking_level=runtime_settings["thinking_level"],
        visual_mode=runtime_settings["visual_mode"],
        active_profile_id=runtime_settings["active_profile_id"],
    )


@app.get("/api/settings", response_model=SettingsView)
async def get_settings() -> SettingsView:
    return settings_view()


@app.patch("/api/settings", response_model=SettingsView)
async def quick_settings(request: QuickSettings) -> SettingsView:
    # Only update the preference that changed, never overwrite credentials from a stale tab.
    changes = request.model_dump(exclude_none=True)
    with db_connection() as connection:
        for key, value in changes.items():
            connection.execute("UPDATE settings SET value = ? WHERE key = ?", (str(value), key))
    runtime_settings.update(changes)
    return settings_view()


@app.put("/api/settings", response_model=SettingsView)
async def update_settings(request: SettingsUpdate) -> SettingsView:
    if not request.model.strip():
        raise HTTPException(status_code=422, detail="模型不能为空。")
    if request.api_key and not request.api_key.startswith("••••") and not request.api_key.strip():
        raise HTTPException(status_code=422, detail="API Key 不能为空白字符。")
    origin = provider_origin(normalize_base_url(request.base_url))
    if runtime_settings["api_key"] and not (request.api_key and not request.api_key.startswith("••••")):
        if origin != provider_origin(runtime_settings["base_url"]):
            raise HTTPException(status_code=422, detail="接口地址已变更，请重新填写该服务的 API Key。")
    runtime_settings["local_enabled"] = request.local_enabled
    runtime_settings["local_model_path"] = request.local_model_path.strip()
    runtime_settings["provider_format"] = request.provider_format
    runtime_settings["base_url"] = normalize_base_url(request.base_url)
    runtime_settings["model"] = request.model.strip()
    runtime_settings["thinking_level"] = request.thinking_level
    if request.visual_mode is not None:
        runtime_settings["visual_mode"] = request.visual_mode
    if request.api_key and not request.api_key.startswith("••••"):
        runtime_settings["api_key"] = request.api_key.strip()
    with db_connection() as connection:
        connection.execute(
            "UPDATE api_profiles SET api_key = ?, model = ?, base_url = ?, provider_format = ? WHERE id = ?",
            (runtime_settings["api_key"], runtime_settings["model"], runtime_settings["base_url"],
             runtime_settings["provider_format"], runtime_settings["active_profile_id"]),
        )
        for key in ("local_enabled", "local_model_path", "provider_format", "base_url", "api_key", "model", "thinking_level", "visual_mode"):
            connection.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, str(runtime_settings[key]) if key == "local_enabled" else runtime_settings[key]),
            )
    return settings_view()


@app.get("/api/profiles", response_model=list[ProfileView])
async def list_profiles() -> list[ProfileView]:
    with db_connection() as connection:
        rows = connection.execute(
            "SELECT id, name, api_key, model, base_url, provider_format FROM api_profiles ORDER BY rowid"
        ).fetchall()
    return [ProfileView(id=row["id"], name=row["name"], model=row["model"],
                        api_key_masked=masked_key(row["api_key"]),
                        base_url=row["base_url"],
                        provider_format=row["provider_format"] if row["provider_format"] in ("anthropic", "openai", "gemini") else PROFILE_DEFAULT_FORMAT,
                        active=row["id"] == runtime_settings["active_profile_id"]) for row in rows]


@app.post("/api/profiles", response_model=ProfileView)
async def create_profile(request: ProfileCreate) -> ProfileView:
    name, api_key, model = request.name.strip(), request.api_key.strip(), request.model.strip()
    if not name or not model:
        raise HTTPException(status_code=422, detail="分组名称和模型均不能为空。")
    base_url = normalize_base_url(request.base_url or "")
    loopback = provider_origin(base_url)[1] in LOOPBACK_HOSTS
    provider_format = request.provider_format or ("openai" if loopback else PROFILE_DEFAULT_FORMAT)
    if not api_key and not (loopback and provider_format == "openai"):
        raise HTTPException(status_code=422, detail="仅本机 OpenAI 兼容接口可留空 API Key。")
    profile_id = str(uuid.uuid4())
    with db_connection() as connection:
        connection.execute(
            "INSERT INTO api_profiles (id, name, api_key, model, base_url, provider_format) VALUES (?, ?, ?, ?, ?, ?)",
            (profile_id, name, api_key, model, base_url, provider_format),
        )
    return ProfileView(id=profile_id, name=name, model=model, api_key_masked=masked_key(api_key),
                       base_url=base_url, provider_format=provider_format, active=False)


@app.put("/api/profiles/{profile_id}/activate", response_model=SettingsView)
async def activate_profile(profile_id: str, cloud: bool = False) -> SettingsView:
    with db_connection() as connection:
        row = connection.execute(
            "SELECT api_key, model, base_url, provider_format FROM api_profiles WHERE id = ?", (profile_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="分组不存在。")
        connection.execute(
            "INSERT INTO settings (key, value) VALUES ('active_profile_id', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value", (profile_id,),
        )
        for key in ("api_key", "model", "base_url", "provider_format"):
            if row[key]:
                connection.execute("UPDATE settings SET value = ? WHERE key = ?", (row[key], key))
        if cloud:
            connection.execute("UPDATE settings SET value = 'False' WHERE key = 'local_enabled'")
    if cloud:
        runtime_settings["local_enabled"] = False
    runtime_settings["active_profile_id"] = profile_id
    runtime_settings["api_key"], runtime_settings["model"] = row["api_key"], row["model"]
    if row["base_url"]:
        runtime_settings["base_url"] = row["base_url"]
    if row["provider_format"]:
        runtime_settings["provider_format"] = row["provider_format"]
    return settings_view()


@app.delete("/api/profiles/{profile_id}")
async def delete_profile(profile_id: str) -> dict[str, str]:
    if profile_id == "default":
        raise HTTPException(status_code=400, detail="默认分组不能删除。")
    with db_connection() as connection:
        cursor = connection.execute("DELETE FROM api_profiles WHERE id = ?", (profile_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="分组不存在。")
    if profile_id == runtime_settings["active_profile_id"]:
        await activate_profile("default")
    return {"status": "ok"}


@app.get("/api/sessions")
async def list_sessions() -> list[dict[str, object]]:
    with db_connection() as connection:
        rows = connection.execute(
            """
            SELECT s.id, s.title, s.created_at,
                   CASE WHEN s.draft_content <> '' THEN s.updated_at
                        ELSE COALESCE(MAX(m.created_at), s.created_at) END AS updated_at,
                   COUNT(m.id) AS message_count
            FROM sessions s
            LEFT JOIN messages m ON m.session_id = s.id
            GROUP BY s.id
            ORDER BY updated_at DESC, s.created_at DESC
            """
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/sessions")
async def create_session(request: SessionCreate | None = None) -> dict[str, str]:
    session_id = str(uuid.uuid4())
    timestamp = now_iso()
    title = request.title.strip() if request else "新对话"
    with db_connection() as connection:
        connection.execute(
            "INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (session_id, title or "新对话", timestamp, timestamp),
        )
    return {"id": session_id, "title": title or "新对话"}


@app.get("/api/sessions/{session_id}/messages")
async def session_messages(session_id: str) -> list[dict[str, object]]:
    with db_connection() as connection:
        session = connection.execute(
            "SELECT id FROM sessions WHERE id = ?", (session_id,)
        ).fetchone()
        if session is None:
            raise HTTPException(status_code=404, detail="会话不存在。")
        rows = conversation_rows(connection, session_id)
    for message in rows:
        flag = message.pop("has_images")
        message["content"], message["images"] = parse_stored_content(
            message["content"], flag if message["role"] == "user" else False
        )
    return rows


@app.patch("/api/sessions/{session_id}")
async def rename_session(session_id: str, request: SessionRename) -> dict[str, str]:
    title = request.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="标题不能为空。")
    with db_connection() as connection:
        result = connection.execute(
            "UPDATE sessions SET title = ?, title_edited = 1 WHERE id = ?",
            (title, session_id),
        )
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="会话不存在。")
    return {"id": session_id, "title": title}


@app.get("/api/sessions/{session_id}/draft", response_model=SessionDraft)
async def get_session_draft(session_id: str) -> SessionDraft:
    with db_connection() as connection:
        row = connection.execute("SELECT draft_content, draft_has_images FROM sessions WHERE id = ?", (session_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="会话不存在。")
    content, images = parse_stored_content(row["draft_content"], row["draft_has_images"])
    return SessionDraft(content=content, images=images)


@app.put("/api/sessions/{session_id}/draft", response_model=SessionDraft)
async def update_session_draft(session_id: str, draft: SessionDraft) -> SessionDraft:
    validate_images(draft.images)
    stored_content = serialize_user_content(draft.content, draft.images)
    with db_connection() as connection:
        row = connection.execute(
            "SELECT title, title_edited, draft_content, draft_has_images, (SELECT COUNT(*) FROM messages WHERE session_id = ?) AS message_count "
            "FROM sessions WHERE id = ?", (session_id, session_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="会话不存在。")
        title = row["title"]
        if row["message_count"] == 0 and not row["title_edited"]:
            title = (draft.content.strip() or (draft.images[0].name if draft.images else "新对话"))[:32]
        if stored_content != row["draft_content"] or title != row["title"] or row["draft_has_images"] != bool(draft.images):
            connection.execute(
                "UPDATE sessions SET draft_content = ?, draft_has_images = ?, title = ?, updated_at = ? WHERE id = ?",
                (stored_content, bool(draft.images), title, now_iso(), session_id),
            )
    return draft


@app.delete("/api/sessions/{session_id}")
async def delete_session(session_id: str) -> dict[str, bool]:
    with db_connection() as connection:
        result = connection.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        if result.rowcount == 0:
            raise HTTPException(status_code=404, detail="会话不存在。")
    return {"deleted": True}


class StreamFailure(Exception):
    pass


def upstream_error_detail(response: httpx.Response, api_key: str) -> str:
    """Support both nested API errors and gateways with top-level error fields."""
    try:
        data = response.json()
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    error = data.get("error")
    metadata = data.get("metadata")
    reason = data.get("reason")
    candidates = [
        error.get("message") if isinstance(error, dict) else error,
        metadata.get("reason") if isinstance(metadata, dict) else None,
        data.get("message"), data.get("detail"), reason,
    ]
    detail = next((v.strip() for v in candidates if isinstance(v, str) and v.strip()),
                  "第三方 AI 服务返回了错误。")
    if reason == "MODEL_NOT_AVAILABLE":
        detail = f"当前接口无法使用该模型，请检查模型名称或分组权限。{detail}"
    if api_key:
        detail = detail.replace(api_key, "***")
    request_id = response.headers.get("x-request-id")
    suffix = f"，请求 ID：{request_id[:128]}" if request_id and not (api_key and api_key in request_id) else ""
    return f"{detail[:500]}（上游状态码：{response.status_code}{suffix}）"


def parse_stream_chunk(provider: ProviderFormat, data: dict) -> tuple[str, bool, str | None]:
    if "error" in data or data.get("type") == "error":
        error = data.get("error")
        detail = error.get("message") if isinstance(error, dict) else error
        raise StreamFailure(str(detail or "上游服务报告错误。"))

    reason = None
    text = ""
    finished = False
    if provider == "anthropic":
        if data.get("type") == "content_block_delta":
            text = data["delta"].get("text", "")
        elif data.get("type") == "message_delta":
            reason = data["delta"].get("stop_reason")
        finished = data.get("type") == "message_stop"
    elif provider == "gemini":
        if (data.get("promptFeedback") or {}).get("blockReason"):
            raise StreamFailure("请求被上游服务拦截。")
        candidates = data.get("candidates") or []
        if candidates:
            parts = candidates[0].get("content", {}).get("parts", [])
            text = "".join(part.get("text", "") for part in parts)
            reason = candidates[0].get("finishReason")
            finished = reason == "STOP"
    else:
        choices = data.get("choices") or []
        if choices:
            text = (choices[0].get("delta") or {}).get("content") or ""
            reason = choices[0].get("finish_reason")
            finished = reason == "stop"
    if not isinstance(text, str):
        raise StreamFailure("上游文本格式异常。")
    if reason == "model_context_window_exceeded":
        return text, True, "已达模型上下文上限"
    if reason in ("length", "max_tokens", "MAX_TOKENS"):
        return text, True, "回答达到长度上限"
    if reason and reason not in ("stop", "STOP", "end_turn", "stop_sequence"):
        raise StreamFailure(f"上游未正常完成回答（{reason}）。")
    return text, finished, None


class ReplayStream:
    """One producer per generation, with a bounded tail for reconnecting readers."""

    def __init__(self, source):
        self.frames = deque()
        self.start = 0
        self.size = 0
        self.changed = asyncio.Event()
        self.finished = False
        self.task = asyncio.create_task(self.produce(source))

    def publish(self, frame):
        self.frames.append(frame)
        self.size += len(frame)
        while len(self.frames) > 2048 or (self.size > 256_000 and len(self.frames) > 1):
            self.size -= len(self.frames.popleft())
            self.start += 1
        self.changed.set()
        self.changed = asyncio.Event()

    async def produce(self, source):
        try:
            async for frame in source:
                self.publish(frame)
                # Let connected clients drain even when the upstream is buffered.
                await asyncio.sleep(0)
        except Exception:
            logger.exception("Chat stream interrupted")
            self.publish('event: error\ndata: {"detail":"生成中断，请查看历史或重试。"}\n\n')
        finally:
            self.finished = True
            self.changed.set()

    async def read(self, offset):
        while True:
            if offset < self.start:
                yield 'event: error\ndata: {"detail":"续传缓存已过期，请查看历史或重试。"}\n\n'
                return
            if offset < self.start + len(self.frames):
                frame = self.frames[offset - self.start]
                offset += 1
                yield frame
            elif self.finished:
                return
            else:
                await self.changed.wait()


streams: dict[tuple[str, uuid.UUID], ReplayStream] = {}


def expire_stream(key, stream):
    if streams.get(key) is stream:
        del streams[key]


def sse_response(frames):
    return StreamingResponse(frames, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def component_span(text: str, repair: ComponentRepair) -> tuple[int, int, str]:
    """Offsets are Unicode code points. Skip examples nested in ordinary code fences."""
    opening = re.compile(r"^ {0,3}(`{3,}|~{3,})([^\n]*)$", re.M)
    cursor = 0
    while match := opening.search(text, cursor):
        marker, info = match.groups()
        if marker.startswith("`") and "`" in info:
            cursor = match.end()
            continue
        close = re.compile(r"^ {0,3}" + marker[0] + "{" + str(len(marker)) + r",}[ \t]*\r?$", re.M)
        end = close.search(text, match.end())
        if match.start() == repair.start and info.strip() == repair.kind + "-render":
            stop = end.end() if end else len(text)
            return match.start(), stop, text[match.end()+1:end.start() if end else stop]
        if not end or match.start() >= repair.start:
            break
        cursor = end.end()
    raise HTTPException(status_code=422, detail="未找到对应的组件，请刷新会话。")


def preserve_visual_id(kind, previous, body):
    if kind == "svg":
        root = r"""^\s*<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>"""
        attr = r"""\sid\s*=\s*["']([A-Za-z_][\w.-]{0,63})["']"""
        old, new = re.match(root, previous), re.match(root, body)
        token = old and re.search(attr, old[0])
        if token and new:
            current = re.search(attr, new[0])
            if current and current[1] != token[1]:
                raise StreamFailure("修复后的 SVG 必须保留原图 ID。")
            if not current:
                return body.replace("<svg", f'<svg id="{token[1]}"', 1)
    elif kind in ("chart", "image"):
        try:
            old = json.loads(previous)
        except ValueError:
            return body
        token = old.get("id") if isinstance(old, dict) else None
        if isinstance(token, str) and re.fullmatch(r"[A-Za-z_][\w.-]{0,63}", token):
            data = json.loads(body)
            if data.get("id") != token:
                data["id"] = token
                return json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return body


def repaired_answer(original, span, kind, output):
    text = output.strip()
    lines = text.splitlines()
    opening = re.fullmatch(r"(`{3,}|~{3,})[ \t]*" + kind + "-render", lines[0]) if lines else None
    if not opening or len(lines) < 3:
        raise StreamFailure("未返回完整的修复组件。")
    marker = opening[1]
    close = re.compile(r" {0,3}" + marker[0] + "{" + str(len(marker)) + r",}[ \t]*")
    if not close.fullmatch(lines[-1]) or any(close.fullmatch(line) for line in lines[1:-1]):
        raise StreamFailure("修复结果必须只有一个组件。")
    body = "\n".join(lines[1:-1]).strip()
    if not body or body == span[2].strip():
        raise StreamFailure("模型未给出新的修复内容。")
    if kind == "image":
        try:
            validate_gallery(json.loads(body))
        except (ValueError, TypeError) as exc:
            raise StreamFailure("图片搜索参数无效。") from exc
    if kind in ("chart", "three"):
        try:
            parsed = json.loads(body)
            if not isinstance(parsed, dict) or not parsed.get("objects" if kind == "three" else "series"):
                raise ValueError()
        except ValueError as exc:
            raise StreamFailure("修复结果缺少有效的组件数据。") from exc
    preserved = preserve_visual_id(kind, span[2], body)
    if preserved != body:
        text = "\n".join([lines[0], preserved, lines[-1]])
    return original[:span[0]] + text + original[span[1]:]


@app.post("/api/chat")
async def chat(request: ChatRequest) -> StreamingResponse:
    key = (request.session_id, request.request_id)
    stream = streams.get(key)
    if request.resume_from is not None:
        # Never fall through to another paid request on an expired cursor.
        if not stream or not stream.start <= request.resume_from <= stream.start + len(stream.frames):
            raise HTTPException(status_code=410, detail="无法续传，请查看历史或重试。")
        return sse_response(stream.read(request.resume_from))
    if stream:
        raise HTTPException(status_code=409, detail="本次生成已经开始。")
    if request.request_id and len(streams) >= 32:
        oldest = next((k for k, item in streams.items() if item.finished), None)
        if oldest is None:
            raise HTTPException(status_code=503, detail="生成任务过多，请稍后重试。")
        del streams[oldest]
    provider_format = runtime_settings["provider_format"]
    api_key = runtime_settings["api_key"]
    base_url = normalize_base_url(runtime_settings["base_url"])
    model = runtime_settings["model"]
    thinking_level = runtime_settings["thinking_level"]
    is_local = bool(runtime_settings["local_enabled"])
    if is_local:
        provider_format = "openai"
        base_url = "http://127.0.0.1:8001/v1"
        model = LOCAL_MODEL_NAME
        api_key = LOCAL_API_KEY
    loopback = provider_origin(base_url)[1] in LOOPBACK_HOSTS
    if not api_key and not (loopback and provider_format == "openai"):
        raise HTTPException(
            status_code=503,
            detail="服务端尚未配置 API Key，请在顶部的“配置接口”中填写。",
        )
    repair = request.repair
    if repair and (not request.retry_of_message_id or request.content or request.images):
        raise HTTPException(status_code=422, detail="修复时请指定原回答。")
    if request.retry_of_message_id is None and not request.content.strip() and not request.images:
        raise HTTPException(status_code=422, detail="请输入消息或选择图片。")
    if request.retry_of_message_id is None:
        validate_images(request.images)

    with db_connection() as connection:
        session = connection.execute(
            "SELECT id, title, title_edited FROM sessions WHERE id = ?", (request.session_id,)
        ).fetchone()
        if session is None:
            raise HTTPException(status_code=404, detail="会话不存在，请新建会话。")
        if request.retry_of_message_id is not None:
            target = connection.execute(
                "SELECT id, role, reply_to, content FROM messages WHERE session_id = ? AND id = ?",
                (request.session_id, request.retry_of_message_id),
            ).fetchone()
            if target is None:
                raise HTTPException(status_code=404, detail="要重试的消息不存在。")
            if repair:
                if target["role"] != "assistant":
                    raise HTTPException(status_code=422, detail="只能修复助手消息。")
                original, _ = parse_stored_content(target["content"], False)
                span = component_span(original, repair)
            question_id = target["id"] if target["role"] == "user" else target["reply_to"]
            if question_id is None:
                question_id = connection.execute(
                    "SELECT MAX(id) FROM messages WHERE session_id = ? AND role = 'user' AND id < ?",
                    (request.session_id, target["id"]),
                ).fetchone()[0]
            if question_id is None:
                raise HTTPException(status_code=422, detail="找不到对应的用户提问。")
        else:
            timestamp = now_iso()
            question_id = connection.execute(
                "INSERT INTO messages (session_id, role, content, created_at, has_images) VALUES (?, 'user', ?, ?, ?)",
                (request.session_id, serialize_user_content(request.content.strip(), request.images),
                 timestamp, bool(request.images)),
            ).lastrowid
            connection.execute("UPDATE sessions SET draft_content = '' WHERE id = ?", (request.session_id,))
            if session["title"] == "新对话" and not session["title_edited"]:
                connection.execute(
                    "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
                    ((request.content.strip() or request.images[0].name)[:32], timestamp, request.session_id),
                )
            else:
                connection.execute(
                    "UPDATE sessions SET updated_at = ? WHERE id = ?",
                    (timestamp, request.session_id),
                )
        history_rows = []
        for row in conversation_rows(connection, request.session_id, latest_only=True):
            history_rows.append(row)
            if row["id"] == question_id:
                break
        else:
            raise HTTPException(status_code=422, detail="找不到对应的用户提问。")

    instructions = CHAT_CONTRACTS.get(request.visual_mode or runtime_settings["visual_mode"], BASE_PROMPT)
    if repair:
        if repair.kind not in REPAIR_PROMPTS:
            raise HTTPException(status_code=503, detail="组件规范不可用，暂时无法修复。")
        instructions = REPAIR_PROMPTS[repair.kind]
        question, _ = parse_stored_content(history_rows[-1]["content"], history_rows[-1].get("has_images"))
        task = json.dumps({"原问题": question, "组件类型": repair.kind + "-render",
                           "诊断": repair.reason, "源码": span[2]}, ensure_ascii=False)
        history_rows = [{"role": "user", "content": task, "has_images": False}]
    history = provider_history(history_rows, provider_format)
    if provider_format == "anthropic":
        payload = anthropic_payload(model, history, thinking_level)
        payload["system"] = instructions
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01", "Content-Type": "application/json"}
        messages_url = f"{base_url}/messages" if base_url.endswith("/v1") else f"{base_url}/v1/messages"
    elif provider_format == "gemini":
        payload = {"contents": history, "generationConfig": {"maxOutputTokens": MAX_TOKENS}}
        payload["systemInstruction"] = {"parts": [{"text": instructions}]}
        headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
        messages_url = gemini_stream_url(base_url, model)
    else:
        payload = {"model": model, "messages": [{"role": "system", "content": instructions}, *history],
                   "max_tokens": MAX_TOKENS}
        if is_local:
            payload["chat_template_kwargs"] = {"enable_thinking": thinking_level != "low"}
        elif not loopback:
            payload["reasoning_effort"] = thinking_level
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        messages_url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"

    async def event_stream():
        full_content = ""
        limit = None
        usage = None
        active_mode = request.visual_mode or runtime_settings["visual_mode"]
        timeout = httpx.Timeout(connect=CONNECT_TIMEOUT, read=READ_TIMEOUT, write=WRITE_TIMEOUT, pool=POOL_TIMEOUT)
        try:
            async with httpx.AsyncClient(
                timeout=timeout,
                proxy=None if loopback else UPSTREAM_PROXY_URL,
                trust_env=False,
            ) as client:
                omitted = await fit_context(client, messages_url, headers, payload, provider_format, is_local, instructions)
                for attempt in range(MAX_PROVIDER_ATTEMPTS):
                    async with client.stream("POST", messages_url, json={**payload, "stream": True}, headers=headers) as response:
                        if response.status_code in TRANSIENT_STATUS_CODES and attempt < MAX_PROVIDER_ATTEMPTS - 1:
                            await asyncio.sleep(0.6 * (2**attempt))
                            continue
                        if response.is_error:
                            await response.aread()
                            detail = upstream_error_detail(response, api_key)
                            yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
                            return
                        finished = False
                        async for line in response.aiter_lines():
                            if line.startswith("event:") and line[6:].strip() == "error":
                                raise StreamFailure("上游服务在生成过程中报告错误。")
                            if not line.startswith("data:"):
                                continue
                            raw = line[5:].strip()
                            if not raw:
                                continue
                            if raw == "[DONE]" and provider_format == "openai":
                                finished = True
                                break
                            try:
                                chunk = json.loads(raw)
                                text, terminal, limit = parse_stream_chunk(provider_format, chunk)
                            except (ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
                                raise StreamFailure("无法解析上游响应，回答可能不完整。") from exc
                            if isinstance(chunk, dict):
                                chunk_usage = chunk.get("usage") or chunk.get("usageMetadata")
                                if isinstance(chunk_usage, dict):
                                    usage = chunk_usage
                            finished |= terminal
                            if text:
                                full_content += text
                                yield f"data: {json.dumps({'text': text}, ensure_ascii=False)}\n\n"
                            if limit:
                                break
                        if not finished:
                            raise StreamFailure("连接提前结束，未收到回答完成标记。")
                        break
            if not full_content:
                detail = f"{limit}，未收到正文。请缩短上下文或降低思考强度。" if limit else "第三方 AI 服务没有返回文本内容。"
                yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
                return
            logger.info(
                "chat_done provider=%s model=%s thinking=%s visual_mode=%s max_tokens=%s prompt_chars=%d output_chars=%d limit=%s usage=%s",
                "local" if is_local else provider_format, model, thinking_level, active_mode,
                payload.get("max_tokens") or (payload.get("generationConfig") or {}).get("maxOutputTokens"),
                len(instructions), len(full_content), limit or "none", usage,
            )
            if repair:
                if limit:
                    raise StreamFailure("修复结果不完整。")
                full_content = repaired_answer(original, span, repair.kind, full_content)
            with db_connection() as connection:
                connection.execute(
                    "INSERT INTO messages (session_id, role, content, created_at, model, provider_format, thinking_level, reply_to) "
                    "VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?)",
                    (request.session_id, full_content, now_iso(), model, "local" if is_local else provider_format, thinking_level, question_id),
                )
                connection.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now_iso(), request.session_id))
            result = {}
            if omitted:
                result["notice"] = f"为保留最大输出额度，本次未发送最早的 {omitted} 轮对话，历史记录仍保留。"
            if limit:
                result["warning"] = f"{limit}，已保存部分回答。可发送“继续”让模型接着写，或精简上下文后重试。"
            yield f"event: done\ndata: {json.dumps(result, ensure_ascii=False)}\n\n"
        except StreamFailure as exc:
            detail = f"{exc} 本次回答未保存，请重试。"
            yield f"event: error\ndata: {json.dumps({'detail': detail}, ensure_ascii=False)}\n\n"
        except httpx.TimeoutException:
            yield f"event: error\ndata: {json.dumps({'detail': f'第三方 AI 服务在 {READ_TIMEOUT:g} 秒内没有完成响应。'}, ensure_ascii=False)}\n\n"
        except httpx.RequestError as exc:
            logger.warning("Upstream streaming connection failed: %s target=%s", type(exc).__name__, messages_url)
            yield f"event: error\ndata: {json.dumps({'detail': f'暂时无法连接第三方 AI 服务（{type(exc).__name__}）。'}, ensure_ascii=False)}\n\n"

    if request.request_id is None:
        return sse_response(event_stream())
    stream = streams[key] = ReplayStream(event_stream())
    loop = asyncio.get_running_loop()
    stream.task.add_done_callback(lambda _: loop.call_later(45, expire_stream, key, stream))
    return sse_response(stream.read(0))
