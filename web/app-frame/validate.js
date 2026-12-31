import { app, html } from "../render/catalog.js";
import { keyword, unwrap } from "../render/normalize.js";
import { check, parse, MarkupError } from "../html/parse.js?v=kit-2";
import { inlineStyle, styleSheet } from "../html/styles.js?v=motion-1";
import { has } from "../html/validate.js?v=interactive-8";
import { compileDiagram } from "../svg/diagram.js?v=svg-36";
import { validateSvg, SvgFormatError } from "../svg/validate.js?v=svg-36";

export class AppFormatError extends Error {}

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const visible = node => typeof node !== "string" || node.trim();
const paramKeyPattern = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;

// HTML permits boolean attributes and unquoted values. Requote parsed tokens
// before passing them through the same SVG/diagram allowlist as standalone diagrams.
function svgXml(node) {
  if (typeof node === "string") return escape(node);
  const attrs = Object.entries(node.attrs).map(([k, v]) => ' ' + k + '="' + escape(v) + '"').join("");
  return "<" + node.name + attrs + ">" + node.children.map(svgXml).join("") + "</" + node.name + ">";
}

function compileParam(attrs, preview) {
  const key = (attrs.key || attrs.name || "").trim();
  if (!paramKeyPattern.test(key)) {
    if (preview) return "";
    throw new AppFormatError("param 缺少有效 key");
  }
  const label = (attrs.label || key).slice(0, 80);
  const unit = (attrs.unit || "").slice(0, 16);
  const rawType = keyword(attrs.type || "");
  const optionsRaw = (attrs.options || "").trim();
  const valuesRaw = (attrs.values || "").trim();

  if (optionsRaw) {
    const items = optionsRaw.split("|").map(s => s.trim()).filter(Boolean).slice(0, 20);
    if (!items.length) {
      if (preview) return "";
      throw new AppFormatError("param options 为空");
    }
    const initIdx = Math.max(0, Math.min(items.length - 1, Number.isInteger(Number(attrs.value)) ? Number(attrs.value) : 0));
    const valsAttr = valuesRaw ? ' data-kit-values="' + escape(valuesRaw) + '"' : "";
    if (rawType !== "select" && items.length <= 4) {
      const buttons = items.map((item, i) =>
        '<button type="button" data-kit-option="' + i + '" aria-pressed="' + (i === initIdx) + '">' + escape(item) + "</button>"
      ).join("");
      return '<div class="ui-field kit-seg" data-kit-param="' + escape(key) + '" data-kit-kind="segmented"' +
        ' data-kit-options="' + escape(items.join("|")) + '"' + valsAttr +
        ' data-kit-default="' + initIdx + '"><span class="kit-label">' + escape(label) +
        '</span><div class="kit-seg-group">' + buttons + "</div></div>";
    }
    const opts = items.map((item, i) =>
      '<option value="' + i + '"' + (i === initIdx ? " selected" : "") + ">" + escape(item) + "</option>"
    ).join("");
    return '<label class="ui-field"><span>' + escape(label) + '</span><select data-kit-param="' + escape(key) +
      '" data-kit-kind="select" data-kit-options="' + escape(items.join("|")) + '"' + valsAttr +
      ' data-kit-default="' + initIdx + '">' + opts + "</select></label>";
  }

  const isBool = rawType === "checkbox" || rawType === "toggle" ||
    (Object.hasOwn(attrs, "checked") && !Object.hasOwn(attrs, "min") && !Object.hasOwn(attrs, "max"));
  if (isBool) {
    const checked = Object.hasOwn(attrs, "checked") || attrs.value === "1" || attrs.value === "true";
    return '<label class="kit-check"><input type="checkbox" data-kit-param="' + escape(key) +
      '" data-kit-kind="boolean" data-kit-default="' + (checked ? "1" : "0") + '"' +
      (checked ? " checked" : "") + "><span>" + escape(label) + "</span></label>";
  }

  const min = Number.isFinite(Number(attrs.min)) ? Number(attrs.min) : 0;
  const max = Number.isFinite(Number(attrs.max)) ? Number(attrs.max) : 100;
  const step = Number.isFinite(Number(attrs.step)) && Number(attrs.step) > 0 ? Number(attrs.step) : 1;
  const rawVal = attrs.value != null && attrs.value !== "" ? Number(attrs.value) : min;
  const value = Number.isFinite(rawVal) ? Math.min(max, Math.max(min, rawVal)) : min;
  if (min >= max) {
    if (preview) return "";
    throw new AppFormatError("param " + key + " 的 min/max 范围无效");
  }
  if (rawType === "number") {
    return '<label class="ui-field"><span>' + escape(label) + (unit ? " (" + escape(unit) + ")" : "") +
      '</span><input type="number" data-kit-param="' + escape(key) + '" data-kit-kind="number"' +
      ' min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"' +
      ' data-kit-default="' + value + '"' + (unit ? ' data-kit-unit="' + escape(unit) + '"' : "") + "></label>";
  }
  const display = unit ? value + " " + unit : String(value);
  return '<label class="ui-field kit-slider"><span class="kit-head"><span>' + escape(label) +
    '</span><output data-kit-readout="' + escape(key) + '">' + escape(display) +
    '</output></span><input type="range" data-kit-param="' + escape(key) + '" data-kit-kind="range"' +
    ' min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"' +
    ' data-kit-default="' + value + '"' + (unit ? ' data-kit-unit="' + escape(unit) + '"' : "") + "></label>";
}

function compileAction(node, preview) {
  const key = (node.attrs.key || node.attrs.id || "action").trim();
  if (!paramKeyPattern.test(key)) {
    if (preview) return "";
    throw new AppFormatError("action 缺少有效 key");
  }
  const text = node.children.filter(c => typeof c === "string").join("").trim();
  const label = (node.attrs.label || text || (key === "reset" ? "重置" : key)).slice(0, 60);
  const variant = keyword(node.attrs.variant || "");
  const tone = keyword(node.attrs.tone || "");
  const isReset = key === "reset" || variant === "reset" || variant === "ghost";
  const isPrimary = !isReset && (variant === "primary" || Object.hasOwn(node.attrs, "primary"));
  let extraClass = "";
  if (isReset) extraClass = " ui-reset";
  else if (isPrimary) extraClass = tone === "blue" ? " ui-primary ui-accent" : " ui-primary";
  const toneAttr = has("neutral blue green orange cyan purple", tone) ? ' data-tone="' + tone + '"' : "";
  return '<button type="button" class="kit-action' + extraClass + '"' + toneAttr + ' data-kit-action="' +
    escape(key) + '">' + escape(label) + "</button>";
}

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
  check(source.length <= app.limits.bytes);
  const text = preview ? source : unwrap(source, "html");
  let roots;
  try {
    roots = parse(text.trim().replace(/^<!doctype\s+html>/i, ""), app.limits, preview, preview, true);
  } catch (error) {
    if (error instanceof MarkupError) throw new AppFormatError(error.message);
    throw error;
  }
  // Supply optional document containers only around already parsed tokens.
  // Support compact <app title="..." libs="..."> alongside full <!doctype html>.
  let usesKit = false;
  let appTitle = "";
  let root;
  const appNodes = roots.filter(n => typeof n !== "string" && n.name === "app");
  if (appNodes.length === 1 && roots.every(n => typeof n === "string" ? !n.trim() : ["app", "style", "script"].includes(n.name))) {
    usesKit = true;
    const appNode = appNodes[0];
    appTitle = (appNode.attrs.title || "").trim().slice(0, 100);
    const libAttr = appNode.attrs.libs || appNode.attrs["data-libs"] || "";
    const siblings = roots.filter(n => typeof n !== "string" && n !== appNode);
    root = {
      attrs: { ...appNode.attrs, "data-libs": libAttr },
      children: [{ name: "body", attrs: { class: appNode.attrs.class || "ui-stack" }, children: [...siblings.filter(n => n.name === "style"), ...appNode.children, ...siblings.filter(n => n.name === "script")] }],
    };
  } else {
    root = roots.length === 1 && roots[0].name === "html" ? roots[0] : { attrs: {}, children: roots };
  }
  const libs = [...new Set(keyword(root.attrs["data-libs"] || "").split(/[\s,]+/).filter(Boolean))];
  if (!libs.every(key => Object.hasOwn(app.libs, key))) throw new AppFormatError("应用引用了未安装的依赖库");
  const sections = root.children.filter(visible);
  if (!sections.some(node => node.name === "body")) {
    const start = sections[0]?.name === "head" ? 1 : 0;
    const children = start ? root.children.slice(root.children.indexOf(sections[0])+1) : root.children;
    sections.splice(start, sections.length, {name:"body", attrs:{}, children});
  }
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
    if (name === "diagram") {
      usesKit = true;
      try {
        const graphic = compileDiagram(svgXml(node), { preview, inline: true });
        for (const key of ["width", "height"]) {
          if (attrs[key]) graphic.setAttribute(key, attrs[key]);
          else graphic.removeAttribute(key);
        }
        if (attrs.class) graphic.setAttribute("class", attrs.class);
        if (attrs.style) {
          const cleaned = inlineStyle(attrs.style, true);
          if (cleaned) graphic.setAttribute("style", cleaned);
        }
        return new XMLSerializer().serializeToString(graphic);
      } catch (error) {
        if (preview) return "";
        if (error instanceof SvgFormatError) throw new AppFormatError("内嵌图解：" + error.message);
        throw error;
      }
    }
    if (name === "controls") {
      usesKit = true;
      const cls = attrs.class ? "ui-panel kit-controls " + escape(attrs.class) : "ui-panel kit-controls";
      const idAttr = attrs.id ? ' id="' + escape(attrs.id) + '"' : "";
      const visibleChildren = children.filter(visible);
      const hasRange = visibleChildren.some(c => typeof c !== "string" && c.name === "param" &&
        !c.attrs.options && !["checkbox", "toggle", "number"].includes(keyword(c.attrs.type || "")));
      const actionCount = visibleChildren.filter(c => typeof c !== "string" && c.name === "action").length;
      let inner = "";
      if ((hasRange && actionCount >= 1) || actionCount >= 2) {
        let actionBuf = [];
        const flushActions = () => {
          if (!actionBuf.length) return;
          inner += '<div class="kit-action-row">' + actionBuf.join("") + "</div>";
          actionBuf = [];
        };
        for (const c of children) {
          if (typeof c !== "string" && c.name === "action") {
            actionBuf.push(render(c));
          } else if (typeof c === "string" && !c.trim() && actionBuf.length) {
            continue;
          } else {
            flushActions();
            inner += render(c);
          }
        }
        flushActions();
      } else {
        inner = children.map(c => render(c)).join("");
      }
      return '<div' + idAttr + ' class="' + cls + '" data-kit-controls="true">' + inner + "</div>";
    }
    if (name === "param") {
      usesKit = true;
      return compileParam(attrs, preview);
    }
    if (name === "action") {
      usesKit = true;
      return compileAction(node, preview);
    }
    if (name === "svg") {
      try {
        const graphic = validateSvg(svgXml(node), { inline:true });
        for (const key of ["width","height"]) {
          const v = attrs[key]?.trim();
          if (v && v !== "auto") graphic.setAttribute(key, key === "width" && v === "full" ? "100%" : v);
          else graphic.removeAttribute(key);
        }
        return new XMLSerializer().serializeToString(graphic);
      } catch (error) {
        if (error instanceof SvgFormatError) throw new AppFormatError("内嵌 SVG：" + error.message);
        throw error;
      }
    }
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
      const classic = Object.keys(attrs).every(key => key === "type" &&
        ["","text/javascript","application/javascript"].includes(keyword(attrs.type)));
      if (!classic || /<\/script|<!--/i.test(children[0]))
        throw new AppFormatError("仅支持内联普通脚本");
      if (!preview) scripts.push(children[0]);
      return "";
    }
    if (name === "input") {
      attrs.type = keyword(attrs.type || "text");
      if (!has(app.inputTypes, attrs.type)) throw new AppFormatError("应用不支持该输入框类型");
    }
    let start = "<" + name;
    for (let [key, value] of Object.entries(attrs)) {
      if (key === "href" && name === "a") {
        if (!/^#[^\s\u0000-\u001f\u007f]*$/.test(value)) {
          throw new AppFormatError("应用链接仅支持页面内锚点");
        }
      } else if (key === "inputmode") {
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
  const hasExplicitHeader = body.children.some(n => typeof n !== "string" && has("header h1", n.name));
  const titleHeader = appTitle && !hasExplicitHeader
    ? '<header class="ui-header"><strong>' + escape(appTitle) + "</strong></header>"
    : "";
  const markup = titleHeader + body.children.map(node => render(node, true)).join("");
  check(markup.trim());
  compactTypography(styles, markup, libs);
  const shell = { htmlAttrs:presentation(root.attrs, true), bodyAttrs:presentation(body.attrs) };
  if (preview) return { ...shell, markup, libs: libs.filter(name => name !== "echarts" && name !== "three"), scripts: [], styles, kit: false };
  if (!scripts.length) throw new AppFormatError("应用缺少完整脚本，静态内容请使用 html-render");
  check(scripts.length <= 12);
  const acorn = await import("../vendor/acorn.js");
  for (const [index,code] of scripts.entries()) {
    try {
      acorn.parse(code, { ecmaVersion: 2022 });
    } catch (error) {
      if (!(error instanceof SyntaxError) || !error.loc) throw error;
      throw new AppFormatError(`第 ${index+1} 段应用脚本第 ${error.loc.line} 行第 ${error.loc.column+1} 列存在语法错误`);
    }
  }
  const kit = usesKit || scripts.some(code => /\bkit\b/.test(code));
  return { ...shell, markup, libs, scripts, styles, kit };
}
