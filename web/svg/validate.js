import { clipArrows } from "./clip.js?v=4";

// Escape comparisons, never guess tag names, closing delimiters or missing quotes.
export function escapeComparisons(source) {
  let tag = false, quote = "", start = 0, result = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (tag) {
      if (c === "'" || c === '"') quote = c;
      if (c === ">") tag = false;
    } else if (c === "<") {
      if (source.startsWith("<!--",i)) {
        const stop = source.indexOf("-->",i+4);
        if (stop < 0) break;
        i = stop+2;
        continue;
      }
      if (!/[\s\d=+\-.]/.test(source[i+1])) { tag = true; continue; }
    }
    if (c === "<" && (quote || !tag)) {
      result += source.slice(start,i) + "&lt;";
      start = i+1;
    }
  }
  return result + source.slice(start);
}

const NS = "http://www.w3.org/2000/svg";
export const MAX_SOURCE = 160_000;

const elements = new Map(Object.entries({
  svg: "viewBox width height xmlns preserveAspectRatio",
  title: "", desc: "", g: "", defs: "", use: "x y", clipPath: "",
  rect: "x y width height rx ry", circle: "cx cy r", ellipse: "cx cy rx ry",
  path: "d", line: "x1 y1 x2 y2", polygon: "points", polyline: "points",
  text: "x y dx dy", tspan: "x y dx dy",
  marker: "viewBox refX refY markerWidth markerHeight markerUnits orient",
  linearGradient: "x1 y1 x2 y2 gradientUnits", radialGradient: "cx cy fx fy r gradientUnits",
  stop: "offset stop-color stop-opacity",
}).map(([tag, attrs]) => [tag, new Set(attrs.split(" "))]));
const common = new Set(("id fill stroke color fill-opacity stroke-opacity opacity stroke-width visibility display " +
  "stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset fill-rule transform " +
  "font-family font-size font-weight font-style text-anchor dominant-baseline letter-spacing clip-path").split(" "));
const enums = {
  visibility: ["visible", "hidden", "collapse"],
  display: ["none", "inline", "block"],
  "stroke-linecap": ["round", "butt", "square"],
  "stroke-linejoin": ["round", "miter", "bevel"],
  "fill-rule": ["evenodd", "nonzero"],
  "text-anchor": ["start", "middle", "end"],
  "font-style": ["normal", "italic", "oblique"],
  "dominant-baseline": ["auto", "middle", "central", "hanging", "alphabetic", "text-before-edge", "text-after-edge"],
  gradientUnits: ["userSpaceOnUse", "objectBoundingBox"],
  markerUnits: ["strokeWidth", "userSpaceOnUse"],
  preserveAspectRatio: ["xMidYMid meet", "xMidYMid", "none"],
};
const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numeric = value => value && value.length <= 32 && number.test(value) && Math.abs(Number(value)) <= 100000;
const length = value => numeric(value.replace(/(?:px|%)$/, ""));
const numbers = value => value.split(/[,\s]+/);
const themePaint = new Map([
  ["var(--ink)", "currentColor"], ["var(--edge)", "#94a3b8"], ["var(--soft)", "#64748b"],
  ["var(--surface)", "#ffffff"], ["var(--surface-subtle)", "#f1f5f9"]
]);
const paint = /^(?:none|transparent|currentColor|#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|[a-z]{1,24}|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\))$/i;

export class SvgFormatError extends Error {}

function check(ok, reason = "图解结构或属性值无效") {
  if (!ok) throw new SvgFormatError(reason);
}

const inlineSafeStyleProp = /^(?:-webkit-)?[a-z][a-z0-9-]{0,39}$/;
const unsafeStyleValue = /url\s*\(|image-set\s*\(|(?:^|[^\w-])image\s*\(|expression\s*\(|@import|behavior|-moz-binding|[\\<>{}]|\/\*/i;

// Canonicalize inert metadata and presentation syntax, never execute CSS.
// Every emitted pair still goes through the same attribute and reference checks.
function presentation(node, inline = false) {
  const attrs = new Map();
  for (const attr of node.attributes) {
    const name = attr.name;
    if (/^(?:aria-|data-)/.test(name) ||
        ["role", "focusable", "tabindex", "class", "style", "xmlns:xlink"].includes(name)) continue;
    if (inline && ["cursor", "pointer-events", "user-select", "touch-action", "vector-effect"].includes(name)) continue;
    attrs.set(name, attr.value.trim());
  }
  const style = node.getAttribute("style");
  let inlineCss = "";
  if (style) {
    const kept = [];
    for (const rule of style.split(";")) {
      if (!rule.trim()) continue;
      const colon = rule.indexOf(":");
      const name = rule.slice(0, colon).trim().toLowerCase();
      const val = rule.slice(colon + 1).trim();
      if (inline) {
        check(colon > 0 && inlineSafeStyleProp.test(name) && val.length > 0 && val.length <= 240 && !unsafeStyleValue.test(val),
          "图解包含不安全的内联样式");
        kept.push(name + ":" + val);
      } else {
        check(colon > 0 && (common.has(name) && name !== "id" ||
          ["stop-color","stop-opacity","marker-start","marker-end"].includes(name)),
          "图解包含无法转换的内联样式，请使用 SVG 展示属性");
        attrs.set(name, val);
      }
    }
    if (kept.length) inlineCss = kept.join(";");
  }
  return { attrs, inlineCss };
}

function validValue(name, value) {
  if (Object.hasOwn(enums, name)) return enums[name].includes(value);
  switch (name) {
    case "id": return /^[a-zA-Z_][\w.-]{0,63}$/.test(value);
    case "xmlns": return value === NS;
    case "viewBox": {
      const parts = numbers(value);
      return parts.length === 4 && parts.every(numeric) && +parts[2] > 0 && +parts[3] > 0;
    }
    case "fill": case "stroke":
      return value === "context-fill" || value === "context-stroke" || paint.test(value);
    case "color": case "stop-color": return paint.test(value);
    case "font-family": return /^[\p{L}\d ,'"_-]{1,256}$/u.test(value);
    case "font-weight": return /^(normal|bold|lighter|bolder|[1-9]00)$/.test(value);
    case "d": return /^[Mm][MmLlHhVvCcSsQqTtAaZz\d.,+\seE-]+$/.test(value);
    case "points": return numbers(value).every(numeric);
    case "stroke-dasharray": return value === "none" || numbers(value).every(length);
    case "transform": return value.length <= 256 &&
      /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\d.,+\seE-]+\)[ ,]*)+$/.test(value);
    case "orient": return ["auto", "auto-start-reverse"].includes(value) || numeric(value);
    default: return length(value);
  }
}

// SVG text has no Markdown renderer. Only convert short, unambiguous inline
// expressions to plain text. Leave unsupported notation intact.
const symbols = new Map(Object.entries({
  times:"×", cdot:"·", div:"÷", pm:"±", le:"≤", leq:"≤", ge:"≥", geq:"≥",
  neq:"≠", approx:"≈", to:"→", rightarrow:"→", leftarrow:"←", pi:"π", infty:"∞",
}));
function labelText(text) {
  return text.replace(/\\\(([^()\n]{1,120})\\\)/g, (original, expression) => {
    const plain = expression.replace(/\^(?:\{\\circ\}|\\circ\b)/g, "°")
      .replace(/\\([a-zA-Z]+)/g, (token, key) => symbols.get(key) ?? token);
    return /[\\{}^_]/.test(plain) ? original : plain;
  });
}

// Only serialize a new, detached SVG with explicitly permitted attributes.
// No DOM nodes from the parsed document are inserted into the chat page.
// Only opted-in diagram nodes receive defaults. Work on sanitized SVG elements.
function styleNode(group, kind) {
  const colors = new Map([
    ["neutral","#697c97"],["normal","#4269df"],["focus","#0d9488"],
    ["warn","#dc7729"],["orange","#d97706"],["purple","#7c3aed"],
    ["blue","#2563eb"],["green","#16a34a"],["cyan","#0891b2"],
  ]);
  const region = kind === "region";
  if (!region && !colors.has(kind)) return;
  const labels = [...group.children].filter(el=>el.localName === "text");
  if (!labels.length) return;
  const rect = group.querySelector(":scope > rect");
  if (!rect) return;
  const preset = (el, key, value) => {
    if (!el.hasAttribute(key)) el.setAttribute(key,String(value));
  };
  const textWidth = (el, size) => Array.from(el.textContent).reduce(
    (sum, ch) => sum + (/[\x00-\x7f]/.test(ch) ? size * 0.62 : size), 0
  );
  const width = Math.max(...labels.map((el,i)=>Array.from(el.textContent).length * (i ? 11 : 13))) + 16;
  preset(rect,"width",width);
  preset(rect,"height",region ? 120 : labels.length === 1 ? 38 : 20 + 16*labels.length);
  if (!rect.hasAttribute("ry")) preset(rect,"rx",region ? 12 : 7);
  const ink = rect.closest("[stroke]")?.getAttribute("stroke") || (region ? "#94a3b8" : colors.get(kind));
  const themed = !rect.closest("[stroke],[fill]") && !region;
  if (themed && kind !== "focus" && !rect.closest("[stroke-opacity]")) preset(rect,"stroke-opacity",0.54);
  if (region) {
    if (!rect.closest("[stroke]")) preset(rect,"stroke-opacity",0.65);
    if (!rect.closest("[stroke-dasharray]")) preset(rect,"stroke-dasharray","6 4");
  }
  preset(rect,"stroke",ink);
  if (!rect.closest("[stroke-width]")) preset(rect,"stroke-width",1.5);
  if (!rect.hasAttribute("fill")) {
    rect.setAttribute("fill",ink);
    if (!rect.closest("[fill-opacity]")) preset(rect,"fill-opacity",region ? 0.04 : 0.1);
  }
  const rectWidth = Number(rect.getAttribute("width"));
  const center = (pos,size) => Number(rect.getAttribute(pos)) + Number(rect.getAttribute(size))/2;
  const x = center("x","width"), y = region ? Number(rect.getAttribute("y")) + 18 : center("y","height");
  labels.forEach((el,i)=>{
    if (themed && !el.closest("[fill],[color]")) {
      const text = {
        normal:"#254797",focus:"#05665c",warn:"#914609",neutral:"#324560",
        orange:"#914609",purple:"#5b21b6",blue:"#254797",green:"#166534",cyan:"#155e75",
      };
      preset(el,"fill",i ? "#35475f" : text[kind]);
    }
    if (!el.closest("[font-size]")) {
      const base = i ? 11 : 13;
      const needed = textWidth(el, base);
      const fit = Number.isFinite(rectWidth) && rectWidth > 24 && needed > rectWidth - 14
        ? Math.max(9.5, Math.floor((base * (rectWidth - 14) / needed) * 2) / 2)
        : base;
      preset(el,"font-size",fit);
    }
    if (!el.closest("[font-weight]")) preset(el,"font-weight",i || kind === "neutral" ? 400 : kind === "focus" ? 600 : 500);
    if (i && !el.closest("[opacity]")) preset(el,"opacity",0.8);
    if (Number.isFinite(x) && !el.hasAttribute("x")) {
      preset(el,"x",x);
      if (!el.closest("[text-anchor]")) preset(el,"text-anchor","middle");
    }
    if (Number.isFinite(y) && !el.hasAttribute("y")) {
      preset(el,"y",y + (region ? i : i-(labels.length-1)/2)*16);
      preset(el,"dominant-baseline","middle");
    }
  });
}

export function isSafeSvgElement(tag) {
  return elements.has(tag);
}

const SAFE_SVG_THEME_VAR = /^var\(--(?:surface|surface-subtle|surface-secondary|edge|edge-strong|ink|soft|muted|accent|accent-soft|accent-ink|svg-[a-z0-9-]+|dil-[a-z0-9-]+)\)$/;

export function isSafeSvgAttr(tag, name, rawValue) {
  const allowed = elements.get(tag);
  if (!allowed) return false;
  if (!["string", "number", "boolean"].includes(typeof rawValue)) return false;
  const value = String(rawValue).trim();
  if (!value || value.length > 4096) return false;
  if (/^on/i.test(name) || name === "style") return false;
  if (name === "aria-label" || name === "role") return value.length <= 200;
  if (name === "href" || name === "xlink:href") {
    return /^#[a-zA-Z_][\w.-]{0,63}$/.test(value);
  }
  if (name === "clip-path" || name === "marker-start" || name === "marker-mid" || name === "marker-end") {
    return /^url\(#([a-zA-Z_][\w.-]{0,63})\)$/.test(value);
  }
  if (name === "fill" || name === "stroke" || name === "color" || name === "stop-color") {
    if ((name === "fill" || name === "stroke") && /^url\(#([a-zA-Z_][\w.-]{0,63})\)$/.test(value)) return true;
    if (SAFE_SVG_THEME_VAR.test(value)) return true;
    const mapped = themePaint.get(value) ?? value;
    return validValue(name, mapped);
  }
  if (!allowed.has(name) && !common.has(name)) return false;
  return validValue(name, value);
}

export function validateSvg(source, { inline = false } = {}) {
  check(source.length <= MAX_SOURCE, "图解超过长度限制");
  check(!/<!(?!--)|<\?/.test(source), "图解不允许文档声明或处理指令");
  // Normalize accidental fence-name closing tag and escape bare ampersands.
  const xml = escapeComparisons(source)
    .replace(/^(\s*)<native(?=[\s>])/,"$1<svg")
    .replace(/<\/native>\s*$/, "</svg>")
    .replace(/<\/svg-render>?\s*$/i, "</svg>")
    .replace(/&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);)/g, "&amp;");
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const root = parsed.documentElement;
  check(root.nodeName === "svg" && (root.namespaceURI === NS || !root.namespaceURI) &&
    !parsed.getElementsByTagName("parsererror").length,
    "SVG 文档无法解析，请检查标签闭合、属性引号和特殊字符");
  // Translate simple text breaks only. Every resulting tspan is validated below.
  for (const label of root.querySelectorAll("text")) {
    // Historical fences sometimes use HTML's inline spelling for an SVG
    // text run. Rebuild only direct, plain runs before normal validation.
    if (!inline) for (const run of [...label.children]) {
      if (run.nodeName !== "span" || run.namespaceURI !== root.namespaceURI ||
          [...run.childNodes].some(n => n.nodeType !== Node.TEXT_NODE) ||
          [...run.attributes].some(a => a.namespaceURI)) continue;
      const line = parsed.createElementNS(root.namespaceURI, "tspan");
      for (const a of run.attributes) line.setAttribute(a.name, a.value);
      line.textContent = run.textContent;
      run.replaceWith(line);
    }
    if (!label.children.length || ![...label.children].every(e=>e.nodeName==="br" &&
        e.namespaceURI===root.namespaceURI && !e.attributes.length && !e.hasChildNodes())) continue;
    const parts=[""];
    for (const child of label.childNodes) {
      if (child.nodeType===1) parts.push("");
      if (child.nodeType===3) parts[parts.length-1]+=child.data;
    }
    const step=parseFloat(label.getAttribute("font-size")) || 16;
    label.replaceChildren(...parts.map((part,i)=>{
      const line=parsed.createElementNS(root.namespaceURI,"tspan");
      line.setAttribute("x",label.getAttribute("x") || "0");
      line.setAttribute("dy",String(step*(i?1.1:-.55*(parts.length-1))));
      line.textContent=part;
      return line;
    }));
  }
  const doc = document.implementation.createDocument(NS, "svg");
  const ids = new Map();
  const references = [];
  let count = 0;
  let copyBudget = MAX_SOURCE;
  function visit(node, output, depth, inMarker, copying = false) {
    const tag = node.nodeName;
    const allowed = elements.get(tag);
    check(allowed && node.namespaceURI === root.namespaceURI && (depth === 0 || tag !== "svg"),
      "图解不支持该元素或命名空间：" + tag.slice(0, 40));
    check(depth < 32 && ++count <= 1500 && node.attributes.length <= 40, "图解层级、元素或属性过多");
    // Expand local geometry into a fresh group. Never emit use/href, fetch a
    // resource, or recursively expand another reference from the copied shape.
    const reuse = tag === "use";
    if (reuse) check(!copying && !inMarker && !node.hasChildNodes(), "不支持嵌套图元引用");
    // A non-painted placeholder can have an unfinished numeric coordinate.
    // Still validate every other attribute, namespace and child before omitting it.
    const invisible = ["circle", "ellipse", "rect", "line"].includes(tag) &&
      node.getAttribute("fill") === "none" && !node.closest("[stroke],[style]") &&
      !node.hasChildNodes() && !node.hasAttribute("id");
    let skip = false;
    // Inline diagrams use app CSS and script-controlled visibility in the sandbox.
    if (inline) {
      for (const attr of node.attributes) {
        if (/^(class|role|hidden|aria-[\w-]+|data-[\w-]+)$/.test(attr.name))
          output.setAttribute(attr.name, attr.value);
        else if (attr.name === "tabindex" && (attr.value === "0" || attr.value === "-1"))
          output.setAttribute("tabindex", attr.value);
        else if (["cursor", "pointer-events", "user-select", "touch-action", "vector-effect"].includes(attr.name) &&
            /^[a-z0-9 -]{1,40}$/i.test(attr.value.trim()))
          output.setAttribute(attr.name, attr.value.trim());
      }
    }
    const { attrs: presAttrs, inlineCss } = presentation(node, inline);
    if (inline && inlineCss) output.setAttribute("style", inlineCss);
    for (const [name, raw] of presAttrs) {
      if (reuse && (name === "href" || name === "xlink:href")) continue;
      if (copying && name === "id") continue;
      if (inline && name === "hidden") continue;
      if (inline && raw === "" && (name === "d" || name === "points" || name === "transform")) continue;
      if (tag === "svg" && (name === "width" || name === "height")) {
        if (raw === "auto") continue;
        if (name === "width" && raw === "full") {
          output.setAttribute("width", "100%");
          continue;
        }
      }
      // Resolve known theme colors to literals. Never evaluate arbitrary CSS.
      const paintToken = (name === "fill" || name === "stroke") && themePaint.get(raw);
      const value = paintToken || raw.replace(/^url\(\s*(['"]?)(#[a-zA-Z_][\w.-]{0,63})\1\s*\)$/, "url($2)");
      const marker = (name === "marker-end" || name === "marker-start") &&
        ["g", "line", "path", "polyline", "polygon"].includes(tag) && !inMarker;
      // Keep normalization idempotent when a validated native fragment is embedded.
      if (tag === "marker" && (name === "marker-start" || name === "marker-end") && value === "none") continue;
      check(allowed.has(name) || common.has(name) || marker, tag + " 不支持属性 " + name.slice(0, 40));
      const ref = /^url\(#([a-zA-Z_][\w.-]{0,63})\)$/.exec(value);
      if (ref) {
        check(marker || name === "fill" || name === "stroke" || name === "clip-path");
        references.push([ref[1], marker ? "marker" : name === "clip-path" ? "clipPath" : "gradient"]);
      } else {
        if (invisible && allowed.has(name) && !length(value)) {
          skip = true;
          continue;
        }
        check(marker ? value === "none" : validValue(name, value), tag + " 的 " + name + " 属性值无效");
      }
      if (name === "id") {
        check(!ids.has(value), "图解存在重复的元素 ID");
        ids.set(value, tag);
      }
      if (name !== "xmlns") output.setAttribute(name, value);
    }
    if (reuse) {
      const link = node.getAttribute("href") ?? node.getAttribute("xlink:href");
      check(/^#[a-zA-Z_][\w.-]{0,63}$/.test(link), "只允许图内引用");
      const shape = parsed.getElementById(link.slice(1));
      check(shape && /^(g|rect|circle|ellipse|line|path|polygon|polyline|text)$/.test(shape.nodeName),
        "图元引用缺失或类型错误");
      const x = output.getAttribute("x") ?? "0", y = output.getAttribute("y") ?? "0";
      check(numeric(x) && numeric(y));
      output.removeAttribute("x");
      output.removeAttribute("y");
      if (+x || +y) output.setAttribute("transform",
        ((output.getAttribute("transform") || "") + " translate(" + x + " " + y + ")").trim());
      const copy = doc.createElementNS(NS, shape.nodeName);
      if (visit(shape, copy, depth+1, false, true) !== false) {
        copyBudget -= new XMLSerializer().serializeToString(copy).length;
        check(copyBudget >= 0, "图元引用展开过大");
        output.append(copy);
      }
      return;
    }
    if (skip) return false;
    if (!inMarker && (tag === "path" || tag === "line" || tag === "polyline") &&
        (output.hasAttribute("stroke") || node.closest("[stroke]"))) {
      if (!output.hasAttribute("stroke-width") && !node.closest("[stroke-width]")) output.setAttribute("stroke-width", "1.6");
      if (!output.hasAttribute("stroke-linecap")) output.setAttribute("stroke-linecap", "round");
      if (!output.hasAttribute("stroke-linejoin")) output.setAttribute("stroke-linejoin", "round");
    }
    // A marker nested under a group must not inherit a reference to itself.
    if (tag === "marker") {
      output.setAttribute("marker-start", "none");
      output.setAttribute("marker-end", "none");
    }
    for (const child of node.childNodes) {
      if (child.nodeType === Node.COMMENT_NODE) continue;
      if (child.nodeType === Node.TEXT_NODE) {
        if (["title", "desc", "text", "tspan"].includes(tag)) output.append(inline ? child.data : labelText(child.data));
        else check(!child.data.trim());
        continue;
      }
      check(child.nodeType === Node.ELEMENT_NODE && elements.has(child.nodeName),
        "图解不支持元素 " + child.nodeName.slice(0, 40));
      const copy = doc.createElementNS(NS, child.nodeName === "use" ? "g" : child.nodeName);
      if (visit(child, copy, depth + 1, inMarker || tag === "marker", copying) !== false) output.append(copy);
    }
    if (tag === "g" && !inMarker && node.hasAttribute("data-node")) styleNode(output,node.getAttribute("data-node"));
  }
  const svg = doc.documentElement;
  visit(root, svg, 0, false);
  for (const [id, type] of references) {
    check(type === "gradient" ? ["linearGradient", "radialGradient"].includes(ids.get(id)) : ids.get(id) === type,
      "图解内部引用缺失或类型错误：" + id);
  }
  if (!svg.hasAttribute("viewBox")) {
    const size = ["width", "height"].map(name => svg.getAttribute(name)?.replace(/px$/, ""));
    check(size.every(n => numeric(n) && +n > 0));
    svg.setAttribute("viewBox", "0 0 " + size.join(" "));
  }
  const [, , w, h] = numbers(svg.getAttribute("viewBox")).map(Number);
  check(w / h >= 0.08 && w / h <= 30);
  const scale = Math.min(1, 4096 / Math.max(w, h));
  svg.setAttribute("width", String(w * scale));
  svg.setAttribute("height", String(h * scale));
  if (!inline) clipArrows(svg);
  return svg;
}
