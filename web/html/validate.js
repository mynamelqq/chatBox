import { html } from "../render/catalog.js";
import { keyword, unwrap } from "../render/normalize.js";
import { check, parse } from "./parse.js?v=kit-2";
import { inlineStyle, styleSheet } from "./styles.js?v=interactive-4";

export class HtmlScriptError extends Error {}

export const has = (list, value) => list.split(" ").includes(value);
const identifier = /^[a-zA-Z_][\w-]{0,79}$/;
const customDataKey = /^data-[a-z][a-z0-9-]{0,63}$/;
const reservedDataKeys = new Set("data-min-width data-visual-ref data-key data-show data-active data-bind data-unit data-values data-fixed data-autoplay data-motion data-playback data-control data-options data-value data-min data-max data-step data-calc".split(" "));
const conditionPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,31}(?:=|!=|>=|<=|>|<)-?\d+(?:\.\d+)?(?:\|-?\d+(?:\.\d+)?){0,15}$/;
const blocked = new Set("iframe frame object embed img picture audio video source svg math canvas link base meta template noscript head title".split(" "));
const inputTypes = html?.inputTypes || "text number range checkbox radio color search";
const scriptBytesLimit = html?.limits?.scriptBytes ?? 32768;
const scriptCountLimit = html?.limits?.scripts ?? 4;

// A detached template handles optional end tags, entities and HTML error
// recovery without loading resources. Its nodes never enter the live document.
function readFragment(source) {
  check(new TextEncoder().encode(source).length <= html.limits.bytes);
  const template = document.implementation.createHTMLDocument("").createElement("template");
  template.innerHTML = source;
  let remaining = html.limits.nodes;
  function read(node, depth) {
    check(--remaining >= 0);
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    if (node.nodeType !== Node.ELEMENT_NODE || blocked.has(node.localName)) return null;
    check(depth <= html.limits.depth);
    const attrs = Object.create(null);
    for (const attr of node.attributes) {
      if (Object.keys(attrs).length >= 40) break;
      if (attr.name.length <= 80) attrs[attr.name] = attr.value;
    }
    if (node.localName === "script") {
      return { name: "script", attrs, children: [node.textContent || ""] };
    }
    return { name:node.localName, attrs, children:[...node.childNodes].map(child=>read(child, depth+1)).filter(Boolean) };
  }
  return [...template.content.childNodes].map(node=>read(node, 1)).filter(Boolean);
}

export function sanitizeAttribute(name, key, value, attrs = {}) {
  const lower = String(key).toLowerCase();
  const str = String(value);
  if (lower === "data-min-width") return /^\d{2,3}$/.test(str) && +str >= html.minWidth[0] && +str <= html.minWidth[1] ? str : undefined;
  if (lower === "data-visual-ref") return /^[A-Za-z_][\w.-]{0,63}$/.test(str) ? str : undefined;
  if (lower === "data-key") return /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(str) ? str : undefined;
  if (lower === "data-show") return conditionPattern.test(str) ? str : undefined;
  if (lower === "data-active") return (str === "true" || str === "false" || conditionPattern.test(str)) ? str : undefined;
  if (lower === "data-bind") return /^[a-zA-Z][a-zA-Z0-9_]{0,31}(?:\.(?:value|label))?$/.test(str) ? str : undefined;
  if (lower === "data-unit") return str.length <= 16 && !/[\\'"@;{}<>()]/.test(str) ? str : undefined;
  if (lower === "data-values") return str.length <= 240 && !/[\\'"@;{}<>]|(?:url|image-set|expression)\s*\(/i.test(str) ? str : undefined;
  if (lower === "data-fixed") return /^[0-6]$/.test(str) ? str : undefined;
  if (lower === "data-autoplay") return str === "true" || /^\d{3,5}$/.test(str) ? str : undefined;
  // Legacy motion group compatibility for historical messages.
  if (lower === "data-motion") return str === "group" ? str : undefined;
  if (lower === "data-playback") return undefined;
  if (has("data-control data-options data-value data-min data-max data-step data-calc", lower)) {
    return str.length <= 180 ? str : undefined;
  }
  if (lower === "data-variant") {
    const normalized = keyword(str);
    if (name === "progress" && has(html.attributes["data-variant"], normalized)) return normalized;
    if (name === "button" && has("primary ghost", normalized)) return normalized;
    return undefined;
  }
  if (Object.hasOwn(html.attributes, lower)) {
    if (!has(html.attributes[lower], str)) return undefined;
    if (lower === "data-name" && attrs["data-ui"] !== "icon") return undefined;
    if (lower === "data-ui" && str === "progress" && name !== "progress") return undefined;
    if (lower === "data-ui" && str === "icon" && !has(html.attributes["data-name"], attrs["data-name"])) return undefined;
    return str;
  }
  if (customDataKey.test(lower) && !reservedDataKeys.has(lower)) {
    return str.length <= 240 ? str : undefined;
  }
  if (lower === "class") {
    const cleaned = str.split(/\s+/).filter(v=>identifier.test(v)).slice(0,32).join(" ");
    return cleaned || undefined;
  }
  if (lower === "style") {
    const cleaned = inlineStyle(str);
    return cleaned || undefined;
  }
  if (lower === "id" && identifier.test(str)) return str;
  if (lower === "role" && has(html.roles, str)) return str;
  if (lower === "dir" && has("ltr rtl auto", str)) return str;
  if (lower === "lang" && /^[a-z-]{1,35}$/i.test(str)) return str;
  if (lower === "hidden") return "";
  if (lower === "tabindex" && (str === "0" || str === "-1")) return str;
  if (has("td th", name) && has("colspan rowspan", lower) && /^[1-9]\d?$/.test(str)) return str;
  if (has("title aria-label aria-labelledby aria-describedby", lower) && str.length <= 240) return str;
  if (has("aria-pressed aria-expanded aria-selected aria-hidden aria-disabled aria-atomic", lower) &&
      has("true false mixed", str)) return str;
  if (lower === "aria-live" && has("off polite assertive", str)) return str;
  if (lower === "aria-current" && has("page step location date time true false", str)) return str;
  if (lower === "aria-controls" && str.split(/\s+/).filter(Boolean).every(v => identifier.test(v)) && str.length <= 160) return str;
  if (/^aria-value(min|max|now)$/.test(lower) && attrs.role === "progressbar" &&
      /^\d+(?:\.\d+)?$/.test(str) && Number.isFinite(Number(str))) return str;
  // Interactive HTML element attributes.
  if (lower === "disabled" && has("button input select option optgroup textarea fieldset", name)) return "";
  if (lower === "readonly" && has("input textarea", name)) return "";
  if (lower === "checked" && name === "input") return "";
  if (lower === "selected" && name === "option") return "";
  if (lower === "multiple" && name === "select") return "";
  if (lower === "open" && name === "details") return "";
  if (lower === "name" && has("button input select textarea output fieldset", name) && identifier.test(str)) return str;
  if (lower === "for" && name === "label" && identifier.test(str)) return str;
  if (lower === "for" && name === "output" && str.split(/\s+/).filter(Boolean).every(v => identifier.test(v))) return str;
  if (lower === "type" && name === "button") return "button";
  if (lower === "type" && name === "input") {
    const normalized = keyword(str || "text");
    return has(inputTypes, normalized) ? normalized : undefined;
  }
  if (lower === "value" && has("button input option", name) && str.length <= 240) return str;
  if (lower === "min" && name === "input" && /^-?\d+(?:\.\d+)?$/.test(str)) return str;
  if (lower === "max" && name === "input" && /^-?\d+(?:\.\d+)?$/.test(str)) return str;
  if (lower === "step" && name === "input" && (str === "any" || /^\d+(?:\.\d+)?$/.test(str))) return str;
  if (lower === "placeholder" && has("input textarea", name) && str.length <= 160) return str;
  if (lower === "maxlength" && has("input textarea", name) && /^[1-9]\d{0,3}$/.test(str)) return str;
  if (lower === "inputmode" && has("input textarea", name) && has("numeric decimal text search", str.toLowerCase())) return str.toLowerCase();
  if (lower === "rows" && name === "textarea" && /^[1-9]\d?$/.test(str) && +str <= 30) return str;
  if (lower === "cols" && name === "textarea" && /^[1-9]\d{0,2}$/.test(str) && +str <= 120) return str;
  if (lower === "size" && name === "select" && /^[1-9]\d?$/.test(str) && +str <= 20) return str;
  if (lower === "label" && has("option optgroup", name) && str.length <= 120) return str;
  return undefined;
}

export function layout(source, partial) {
  check(source.length <= html.limits.bytes);
  const nodes = partial ? parse(source, html.limits, true) : readFragment(unwrap(source, "html"));
  const styles = [];
  const scripts = [];
  let scriptBytes = 0;
  function build(node) {
    if (typeof node === "string") return document.createTextNode(node);
    const { name, attrs, children } = node;
    if (blocked.has(name)) return null;
    if (name === "style") {
      styles.push(children.filter(c=>typeof c === "string").join(""));
      return null;
    }
    if (name === "script") {
      if (partial) return null;
      const classic = Object.keys(attrs).every(key => key === "type" &&
        ["", "text/javascript", "application/javascript"].includes(keyword(attrs.type)));
      if (!classic) throw new HtmlScriptError("仅支持内联普通脚本，不支持外部或模块脚本");
      const code = children.filter(c => typeof c === "string").join("");
      if (code.trim()) {
        scriptBytes += new TextEncoder().encode(code).length;
        if (scripts.length >= scriptCountLimit) throw new HtmlScriptError("内联脚本数量超出限制");
        if (scriptBytes > scriptBytesLimit) throw new HtmlScriptError("内联脚本大小超出限制");
        const index = scripts.length;
        scripts.push(code);
        return document.createComment("__script_" + index);
      }
      return null;
    }
    if (name === "input") {
      const normalized = keyword(attrs.type || "text");
      if (!has(inputTypes, normalized)) return null;
      attrs.type = normalized;
    }
    const content = children.map(build).filter(Boolean);
    // Never instantiate custom elements or unknown tags. Keep their safe text and children.
    if (!has(html.tags,name)) {
      const fragment = document.createDocumentFragment();
      fragment.append(...content);
      return fragment;
    }
    const element = document.createElement(name);
    if (name === "button") element.type = "button";
    // Canonicalize enumerated component attributes before cross-field checks.
    for (const key of Object.keys(attrs)) {
      if (!Object.hasOwn(html.attributes, key)) continue;
      const normalized = keyword(attrs[key]).replace(/_/g, "-");
      if (has(html.attributes[key], normalized)) attrs[key] = normalized;
    }
    if (name === "progress" && !attrs.max && /^\d+(?:\.\d+)?%$/.test(attrs.value?.trim())) {
      attrs.max = "100";
      attrs.value = attrs.value.trim().slice(0,-1);
    }
    for (const [key, raw] of Object.entries(attrs)) {
      const value = sanitizeAttribute(name,key,raw,attrs);
      if (value !== undefined) element.setAttribute(key,value);
    }
    if (element.dataset.minWidth) element.style.setProperty("--cell-min",element.dataset.minWidth+"px");
    if (name === "progress") {
      const max = Number(attrs.max ?? 1), value = Number(attrs.value);
      if (Number.isFinite(max) && max > 0 && attrs.value?.trim() && value >= 0 && value <= max) {
        element.max = max;
        element.value = value;
        element.style.setProperty("--completion", (value / max * 100) + "%");
      } else return document.createTextNode(content.map(c=>c.textContent).join("") || "—");
    }
    if (has(html.textOnly, element.dataset.ui)) element.textContent = content.map(c=>c.textContent).join("");
    else element.append(...content);
    return element;
  }
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes.map(build).filter(Boolean));
  const result = [...fragment.childNodes].filter(node=>node.nodeType !== Node.TEXT_NODE || node.data.trim());
  check(partial || result.some(node=>node.nodeType !== Node.COMMENT_NODE && (node.textContent.trim() || node.hasChildNodes() ||
    node.matches?.("progress,hr,input,button,select,textarea,[data-control],[data-visual-ref],[data-ui=icon],[data-ui=divider],[data-ui=arrow]"))));
  return { sheet:styles.length ? styleSheet(styles.join("\n")) : null, nodes:result, scripts };
}

// Sanitize a dynamic HTML snippet for runtime innerHTML updates (no scripts/styles, empty allowed).
export function parseSafeNodes(source) {
  const text = String(source ?? "");
  if (!text) return [];
  const nodes = readFragment(text);
  function build(node) {
    if (typeof node === "string") return document.createTextNode(node);
    const { name, attrs, children } = node;
    if (blocked.has(name) || name === "style" || name === "script") return null;
    if (name === "input") {
      const normalized = keyword(attrs.type || "text");
      if (!has(inputTypes, normalized)) return null;
      attrs.type = normalized;
    }
    const content = children.map(build).filter(Boolean);
    if (!has(html.tags, name)) {
      const fragment = document.createDocumentFragment();
      fragment.append(...content);
      return fragment;
    }
    const element = document.createElement(name);
    if (name === "button") element.type = "button";
    for (const key of Object.keys(attrs)) {
      if (!Object.hasOwn(html.attributes, key)) continue;
      const normalized = keyword(attrs[key]).replace(/_/g, "-");
      if (has(html.attributes[key], normalized)) attrs[key] = normalized;
    }
    if (name === "progress" && !attrs.max && /^\d+(?:\.\d+)?%$/.test(attrs.value?.trim())) {
      attrs.max = "100";
      attrs.value = attrs.value.trim().slice(0, -1);
    }
    for (const [key, raw] of Object.entries(attrs)) {
      const value = sanitizeAttribute(name, key, raw, attrs);
      if (value !== undefined) element.setAttribute(key, value);
    }
    if (element.dataset.minWidth) element.style.setProperty("--cell-min", element.dataset.minWidth + "px");
    if (name === "progress") {
      const max = Number(attrs.max ?? 1), value = Number(attrs.value);
      if (Number.isFinite(max) && max > 0 && attrs.value?.trim() && value >= 0 && value <= max) {
        element.max = max;
        element.value = value;
        element.style.setProperty("--completion", (value / max * 100) + "%");
      } else return document.createTextNode(content.map(c => c.textContent).join("") || "—");
    }
    if (has(html.textOnly, element.dataset.ui)) element.textContent = content.map(c => c.textContent).join("");
    else element.append(...content);
    return element;
  }
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes.map(build).filter(Boolean));
  return [...fragment.childNodes];
}
