import { SvgFormatError } from "./validate.js?v=svg-36";

const base = ref => ref.replace(/\.(left|right|top|bottom)$/, "");
function fail(message,kind="format") { throw Object.assign(new SvgFormatError(message),{kind}); }

// Coordinates never determine identity. The tree owns placement, the graph owns edges.
export function buildStructure(root, objects, declared, annotations, size, preview) {
  const instances = new Map(), byObject = new Map(), parent = new Map();
  const links = [], notes = [], intervals = [], sequences = [];
  let serial = 0;
  const derived=[];
  function identify(box) {
    if (!box.attrs.id) box.attrs.id = "$box-" + ++serial;
    instances.set(box.attrs.id, box);
    return box.attrs.id;
  }
  function integer(value, min) {
    if (!/^\d+$/.test(value) || +value < min || +value > 100000)
      fail("区间数值必须是有效整数");
    return +value;
  }
  function index(box, owner) {
    const {attrs,children,tag} = box;
    parent.set(box,owner);
    if (attrs.id && owner) identify(box);
    if (attrs.ref) {
      if (!byObject.has(attrs.ref)) byObject.set(attrs.ref,[]);
      byObject.get(attrs.ref).push(box);
    }
    if ((attrs.span != null || attrs.offset != null) && owner?.attrs.units == null)
      fail("span 和 offset 需要带 units 的 strip");
    if (tag==="strip" && attrs.spans!=null) {
      const spans=attrs.spans.split(/[,\s]+/);
      if ((!preview && spans.length!==children.length) || spans.length<children.length)
        fail("区间数量 " + spans.length + " 与字段数量 " + children.length + " 不一致");
      children.forEach(({attrs:a},i)=>{
        const size=integer(spans[i],1);
        if (a.span!=null && integer(a.span,1)!==size) fail("字段长度与区间声明矛盾 " + (i+1));
        a.span=String(size);
      });
      derived.push("spans");
    }
    if (tag==="strip" && (attrs.units!=null || children.some(c=>c.attrs.span!=null || c.attrs.offset!=null))) {
      box.declaredTotal=attrs.units!=null;
      // Each explicit boundary starts an independent integer partition.
      let start=0, left=0;
      for (let end=1;end<=children.length;end++) {
        const raw=end===children.length ? attrs.units : children[end].attrs.offset;
        if (raw==null) continue;
        const right=integer(raw,1), fields=children.slice(start,end);
        const missing=fields.filter(c=>c.attrs.span==null);
        const remaining=right-left-fields.reduce((s,c)=>s+(c.attrs.span==null ? 0 : integer(c.attrs.span,1)),0);
        if (!preview && missing.length && (missing.length===1 || missing.length===remaining)) {
          for (const field of missing) field.attrs.span=String(remaining/missing.length);
          derived.push("span");
        }
        left=right;
        start=end;
      }
      if (attrs.units==null && children.every(c=>c.attrs.span!=null)) {
        attrs.units=String(children.reduce((s,c)=>s+integer(c.attrs.span,1),0));
        derived.push("units");
      }
    }
    if (attrs.units != null) {
      if (tag !== "strip" || attrs.direction === "vertical")
        fail("精确区间需要水平 strip");
      const units = integer(attrs.units,1);
      let offset = 0;
      for (const field of children) {
        const a = field.attrs;
        if (field.tag !== "cell" || ["weight","x","y","below"].some(k => k in a))
          fail("精确区间只能包含按顺序排列的 cell");
        const span = integer(a.span,1);
        if (a.offset != null && integer(a.offset,0) !== offset) fail("字段偏移与前序区间不一致","conflict");
        field.interval = {offset,span,units};
        intervals.push(field.interval);
        offset += span;
      }
      if (offset > units || (!preview && offset !== units))
        fail("字段长度合计 " + offset + " 与总长度 " + units + " 不一致","conflict");
    }
    for (const child of children) index(child,box);
    if (attrs.connect) {
      const horizontal = tag === "row" || attrs.direction === "horizontal";
      const peers = children.filter(c => c.tag !== "text" || c.attrs.id);
      for (let i=1; i<peers.length; i++) {
        sequences.push({from:identify(peers[i-1]) + (horizontal ? ".right" : ".bottom"),
          to:identify(peers[i]) + (horizontal ? ".left" : ".top"),
          direction:attrs.connect === "both" ? "both" : "forward", relation:"reference", implied:true});
      }
    }
  }
  index(root,null);

  const aliases = new Map();
  for (const box of parent.keys()) {
    if (box === root) continue;
    // A reference to the complete serialized sequence addresses the strip,
    // never an arbitrary field. Keep single-value aliases on the leaf.
    const names = [box.attrs.title,box.attrs.label,box.text];
    if (box.tag==="strip" && box.children.length>1 && box.attrs.values &&
        box.children.every(c=>c.tag==="cell" && !c.children.length) &&
        box.children.map(c=>c.text).join(" ")===box.attrs.values)
      names.push(box.attrs.values);
    for (const value of names) {
      if (!value) continue;
      for (const name of new Set([value,value.split(/\n|\\n/,1)[0].trim()])) {
        if (!name) continue;
        if (!aliases.has(name)) aliases.set(name,new Set());
        aliases.get(name).add(box);
      }
    }
  }
  const bindings = [];
  function candidates(ref) {
    const id = base(ref);
    if (instances.has(id)) return [instances.get(id)];
    if (byObject.has(id)) return byObject.get(id);
    if (aliases.has(id) && !objects.has(id)) return [...aliases.get(id)];
    if (!preview) fail("找不到图解目标 " + id,"missing");
    return [];
  }
  function resolve(ref, peer) {
    let choices = candidates(ref);
    if (!choices.length) return null;
    if (choices.length > 1 && peer) {
      // Only a unique match inside the nearest shared container is usable.
      for (let scope = parent.get(peer); scope; scope = parent.get(scope)) {
        const local = choices.filter(box => {
          for (let p = parent.get(box); p; p = parent.get(p)) if (p === scope) return true;
          return false;
        });
        if (local.length) { choices = local; break; }
      }
    }
    if (choices.length !== 1) {
      if (!preview) fail("对象 " + base(ref) + " 有多个实例，请指定实例 ID","ambiguous");
      return null;
    }
    const id = identify(choices[0]);
    if (id !== base(ref) && !byObject.has(base(ref))) bindings.push({ref,id});
    return id + ref.slice(base(ref).length);
  }
  function budget() {
    const count = links.length + notes.length;
    if (count * (size + count) > 60000) fail("图解连线过于复杂");
  }
  // Position relative to a unique anchor inside a sibling subtree. Keep
  // the owning sibling as the vertical boundary to avoid overlapping it.
  for (const [box,owner] of parent) {
    if (!owner || !box.attrs.below) continue;
    const id = resolve(box.attrs.below,box);
    if (!id) { delete box.attrs.below; continue; }
    const anchor = instances.get(base(id));
    let sibling = anchor;
    while (sibling && parent.get(sibling)!==owner) sibling=parent.get(sibling);
    if (!sibling || sibling===box) fail("相对定位需要独立的同级区域");
    box.attrs.below=identify(sibling);
    box.anchorId=anchor.attrs.id;
  }
  const connected = new Set();
  const pair = link => JSON.stringify([base(link.from),base(link.to)]);
  function add(link) {
    if (!link.from || !link.to || (link.implied && connected.has(pair(link)))) return;
    link.relation ||= "reference";
    link.direction ||= link.relation === "same" ? "none" : "forward";
    if (link.relation === "same") link.dashed ||= "true";
    connected.add(pair(link));
    for (const ref of [link.from,link.to]) {
      const target=instances.get(base(ref));
      if (target && ["row","column","grid"].includes(target.tag) && target.children.length>1)
        target.linkFrame=true;
    }
    if (link.direction === "both") connected.add(pair({from:link.to,to:link.from}));
    links.push(link);
    budget();
  }
  const successors=new Map();
  function successor(from,to) {
    if (preview || !from || !to) return;
    const a=base(from), b=base(to);
    if (successors.has(a) && successors.get(a)!==b) fail("后继声明矛盾 " + a,"conflict");
    successors.set(a,b);
  }
  for (const link of declared) {
    const a = candidates(link.from), b = candidates(link.to);
    const from=resolve(link.from,b.length === 1 && b[0]),to=resolve(link.to,a.length === 1 && a[0]);
    if (link.relation==="successor") {
      successor(from,to);
      add({...link,from,to,implied:true});
    } else add({...link,from,to});
  }
  for (const note of annotations) {
    const {attrs,tag,owner} = note;
    const choices = candidates(attrs.target);
    if (owner && owner!==root && choices.length>1) {
      const local=choices.filter(box=>{
        for (let p=parent.get(box);p;p=parent.get(p)) if (p===owner) return true;
        return false;
      });
      if (local.length===1) {
        notes.push({tag,attrs:{...attrs,target:identify(local[0])+attrs.target.slice(base(attrs.target).length)}});
        budget();
        continue;
      }
    }
    if (tag === "label" && choices.length > 1) {
      // A shared caption across parallel groups, never an arbitrary instance.
      const owners = choices.map(box => parent.get(box));
      const scope = parent.get(owners[0]);
      if (scope && owners.every(g => g.tag === "group" && parent.get(g) === scope) &&
          new Set(owners).size === owners.length && scope.children.length === owners.length) {
        notes.push({tag,attrs:{...attrs,target:identify(scope)+attrs.target.slice(base(attrs.target).length),leader:"false"}});
        budget();
        continue;
      }
    }
    const target = resolve(attrs.target);
    if (target) notes.push({tag,attrs:{...attrs,target}});
    budget();
  }
  const hierarchy = new Map();
  for (const box of parent.keys()) {
    const refs = box.attrs.children ?? objects.get(box.attrs.ref)?.children;
    if (refs == null) continue;
    const from = identify(box);
    if (!refs || (box.attrs.ref && byObject.get(box.attrs.ref).length > 1))
      fail("子对象声明需要唯一的父实例和非空目标");
    const children = new Set();
    hierarchy.set(from,children);
    for (const ref of refs.split(/[,\s]+/)) {
      if (!candidates(ref).length) {
        if (preview) continue;
        fail("找不到子对象 " + ref,"missing");
      }
      const to = resolve(ref,box);
      if (!to) continue;
      if (children.has(base(to))) fail("子对象重复 " + ref);
      children.add(base(to));
      add({from,to,relation:"index",implied:true});
      // A labelled edge can also be the declared child edge. Preserve both
      // roles without drawing a second arrow or changing the child order.
      const edge=links.find(l=>base(l.from)===from && base(l.to)===base(to));
      if (edge) edge.childOrder=children.size;
    }
  }
  const visiting = new Set(), done = new Set();
  function check(id) {
    if (visiting.has(id)) fail("子对象存在循环引用");
    if (done.has(id)) return;
    visiting.add(id);
    for (const child of hierarchy.get(id) || []) check(child);
    visiting.delete(id);
    done.add(id);
  }
  for (const id of hierarchy.keys()) check(id);
  // An explicit edge between the sole contents of two frames already
  // represents their adjacency. Never conflate independent descendants.
  function represents(id,endpoint) {
    const target=instances.get(base(endpoint));
    let box=instances.get(base(id));
    while (box && box!==target && box.children.length===1) box=box.children[0];
    return box===target;
  }
  for (const link of sequences) {
    successor(link.from,link.to);
    if (!connected.has(pair(link)) && links.some(e=>!e.implied && e.relation!=="same" &&
        (e.direction==="both" || (link.direction==="forward" && e.direction==="forward")) &&
        represents(link.from,e.from) && represents(link.to,e.to))) {
      derived.push("coveredSequence");
      continue;
    }
    if (link.direction==="both" && connected.has(pair(link)) &&
        !connected.has(pair({from:link.to,to:link.from}))) {
      const existing=links.find(other=>pair(other)===pair(link));
      if (existing?.direction==="forward") {
        existing.direction="both";
        connected.add(pair({from:link.to,to:link.from}));
        derived.push("reverse");
      }
    }
    add(link);
  }
  return {root,objects,instances,byObject,links,notes,intervals,hierarchy,bindings,derived};
}
