import { html } from "../render/catalog.js";
import { keyword, unwrap } from "../render/normalize.js";
import { check, parse } from "./parse.js";
import { inlineStyle, styleSheet } from "./styles.js";

export const has = (list, value) => list.split(" ").includes(value);
const identifier = /^[a-zA-Z_][\w-]{0,79}$/;
const blocked = new Set("script iframe frame object embed img picture audio video source svg math canvas link base meta template noscript input textarea select button head title".split(" "));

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
    return { name:node.localName, attrs, children:[...node.childNodes].map(child=>read(child, depth+1)).filter(Boolean) };
  }
  return [...template.content.childNodes].map(node=>read(node, 1)).filter(Boolean);
}

function attribute(name, key, value, attrs) {
  if (key === "data-min-width" && /^\d{2,3}$/.test(value) && +value >= html.minWidth[0] && +value <= html.minWidth[1]) return value;
  if (key === "data-visual-ref" && /^[A-Za-z_][\w.-]{0,63}$/.test(value)) return value;
  if (key === "data-key" && /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(value)) return value;
  if (key === "data-show" && /^[a-zA-Z][a-zA-Z0-9_]{0,31}=-?\d+$/.test(value)) return value;
  if (has("data-control data-options data-value data-min data-max data-step data-calc",key) &&
      value.length <= 180) return value;
  if (Object.hasOwn(html.attributes, key)) {
    if (!has(html.attributes[key], value)) return;
    if (key === "data-name" && attrs["data-ui"] !== "icon") return;
    if (key === "data-variant" && name !== "progress") return;
    if (key === "data-ui" && value === "progress" && name !== "progress") return;
    if (key === "data-ui" && value === "icon" && !has(html.attributes["data-name"], attrs["data-name"])) return;
    return value;
  }
  if (key === "class") return value.split(/\s+/).filter(v=>identifier.test(v)).slice(0,32).join(" ");
  if (key === "style") return inlineStyle(value);
  if (key === "id" && identifier.test(value)) return value;
  if (key === "role" && has(html.roles,value)) return value;
  if (key === "dir" && has("ltr rtl auto",value)) return value;
  if (key === "lang" && /^[a-z-]{1,35}$/i.test(value)) return value;
  if (has("td th",name) && has("colspan rowspan",key) && /^[1-9]\d?$/.test(value)) return value;
  if (has("title aria-label aria-labelledby aria-describedby",key) && value.length <= 240) return value;
  if (/^aria-value(min|max|now)$/.test(key) && attrs.role === "progressbar" &&
      /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))) return value;
}

export function layout(source, partial) {
  check(source.length <= html.limits.bytes);
  const nodes = partial ? parse(source, html.limits, true) : readFragment(unwrap(source, "html"));
  const styles = [];
  function build(node) {
    if (typeof node === "string") return document.createTextNode(node);
    const { name, attrs, children } = node;
    if (blocked.has(name)) return null;
    if (name === "style") {
      styles.push(children.filter(c=>typeof c === "string").join(""));
      return null;
    }
    const content = children.map(build).filter(Boolean);
    // Never instantiate custom elements or unknown tags. Keep their safe text and children.
    if (!has(html.tags,name)) {
      const fragment = document.createDocumentFragment();
      fragment.append(...content);
      return fragment;
    }
    const element = document.createElement(name);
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
      const value = attribute(name,key,raw,attrs);
      if (value) element.setAttribute(key,value);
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
  check(partial || result.some(node=>node.textContent.trim() || node.hasChildNodes() ||
    node.matches?.("progress,hr,[data-control],[data-visual-ref],[data-ui=icon],[data-ui=divider],[data-ui=arrow]")));
  return { sheet:styles.length ? styleSheet(styles.join("\n")) : null, nodes:result };
}
