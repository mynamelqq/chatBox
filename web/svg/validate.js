const NS = "http://www.w3.org/2000/svg";
export const MAX_SOURCE = 160_000;

const elements = new Map(Object.entries({
  svg: "viewBox width height xmlns preserveAspectRatio",
  title: "", desc: "", g: "", defs: "",
  rect: "x y width height rx ry", circle: "cx cy r", ellipse: "cx cy rx ry",
  path: "d", line: "x1 y1 x2 y2", polygon: "points", polyline: "points",
  text: "x y dx dy", tspan: "x y dx dy",
  marker: "viewBox refX refY markerWidth markerHeight markerUnits orient",
  linearGradient: "x1 y1 x2 y2 gradientUnits", radialGradient: "cx cy fx fy r gradientUnits",
  stop: "offset stop-color stop-opacity",
}).map(([tag, attrs]) => [tag, new Set(attrs.split(" "))]));
const common = new Set(("id fill stroke color fill-opacity stroke-opacity opacity stroke-width " +
  "stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset fill-rule transform " +
  "font-family font-size font-weight font-style text-anchor dominant-baseline letter-spacing").split(" "));
const enums = {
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
const paint = /^(?:none|transparent|currentColor|#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|[a-z]{1,24}|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\))$/i;

function check(ok) {
  if (!ok) throw new Error("SVG 格式错误或包含不支持的内容");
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
    case "fill": case "stroke": case "color": case "stop-color": return paint.test(value);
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

// Only serialize a new, detached SVG with explicitly permitted attributes.
// No DOM nodes from the parsed document are inserted into the chat page.
export function validateSvg(source) {
  check(source.length <= MAX_SOURCE && !/<!(?!--)|<\?/.test(source));
  const root = new DOMParser().parseFromString(source, "application/xml").documentElement;
  check(root.nodeName === "svg" && (root.namespaceURI === NS || !root.namespaceURI));
  const doc = document.implementation.createDocument(NS, "svg");
  const ids = new Map();
  const references = [];
  let count = 0;
  function visit(node, output, depth, inMarker) {
    const tag = node.nodeName;
    const allowed = elements.get(tag);
    check(allowed && node.namespaceURI === root.namespaceURI && (depth === 0 || tag !== "svg"));
    check(depth < 32 && ++count <= 1500 && node.attributes.length <= 40);
    // A non-painted placeholder can have an unfinished numeric coordinate.
    // Still validate every other attribute, namespace and child before omitting it.
    const invisible = ["circle", "ellipse", "rect", "line"].includes(tag) &&
      node.getAttribute("fill") === "none" && !node.closest("[stroke]") &&
      !node.hasChildNodes() && !node.hasAttribute("id");
    let skip = false;
    for (const attr of node.attributes) {
      const name = attr.name;
      const value = attr.value.trim();
      // Discard known export metadata. Never copy CSS from the input.
      if (!depth && name === "data-d-component" && value === "svg") continue;
      if (!depth && name === "style" && /^color:\s*rgb\(\s*\d{1,3},\s*\d{1,3},\s*\d{1,3}\s*\);?$/i.test(value)) continue;
      const marker = (name === "marker-end" || name === "marker-start") &&
        ["line", "path", "polyline", "polygon"].includes(tag) && !inMarker;
      check(allowed.has(name) || common.has(name) || marker);
      const ref = /^url\(#([a-zA-Z_][\w.-]{0,63})\)$/.exec(value);
      if (ref) {
        check(marker || name === "fill" || name === "stroke");
        references.push([ref[1], marker]);
      } else {
        if (invisible && allowed.has(name) && !length(value)) {
          skip = true;
          continue;
        }
        check(marker ? value === "none" : validValue(name, value));
      }
      if (name === "id") {
        check(!ids.has(value));
        ids.set(value, tag);
      }
      if (name !== "xmlns") output.setAttribute(name, value);
    }
    if (skip) return false;
    for (const child of node.childNodes) {
      if (child.nodeType === Node.COMMENT_NODE) continue;
      if (child.nodeType === Node.TEXT_NODE) {
        if (["title", "desc", "text", "tspan"].includes(tag)) output.append(child.data);
        else check(!child.data.trim());
        continue;
      }
      check(child.nodeType === Node.ELEMENT_NODE && elements.has(child.nodeName));
      const copy = doc.createElementNS(NS, child.nodeName);
      if (visit(child, copy, depth + 1, inMarker || tag === "marker") !== false) output.append(copy);
    }
  }
  const svg = doc.documentElement;
  visit(root, svg, 0, false);
  for (const [id, marker] of references) {
    check(marker ? ids.get(id) === "marker" : ["linearGradient", "radialGradient"].includes(ids.get(id)));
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
  return svg;
}
