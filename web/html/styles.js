import { html } from "../render/catalog.js";

// Parse in detached CSSOM objects. Never adopt the source sheet or copy a
// whole rule: shorthand properties can contain both safe and unsafe parts.
const scratch = new CSSStyleSheet();
scratch.insertRule(".source {}");
scratch.insertRule(".result {}");
const [sourceRule, resultRule] = scratch.cssRules;
const properties = new Set(html?.css.split(" ") ?? []);
const functions = new Set("rgb rgba hsl hsla hwb oklch oklab lab lch color color-mix linear-gradient radial-gradient conic-gradient repeat minmax fit-content min max clamp calc".split(" "));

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

function acceptable(key, value) {
  if (!(properties.has(key) ||
      /^(?:margin|padding)-(?:inline|block)-(?:start|end)$/.test(key) ||
      /^border-(?:(?:top|right|bottom|left)-(?:width|style|color)|(?:top|bottom)-(?:left|right)-radius)$/.test(key))) return false;
  if (!value || value.length > 384 || /[\\'"@;{}]|\/\*|(?:^|[\s,(])-\d|\d[eE][+-]?\d/.test(value)) return false;
  for (const match of value.matchAll(/([\w-]+)\s*\(/g)) {
    if (!functions.has(match[1])) return false;
  }
  if (key === "background-image" && !/^(?:none|(?:linear|radial|conic)-gradient\()/.test(value)) return false;
  if (key === "display" && !/^(?:inline-)?(?:block|grid|flex)$|^(?:inline|table|table-cell|table-row|flow-root|list-item)$/.test(value)) return false;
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

function clean(source, sandbox) {
  const target = resultRule.style;
  target.cssText = "";
  // CSSOM exposes empty longhands for unresolved var() shorthands.
  // Validate those declarations as a unit before applying explicit longhands.
  const keys = [...source];
  if (sandbox && source.cssText.includes("var(")) {
    for (const key of ["background", "border", "border-radius", "margin", "padding", "gap", "font"]) {
      if (source.getPropertyValue(key).includes("var(")) keys.unshift(key);
    }
  }
  for (const key of keys) {
    const value = source.getPropertyValue(key);
    if (!value) continue;
    // Also exclude resource-bearing syntax from isolated application styles.
    if (/url\s*\(|image-set\s*\(|(?:^|[^\w-])image\s*\(|[\\<>]|\/\*/i.test(value)) continue;
    if (sandbox || acceptable(key, value)) target.setProperty(key, value);
  }
  return target.cssText;
}

export function inlineStyle(text, sandbox = false) {
  sourceRule.style.cssText = text;
  return clean(sourceRule.style, sandbox);
}

function localSelector(selector) {
  if (!selector || selector.length > 180) return false;
  const simple = selector.replace(/:(?:first-child|last-child|only-child|nth-child\((?:odd|even|\d+)\))/g,"")
    .replace(/\[data-ui="[a-z]+"\]/g, ".ui");
  return simple.split(/\s*>\s*|\s+/).every(part =>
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
      if (sandbox && depth < 3 && rule instanceof CSSMediaRule &&
          !/[\\<>{}]|url\s*\(/i.test(rule.conditionText)) {
        const index = destination.insertRule("@media " + rule.conditionText + "{}", destination.cssRules.length);
        copy(rule.cssRules, destination.cssRules[index], depth + 1);
        continue;
      }
      if (!(rule instanceof CSSStyleRule)) continue;
      const key = sandbox ? rule.selectorText : rule.selectorText.split(",").map(s=>s.trim()).filter(localSelector).join(",");
      if (!key || /[<{}\\]/.test(key)) continue;
      const css = clean(rule.style, sandbox);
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
    input.replaceSync(text);
    copy(input.cssRules, output, 0);
    if (grids.size) output.insertRule("@container (max-width:480px) {" + [...grids].join(",") +
      "{grid-template-columns:1fr}}", output.cssRules.length);
    if (matrices.size) output.insertRule("@container (max-width:330px) {" + [...matrices].join(",") +
      "{column-gap:2px;letter-spacing:-.04em}}", output.cssRules.length);
  } catch { /* Incompatible CSS is optional. Keep all previously accepted rules. */ }
  return sandbox ? [...output.cssRules].map(rule=>rule.cssText).join("\n") : output;
}
