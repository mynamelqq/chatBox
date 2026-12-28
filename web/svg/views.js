import { MAX_SOURCE, SvgFormatError } from "./validate.js?v=svg-36";

const valid = /^[\p{L}\d_-]{1,64}$/u;
const split = s => s.trim().split(/[,\s]+/);
const fail = (message,kind="format") => { throw Object.assign(new SvgFormatError(message),{kind}); };
const base = ref => ref.replace(/\.(left|right|top|bottom)$/,"");

// Compile inverse references into the same facts used by layout and views.
// A supplied child list is exhaustive; never silently extend it.
export function normalizeFacts(root,preview) {
  const derived=[], ids=new Map(), incoming=new Map();
  const objects=[...root.querySelectorAll("item,node,cell,group")].filter(el=>!el.closest("native"));
  // A relation-only fragment can complete one sibling definition, but
  // cannot override content, placement, or another exhaustive list.
  const definitions=new Map();
  for (const el of objects) {
    if (el.nodeName!=="item" || el.namespaceURI || !el.hasAttribute("id")) continue;
    const id=el.getAttribute("id");
    if (!definitions.has(id)) definitions.set(id,[]);
    definitions.get(id).push(el);
  }
  for (const entries of definitions.values()) {
    if (entries.length!==2 || entries[0].parentElement!==entries[1].parentElement) continue;
    const fragment=entries.find(e=>!e.children.length && !e.textContent.trim() &&
      e.attributes.length===2 && e.hasAttribute("children"));
    if (!fragment) continue;
    const target=entries.find(e=>e!==fragment);
    const list=fragment.getAttribute("children");
    if (target.hasAttribute("children") &&
        split(target.getAttribute("children")).join(" ")!==split(list).join(" "))
      fail("子对象列表不一致","conflict");
    target.setAttribute("children",list);
    fragment.remove();
    objects.splice(objects.indexOf(fragment),1);
    derived.push("mergedChildren");
  }
  // Nested definitions express direct ownership. Flatten only ID-bearing
  // items and check any redundant child list before changing the DOM.
  for (const el of objects) {
    if (el.nodeName!=="item" || el.namespaceURI) continue;
    const children=[...el.children].filter(c=>c.nodeName==="item" && !c.namespaceURI);
    if (!children.length) continue;
    const keys=children.map(c=>c.getAttribute("id"));
    if (!el.hasAttribute("id") || keys.some(k=>!k)) fail("嵌套对象需要明确 ID");
    if (el.hasAttribute("children") && split(el.getAttribute("children")).join(" ")!==keys.join(" "))
      fail("嵌套对象与子对象列表不一致");
    el.setAttribute("children",keys.join(" "));
    if (["row","grid"].includes(el.parentElement.nodeName)) {
      const frame=root.ownerDocument.createElement("group");
      frame.setAttribute("layout","graph");
      el.replaceWith(frame);
      frame.append(el);
    }
    el.after(...children);
    derived.push("nested");
  }
  for (const el of objects) {
    const id=el.getAttribute("id");
    if (id) ids.set(id,ids.has(id) ? null : el);
  }
  for (const el of objects) {
    const id=el.getAttribute("id");
    for (const key of ["parent","next"]) {
      if (!el.hasAttribute(key)) continue;
      const ref=el.getAttribute(key).trim();
      el.removeAttribute(key);
      if (!id || !valid.test(ref) || id===ref) fail("无效的对象关系 " + key);
      if (key==="parent") {
        if (!incoming.has(ref)) incoming.set(ref,[]);
        incoming.get(ref).push(id);
      } else {
        const edge=root.ownerDocument.createElement("link");
        edge.setAttribute("from",id);
        edge.setAttribute("to",ref);
        edge.setAttribute("relation","successor");
        root.append(edge);
      }
      derived.push(key);
    }
  }
  for (const [ref,children] of incoming) {
    const parent=ids.get(ref);
    if (!parent) {
      if (preview) continue;
      fail("父对象不存在或不唯一 " + ref);
    }
    if (!parent.hasAttribute("children")) parent.setAttribute("children",children.join(" "));
    else if (!preview) {
      const declared=new Set(split(parent.getAttribute("children")).map(base));
      for (const id of children) if (!declared.has(id)) fail("父子声明矛盾 " + ref + " → " + id);
    }
  }
  if (!preview && incoming.size) {
    const parents=new Map();
    for (const [ref,children] of incoming) for (const id of children) parents.set(id,ref);
    for (const el of objects) if (el.hasAttribute("children")) {
      for (const id of split(el.getAttribute("children")).map(base))
        if (parents.has(id) && parents.get(id)!==el.getAttribute("id")) fail("父对象声明矛盾 " + id);
    }
  }
  for (const el of root.querySelectorAll("column[units],group[units]")) {
    if (el.closest("native")) continue;
    const units=el.getAttribute("units").trim();
    const strips=[...el.children].filter(c=>c.nodeName==="strip");
    if (!strips.length) continue;
    for (const strip of strips) {
      if (strip.hasAttribute("units") && strip.getAttribute("units").trim()!==units)
        fail("区间总长与所属容器矛盾");
      strip.setAttribute("units",units);
      derived.push("sharedUnits");
    }
    el.removeAttribute("units");
  }
  return derived;
}

// Normalize equivalent object placements before indexing. Never reinterpret
// native SVG or silently choose between conflicting presentation attributes.
export function normalizeInstances(root) {
  const doc=root.ownerDocument;
  // Route embedded SVG through the same whitelist and reference validation as native.
  for (const svg of root.querySelectorAll("svg")) {
    if (svg.parentElement?.closest("svg,native") || !svg.hasAttribute("viewBox") ||
        [...svg.attributes].some(a=>!["viewBox","xmlns"].includes(a.name))) continue;
    const native=doc.createElement("native");
    native.setAttribute("viewBox",svg.getAttribute("viewBox"));
    native.append(...svg.childNodes);
    svg.replaceWith(native);
  }
  // An empty membership container owns the listed siblings, without copying them.
  for (const group of root.querySelectorAll("group[members]")) {
    if (group.closest("native") || group.children.length || group.textContent.trim()) continue;
    const siblings=[...group.parentElement.children].filter(c=>c!==group && !["link","label","brace","collection"].includes(c.nodeName));
    const ids=split(group.getAttribute("members"));
    const members=ids.map(id=>siblings.find(c=>c.getAttribute("id")===id));
    if (members.every(Boolean) && new Set(members).size===ids.length) group.append(...members);
  }
  // A single unstyled placement enumerating all local definitions exactly
  // once owns them. Preserve separate views and explicit placement hints.
  for (const frame of root.querySelectorAll("column,row,group")) {
    if (frame.closest("native,collection") || frame.namespaceURI) continue;
    const parts=[...frame.children];
    const items=parts.filter(e=>e.nodeName==="item" && !e.namespaceURI && e.hasAttribute("id") &&
      !["x","y","below","width","height","weight","offset","span"].some(k=>e.hasAttribute(k)));
    const row=parts.find(e=>["row","column"].includes(e.nodeName) && !e.namespaceURI &&
      e.attributes.length===1 && e.hasAttribute("refs") && !e.children.length && !e.textContent.trim());
    if (!row || !items.length || parts.length!==items.length+1) continue;
    const ids=split(row.getAttribute("refs"));
    const byId=new Map(items.map(e=>[e.getAttribute("id"),e]));
    if (ids.length!==items.length || new Set(ids).size!==ids.length || !ids.every(id=>byId.has(id))) continue;
    row.removeAttribute("refs");
    row.append(...ids.map(id=>byId.get(id)));
  }
  const placed=new Map(), sequenceLinks=new Set();
  for (const el of root.querySelectorAll("row[members],column[members],group[members],strip[members],grid[members]")) {
    if (el.closest("native") || el.children.length || el.textContent.trim() ||
        el.hasAttribute("refs") || el.hasAttribute("values")) continue;
    for (const id of split(el.getAttribute("members"))) {
      const use=doc.createElement("use");
      use.setAttribute("ref",id);
      el.append(use);
    }
  }
  for (const el of root.querySelectorAll("item[id],node[id],cell[id],group[id],row[id],column[id],strip[id],grid[id],use[ref]")) {
    if (el.closest("collection,native")) continue;
    const id=el.getAttribute("ref") || el.getAttribute("id");
    placed.set(id,(placed.get(id)||0)+1);
  }
  for (const el of root.querySelectorAll("row[refs],column[refs],strip[refs],grid[refs]")) {
    if (el.closest("native") || el.namespaceURI) continue;
    if (el.children.length || el.hasAttribute("values")) fail("refs 与显式内容冲突");
    const refs=split(el.getAttribute("refs"));
    const connect=el.getAttribute("connect");
    if (connect==="none" && el.attributes.length===2 && !el.textContent.trim() &&
        ["row","column"].includes(el.nodeName)) {
      // A no-edge declaration can restate an existing local sequence. Require
      // exact equality of every entry, including order, with one sibling.
      const matches=[...el.parentElement.children].filter(s=>{
        if (!["row","column","strip"].includes(s.nodeName) || s.children.length!==refs.length ||
            (s.hasAttribute("connect") && s.getAttribute("connect")!=="none")) return false;
        return [...s.children].every((c,i)=>(c.getAttribute("ref") || c.getAttribute("id") ||
          (!c.children.length && c.textContent.trim()))===refs[i]);
      });
      if (matches.length===1) { el.remove(); continue; }
    }
    // A bare sequence of already placed objects declares adjacency. A styled
    // or identified sequence still requests a separate set of placements.
    if (["row","column"].includes(el.nodeName) && el.attributes.length===2 &&
        ["both","next"].includes(connect) && refs.length>1 &&
        refs.every(id=>placed.get(id)===1) && !el.textContent.trim()) {
      for (let i=1;i<refs.length;i++) {
        const link=doc.createElement("link");
        link.setAttribute("from",refs[i-1]);
        link.setAttribute("to",refs[i]);
        link.setAttribute("direction",connect==="both"?"both":"forward");
        link.setAttribute("relation","flow");
        el.before(link);
        sequenceLinks.add(link);
      }
      el.remove();
      continue;
    }
    for (const ref of refs) {
      const use=doc.createElement("use");
      use.setAttribute("ref",ref);
      el.append(use);
    }
    el.removeAttribute("refs");
  }
  const explicit=new Set([...root.querySelectorAll("link[from][to]")].filter(l=>!l.closest("native") && !sequenceLinks.has(l))
    .flatMap(l=>split(l.getAttribute("to")).map(t=>JSON.stringify([base(l.getAttribute("from")),base(t)]))));
  for (const link of sequenceLinks) {
    const key=JSON.stringify([link.getAttribute("from"),link.getAttribute("to")]);
    if (explicit.has(key) && link.getAttribute("direction")==="forward") link.remove();
    else explicit.add(key);
  }
  let collection;
  for (const el of root.querySelectorAll("item")) {
    if (el.closest("collection,native") || el.namespaceURI) continue;
    const id=el.getAttribute("id");
    for (const text of [...el.children]) {
      if (text.nodeName==="text" && !text.namespaceURI && !text.attributes.length && !text.children.length)
        text.replaceWith(doc.createTextNode(text.textContent));
    }
    if (id==null) {
      const leaf=doc.createElement(el.parentElement.nodeName==="strip" ? "cell" : "node");
      for (const {name,value} of el.attributes) leaf.setAttribute(name,value);
      leaf.append(...el.childNodes);
      el.replaceWith(leaf);
      continue;
    }
    if (!valid.test(id)) fail("无效的对象定义");
    if (!collection) {
      collection=doc.createElement("collection");
      root.prepend(collection);
    }
    const use=doc.createElement("use");
    use.setAttribute("ref",id);
    if (el.parentElement.nodeName==="strip") use.setAttribute("as","cell");
    for (const name of ["width","height","span","offset","weight","x","y","below"]) {
      if (!el.hasAttribute(name)) continue;
      use.setAttribute(name,el.getAttribute(name));
      el.removeAttribute(name);
    }
    el.replaceWith(use);
    collection.append(el);
  }
  for (const el of root.querySelectorAll("cell,node")) {
    if (el.closest("collection,native") || el.namespaceURI || el.children.length!==1 ||
        el.firstElementChild.nodeName!=="use" || el.textContent.trim()) continue;
    const use=el.firstElementChild;
    for (const {name,value} of [...el.attributes,{name:"as",value:el.nodeName}]) {
      if (use.hasAttribute(name) && use.getAttribute(name)!==value) fail("实例属性冲突 " + name);
      use.setAttribute(name,value);
    }
    el.replaceWith(use);
  }
  for (const use of root.querySelectorAll("strip > use:not([as])")) {
    if (!use.closest("native")) use.setAttribute("as","cell");
  }
}

// A snapshot contains only normalized declarative XML, never live DOM or coordinates.
// Without new placements a view inherits the complete graph. A new layout imports
// just the definitions so it may display a subset or a different state.
export function expandView(root, views) {
  const id = root.getAttribute("view"), share = root.getAttribute("share");
  for (const key of [id,share]) if (key != null && !valid.test(key)) fail("无效的视图名称");
  if (share && views?.has(share)) fail("重复的共享视图 " + share);
  const layout = [...root.children].some(c => !["title","collection","link","label","brace"].includes(c.nodeName));
  const local=new Set([...root.querySelectorAll("collection > item")].map(el=>el.getAttribute("id")));
  const placements=[...root.querySelectorAll("use[ref]")].filter(el=>!el.closest("native"));
  const missing=new Set(placements.map(el=>el.getAttribute("ref").trim()).filter(ref=>!local.has(ref)));
  const previous=views?.get("$previous");
  const implicit=!id && previous && (missing.size || (!layout && !local.size &&
    (root.hasAttribute("path") || root.querySelector("link"))));
  if (id || implicit) {
    const xml = id ? views?.get(id) : previous;
    if (!xml) fail("找不到前序共享视图 " + id);
    const saved = new DOMParser().parseFromString(xml,"application/xml").documentElement;
    if (layout) {
      // A projection may omit a branch. Do not instantiate off-screen
      // descendants or modify the graph kept by the original view.
      const visible=new Set(placements.map(el=>el.getAttribute("ref").trim()));
      const defs=new Set([...saved.querySelectorAll("collection > item")].map(el=>el.getAttribute("id")));
      const imported=saved.ownerDocument.createElement("collection");
      for (const leaf of saved.querySelectorAll("node[id],cell[id]")) {
        const ref=leaf.getAttribute("id");
        if (leaf.closest("native") || defs.has(ref) || !missing.has(ref) ||
            leaf.hasAttribute("split") || leaf.hasAttribute("count")) continue;
        const item=saved.ownerDocument.createElement("item");
        for (const k of ["id","tone","label","value","children"])
          if (leaf.hasAttribute(k)) item.setAttribute(k,leaf.getAttribute(k));
        item.textContent=leaf.textContent;
        imported.append(item);
      }
      if (imported.children.length) saved.append(imported);
      for (const def of saved.querySelectorAll("collection > item")) {
        const ref=def.getAttribute("id");
        if (local.has(ref) || (implicit && !missing.has(ref))) def.remove();
      }
      for (const def of saved.querySelectorAll("collection > item[children]")) {
        const refs=split(def.getAttribute("children")).filter(ref=>visible.has(base(ref)));
        if (refs.length) def.setAttribute("children",refs.join(" "));
        else def.removeAttribute("children");
      }
      // Project direct edges only when both IDs have unique placements.
      if (!root.querySelector("link,[connect],[children]")) {
        const unique=ref=>missing.has(ref) && placements.filter(p=>p.getAttribute("ref").trim()===ref).length===1;
        const linked=new Set();
        for (const link of saved.querySelectorAll("link[from][to]")) {
          if (link.closest("native")) continue;
          const from=base(link.getAttribute("from"));
          if (!unique(from)) continue;
          for (const to of split(link.getAttribute("to"))) if (unique(base(to))) {
            const copy=link.cloneNode(true);
            copy.setAttribute("to",to);
            root.append(copy);
            linked.add(JSON.stringify([from,base(to)]));
          }
        }
        for (const seq of saved.querySelectorAll("row[connect],column[connect]")) {
          if (seq.closest("native") || seq.getAttribute("connect")==="none") continue;
          const ids=[...seq.children].filter(c=>!["label","brace","link","title"].includes(c.nodeName))
            .map(c=>c.getAttribute("ref") || c.getAttribute("id"));
          for (let i=1;i<ids.length;i++) {
            const from=ids[i-1],to=ids[i],key=JSON.stringify([from,to]);
            if (!unique(from) || !unique(to) || linked.has(key)) continue;
            const edge=root.ownerDocument.createElement("link");
            edge.setAttribute("from",from);
            edge.setAttribute("to",to);
            if (seq.getAttribute("connect")==="both") edge.setAttribute("direction","both");
            root.append(edge);
            linked.add(key);
          }
        }
      }
    }
    const inherited = [...saved.children].filter(c => c.nodeName==="collection" ||
      (!layout && c.nodeName!=="title"));
    if (!layout) for (const {name,value} of saved.attributes) {
      if (!["title","id","path","view","share"].includes(name) && !root.hasAttribute(name))
        root.setAttribute(name,value);
    }
    root.prepend(...inherited);
  }
  const xml = new XMLSerializer().serializeToString(root);
  if (xml.length > MAX_SOURCE) {
    if (!share && !id && !implicit) return null;
    fail("展开后的视图过大");
  }
  return {name:share || "$previous",xml,implicit:!!implicit};
}

export function verifyStructure(graph, preview) {
  const {root,instances,objects,links,byObject} = graph;
  const checks = [];
  const values = new Map();
  const sequence = box => box.children.filter(c=>c.tag!=="text" || c.attrs.id);
  const key = box => box.attrs.ref || box.attrs.identity || box.attrs.id;
  function number(raw) {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
        !Number.isFinite(+raw) || Math.abs(+raw)>Number.MAX_SAFE_INTEGER) fail("约束需要有限数值");
    return +raw;
  }
  // A quantity has one numeric magnitude and an opaque unit. No unit
  // conversions or interpretation of prose, ranges, or composite formulas.
  function scalar(raw) {
    const parts=/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\s+([\p{L}%°µ]+))?$/iu.exec(raw);
    if (parts) return {value:number(parts[1]),unit:parts[2]||""};
    if (!raw || raw.length>512 || /^[+\d.\-eE]+$/.test(raw)) fail("约束需要有限数值");
    return {literal:raw};
  }
  const signature=box=>box.literal!=null ? JSON.stringify(["text",box.literal]) :
    box.value!=null ? JSON.stringify([box.unit||"",box.value]) : undefined;
  for (const def of objects.values()) if (def.value!=null) scalar(def.value);
  function visit(box) {
    const {attrs:a,tag,children}=box;
    children.forEach(visit);
    const raw = a.value ?? objects.get(a.ref)?.value;
    if (raw!=null) {
      Object.assign(box,scalar(raw));
      const value=signature(box);
      const identity=box.instanceIdentity || a.identity;
      if (identity && values.has(identity) && values.get(identity)!==value)
        fail("同一对象的数值不一致 " + key(box));
      if (identity) values.set(identity,value);
      // Keep numeric labels and the value used by checks on the same object.
      if (["node","cell"].includes(tag) && box.text && box.text!==raw) {
        if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:\s+[\p{L}%°µ]+)?$/iu.test(box.text)) {
          const display=scalar(box.text);
          if (display.value!==box.value || (display.unit && display.unit!==box.unit))
            fail("显示数值与声明不一致 " + (key(box)||box.text));
          box.text=raw;
        } else if (box.text===a.label) box.text=raw;
        else {
          box.text+="\n"+raw;
          graph.derived.push("displayValue");
        }
      }
    }
    if (tag!=="diagram" && ["view","share","path"].some(k=>a[k]!=null)) fail("视图属性仅用于 diagram");
    if (a.layout!=null && (!["diagram","group"].includes(tag) || a.layout!=="graph"))
      fail("无效的关系布局");
    if (preview) return;
    if (!["members","subsetOf","order","sum"].some(k=>a[k]!=null)) return;
    if (!children.length) fail("集合约束需要子对象");
    const items=sequence(box), ids=items.map(key);
    if (a.members!=null || a.subsetOf!=null) {
      if (!ids.length || ids.some(id=>!id) || new Set(ids).size!==ids.length)
        fail("集合成员需要唯一的对象标识");
      if (a.members!=null) {
        const expected=split(a.members);
        if (expected.length!==ids.length || new Set(expected).size!==ids.length ||
            expected.some(id=>!ids.includes(id))) fail("成员集合与声明不一致");
        checks.push("members");
      }
      if (a.subsetOf!=null) {
        const other=instances.get(a.subsetOf);
        if (!other || other===box) fail("无效的参照集合 " + a.subsetOf);
        const full=sequence(other).map(key);
        if (full.some(id=>!id) || new Set(full).size!==full.length) fail("参照集合成员不唯一");
        let pos=-1;
        for (const id of ids) {
          pos=full.indexOf(id,pos+1);
          if (pos<0) fail("对象不属于参照序列或顺序矛盾 " + id);
        }
        checks.push("subsetOf");
      }
    }
    if (a.order!=null || a.sum!=null) {
      for (const item of items) if (item.value==null && item.literal==null && !item.children.length)
        item.value=number(item.text);
      if (!items.length || items.some(c=>c.value==null)) fail("顺序与求和需要明确数值，不能使用文本或范围");
      if (new Set(items.map(c=>c.unit||"")).size>1) fail("顺序与求和约束需要相同单位");
      if (a.order!=null) {
        if (!["asc","desc"].includes(a.order) ||
            items.some((c,i)=>i && (a.order==="asc" ? c.value<items[i-1].value : c.value>items[i-1].value)))
          fail("对象数值顺序错误","conflict");
        checks.push("order");
      }
      if (a.sum!=null) {
        const declared=scalar(a.sum);
        if (declared.value==null || (declared.unit && declared.unit!==items[0].unit))
          fail("合计必须是与各项单位一致的数值");
        const expected=declared.value, total=items.reduce((v,c)=>v+c.value,0);
        const exact=Number.isInteger(expected) && items.every(c=>Number.isInteger(c.value));
        if (exact ? items.reduce((v,c)=>v+BigInt(c.value),0n)!==BigInt(expected) :
            Math.abs(total-expected)>Number.EPSILON*Math.max(1,Math.abs(expected))*items.length)
          fail("对象数值之和与声明不符","conflict");
        checks.push("sum");
      }
    }
  }
  // Equality is transitive even when an intermediate occurrence has no value.
  if (!preview) {
    const peers=new Map();
    function pair(a,b) {
      if (!peers.has(a)) peers.set(a,[]);
      if (!peers.has(b)) peers.set(b,[]);
      peers.get(a).push(b);
      peers.get(b).push(a);
    }
    const identities=new Map();
    for (const box of instances.values()) {
      const id=box.instanceIdentity || box.attrs.identity;
      if (!id) continue;
      if (identities.has(id)) pair(box,identities.get(id));
      else identities.set(id,box);
    }
    for (const edge of links) if (edge.relation==="same")
      pair(instances.get(base(edge.from)),instances.get(base(edge.to)));
    const seen=new Set();
    for (const first of peers.keys()) {
      if (seen.has(first)) continue;
      const queue=[first];
      let expected, source;
      for (const box of queue) {
        if (seen.has(box)) continue;
        seen.add(box);
        const raw=box.attrs.value ?? objects.get(box.attrs.ref)?.value;
        const v=raw==null ? undefined : signature(scalar(raw));
        if (v!=null && expected!=null && v!==expected) fail("等价对象的数值不一致 " + key(box),"conflict");
        source ??= raw;
        expected ??= v;
        queue.push(...peers.get(box));
      }
      if (expected!=null) {
        checks.push("sameValue");
        for (const box of new Set(queue)) {
          if (box.attrs.value!=null || objects.get(box.attrs.ref)?.value!=null ||
              !["node","cell"].includes(box.tag)) continue;
          box.attrs.value=source;
          graph.derived.push("sharedValue");
        }
      }
    }
  }
  visit(root);
  const paths=graph.paths.slice();
  if (root.attrs.path!=null) paths.unshift(root.attrs.path);
  if (!preview) for (const path of paths) {
    const ids=split(path).map(id=>{
      if (instances.has(id)) return id;
      const refs=byObject.get(id);
      if (refs?.length!==1) fail("路径需要唯一的可见实例 " + id,refs?.length?"ambiguous":"missing");
      return refs[0].attrs.id;
    });
    if (ids.length<2 || ids.length>1500) fail("路径长度无效");
    for (let i=1;i<ids.length;i++) {
      const a=ids[i-1], b=ids[i];
      const link=links.find(l=>l.direction!=="none" && ((base(l.from)===a && base(l.to)===b) ||
        (l.direction==="both" && base(l.to)===a && base(l.from)===b)));
      if (!link) {
        const reversed=links.some(l=>l.direction==="forward" && base(l.from)===b && base(l.to)===a);
        fail((reversed?"路径与现有方向相反 ":"路径缺少有向边 ")+a+" → "+b,reversed?"conflict":"missing");
      }
      if (base(link.from)===a) link.highlight=true;
      else link.highlightReverse=true;
    }
    checks.push("path");
  }
  return checks;
}

// Inventory of the normalized graph, independent of layout coordinates. Only
// explicit constraints count as independent checks on the underlying data.
export function factCoverage(graph) {
  const {root,instances,objects,links,checks,byObject}=graph;
  const ranges=[],numbers=[],edges=[],unverified=[],unlinked=[];
  const endpoints=new Set(links.flatMap(edge=>[base(edge.from),base(edge.to)]));
  const name=box=>box.attrs.label || box.attrs.title || box.text?.split(/\n|\\n/)[0] ||
    box.attrs.ref || box.attrs.id || box.tag;
  const names=new Map();
  for (const box of instances.values()) names.set(name(box),(names.get(name(box))||0)+1);
  const endpoint=ref=>{
    const box=instances.get(base(ref));
    if (!box) return ref;
    const caption=name(box);
    const id=box.attrs.id?.startsWith("$") ? box.attrs.ref : box.attrs.id;
    return names.get(caption)>1 && id && id!==caption ? caption+" ("+id+")" : caption;
  };
  let native=0,leaves=0,checkedTotals=0,literals=0;
  function visit(box,connected=false) {
    connected=connected || endpoints.has(box.attrs.id);
    if (box.tag==="native") native++;
    if (["node","cell"].includes(box.tag)) leaves++;
    if (links.length && !connected && !box.interval && ["node","cell"].includes(box.tag) &&
        (box.attrs.id || box.attrs.ref)) unlinked.push(name(box));
    if (box.literal!=null) literals++;
    if (box.value!=null) numbers.push({name:name(box),value:box.value,unit:box.unit||""});
    if (box.tag==="strip" && box.attrs.units!=null) {
      if (box.declaredTotal) checkedTotals++;
      ranges.push({total:+box.attrs.units,checked:box.declaredTotal,
        fields:box.children.map(c=>({name:name(c),start:c.interval.offset,length:c.interval.span}))});
    }
    for (const child of box.children) visit(child,connected);
  }
  visit(root);
  for (const edge of links) edges.push({from:endpoint(edge.from),to:endpoint(edge.to),
    direction:edge.direction,relation:edge.relation,label:edge.label});
  const unused=[...objects.keys()].filter(id=>!byObject.has(id));
  if (unused.length) unverified.push("未展示的定义 · "+unused.join("、"));
  if (unlinked.length) unverified.push("未参与连线的独立对象（可能是对照项） · "+unlinked.join("、"));
  if (native) unverified.push("原生图形内部的关系和数值未核验");
  if (literals) unverified.push(literals+" 项文本值仅用于展示，未参与数值核验");
  if (leaves>1 && !edges.length && !ranges.length) unverified.push("没有声明可核对的连线或区间");
  if (ranges.length>checkedTotals) unverified.push("推算合计缺少独立的总长声明");
  unverified.push("无法判断业务事实是否正确，或是否漏掉对象与关系");
  return {leaves,native,edges,ranges,numbers,literals,checkedTotals,checks,unlinked,unverified};
}
