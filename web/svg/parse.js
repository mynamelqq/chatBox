import { MAX_SOURCE, SvgFormatError, validateSvg, escapeComparisons } from "./validate.js?v=svg-36";
import { buildStructure } from "./structure.js?v=6";
import { expandView, verifyStructure, normalizeInstances, normalizeFacts } from "./views.js?v=4";

const containers = new Set(["diagram","row","column","grid","group","strip"]);
const annotations = new Set(["link","label","brace"]);
const allowed = new Set(("view share path layout members subsetOf value order sum id title label tone gap direction width height x y below align cols values count split " +
  "weight viewBox from to route target side color dashed leader identity relation ref as connect children units span spans offset").split(" "));
const validId = /^[\p{L}\d_-]{1,64}$/u;
const itemFields = new Set(["id","label","tone","children","value"]);
const instanceFields = new Set(["id","ref","as","label","tone","width","height","weight","x","y","below","span","offset"]);

function fail(reason,kind="format") { throw Object.assign(new SvgFormatError(reason),{kind}); }

export function normalizeDiagramXml(source, streaming = false) {
  let xml = escapeComparisons(source).replace(/<br\s*\/?>/gi, "\n");
  xml = xml.replace(/<([a-zA-Z]+)\b((?:"[^"]*"|'[^']*'|[^"'<>])*?)(\/?)>/g, (m, tag, attrs, slash) => {
    const fixed = attrs.split(/("[^"]*"|'[^']*')/).map((part, i) =>
      i % 2 ? part : part.replace(/(^|\s)dashed(?=\s|$)/g, '$1dashed="true"')
    ).join("");
    return `<${tag}${fixed}${slash}>`;
  });
  const linkRe = streaming
    ? /<link\b((?:"[^"]*"|'[^']*'|[^"'<>])*?)>(?=\s*<(?!\/link\s*>))/gi
    : /<link\b((?:"[^"]*"|'[^']*'|[^"'<>])*?)>(?![^<]*<\/link\s*>)/gi;
  return xml.replace(linkRe, (m, attrs) => attrs.trimEnd().endsWith("/") ? m : `<link${attrs}/>`);
}

export function parseDiagram(source, {preview=false,views} = {}) {
  if (source.length > MAX_SOURCE || /<!(?!--)|<\?/.test(source)) fail("图解过长或包含文档声明");
  const xml = normalizeDiagramXml(source, false)
    .replace(/&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);)/g,"&amp;");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.documentElement.nodeName !== "diagram" || doc.querySelector("parsererror"))
    fail("diagram 标签、引号或特殊字符无效");
  const paths=[];
  // Scope loose definitions only when there is exactly one SVG viewport.
  const frames=doc.documentElement.querySelectorAll("native,svg");
  if (frames.length===1) for (const defs of doc.documentElement.querySelectorAll(":scope > defs")) {
    if (!defs.namespaceURI && !frames[0].namespaceURI && !defs.contains(frames[0])) frames[0].prepend(defs);
  }
  for (const child of [...doc.documentElement.children]) {
    if (child.nodeName!=="diagram" || child.namespaceURI || child.attributes.length!==1 ||
        !child.hasAttribute("path") || child.children.length || child.textContent.trim()) continue;
    paths.push(child.getAttribute("path"));
    child.remove();
  }
  const facts=normalizeFacts(doc.documentElement,preview);
  normalizeInstances(doc.documentElement);
  const snapshot = expandView(doc.documentElement,views);
  const ids = new Set(), links = [], notes = [], items = new Map();
  let budget = 1500, textBudget = MAX_SOURCE, instanceIndex = 0;
  function consume(chars) {
    textBudget -= chars;
    if (--budget < 0 || textBudget < 0) fail("图解展开后过大");
  }
  function make(tag, attrs, text = "") {
    consume(text.length + (attrs.label?.length || 0));
    return {tag, attrs, text, children:[], x:0, y:0};
  }
  const elements = Array.from(doc.documentElement.children).filter(el => el.nodeName === "collection");
  for (const collection of elements) {
    if (collection.namespaceURI || [...collection.attributes].some(a => a.name !== "id") ||
        [...collection.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()))
      fail("collection 只接受 item 定义");
    for (const el of collection.children) {
      const id = el.getAttribute("id"), text = el.textContent.trim();
      if (el.nodeName !== "item" || el.namespaceURI || el.children.length ||
          !validId.test(id || "") || items.has(id) || [...el.attributes].some(a => !itemFields.has(a.name)))
        fail("无效或重复的 item 定义");
      const label = el.getAttribute("label")?.trim(), tone = el.getAttribute("tone")?.trim();
      const value=el.getAttribute("value")?.trim();
      if (!text && !label && value==null) fail("item 需要文字或标签");
      consume(text.length + (label?.length || 0));
      items.set(id,{text:text || value || "",label,tone,value,identity:Symbol(id),children:el.getAttribute("children")?.trim()});
    }
  }
  function read(el, depth, inherited, owner) {
    const tag = el.nodeName;
    if (depth > 30 || el.namespaceURI || depth && tag === "diagram") fail("图解层级或命名空间无效");
    if (!containers.has(tag) && !annotations.has(tag) && !["cell","node","text","native","use"].includes(tag))
      fail("不支持图解元素 " + tag);
    const attrs = Object.create(null);
    for (const {name,value} of el.attributes) {
      if (!allowed.has(name)) fail(tag + " 不支持属性 " + name);
      attrs[name] = value.trim();
    }
    if (attrs.spans!=null && tag!=="strip") fail("spans 仅用于 strip");
    if (attrs.id) {
      if (!validId.test(attrs.id) || ids.has(attrs.id)) fail("重复或无效的 id " + attrs.id);
      ids.add(attrs.id);
    }
    if (attrs.identity != null && !/^[\p{L}\d_-]{1,64}$/u.test(attrs.identity)) fail("无效的 identity");
    // Open relation vocabulary. Only the built-in relations have special
    // rendering semantics. Other names are inert, bounded metadata.
    if (attrs.relation != null && (tag !== "link" || !validId.test(attrs.relation))) fail("无效的连线关系");
    if (attrs.connect != null && (!["none","next","both"].includes(attrs.connect) || !["row","column"].includes(tag))) fail("无效的顺序连接");
    if (attrs.connect==="none") delete attrs.connect;
    if (attrs.children != null && !["node","cell","group"].includes(tag)) fail("无效的子对象声明");
    if (tag !== "use" && (attrs.ref != null || attrs.as != null)) fail("ref 和 as 仅适用于 use");
    if (tag === "use") {
      const shape = attrs.as || "node";
      if (!validId.test(attrs.ref || "") || !["node","cell"].includes(shape) || el.children.length ||
          el.textContent.trim() || Object.keys(attrs).some(key => !instanceFields.has(key)))
        fail("无效的 use 实例");
      const def = items.get(attrs.ref);
      if (!def && preview) return null;
      if (!def) fail("找不到对象定义 " + attrs.ref,"missing");
      attrs.id ||= "$use-" + ++instanceIndex;
      attrs.label ??= def.label;
      attrs.ownTone = attrs.tone || def.tone || "";
      attrs.tone = attrs.ownTone || inherited;
      const box = make(shape,attrs,def.text);
      box.instanceIdentity = def.identity;
      return box;
    }
    const ownTone = attrs.tone || attrs.color;
    attrs.tone ||= attrs.color || inherited;
    attrs.ownTone = ownTone || "";
    if (annotations.has(tag)) {
      if (["view","share","path","layout","members","subsetOf","order","sum","value"].some(k=>attrs[k]!=null))
        fail("标注不能声明结构约束");
      if (el.children.length) fail(tag + " 只接受文字");
      attrs.label ||= el.textContent.trim();
      if (tag === "label" && !attrs.label) return null;
      if (tag === "link") {
        if (attrs.direction!=null && !["both","none","forward"].includes(attrs.direction))
          fail("无效的关系方向 " + attrs.direction);
        if (!attrs.from || !attrs.to) fail("link 缺少 from 或 to");
        if (["units","span","offset"].some(k => k in attrs)) fail("标注不能指定区间");
        // Preserve aliases containing spaces unless every token is a declared ID.
        const endpoints=raw=>{
          const refs=raw.split(/[,\s]+/);
          return refs.length>1 && refs.every(t=>{
            const id=t.replace(/\.(left|right|top|bottom)$/,"");
            return validId.test(id) && (items.has(id) || doc.getElementById(id));
          }) ? refs : [raw];
        };
        const sources=endpoints(attrs.from), targets=endpoints(attrs.to);
        if (sources.length>1 && targets.length>1) fail("多对多连线需要逐一声明对应关系");
        if (sources.length+targets.length>2) {
          if (attrs.id) fail("多条连线不能共用单个实例 ID");
          if (sources.length*targets.length>245) fail("图解连线过于复杂");
          facts.push(sources.length>1 ? "fanIn" : "fanOut");
        }
        for (const from of sources) for (const to of targets) links.push({...attrs,from,to});
      } else {
        if (!attrs.target) fail(tag + " 缺少 target");
        notes.push({tag,attrs,owner});
      }
      return null;
    }
    const box = make(tag,attrs);
    if (tag === "native") {
      const svg = doc.createElement("svg");
      svg.setAttribute("viewBox", attrs.viewBox || "");
      for (const child of el.childNodes) svg.append(child.cloneNode(true));
      box.svg = validateSvg(new XMLSerializer().serializeToString(svg));
      box.viewBox = box.svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
    } else if (containers.has(tag)) {
      const childTone = depth === 0 ? "" : attrs.tone;
      if (tag === "strip" && attrs.values) {
        let fields=attrs.values.split(",");
        // Alternate delimiters are safe only with an independent field count.
        if (attrs.spans!=null && !el.children.length) {
          const count=attrs.spans.split(/[,\s]+/).length;
          if (fields.length!==count) {
            const separators=/[,|，]/.test(attrs.values) ? ["|","，"] : [/\s+/];
            const options=separators.map(d=>attrs.values.split(d))
              .filter(values=>values.length===count && count>1);
            if (options.length===1) {
              fields=options[0];
              facts.push("delimiter");
            } else if (!preview && !options.length && count>1) {
              const sizes=separators.map(d=>attrs.values.split(d).length);
              fail("区间数量 " + count + " 与字段数量 " + Math.max(fields.length,...sizes) + " 不一致");
            }
          }
        }
        for (const item of fields) box.children.push(make("cell",{tone:childTone, ownTone:attrs.ownTone},item.trim()));
      }
      for (const child of el.childNodes) {
        if (child.nodeType === Node.COMMENT_NODE) continue;
        if (child.nodeType !== Node.ELEMENT_NODE) {
          if (child.textContent.trim()) fail(tag + " 内请使用 node 或 cell");
          continue;
        }
        if (!depth && child.nodeName === "collection") continue;
        if (child.nodeName === "title" && !child.children.length) {
          attrs.title ||= child.textContent.trim();
          continue;
        }
        const item = read(child, depth+1, childTone,box);
        if (item) box.children.push(item);
      }
      if (!depth && !box.children.length) {
        for (const [ref,def] of items) {
          const node = make("node",{ref,id:"$use-" + ++instanceIndex,label:def.label,tone:def.tone},def.text);
          node.instanceIdentity = def.identity;
          box.children.push(node);
        }
      }
      if (!box.children.length) fail(tag + " 缺少内容");
      if (preview && attrs.connect && Array.from(el.children).some(child =>
          child.nodeName === "use" && !items.has(child.getAttribute("ref")?.trim()))) delete attrs.connect;
    } else {
      if (el.children.length) fail(tag + " 内请使用纯文本");
      box.text = el.textContent.trim() || attrs.value || "";
      if (tag === "cell" && (attrs.count || attrs.split === "chars")) {
        const count = attrs.split ? Array.from(box.text).length : Number(attrs.count);
        if (!Number.isInteger(count) || count < 1 || count > budget) fail("cell 数量无效");
        const values = attrs.split ? Array.from(box.text) : Array(count).fill(box.text);
        box.tag = "strip";
        box.children = values.map(value => make("cell",{tone:attrs.tone, ownTone:attrs.ownTone},value));
      }
    }
    return box;
  }
  const root = read(doc.documentElement,0);
  // Only materialize declared objects actually referenced by the graph.
  // Never synthesize an unknown target or assume membership in a local container.
  const placed = new Set(ids), refs = new Set();
  function collect(box) {
    if (box.attrs.ref) placed.add(box.attrs.ref);
    for (const id of (box.attrs.children ?? items.get(box.attrs.ref)?.children ?? "").split(/[,\s]+/))
      if (id) refs.add(id);
    box.children.forEach(collect);
  }
  collect(root);
  for (const link of links) { refs.add(link.from); refs.add(link.to); }
  for (const note of notes) refs.add(note.attrs.target);
  const materialized = [];
  if (!preview) for (const ref of refs) {
    const key = ref.replace(/\.(left|right|top|bottom)$/,"");
    if (!items.has(key) || placed.has(key)) continue;
    const def = items.get(key);
    const box = make("node",{ref:key,id:"$use-"+ ++instanceIndex,label:def.label,tone:def.tone},def.text);
    box.instanceIdentity = def.identity;
    root.children.push(box);
    materialized.push(key);
    collect(box);
  }
  const graph=buildStructure(root, items, links, notes, 1500-budget, preview);
  graph.derived.push(...facts);
  graph.paths=paths;
  return {...graph,materialized,snapshot,checks:verifyStructure(graph,preview)};
}
