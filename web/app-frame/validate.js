import { app, html } from "../render/catalog.js";
import { check, parse } from "../html/parse.js";
import { inlineStyle, styleSheet } from "../html/styles.js";
import { has } from "../html/validate.js";

export class AppFormatError extends Error {}

const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const visible = node => typeof node !== "string" || node.trim();

// Normalize oversized desktop typography without scaling the frame or touching
// drawing coordinates, fixed dimensions, media queries or inline styles.
function compactTypography(styles, markup, libs) {
  if (!styles.length || libs.includes("echarts") || /<canvas\b/i.test(markup)) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles.join("\n"));
  const rules = [...sheet.cssRules].filter(rule => rule instanceof CSSStyleRule);
  const pixels = value => /^\d+(?:\.\d+)?px$/.test(value) ? parseFloat(value) : 0;
  const heading = /(?:^|[\s>+~,])h[1-3](?=$|[.#:\s,])/;
  if (!rules.some(rule => heading.test(rule.selectorText) && pixels(rule.style.fontSize) >= 20) ||
      !rules.some(rule => !heading.test(rule.selectorText) && pixels(rule.style.fontSize) >= 17)) return;
  const overrides = ["@layer app-defaults {body{line-height:1.35}}"];
  for (const {style,selectorText} of rules) {
    if (["absolute","fixed"].includes(style.position)) continue;
    const props = [];
    const size = pixels(style.fontSize);
    if (size > 14 && size <= 24) {
      const target = heading.test(selectorText) ? Math.min(size,16) : Math.max(14,Math.round(size*.82));
      props.push("font-size:" + target + "px");
    }
    for (const key of ["padding-top","padding-bottom","margin-top","margin-bottom"]) {
      const n = pixels(style.getPropertyValue(key));
      if (n >= 8 && n <= 32) props.push(key + ":" + Math.round(n*.55) + "px");
    }
    if (props.length) overrides.push(selectorText + "{" + props.join(";") + "}");
  }
  styles.push("@media(min-width:680px){" + overrides.join("") + "}");
}
function presentation(attrs, root = false) {
  let result = "";
  for (const [name,value] of Object.entries(attrs)) {
    if ((root && name === "style") || !has("id class style lang dir",name)) continue;
    result += " " + name + '="' + escape(name === "style" ? inlineStyle(value,true) : value) + '"';
  }
  return result;
}

// Reconstruct a new document body from inert tokens. Never interpolate
// unvalidated head markup, URL attributes or arbitrary script attributes.
export async function validateApp(source, preview = false) {
  const roots = parse(source.trim().replace(/^<!doctype\s+html>/i, ""), app.limits, preview, preview);
  const root = roots[0];
  check(roots.length === 1 && root?.name === "html");
  const libs = (root.attrs["data-libs"] || "").split(/\s+/).filter(Boolean);
  check(new Set(libs).size === libs.length && libs.every(key => Object.hasOwn(app.libs, key)));
  const sections = root.children.filter(visible);
  const body = sections.pop();
  check(body?.name === "body" && sections.length <= 1);
  const styles = [], scripts = [];
  for (const head of sections) {
    check(head.name === "head" && !Object.keys(head.attrs).length);
    for (const item of head.children.filter(visible)) {
      if (item.name === "meta") {
        check(!Object.hasOwn(item.attrs, "http-equiv"));
        continue;
      }
      check(item.children.every(c => typeof c === "string"));
      if (item.name === "title") continue;
      check(item.name === "style");
      styles.push(styleSheet(item.children[0], true));
    }
  }
  function render(node, top = false) {
    if (typeof node === "string") return escape(node);
    const { name, attrs, children } = node;
    if (name === "style") {
      styles.push(styleSheet(children[0], true));
      return "";
    }
    if (!has(html.tags, name) && !has(app.tags, name)) {
      if (preview) return "";
      throw new AppFormatError("应用不支持标签 <" + name.slice(0,40) + ">");
    }
    check(!has("head html title body", name));
    if (name === "script") {
      check(top && !Object.keys(attrs).length && !/<\/script|<!--/i.test(children[0]));
      if (!preview) scripts.push(children[0]);
      return "";
    }
    if (name === "input") check(has(app.inputTypes, attrs.type || "text"));
    let start = "<" + name;
    for (let [key, value] of Object.entries(attrs)) {
      if (key === "inputmode") {
        if (!has("input textarea", name) || !has(app.inputModes, value.toLowerCase())) {
          continue;
        }
      } else if (!has(app.attributes, key) && !has("class style title role", key) && !/^(aria|data)-[\w-]+$/.test(key)) {
        if (!preview && /^(on|src|href|action|formaction|xlink)/i.test(key)) throw new AppFormatError(name + " 不支持属性 " + key.slice(0, 40));
        continue;
      }
      if (key === "data-lucide" && !(libs.includes("lucide") && has(html.attributes["data-name"], value))) continue;
      if (key === "style") value = inlineStyle(value, true);
      start += " " + key + '="' + escape(value) + '"';
    }
    start += ">";
    if (has("input hr br wbr", name)) return start;
    return start + children.map(c => render(c)).join("") + "</" + name + ">";
  }
  const markup = body.children.map(node => render(node, true)).join("");
  check(markup.trim());
  compactTypography(styles, markup, libs);
  const shell = { htmlAttrs:presentation(root.attrs, true), bodyAttrs:presentation(body.attrs),
    wide: libs.includes("echarts") || /<canvas\b/i.test(markup) };
  if (preview) return { ...shell, markup, libs: libs.filter(name => name !== "echarts" && name !== "three"), scripts: [], styles };
  check(scripts.length > 0 && scripts.length <= 12);
  const acorn = await import("../vendor/acorn.js");
  for (const code of scripts) acorn.parse(code, { ecmaVersion: 2022 });
  return { ...shell, markup, libs, scripts, styles };
}
