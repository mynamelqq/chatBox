"""Opt-in two-stage generation experiment. No service startup or writes on import."""
import asyncio
import json
import math
import re
import xml.etree.ElementTree as ET


PLAN = """Write a complete illustrated explanation in natural Chinese Markdown. Answer the question thoroughly, unpack the central mechanisms with concrete examples, include meaningful distinctions and practical implications. Organize around the reader's needs. For each distinct structure or change worth seeing, including later subsections, put a standalone line [[draw: ...]] next to its explanation. Each brief goes to an independent illustrator who sees only the question and that brief. Specify a small accurate worked instance, its parts, exact relationships, directions and the insight to make visible. Separate unrelated ideas. Leave explanations in prose. No diagram code or ASCII art."""

ART = """Create one precise Chinese textbook illustration, only a fenced svg-render. Use a compact example with real values and draw its internal geometry. Make the important relationship visible at a glance. Show containment by nesting, contiguous elements by shared edges, correspondences by alignment. For physical mechanisms draw actual shapes. Leave dedicated clear lanes for each link, checking direction and endpoints. Use a tightly fitted viewBox 640 wide and height as needed. Regular dark labels around 20 units, only short names and values. Keep titles in <title> only. Omit decorative panels, legends that duplicate labels and explanatory sentences. Crisp 1.8 unit outlines, light neutral fills with slate edges for context, pale green with green edges for focus, blue for contrast. Reuse colors by role. Neutral gray connectors. Check every label fits and no line crosses text."""

ART += ' Check for information lost or misrepresented at every position. Use viewBox="0 0 640 H" replacing H with the height.'

SLOT = re.compile(r"^[ \t]*\[\[draw[:：][ \t]*(.+?)\]\][ \t]*\r?$", re.MULTILINE)


def extract_svg(answer):
    # Match the existing renderer's recovery for a mistaken fence-name closing tag.
    answer = re.sub(r"</svg-render>(?=\s*(?:```)?\s*$)", "</svg>", answer)
    match = re.fullmatch(r"(?:```(?:svg-render|svg|xml)\s*)?(<svg\b.*</svg>)(?:\s*```)?", answer.strip(), re.S)
    if not match:
        raise ValueError("Expected one SVG")
    svg = match[1]
    root = ET.fromstring(svg)
    if 'viewBox' not in root.attrib or not root.findall('{*}title'):
        raise ValueError("Missing viewBox or title")
    bounds = [float(v) for v in root.attrib['viewBox'].replace(',', ' ').split()]
    if len(bounds) != 4 or not all(map(math.isfinite, bounds)) or min(bounds[2:]) <= 0:
        raise ValueError("Invalid viewBox")
    # Structural check only. Rendering must still go through web/svg/validate.js.
    return svg


def assemble(plan, drawings):
    parts = SLOT.split(plan)
    if len(drawings) != len(parts) // 2:
        raise ValueError("Drawing count differs from plan")
    for index, svg in enumerate(drawings):
        parts[2 * index + 1] = f"\n\n```svg-render\n{svg}\n```\n" if svg else ""
    return "".join(parts).strip()


async def illustrate(question, generate, protocol, *, plan=None, concurrency=3, review=None):
    """generate(system, user) is an async callable. Failed slots retain their briefs for retry."""
    if concurrency < 1:
        raise ValueError("Concurrency must be positive")
    if plan is None:
        plan = await generate(PLAN, question)
    briefs = SLOT.findall(plan)
    gate = asyncio.Semaphore(concurrency)

    async def draw(brief):
        async with gate:
            user = json.dumps(dict(question=question, brief=brief), ensure_ascii=False)
            try:
                system = ART + "\n" + protocol
                svg = extract_svg(await generate(system, user))
                if review:
                    reason = await review(brief, svg)
                    if reason:
                        revision = json.dumps(dict(question=question, brief=brief, svg=svg,
                                                   feedback=reason), ensure_ascii=False)
                        svg = extract_svg(await generate(system, revision))
                        if await review(brief, svg):
                            raise ValueError("Revision failed review")
                return svg, None
            except Exception as error:
                return None, type(error).__name__

    rows = await asyncio.gather(*(draw(b) for b in briefs))
    drawings = [svg for svg, _ in rows]
    return dict(q=question, c=assemble(plan, drawings), plan=plan, drawings=drawings,
                errors=[error for _, error in rows])
