import { html } from "../render/catalog.js";

// Parse in detached CSSOM objects. Never adopt the source sheet or copy a
// whole rule: shorthand properties can contain both safe and unsafe parts.
const scratch = new CSSStyleSheet();
scratch.insertRule(".source {}");
scratch.insertRule(".result {}");
const [sourceRule, resultRule] = scratch.cssRules;
const properties = new Set(html?.css.split(" ") ?? []);
const functions = new Set("rgb rgba hsl hsla hwb oklch oklab lab lch color color-mix linear-gradient radial-gradient conic-gradient repeat minmax fit-content min max clamp calc var".split(" "));
const customPropName = /^--[a-zA-Z_][\w-]{0,63}$/;
const shorthandWithVar = new Set(["background", "border", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "margin", "padding", "gap", "outline", "font"]);

// Count CSSOM-normalized tracks, ignoring spaces inside minmax() and calc().
// A repeated group can contain multiple tracks, with labels on either side.
function trackCount(value) {
  let depth = 0, count = 0, start = 0;
  for (let i = 0; i <= value.length; i++) {
    if (value[i] === "(") depth++;
    if (value[i] === ")") depth--;
    if (depth || (i < value.length && value[i] !== " ")) continue;
    const track = value.slice(start, i);
    start = i + 1;
    if (!track) continue;
    if (!track.startsWith("repeat(")) count++;
    else {
      const group = /^repeat\((\d+),\s*(.+)\)$/.exec(track);
      if (!group || group[2].includes("repeat(")) return Infinity;
      count += Number(group[1]) * trackCount(group[2]);
    }
  }
  return count;
}

function safeCustomValue(value) {
  return Boolean(value && value.length <= 240 &&
    !/[\\'"@;{}<>]|\/\*|(?:url|image-set|image|expression)\s*\(/i.test(value));
}

function acceptable(key, value) {
  if (customPropName.test(key)) return safeCustomValue(value);
  if (!(properties.has(key) ||
      (shorthandWithVar.has(key) && value.includes("var(")) ||
      /^(?:margin|padding)-(?:inline|block)-(?:start|end)$/.test(key) ||
      /^border-(?:(?:top|right|bottom|left)-(?:width|style|color)|(?:top|bottom)-(?:left|right)-radius)$/.test(key))) return false;
  if (!value || value.length > 384 || /[\\'"@;{}]|\/\*|(?:^|[\s,(])-\d|\d[eE][+-]?\d/.test(value)) return false;
  for (const match of value.matchAll(/([\w-]+)\s*\(/g)) {
    if (!functions.has(match[1])) return false;
  }
  for (const match of value.matchAll(/var\s*\(\s*([^,)]+)/g)) {
    if (!customPropName.test(match[1].trim())) return false;
  }
  if (key === "background-image" && !/^(?:none|(?:linear|radial|conic)-gradient\()/.test(value)) return false;
  if ((key === "background-clip" || key === "-webkit-background-clip") && !/^(?:border-box|padding-box|content-box|text)$/.test(value)) return false;
  if (key === "mix-blend-mode" && !/^(?:normal|multiply|screen|overlay|darken|lighten|soft-light)$/.test(value)) return false;
  if (key === "backface-visibility" && !/^(?:visible|hidden)$/.test(value)) return false;
  if (key === "display" && !/^(?:none|(?:inline-)?(?:block|grid|flex)|inline|table|table-cell|table-row|flow-root|list-item)$/.test(value)) return false;
  if (key === "cursor" && !/^(?:auto|default|pointer|not-allowed|grab|grabbing|text|crosshair|move|help|ew-resize|ns-resize)$/.test(value)) return false;
  if (key === "user-select" && !/^(?:auto|none|text|all)$/.test(value)) return false;
  if (key === "visibility" && !/^(?:visible|hidden)$/.test(value)) return false;
  if (key === "font-size") {
    const [min,max] = html.fontSizePx;
    const size = parseFloat(value);
    if (/^[\d.]+(?:em|rem)$/.test(value)) return size >= 0.65 && size <= 2.5;
    return /^[\d.]+px$/.test(value) && size >= min && size <= max;
  }
  for (const match of value.replace(/#[a-f\d]{3,8}\b/ig, "").matchAll(/(\d+(?:\.\d*)?|\.\d+)([a-z%]*)/gi)) {
    if (+match[1] > (["em","rem"].includes(match[2]) ? 64 : 2048)) return false;
  }
  if (key === "grid-template-columns" || key === "grid-template-rows") {
    return trackCount(value) <= html.maxGridTracks;
  }
  return true;
}

// CSSOM already parses shorthands, comma lists and timing functions. Restrict
// fragment keyframes to local paint effects so they cannot reflow the chat.
const motionProperties = new Set(["opacity", "visibility", "color", "background-color",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "background-position-x", "background-position-y", "background-size", "border-radius",
  "box-shadow", "text-shadow", "transform", "transform-origin", "filter", "clip-path",
  "animation-timing-function"]);

function motionValue(key, value) {
  if (value.length > 384 || /[\\'"@;{}]|(?:var|env|attr|url)\(/i.test(value)) return false;
  if (/^(?:animation-(?:name|duration|delay|direction|fill-mode|iteration-count|play-state|timing-function)|transition-(?:property|duration|delay|timing-function))$/.test(key))
    return /^[\w.,%() +\-]+$/.test(value);
  if (key === "filter" || key === "backdrop-filter") {
    return value === "none" || /^(?:(?:blur|brightness|contrast|saturate|opacity|hue-rotate|drop-shadow)\([\w.,#%() +\-]+\) *)+$/.test(value);
  }
  if (key === "clip-path") return value === "none" || /^(?:inset|circle|ellipse|polygon)\([\d.,%a-z -]+\)$/.test(value);
  if (/^background-position-[xy]$/.test(key)) return /^-?[\d.]+(?:%|px)$/.test(value);
  if (key === "transform-origin") return /^[\d.%a-z -]+$/.test(value);
  if (key !== "transform") return false;
  return value === "none" || /^(?:(?:translate|rotate|scale|skew)(?:[XYZ]|3d)?\([\d.,%a-z -]+\) *)+$/.test(value);
}

function decorationValue(key, value) {
  if (key === "position") return value === "absolute";
  if (key === "content") return value === '""';
  if (key === "pointer-events") return value === "none";
  return /^(top|bottom|left|right)$/.test(key) && /^(auto|0|\d{1,3}(?:\.\d+)?(?:px|%))$/.test(value);
}

function clean(source, sandbox, frame = false, decoration = false) {
  const target = resultRule.style;
  target.cssText = "";
  // CSSOM exposes empty longhands for unresolved var() shorthands.
  // Validate those declarations as a unit before applying explicit longhands.
  const keys = [...source];
  if (source.cssText.includes("var(")) {
    for (const key of shorthandWithVar) {
      if (source.getPropertyValue(key).includes("var(")) keys.unshift(key);
    }
  }
  for (const key of keys) {
    if (frame && !sandbox && !motionProperties.has(key)) continue;
    const value = source.getPropertyValue(key);
    if (!value) continue;
    // Also exclude resource-bearing syntax from isolated application styles.
    if (/url\s*\(|image-set\s*\(|(?:^|[^\w-])image\s*\(|[\\<>]|\/\*/i.test(value)) continue;
    const localBox = !frame && (key === "position" && value === "relative" ||
      /^overflow-[xy]$/.test(key) && /^(hidden|clip|auto)$/.test(value) ||
      key === "pointer-events" && /^(auto|none)$/.test(value) ||
      key === "z-index" && /^(?:auto|[0-9]|[1-4][0-9]|50)$/.test(value));
    if (sandbox || acceptable(key, value) || motionValue(key, value) || localBox ||
        (decoration && decorationValue(key, value))) target.setProperty(key, value);
  }
  return target.cssText;
}

function splitDeclarations(text) {
  const parts = [];
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) { i++; continue; }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if ((ch === ";" && depth === 0) || i === text.length) {
      const part = text.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  return parts;
}

export function inlineStyle(text, sandbox = false) {
  const raw = String(text ?? "");
  if (raw.includes("var(")) {
    // Sanitize each declaration separately so overriding longhands (e.g.
    // background-size / background-clip) cannot cause Blink CSSOM to erase
    // a preceding var()-bearing shorthand like `background: linear-gradient(...var(--ink)...)`.
    const kept = [];
    for (const decl of splitDeclarations(raw)) {
      sourceRule.style.cssText = decl;
      const cleaned = clean(sourceRule.style, sandbox);
      if (cleaned) kept.push(cleaned);
    }
    return kept.join(" ");
  }
  sourceRule.style.cssText = raw;
  return clean(sourceRule.style, sandbox);
}

export function safeCustomProperty(name, value) {
  return customPropName.test(name) && safeCustomValue(value);
}

export function applySafeStyle(targetStyle, prop, value) {
  const str = value == null ? "" : String(value).trim();
  if (!str) {
    targetStyle.removeProperty(prop);
    return;
  }
  if (customPropName.test(prop)) {
    if (safeCustomValue(str)) targetStyle.setProperty(prop, str);
    return;
  }
  sourceRule.style.cssText = "";
  sourceRule.style.setProperty(prop, str);
  const cleaned = clean(sourceRule.style, false);
  if (!cleaned) return;
  for (const key of resultRule.style) {
    targetStyle.setProperty(key, resultRule.style.getPropertyValue(key));
  }
}

function localSelector(selector) {
  if (!selector || selector.length > 220 || /:(?:host|slotted|part|root|scope)\b/i.test(selector)) return false;
  const simple = selector
    .replace(/::(?:before|after)$/, "")
    .replace(/:not\(\s*(?:[.#][a-zA-Z_][\w-]*|\[(?:hidden|disabled|open|checked|type="[a-z]+"|role="[a-z]+"|(?:data|aria)-[a-z0-9-]+(?:="[^"\\<>]{0,80}")?)\]|:(?:hover|active|focus|focus-visible|disabled|enabled|checked|first-child|last-child|only-child|empty))\s*\)/g, "")
    .replace(/:(?:hover|active|focus|focus-visible|focus-within|disabled|enabled|checked|empty|first-child|last-child|only-child|first-of-type|last-of-type|nth-child\(\s*(?:odd|even|\d+n?(?:\s*[+-]\s*\d+)?)\s*\)|nth-of-type\(\s*(?:odd|even|\d+n?(?:\s*[+-]\s*\d+)?)\s*\))/g, "")
    .replace(/\[(?:hidden|disabled|open|checked|type="[a-z]+"|role="[a-z]+"|(?:data|aria)-[a-z0-9-]+(?:="[^"\\<>]{0,80}")?)\]/g, ".attr");
  return simple.split(/\s*[>+~]\s*|\s+/).every(part =>
    /^(?:[a-z][a-z0-9]*|\*)?(?:[.#][a-zA-Z_][\w-]*)*$/.test(part) && part);
}

export function styleSheet(text, sandbox = false) {
  const input = new CSSStyleSheet();
  const output = new CSSStyleSheet();
  const grids = new Set();
  const matrices = new Set();
  let remaining = sandbox ? 512 : html.limits.rules;
  function copy(rules, destination, depth) {
    for (const rule of rules) {
      if (--remaining < 0) break;
      if (rule instanceof CSSKeyframesRule) {
        if (!/^[a-zA-Z_][\w-]{0,79}$/.test(rule.name) || rule.cssRules.length > remaining) continue;
        remaining -= rule.cssRules.length;
        const frames = [];
        for (const frame of rule.cssRules) {
          const css = clean(frame.style, sandbox, true);
          if (css) frames.push(frame.keyText + "{" + css + "}");
        }
        if (frames.length) destination.insertRule("@keyframes " + rule.name + "{" + frames.join("") + "}", destination.cssRules.length);
        continue;
      }
      if (sandbox && depth < 3 && rule instanceof CSSMediaRule &&
          !/[\\<>{}]|url\s*\(/i.test(rule.conditionText)) {
        const index = destination.insertRule("@media " + rule.conditionText + "{}", destination.cssRules.length);
        copy(rule.cssRules, destination.cssRules[index], depth + 1);
        continue;
      }
      if (!(rule instanceof CSSStyleRule)) continue;
      const key = sandbox ? rule.selectorText : rule.selectorText.split(",").map(s=>s.trim()).filter(localSelector).join(",");
      if (!key || /[<{}\\]/.test(key)) continue;
      // Mixed selectors must not grant positioning to normal content.
      const decoration = !sandbox && key.split(",").every(s=>/::(?:before|after)$/.test(s));
      const css = clean(rule.style, sandbox, false, decoration);
      if (!css) continue;
      try {
        const index = destination.insertRule(key + "{" + css + "}", destination.cssRules.length);
        const columns = destination.cssRules[index].style.gridTemplateColumns;
        if (!sandbox && trackCount(columns) >= 10) matrices.add(key);
        if (!sandbox && /^repeat\([2-4],\s*(?:1fr|minmax\(0(?:px)?,\s*1fr\))\)$/.test(columns)) grids.add(key);
      } catch { /* A browser-specific selector cannot invalidate sibling rules. */ }
    }
  }
  try {
    // Prevent Blink CSSOM from blanking pure-gradient `background: ...var(...)` shorthands
    // when followed by `background-size` or `background-clip` in the same rule.
    const normalized = text.includes("var(")
      ? text.replace(/(^|[;{]\s*)background\s*:\s*((?:linear|radial|conic)-gradient\([^;{}]*var\([^;{}]*)\s*(?=[;}]|$)/gi, "$1background-image:$2")
      : text;
    input.replaceSync(normalized);
    copy(input.cssRules, output, 0);
    if (grids.size) output.insertRule("@container (max-width:480px) {" + [...grids].join(",") +
      "{grid-template-columns:1fr}}", output.cssRules.length);
    if (matrices.size) output.insertRule("@container (max-width:330px) {" + [...matrices].join(",") +
      "{column-gap:2px;letter-spacing:-.04em}}", output.cssRules.length);
  } catch { /* Incompatible CSS is optional. Keep all previously accepted rules. */ }
  return sandbox ? [...output.cssRules].map(rule=>rule.cssText).join("\n") : output;
}
