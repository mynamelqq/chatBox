import { SvgFormatError } from "./validate.js?v=svg-36";

const font = 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
const context = document.createElement("canvas").getContext("2d");

export function textWidth(text, size = 16) {
  const style = "500 " + size + "px " + font;
  if (context.font !== style) context.font = style;
  return Math.ceil(context.measureText(text).width);
}

export function number(attrs, key, fallback, min = 0, max = 10000) {
  if (attrs[key] == null) return fallback;
  const value = Number(attrs[key]);
  if (!Number.isFinite(value) || value < min || value > max)
    throw new SvgFormatError(key + " 数值无效");
  return value;
}

function wrap(text, width, size = 16) {
  const lines = [];
  for (const line of text.split(/\n|\\n/)) {
    let current = "";
    for (const part of line.match(/[a-zA-Z0-9_.-]{1,18}|./gu) || []) {
      if (current && textWidth(current + part, size) > width) {
        lines.push(current);
        current = "";
      }
      current += part;
    }
    lines.push(current);
  }
  return lines;
}

function measureLeaf(box, available) {
  const {attrs, tag} = box;
  const width = attrs.width === "full" ? null : number(attrs, "width", null);
  if (tag === "native") {
    const [, , w, h] = box.viewBox;
    box.w = width || Math.min(available, w);
    box.h = number(attrs, "height", null) || box.w * h / w;
    return;
  }
  if (tag === "text") {
    if (!box.text) {
      box.w = width || 0;
      box.h = number(attrs, "height", 0);
      return;
    }
    const size = 15;
    box.lines = wrap(box.text, Math.max(24, (width || Math.min(available, 390)) - 8), size);
    box.w = Math.max(width || 0, 16, 8 + Math.max(...box.lines.map(line => textWidth(line, size))));
    box.h = Math.max(number(attrs, "height", 0), box.lines.length * 20 + 8);
    return;
  }
  const narrow = available < 460;
  const padding = box.interval && available<48 ? 6 : tag === "cell" ? 18 : narrow ? 16 : 28;
  const explicitLines = box.text.split(/\n|\\n/);
  const hasHierarchy = tag === "node" && (Boolean(attrs.label) || explicitLines.length > 1);
  box.hierarchy = hasHierarchy;
  if (hasHierarchy && !attrs.label) {
    const primary = wrap(explicitLines[0], Math.max(32, (width || Math.min(available, 390)) - padding), 16.5);
    const secondary = explicitLines.slice(1).flatMap(line =>
      wrap(line, Math.max(32, (width || Math.min(available, 390)) - padding), 14));
    box.primaryCount = primary.length;
    box.lines = [...primary, ...secondary];
    const maxLine = Math.max(
      ...primary.map(line => textWidth(line, 16.5)),
      ...secondary.map(line => textWidth(line, 14)),
    );
    box.w = Math.max(width || 0, narrow ? 44 : 66, padding + maxLine);
    box.h = Math.max(number(attrs, "height", 0), primary.length * 22 + secondary.length * 20 + 22);
    return;
  }
  const bodySize = hasHierarchy ? 14 : 16;
  const titleSize = tag === "node" ? 16.5 : 15;
  const labelLines = attrs.label ? attrs.label.split(/\n|\\n/) : [];
  box.labelLines = labelLines;
  box.lines = box.text ? wrap(box.text, Math.max(box.interval ? 16 : 32, (width || Math.min(available, 390)) - padding), bodySize) : (labelLines.length ? [] : [""]);
  box.w = Math.max(width || 0, box.interval ? 22 : tag === "cell" ? 32 : narrow ? 44 : 66,
    padding + Math.max(0,
      ...labelLines.map((line, i) => textWidth(line, i ? 14.5 : titleSize)),
      ...box.lines.map(line => textWidth(line, bodySize)),
    ));
  const lineStep = hasHierarchy ? 20 : 22;
  box.h = Math.max(number(attrs, "height", 0), box.lines.length * lineStep + 22 + labelLines.length * 21);
}

// Assign each reference to the smallest container spanning both endpoints.
function siblingLinks(children, links, graph=false) {
  if (!links.length || children.length < 2) return [];
  const owner = new Map();
  function index(box, parent) {
    if (box.attrs.id) owner.set(box.attrs.id, parent);
    if (box.attrs.title && !owner.has(box.attrs.title)) owner.set(box.attrs.title, parent);
    if (!box.children.length && box.text && !owner.has(box.text)) owner.set(box.text, parent);
    box.children.forEach(child => index(child, parent));
  }
  children.forEach(box => index(box,box));
  const targetId = ref => ref.replace(/\.(?:left|right|top|bottom)$/, "");
  const edges = [];
  for (const {from, to, label, relation,direction,childOrder} of links) {
    // Correspondence does not imply ordering or another hierarchy level.
    if (relation === "same" || (!graph && relation === "maps-to")) continue;
    const a = owner.get(targetId(from)), b = owner.get(targetId(to));
    if (a && b && a !== b) edges.push({a,b,label,relation,direction,childOrder});
  }
  return edges;
}

// Topological layers for unpositioned siblings. Cycles keep source order.
function levels(children, edges) {
  if (!edges.length) return null;
  const incoming = new Map(), outgoing = new Map();
  for (const box of children) {
    incoming.set(box, 0);
    outgoing.set(box, []);
  }
  for (const {a,b} of edges) {
    outgoing.get(a).push(b);
    incoming.set(b, incoming.get(b) + 1);
  }
  let ready = children.filter(box => !incoming.get(box));
  const rows = [];
  while (ready.length) {
    rows.push(ready);
    const next = [];
    for (const box of ready) {
      for (const target of outgoing.get(box)) {
        incoming.set(target, incoming.get(target) - 1);
        if (!incoming.get(target)) next.push(target);
      }
    }
    ready = next;
  }
  const remaining = children.filter(box => incoming.get(box));
  if (remaining.length) rows.push(remaining);
  return rows;
}

// Keep sibling traversals separate from hierarchy ranks. Optimize adjacent
// ranks by barycenter, accepting a sweep only when it removes crossings.
function graphRows(children,edges,room,gap) {
  const indexed=edges.filter(e=>e.relation==="index" || e.childOrder)
    .sort((a,b)=>(a.childOrder ?? Infinity)-(b.childOrder ?? Infinity));
  // Keep independent branches attached even in a mixed hierarchy and graph.
  // Never let a lateral reference change a declared child's depth.
  const ranked=new Set(indexed.flatMap(e=>[e.a,e.b]));
  const ranking=indexed.length ? indexed.concat(edges.filter(e=>!ranked.has(e.b) &&
    e.direction==="forward" && e.relation!=="successor")) : edges;
  const rows=levels(children,ranking);
  if (!rows) return null;
  if (!indexed.length && rows.length===children.length && edges.length===children.length-1 &&
      children.reduce((w,b)=>w+b.w+gap, -gap)<=room) return [rows.flat()];
  const rank=new Map(), peers=new Map();
  rows.forEach((row,i)=>row.forEach(b=>{rank.set(b,i);peers.set(b,[]);}));
  const pairs=rows.map(()=>[]);
  for (const {a,b} of edges) {
    if (rank.get(a)===rank.get(b)) continue;
    if (Math.abs(rank.get(a)-rank.get(b))!==1) continue;
    peers.get(a).push(b);
    peers.get(b).push(a);
    if (rank.get(a)<rank.get(b)) pairs[rank.get(a)].push([a,b]);
    else pairs[rank.get(b)].push([b,a]);
  }
  const pos = new Map();
  const update = row=>row.forEach((b,i)=>pos.set(b,i));
  rows.forEach(update);
  function crossings() {
    let count=0;
    for (const pairsAtRank of pairs) for (let i=0;i<pairsAtRank.length;i++) {
      const [a,b]=pairsAtRank[i];
      for (let j=0;j<i;j++) {
        const [c,d]=pairsAtRank[j];
        if ((pos.get(a)-pos.get(c))*(pos.get(b)-pos.get(d))<0) count++;
      }
    }
    return count;
  }
  let best=rows.map(row=>row.slice()), score=crossings();
  for (let pass=0;pass<4 && score;pass++) {
    const step=pass%2 ? -1 : 1;
    for (let i=step===1 ? 1 : rows.length-2;i>=0 && i<rows.length;i+=step) {
      const row=rows[i];
      if (edges.some(e=>rank.get(e.b)===i && (e.childOrder || rank.get(e.a)===i))) continue;
      const weights=new Map(row.map(b=>{
        const near=peers.get(b).filter(v=>rank.get(v)===i-step);
        return [b,near.length ? near.reduce((n,v)=>n+pos.get(v),0)/near.length : pos.get(b)];
      }));
      row.sort((a,b)=>weights.get(a)-weights.get(b));
      update(row);
    }
    const next=crossings();
    if (next<score) { best=rows.map(row=>row.slice()); score=next; }
  }
  return best;
}

const sum = numbers => numbers.reduce((a,b) => a+b, 0);
function offsets(sizes, gap) {
  let offset = 0;
  return sizes.map(size => {
    const start = offset;
    offset += size + gap;
    return start;
  });
}

function grid(children, cols, colGap, rowGap = colGap) {
  const widths = Array(cols).fill(0), heights = [];
  children.forEach((box, i) => {
    const row = Math.floor(i / cols);
    widths[i % cols] = Math.max(widths[i % cols], box.w);
    heights[row] = Math.max(heights[row] || 0, box.h);
  });
  const xs = offsets(widths, colGap), ys = offsets(heights, rowGap);
  children.forEach((box, i) => {
    const row = Math.floor(i / cols);
    box.x = xs[i % cols] + (widths[i % cols] - box.w) / 2;
    box.y = ys[row] + (heights[row] - box.h) / 2;
  });
}

// In a stack of records the headings can share a gutter, leaving the whole
// space between records available for references to individual fields.
function alignRecords(children, room) {
  if (children.length < 2 || !children.every(c => c.flat && c.children[0].tag === "strip")) return false;
  const gutter = Math.max(...children.map(c => textWidth(c.attrs.title,14))) + 38;
  const body = Math.max(...children.map(c => c.children[0].w));
  if (gutter + body > room) return false;
  for (const record of children) {
    const strip = record.children[0];
    record.gutter = gutter;
    record.w = gutter + body;
    record.h = strip.h;
    strip.x = gutter + (body - strip.w) / 2;
    strip.y = 0;
  }
  return true;
}

function stretchBox(box, targetW, targetH) {
  if (targetH != null && targetH > box.h) {
    box.h = targetH;
    if (box.tag === "strip" && box.attrs.direction !== "vertical") {
      for (const child of box.children) stretchBox(child, null, targetH);
    }
  }
  if (targetW == null || targetW <= box.w) return;
  const extra = targetW - box.w;
  if (box.tag === "row" || (box.tag === "strip" && box.attrs.direction !== "vertical")) {
    const weight = c => c.interval?.span ?? number(c.attrs, "weight", 1, 0.01);
    const total = sum(box.children.map(weight));
    let shift = 0;
    for (const child of box.children) {
      const add = extra * weight(child) / total;
      child.x += shift;
      stretchBox(child, child.w + add, null);
      shift += add;
    }
  } else if (box.tag === "strip" && box.attrs.direction === "vertical") {
    for (const child of box.children) stretchBox(child, targetW, null);
  }
  box.w = targetW;
}

// Equal identities share a center along the lane. Each lane's source order
// adds minimum-distance constraints between neighboring centers.
function alignTracks(frames, axis, correspondences = []) {
  const laneTag = axis === "x" ? "row" : "column";
  const size = axis === "x" ? "w" : "h";
  const isManual = ({attrs}) => ["x","y","below"].some(key => key in attrs);
  const records = frames.map(frame => {
    if (frame.tag === laneTag) return {frame, lane:frame, before:0, after:0};
    if (frame.tag !== "group" || frame.children.length !== 1 || frame.children[0].tag !== laneTag) return null;
    const lane = frame.children[0], before = lane[axis];
    return {frame,lane,before,after:Math.max(0,frame[size]-before-lane[size])};
  });
  if (records.length < 2 || records.some(record => !record || isManual(record.frame) ||
      isManual(record.lane) || record.lane.children.some(isManual))) return;
  const lanes = records.map(record => record.lane);
  const tracks = new Map(), edges = new Map(), counts = new Map(), span = new Map();
  const anchors = new Map(), parent = new Map();
  const baseKey = item => item.instanceIdentity || item.attrs.identity || item;
  const find = id => {
    let root = id;
    while (parent.has(root)) root = parent.get(root);
    while (id !== root) {
      const next = parent.get(id);
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  for (const lane of lanes) {
    for (const item of lane.children) {
      if (item.attrs.id) anchors.set(item.attrs.id, {item,lane});
    }
  }
  const resolve = ref => anchors.get(ref.replace(/\.(?:left|right|top|bottom)$/, ""));
  let matches = 0;
  for (const {from,to} of correspondences || []) {
    const a = resolve(from), b = resolve(to);
    if (!a || !b || a.lane === b.lane) continue;
    const ak = find(baseKey(a.item)), bk = find(baseKey(b.item));
    if (ak !== bk) parent.set(bk, ak);
    matches++;
  }
  const instances = new Set();
  for (const lane of lanes) {
    for (const {instanceIdentity} of lane.children) {
      if (!instanceIdentity) continue;
      if (instances.has(instanceIdentity)) matches++;
      instances.add(instanceIdentity);
    }
  }
  if (correspondences !== null && !matches) return;
  const key = item => find(baseKey(item));
  for (const lane of lanes) {
    const used = new Set();
    for (const item of lane.children) {
      const id = key(item);
      if (used.has(id)) return;
      used.add(id);
      tracks.set(id, Math.max(tracks.get(id) || 0, item[size]));
    }
  }
  for (const id of tracks.keys()) {
    edges.set(id, new Map());
    counts.set(id, 0);
    span.set(id, tracks.get(id) / 2);
  }
  for (const lane of lanes) {
    const gap = number(lane.attrs, "gap", 20);
    for (let i = 1; i < lane.children.length; i++) {
      const prev = lane.children[i-1], next = lane.children[i];
      const a = key(prev), b = key(next);
      const clearance = Math.max(gap, next[axis] - prev[axis] - prev[size]);
      if (!edges.get(a).has(b)) counts.set(b, counts.get(b)+1);
      edges.get(a).set(b, Math.max(edges.get(a).get(b) || 0, (tracks.get(a)+tracks.get(b))/2 + clearance));
    }
  }
  const ready = [...tracks.keys()].filter(id => !counts.get(id));
  for (let i=0; i<ready.length; i++) {
    const id = ready[i];
    for (const [next, distance] of edges.get(id)) {
      span.set(next, Math.max(span.get(next), span.get(id)+distance));
      counts.set(next, counts.get(next)-1);
      if (!counts.get(next)) ready.push(next);
    }
  }
  // Contradictory lane orders retain their independent layout.
  if (ready.length !== tracks.size) return;
  const extent = Math.max(...lanes.map(lane => lane[size]),
    ...ready.map(id => span.get(id)+tracks.get(id)/2));
  const before = Math.max(...records.map(record => record.before));
  const after = Math.max(...records.map(record => record.after));
  for (const {frame,lane} of records) {
    lane[size] = extent;
    if (frame !== lane) lane[axis] = before;
    frame[size] = extent+before+after;
    for (const item of lane.children) item[axis] = span.get(key(item))-item[size]/2 + (frame === lane ? before : 0);
  }
  return true;
}

function arrange(box, available, links, notes = [], clearance = 0) {
  const {attrs, children, tag} = box;
  if (!children.length) return measureLeaf(box, available);
  const strip = tag === "strip";
  const automatic = !["x","y","width","height","below","align","direction"].some(key => key in attrs);
  box.flat = tag === "group" && automatic && attrs.title && !attrs.id && !attrs.dashed &&
    children.length === 1 && ["strip","row"].includes(children[0].tag) &&
    children[0].attrs.x == null && children[0].attrs.y == null;
  const pad = tag === "group" && !box.flat ? 16 : box.linkFrame ? 10 : 0;
  const top = pad + (attrs.title && tag !== "diagram" ? (tag === "group" && !box.flat ? 38 : 30) : 0);
  const graph = ["diagram","group"].includes(tag) && !attrs.direction && !attrs.order &&
    children.every(c=>!["x","y","below"].some(k=>k in c.attrs)) &&
    (attrs.layout==="graph" || (!attrs.align && children.every(c=>c.attrs.width!=="full" &&
      ["node","cell","group","strip","grid","row","column"].includes(c.tag))));
  const edges = siblingLinks(children,links,graph);
  const horizontal = (strip && attrs.direction !== "vertical") || tag === "row" || attrs.direction === "horizontal";
  const compactRow = horizontal && available < 460;
  let gap = strip ? number(attrs, "gap", 0) : number(attrs, "gap", edges.length ? (compactRow ? 26 : 48) : 20);
  if (edges.length && !strip && attrs.gap == null) {
    gap = Math.max(gap, compactRow ? 26 : 32);
  }
  const width = attrs.width === "full" ? 0 : number(attrs, "width", 0);
  const room = Math.max(60, (width || available) - pad * 2);
  if (!strip && children.length > 1) gap = Math.max(gap, clearance, edges.length ? 14 : 0);
  // A proportional strip fills its allocation. Giving each sibling a whole
  // viewport shrinks the labels of the final SVG by the number of columns.
  const slots=tag==="grid" && attrs.cols ? Math.min(children.length,number(attrs,"cols",1,1)) :
    horizontal && !strip ? children.length : 1;
  const slotRoom=Math.max(60,(room-(slots-1)*gap)/slots);
  const containsRange=c=>c.tag==="strip" && c.attrs.units!=null || c.children.some(containsRange);
  for (const child of children) {
    const space = child.interval ? Math.max(24,room*child.interval.span/child.interval.units) :
      slots>1 && !child.attrs.width && containsRange(child) ? slotRoom : room;
    arrange(child,space,links,notes,clearance);
  }
  // Adjacent strips sharing a unit system must keep the same scale even
  // when one of the labels forces its strip beyond the available width.
  if (!horizontal && ["diagram","column","group"].includes(tag)) {
    const widths = new Map(), bands=[];
    for (const child of children) {
      const frames=[];
      let band=child;
      while (["group","row","column"].includes(band.tag) && band.children.length===1 &&
             !["width","x","below"].some(k=>k in band.attrs)) {
        frames.push(band);
        band=band.children[0];
      }
      if (band.attrs.units && band.attrs.width==null && band.attrs.x==null) {
        const units=+band.attrs.units;
        widths.set(units,Math.max(widths.get(units)||0,band.w));
        bands.push({band,frames,units});
      }
    }
    for (const {band,frames,units} of bands) {
      const delta=widths.get(units)-band.w;
      stretchBox(band,widths.get(units),null);
      for (const frame of frames) frame.w+=delta;
    }
  }
  let inferredAlignment = false;
  if (attrs.align === "tracks" && (tag === "column" || tag === "row")) {
    alignTracks(children, tag === "column" ? "x" : "y", null);
  } else if (!attrs.align && !strip && tag !== "grid" &&
      ["diagram","group","column","row"].includes(tag)) {
    const correspondences = links.filter(link => link.relation === "same" || link.relation === "maps-to");
    if (correspondences.length || children.some(child =>
      child.children.some(c => c.instanceIdentity || c.children.some(item => item.instanceIdentity)))) {
      inferredAlignment = alignTracks(children, horizontal ? "y" : "x", correspondences);
    }
  }
  // A terminal horizontal sequence receives links from above. Put its caption
  // below the bypass lane so incoming arrows can land on the nodes directly.
  if (!horizontal && tag !== "grid") {
    for (const [index, child] of children.entries()) {
      if (!child.flat || child.children[0].tag !== "row" || !index) continue;
      if (!edges.some(edge => edge.b === child && children.indexOf(edge.a) < index)) continue;
      const row = child.children[0];
      row.y = 0;
      child.h = row.h + 36;
      child.footer = true;
    }
  }
  if (automatic && (tag === "column" || tag === "diagram" && !edges.length)) {
    // A shared source gets its own heading; its targets share a label gutter.
    const targets = new Set(edges.filter(edge => edge.a === children[0]).map(edge => edge.b));
    const records = targets.size > 1 && targets.size === children.length-1 ? children.slice(1) : children;
    if (alignRecords(records,room) && !attrs.gap) gap = edges.length ? 40 : 22;
  }
  if (strip) {
    if (horizontal) {
      const height = Math.max(...children.map(child => child.h), number(attrs, "height", 0));
      if (attrs.units != null) {
        const decoration = gap * (children.length-1);
        const scale = Math.max(((width || room)-decoration)/Number(attrs.units),
          ...children.map(c => c.w/c.interval.span));
        if (scale * Number(attrs.units) + decoration > 10000) throw new SvgFormatError("精确区间过宽，请缩短字段标注");
        for (const child of children) stretchBox(child, scale*child.interval.span, height);
      } else {
        const extra = Math.max(0, width - sum(children.map(c => c.w)) - gap * Math.max(0, children.length - 1));
        const total = sum(children.map(c => number(c.attrs, "weight", 1, 0.01)));
        for (const child of children) {
          stretchBox(child, child.w + extra * number(child.attrs, "weight", 1, 0.01) / total, height);
        }
      }
    } else {
      const colWidth = Math.max(...children.map(child => child.w), width);
      for (const child of children) stretchBox(child, colWidth, null);
    }
  }
  if (tag === "grid") {
    const cols = number(attrs, "cols", Math.max(1, Math.floor((room + gap) /
      (Math.max(...children.map(c => c.w)) + gap))), 1);
    if (!Number.isInteger(cols)) throw new SvgFormatError("cols 应为整数");
    const usedCols = Math.min(cols, children.length);
    let colGap = gap;
    if (edges.length) {
      const pairCounts = new Map();
      for (const {a, b, label} of edges) {
        const ia = children.indexOf(a), ib = children.indexOf(b);
        if (ia < 0 || ib < 0 || ia % usedCols === ib % usedCols) continue;
        if (label) colGap = Math.max(colGap, textWidth(label, 14) + 26);
        const key = Math.min(ia, ib) + ":" + Math.max(ia, ib);
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
      const maxCross = Math.max(0, ...pairCounts.values());
      if (maxCross >= 2) {
        colGap = Math.max(colGap, Math.min(72, 32 + Math.min(maxCross, 5) * 7));
      }
    }
    grid(children, usedCols, colGap, gap);
  } else {
    let rows = horizontal ? [children] : graph && edges.length ? graphRows(children,edges,room,gap) : null;
    box.graphLayout=!!(graph && edges.length && rows);
    const hasFullChild = children.some(c => c.attrs.width === "full");
    if (!rows && !inferredAlignment && (tag === "diagram" || (tag === "group" && !hasFullChild)) && !attrs.direction) {
      const looseText = new Set(children.filter(c => c.tag === "text" && !edges.some(e => e.a === c || e.b === c)));
      const structural = children.filter(c => !looseText.has(c));
      rows = levels(structural, edges);
      if (rows) {
        // Lay out a short horizontal peer chain (e.g. doubly-linked list) in one row when it fits.
        const isChain = tag === "diagram" && !looseText.size && rows.length >= 3 && rows.length <= 5 &&
          rows.every(r => r.length === 1 && r[0].tag === "node");
        if (isChain && links.some(l => l.direction === "both")) {
          const chainGap = Math.max(gap, 36);
          const totalW = sum(structural.map(c => c.w)) + chainGap * (structural.length - 1);
          if (totalW <= room) {
            rows = [rows.map(r => r[0])];
            gap = chainGap;
          }
        }
        const usedLoose = new Set();
        const betweenLoose = (a, b) => {
          const ia = children.indexOf(a), ib = children.indexOf(b);
          if (ia < 0 || ib <= ia + 1) return [];
          const mid = children.slice(ia + 1, ib);
          return mid.every(c => looseText.has(c)) ? mid : [];
        };
        // Merge peer groups/nodes into one row when they map in parallel, converge, or link horizontally (.right -> .left).
        if (rows.length >= 2) {
          const has = (node, id) => node.attrs.id === id || node.attrs.title === id ||
            (!node.children.length && node.text === id) || node.children.some(c => has(c, id));
          const hasHorizLink = (a, b) => links.some(l => {
            const [fs, fside] = l.from.split("."), [ts, tside] = l.to.split(".");
            return has(a, fs) && has(b, ts) &&
              (fside === "right" && tside === "left" || fside === "left" && tside === "right");
          });
          const merged = [];
          for (let i = 0; i < rows.length; i++) {
            if (i + 1 < rows.length && rows[i].length === 1 && rows[i + 1].length === 1) {
              const a = rows[i][0], b = rows[i + 1][0];
              const pair = edges.filter(e => e.a === a && e.b === b);
              const pairLabelW = Math.max(0, ...pair.map(e => e.label ? textWidth(e.label, 14) + 26 : 0));
              const between = betweenLoose(a, b);
              const betweenW = sum(between.map(c => c.w));
              const pairGap = between.length ? Math.max(18, Math.min(gap, 24), pairLabelW) : Math.max(gap, pairLabelW);
              const totalNeed = a.w + b.w + betweenW + pairGap * (1 + between.length);
              const sources = new Set(links.filter(l =>
                has(a, l.from.split(".")[0]) && has(b, l.to.split(".")[0])
              ).map(l => l.from.split(".")[0]));
              const parallelGroups = tag === "diagram" && a.tag === "group" && b.tag === "group" && !a.flat && !b.flat &&
                a.children.length >= 2 && b.children.length >= 2 &&
                pair.length >= 2 && sources.size >= 2 && !between.length && totalNeed <= room;
              const sharedTarget = tag === "diagram" && i + 2 < rows.length && rows[i + 2].length === 1 &&
                edges.some(e => e.a === a && e.b === rows[i + 2][0]) &&
                edges.some(e => e.a === b && e.b === rows[i + 2][0]) &&
                !between.length && totalNeed <= room;
              const explicitHorizontal = hasHorizLink(a, b) && totalNeed <= room;
              if (parallelGroups || sharedTarget || explicitHorizontal) {
                if (parallelGroups && a.children.length === b.children.length) {
                  let py = a.children[0].y;
                  const innerGap = 20;
                  for (let k = 0; k < a.children.length; k++) {
                    const ca = a.children[k], cb = b.children[k];
                    const rowH = Math.max(ca.h, cb.h);
                    ca.y = py + (rowH - ca.h) / 2;
                    cb.y = py + (rowH - cb.h) / 2;
                    py += rowH + innerGap;
                  }
                  a.h = b.h = py - innerGap + 16;
                }
                between.forEach(c => usedLoose.add(c));
                const rowBand = [a, ...between, b];
                rowBand.gap = pairGap;
                let cur = b, curW = totalNeed;
                while (explicitHorizontal && i + 2 < rows.length && rows[i + 2].length === 1) {
                  const next = rows[i + 2][0];
                  if (!hasHorizLink(cur, next)) break;
                  const mid = betweenLoose(cur, next);
                  const addW = next.w + sum(mid.map(c => c.w)) + pairGap * (1 + mid.length);
                  if (curW + addW > room) break;
                  mid.forEach(c => usedLoose.add(c));
                  rowBand.push(...mid, next);
                  curW += addW;
                  cur = next;
                  i++;
                }
                merged.push(rowBand);
                i++;
                continue;
              }
            }
            merged.push(rows[i]);
          }
          rows = merged;
        }
        if (looseText.size > usedLoose.size) {
          for (const item of children) {
            if (!looseText.has(item) || usedLoose.has(item)) continue;
            const idx = children.indexOf(item);
            const prev = children.slice(0, idx).reverse().find(c => !looseText.has(c));
            if (!prev) {
              rows.unshift([item]);
            } else {
              const rIdx = rows.findIndex(r => r.includes(prev));
              rows.splice(rIdx >= 0 ? rIdx + 1 : rows.length, 0, [item]);
            }
          }
        }
      }
    }
    rows ||= children.map(child => [child]);
    const bands = [];
    for (const row of rows) {
      const rowGap = row.gap ?? gap;
      let pairGaps = null;
      if (horizontal && !strip && edges.length && row.length >= 2) {
        pairGaps = Array(row.length - 1).fill(rowGap);
        for (const {a, b, label} of edges) {
          if (!label) continue;
          const ia = row.indexOf(a), ib = row.indexOf(b);
          if (ia < 0 || ib < 0 || ia === ib) continue;
          const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
          if (hi > lo + 1 && !row.slice(lo + 1, hi).every(c => c.tag === "text")) continue;
          const need = textWidth(label, 14) + 26;
          const midW = sum(row.slice(lo + 1, hi).map(c => c.w));
          const curSpan = sum(pairGaps.slice(lo, hi));
          if (midW + curSpan < need) {
            const addEach = (need - midW - curSpan) / (hi - lo);
            for (let k = lo; k < hi; k++) pairGaps[k] += addEach;
          }
        }
      }
      let band = {items:[], width:0, height:0};
      for (let idx = 0; idx < row.length; idx++) {
        const item = row[idx];
        const stepGap = pairGaps && idx > 0 ? pairGaps[idx - 1] : rowGap;
        if (!horizontal && !box.graphLayout && band.items.length && (
          band.items[0].attrs.width === "full" || item.attrs.width === "full" ||
          band.width + stepGap + item.w > room
        )) {
          bands.push(band);
          band = {items:[], width:0, height:0};
        }
        item.x = band.items.length ? band.width + stepGap : 0;
        band.width = item.x + item.w;
        band.height = Math.max(band.height, item.h);
        band.items.push(item);
      }
      bands.push(band);
    }
    // Harmonize widths of single-node bands stacked inside a bordered group.
    if (tag === "group" && !box.flat && !horizontal) {
      const singleNodes = bands
        .filter(b => b.items.length === 1 && b.items[0].tag === "node" && b.items[0].attrs.width == null)
        .map(b => b.items[0]);
      if (singleNodes.length >= 2) {
        const uniformW = Math.max(...singleNodes.map(n => n.w));
        for (const band of bands) {
          if (band.items.length === 1 && singleNodes.includes(band.items[0])) {
            band.items[0].w = uniformW;
            band.width = uniformW;
          }
        }
      }
    }
    const titleWidth = box.flat ? textWidth(attrs.title,15) + 18 :
      (tag === "group" && attrs.title ? textWidth(attrs.title,18) + 24 : 0);
    const hasDescendantId = (node, tid) => node.attrs.id === tid || node.attrs.title === tid ||
      (!node.children.length && node.text === tid) || node.children.some(c => hasDescendantId(c, tid));
    let innerNoteW = 0;
    if (tag === "group" && !box.flat && notes.length) {
      for (const {attrs: na} of notes) {
        const m = /^(.+?)\.(left|right|top|bottom)$/.exec(na.target || "");
        const tid = m ? m[1] : (na.target || "");
        const side = (m && m[2]) || na.side || "bottom";
        if ((side === "top" || side === "bottom") && children.some(c => hasDescendantId(c, tid))) {
          innerNoteW = Math.max(innerNoteW, textWidth(na.label || "", 13) + 24);
        }
      }
    }
    const widest = Math.max(width - 2*pad, titleWidth, innerNoteW, ...bands.map(b => b.width));
    const hasNote = (item, wantSide) => notes.some(({attrs: na}) => {
      const m = /^(.+?)\.(left|right|top|bottom)$/.exec(na.target || "");
      const tid = m ? m[1] : (na.target || "");
      const side = (m && m[2]) || na.side || "bottom";
      return side === wantSide && (item.attrs.id === tid || item.attrs.title === tid);
    });
    let y = 0;
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi];
      if (!horizontal && band.items.length === 1) {
        const only = band.items[0];
        if (only.attrs.width === "full" || attrs.align === "stretch") {
          stretchBox(only, widest, null);
          band.width = only.w;
        }
      }
      for (const child of band.items) {
        if (attrs.align !== "start" && attrs.align !== "stretch") child.x += (widest - band.width) / 2;
        child.y = y + (band.height - child.h) / 2;
      }
      let extraGap = 0;
      if (!horizontal && bi + 1 < bands.length) {
        if (band.items.some(item => hasNote(item, "bottom")) ||
            bands[bi + 1].items.some(item => hasNote(item, "top"))) {
          extraGap = 32;
        }
      }
      y += band.height + gap + extraGap;
    }
  }
  const siblings = new Map(children.map(child => [child.attrs.id, child]));
  function anchorCenter(box,id) {
    if (box.attrs.id===id) return box.x+box.w/2;
    for (const child of box.children) {
      const center=anchorCenter(child,id);
      if (center!=null) return box.x+center;
    }
    return null;
  }
  const pending = new Set(), placed = new Set();
  function position(child) {
    if (placed.has(child)) return;
    if (pending.has(child)) throw new SvgFormatError("相对位置存在循环引用");
    pending.add(child);
    if (child.attrs.below) {
      const ref = siblings.get(child.attrs.below);
      if (!ref) throw new SvgFormatError("找不到同级定位目标 " + child.attrs.below);
      position(ref);
      child.x = (anchorCenter(ref,child.anchorId || child.attrs.below) ?? ref.x+ref.w/2) - child.w/2;
      child.y = ref.y + ref.h + gap;
    }
    child.x = number(child.attrs, "x", child.x, -10000);
    child.y = number(child.attrs, "y", child.y, -10000);
    pending.delete(child);
    placed.add(child);
  }
  children.forEach(position);
  const left = Math.min(0, ...children.map(c => c.x));
  const upper = Math.min(0, ...children.map(c => c.y));
  // Reserve inner top/bottom padding inside bordered groups for descendant <brace>/<label> notes.
  let extraTop = 0, extraBottom = 0;
  if (tag === "group" && !box.flat && notes.length) {
    const desc = [];
    const walk = (node, ox, oy) => {
      const rx = ox + node.x, ry = oy + node.y;
      desc.push({node, y: ry, bottom: ry + node.h});
      for (const c of node.children) walk(c, rx, ry);
    };
    children.forEach(c => walk(c, 0, 0));
    const maxBottom = Math.max(...children.map(c => c.y + c.h));
    for (const {tag: ntag, attrs: na} of notes) {
      const m = /^(.+?)\.(left|right|top|bottom)$/.exec(na.target || "");
      const tid = m ? m[1] : (na.target || "");
      const side = (m && m[2]) || na.side || "bottom";
      if (side !== "top" && side !== "bottom") continue;
      const hit = desc.find(({node}) => node.attrs.id === tid || node.attrs.title === tid || (!node.children.length && node.text === tid));
      if (!hit) continue;
      const hasLeader = na.leader !== "false" && na.leader !== "none";
      const need = (ntag === "brace" || hasLeader) ? 38 : 26;
      if (side === "top" && hit.y <= upper + 8) extraTop = Math.max(extraTop, need);
      if (side === "bottom" && hit.bottom >= maxBottom - 8) extraBottom = Math.max(extraBottom, need);
    }
  }
  for (const child of children) {
    child.x += pad - left;
    child.y += top + extraTop - upper;
  }
  const heading = box.flat ? textWidth(attrs.title,15) + 18 :
    textWidth(tag === "diagram" ? "" : attrs.title || "", tag === "group" ? 18 : 16);
  box.w = Math.max(width, heading + pad*2,
    ...children.map(c => c.x + c.w + pad));
  box.h = Math.max(number(attrs, "height", 0), ...children.map(c => c.y + c.h + pad + extraBottom));
}

export function layout(root, links, available, notes = [], clearance = 0) {
  arrange(root, available, links, notes, clearance);
  const boxes = [], ids = new Map();
  function place(box, x, y, groupDepth) {
    box.x += x;
    box.y += y;
    box.groupDepth = groupDepth;
    if (box.attrs.id) ids.set(box.attrs.id, box);
    boxes.push(box);
    const nextDepth = box.tag === "group" && !box.flat ? groupDepth + 1 : groupDepth;
    for (const child of box.children) place(child, box.x, box.y, nextDepth);
  }
  root.children.forEach(child => place(child, 0, 0, 0));
  return {boxes, ids};
}
