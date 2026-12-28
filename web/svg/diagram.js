import { parseDiagram } from "./parse.js?v=svg-36";
import { factCoverage } from "./views.js?v=4";
import { layout, textWidth } from "./layout.js?v=svg-36";
import { pathData, route, routeConflicts } from "./route.js?v=svg-36";
import { validateSvg, SvgFormatError } from "./validate.js?v=svg-36";

const palette = new Map(Object.entries({
  neutral:"#64748b", blue:"#2563eb", green:"#16a34a",
  orange:"#d97706", amber:"#d97706",
  purple:"#7c3aed", violet:"#7c3aed",
  cyan:"#0891b2"
}));
function color(tone) {
  return palette.get(tone) || (/^#[a-f0-9]{3,8}$/i.test(tone) ? tone : palette.get("neutral"));
}

function endpoint(ids, ref, preview, boxes = []) {
  const m = /^(.+?)\.(left|right|top|bottom)$/.exec(ref);
  const id = m ? m[1] : ref;
  const side = m ? m[2] : undefined;
  let box = ids.get(id);
  if (!box && boxes.length) {
    const matches = boxes.filter(b => b.attrs.title === id || (!b.children.length && b.text === id));
    if (matches.length > 1 && !preview) throw new SvgFormatError("图解目标不唯一，请指定 ID " + id);
    if (matches.length === 1) box = matches[0];
  }
  if (!box && !preview) throw new SvgFormatError("找不到图解目标 " + id);
  return box && {box,side};
}

function overlaps(a,b) {
  return a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h;
}

export function compileDiagram(source, options = {}) {
  let best, attempts = 0;
  for (const clearance of options.preview ? [0] : [0,28,48]) {
    attempts++;
    try {
      const result = renderAttempt(source,options,clearance);
      if (!best || result.conflicts < best.conflicts) best = result;
      if (!best.conflicts) break;
    } catch (error) {
      if (!best || !(error instanceof SvgFormatError)) throw error;
    }
  }
  if (!options.preview && best.snapshot) options.onShare?.(best.snapshot);
  options.onAudit?.({attempts,conflicts:best.conflicts,clearance:best.clearance,...best.structure});
  return best.svg;
}

function renderAttempt(source, {preview=false, width=640, inline=false, views}, clearance) {
  const graph=parseDiagram(source, {preview,views});
  const {root, links, notes, materialized, bindings, objects, byObject, snapshot, checks, derived} = graph;
  const coverage=preview ? undefined : factCoverage(graph);
  const {boxes,ids} = layout(root, links, width, notes, clearance);
  let conflicts = 0;
  const svg = document.implementation.createDocument("http://www.w3.org/2000/svg","svg").documentElement;
  if (inline) {
    svg.setAttribute("data-diagram", "true");
    if (root.attrs.id) svg.setAttribute("id", root.attrs.id);
  }
  const bounds = {left:0,top:0,right:root.w,bottom:root.h};
  const obstacles = boxes.filter(box => !box.children.length && !(box.tag === "text" && !box.text));
  function include(x,y) {
    bounds.left = Math.min(bounds.left,x);
    bounds.top = Math.min(bounds.top,y);
    bounds.right = Math.max(bounds.right,x);
    bounds.bottom = Math.max(bounds.bottom,y);
  }
  function draw(tag,attrs,content,parent=svg) {
    const el = svg.ownerDocument.createElementNS(svg.namespaceURI,tag);
    for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,String(value));
    if (content != null) el.textContent = content;
    parent.append(el);
    return el;
  }
  function text(value,x,y,size=16,weight=400,opacity=1,fill="currentColor",anchor="middle",parent=svg) {
    draw("text", {x,y,"text-anchor":anchor,"dominant-baseline":"central",
      "font-size":size,"font-weight":typeof weight === "boolean" ? (weight ? 600 : 400) : weight,fill,opacity}, value, parent);
  }
  function stroke(d,ink,extra={},parent=svg) {
    return draw("path",{d,stroke:ink,fill:"none","stroke-width":1.8,...extra},null,parent);
  }
  const hasDescendant = (box, target) => box === target || box.children.some(c => hasDescendant(c, target));
  const groups = boxes.filter(b => b.tag === "group" && !b.flat);
  // When the model omits tone on every node, assign distinct semantic roles by layer/group
  // so diagrams never collapse into flat monochrome blue.
  const leafNodes = boxes.filter(b => b.tag === "node");
  const autoTone = new Map();
  const identities = new Map();
  for (const box of boxes) {
    const identity = box.instanceIdentity || box.attrs.identity;
    if (!identity || !["node","cell"].includes(box.tag)) continue;
    if (!identities.has(identity)) identities.set(identity, []);
    identities.get(identity).push(box);
  }
  const identityTone = new Map(), identityPalette = ["blue","green","purple","orange","cyan"];
  let paletteIndex = 0;
  for (const [id, peers] of identities) {
    if (peers.length > 1)
      identityTone.set(id, peers.find(b => b.attrs.ownTone)?.attrs.ownTone || identityPalette[paletteIndex++ % identityPalette.length]);
  }
  if (leafNodes.length >= 2 && leafNodes.every(b => !b.attrs.tone)) {
    const peerPalette = ["blue", "orange", "green", "purple", "cyan"];
    const layerPalette = ["neutral", "purple", "green", "orange", "blue"];
    const topBuckets = [];
    for (const child of root.children) {
      const members = leafNodes.filter(n => hasDescendant(child, n));
      if (!members.length) continue;
      const cy = child.y + child.h / 2;
      const band = topBuckets.find(b => Math.abs(b.cy - cy) < 28);
      if (band) band.items.push({box: child, members});
      else topBuckets.push({cy, items: [{box: child, members}]});
    }
    topBuckets.sort((a, b) => a.cy - b.cy);
    if (topBuckets.length === 1 && topBuckets[0].items.length > 1) {
      topBuckets[0].items.forEach((item, idx) => {
        const tone = peerPalette[idx % peerPalette.length];
        item.members.forEach(m => autoTone.set(m, tone));
      });
    } else if (topBuckets.length >= 2) {
      topBuckets.forEach((band, bIdx) => {
        if (band.items.length > 1) {
          band.items.forEach((item, idx) => {
            const tone = peerPalette[idx % peerPalette.length];
            item.members.forEach(m => autoTone.set(m, tone));
          });
        } else {
          const only = band.items[0];
          const tone = bIdx === topBuckets.length - 1 ? "green"
            : bIdx === 0 && topBuckets.length >= 3 ? "neutral"
            : bIdx === 0 ? "purple"
            : layerPalette[bIdx % layerPalette.length];
          // Inside a single group with multiple sub-levels, vary child rows too.
          const subRows = [];
          for (const m of only.members) {
            const row = subRows.find(r => Math.abs(r.y - m.y) < 18);
            if (row) row.nodes.push(m);
            else subRows.push({y: m.y, nodes: [m]});
          }
          subRows.sort((a, b) => a.y - b.y);
          if (only.box.tag === "group" && subRows.length >= 2) {
            subRows.forEach((r, rIdx) => {
              const subTone = rIdx === subRows.length - 1 ? "green"
                : rIdx === 0 ? (bIdx === 0 ? "neutral" : "blue")
                : peerPalette[rIdx % peerPalette.length];
              r.nodes.forEach(m => autoTone.set(m, subTone));
            });
          } else {
            only.members.forEach(m => autoTone.set(m, tone));
          }
        }
      });
    } else if (topBuckets.length === 1) {
      const only = topBuckets[0].items[0];
      const subRows = [];
      for (const m of only.members) {
        const row = subRows.find(r => Math.abs(r.y - m.y) < 18);
        if (row) row.nodes.push(m);
        else subRows.push({y: m.y, nodes: [m]});
      }
      subRows.sort((a, b) => a.y - b.y);
      if (subRows.length >= 2) {
        subRows.forEach((r, rIdx) => {
          const t = rIdx === 0 ? "neutral"
            : rIdx === subRows.length - 1 ? "green"
            : peerPalette[(rIdx - 1) % peerPalette.length];
          r.nodes.forEach(m => autoTone.set(m, t));
        });
      }
    }
  }
  const topIncomingX = group => {
    const xs = [];
    for (const link of links) {
      const fromBox = ids.get(link.from.split(".")[0]), toBox = ids.get(link.to.split(".")[0]);
      if (!fromBox || !toBox) continue;
      if (fromBox.y + fromBox.h <= group.y + 4 && hasDescendant(group, toBox) && !hasDescendant(group, fromBox)) {
        xs.push(toBox.x + toBox.w / 2);
        const fx = fromBox.x + fromBox.w / 2;
        if (fx >= group.x && fx <= group.x + group.w) xs.push(fx);
      }
    }
    return xs;
  };
  if (root.attrs.title) draw("title",{},root.attrs.title);
  const connector = tone => tone ? color(tone) : "#808792";
  for (const box of boxes) {
    const {attrs,tag,x,y,w,h} = box;
    const center = x+w/2;
    if (tag === "native") {
      const [left,top,vw,vh] = box.viewBox;
      const scale = Math.min(w/vw,h/vh);
      const gx = x+(w-vw*scale)/2-left*scale, gy = y+(h-vh*scale)/2-top*scale;
      const groupAttrs = {transform:"translate("+gx+" "+gy+") scale("+scale+")"};
      if (inline && attrs.id) {
        groupAttrs["data-id"] = attrs.id;
        groupAttrs["data-kind"] = "native";
      }
      const group = draw("g", groupAttrs);
      group.append(...Array.from(box.svg.childNodes));
      continue;
    }
    const defaultTone = tag === "cell" && !attrs.label
      ? ((!leafNodes.length && root.attrs.tone) || "green")
      : tag === "node"
        ? (autoTone.get(box) || (leafNodes.length === 1 && root.attrs.tone) || "blue")
        : "neutral";
    const resolvedTone = attrs.ownTone || identityTone.get(box.instanceIdentity || attrs.identity) || attrs.tone || defaultTone;
    const ink = color(resolvedTone);
    if (box.linkFrame) draw("rect",{x,y,width:w,height:h,rx:9,fill:ink,"fill-opacity":0.025,
      stroke:ink,"stroke-width":1.25,"stroke-opacity":0.55});
    const target = inline && attrs.id && ["group","node","cell","text"].includes(tag)
      ? draw("g", {"data-id": attrs.id, "data-kind": tag, "data-tone": resolvedTone})
      : svg;
    if (tag === "group" && !box.flat || tag === "node" || tag === "cell") {
      const style = {x,y,width:w,height:h,fill:ink,stroke:ink,"stroke-width":1.8};
      if (tag === "group") {
        // L1 outer boundary vs L2 nested component group
        const outer = (box.groupDepth || 0) === 0;
        const dashed = attrs.dashed === "true";
        Object.assign(style, {
          rx: outer ? 14 : 11,
          "fill-opacity": outer ? (dashed ? 0.03 : 0.025) : 0.045,
          "stroke-width": dashed ? 1.65 : (outer ? 1.35 : 1.25),
          "stroke-opacity": dashed ? 0.68 : (outer ? 0.44 : 0.50),
        });
      } else if (tag === "node") {
        // L3 data object: clearer outline & light fill
        Object.assign(style, {rx:8,"stroke-width":1.85,"fill-opacity":0.10});
      } else {
        // L4 field / cell
        Object.assign(style, {"stroke-width":1.5,"fill-opacity":box.text ? 0.11 : 0.03});
      }
      if (attrs.dashed === "true") style["stroke-dasharray"] = tag === "group" ? "7 5" : "5 4";
      draw("rect",style,null,target);
    }
    if (box.flat) {
      const tw = textWidth(attrs.title,14.5);
      const cy = y + (box.gutter ? h/2 : box.footer ? h-12 : 12);
      const start = box.gutter ? x : center-tw/2;
      text(attrs.title,start+tw/2,cy,14.5,600,0.88,"currentColor","middle",target);
      obstacles.push({x:start-4,y:cy-10,w:tw+8,h:20});
    } else if (attrs.title && box.children.length) {
      const outer = (box.groupDepth || 0) === 0;
      const size = tag === "group" ? (outer ? 17.5 : 15) : 15;
      const weight = tag === "group" ? (outer ? 700 : 600) : 600;
      const opacity = tag === "group" && !outer ? 0.86 : 1;
      const tw = textWidth(attrs.title,size);
      const cy = y + (tag === "group" ? (outer ? 24 : 22) : 12);
      const incoming = tag === "group" ? topIncomingX(box) : [];
      const blocked = incoming.some(ix => ix >= center - tw / 2 - 12 && ix <= center + tw / 2 + 12);
      const leftClear = blocked && incoming.every(ix => ix > x + 14 + tw + 10);
      const rightClear = blocked && !leftClear && incoming.every(ix => ix < x + w - 14 - tw - 10);
      if (leftClear) {
        text(attrs.title,x + 14,cy,size,weight,opacity,"currentColor","start",target);
        obstacles.push({x:x+10,y:cy-11,w:tw+8,h:22});
      } else if (rightClear) {
        text(attrs.title,x + w - 14,cy,size,weight,opacity,"currentColor","end",target);
        obstacles.push({x:x+w-18-tw,y:cy-11,w:tw+8,h:22});
      } else {
        text(attrs.title,center,cy,size,weight,opacity,"currentColor","middle",target);
        obstacles.push({x:center-tw/2,y:cy-11,w:tw,h:22});
      }
    }
    if (box.lines) {
      if (tag === "text") {
        const fill = attrs.ownTone ? color(attrs.ownTone) : "currentColor";
        let cy = y + h/2 - (box.lines.length - 1) * 10;
        box.lines.forEach((line, i) => text(line, center, cy + i * 20, 14.5, 400, 0.9, fill, "middle", target));
      } else if (box.hierarchy && !attrs.label) {
        const primary = box.primaryCount || 1;
        const rows = box.lines.map((line, i) => ({
          line, size: i < primary ? 16 : 13.5, weight: i < primary ? 600 : 400,
          step: i < primary ? 22 : 19, opacity: i < primary ? 1 : 0.78
        }));
        const span = rows.slice(1).reduce((acc, r) => acc + r.step, 0);
        let cy = y + h/2 - span/2;
        rows.forEach((r, i) => {
          if (i) cy += r.step;
          text(r.line, center, cy, r.size, r.weight, r.opacity, "currentColor", "middle", target);
        });
      } else if (box.labelLines?.length) {
        const bodySize = box.hierarchy ? 13.5 : 14.5;
        const titleSize = tag === "node" ? 16 : 14.5;
        const step = box.hierarchy ? 19 : 21;
        const rows = [
          ...box.labelLines.map((line, i) => ({
            line, size: i ? 14 : titleSize, weight: !i && tag === "node" ? 600 : (tag === "cell" ? 500 : 400),
            step: 20, opacity: i ? 0.85 : 1
          })),
          ...box.lines.map(line => ({
            line, size: bodySize, weight: 400, step, opacity: box.hierarchy ? 0.78 : 0.92
          })),
        ];
        const span = rows.slice(1).reduce((acc, r) => acc + r.step, 0);
        let cy = y + h/2 - span/2;
        rows.forEach((r, i) => {
          if (i) cy += r.step;
          text(r.line, center, cy, r.size, r.weight, r.opacity, "currentColor", "middle", target);
        });
      } else {
        const size = tag === "cell" ? 14.5 : 15.5;
        const weight = tag === "node" ? 500 : 400;
        let cy = y+h/2 - (box.lines.length-1)*11;
        box.lines.forEach((line,i) => text(line,center,cy+i*22,size,weight,1,"currentColor","middle",target));
      }
    }
  }

  const routed = [];
  function hitsRouted(rect) {
    return routed.some(({a, b}) =>
      Math.min(a[0], b[0]) <= rect.x + rect.w && Math.max(a[0], b[0]) >= rect.x &&
      Math.min(a[1], b[1]) <= rect.y + rect.h && Math.max(a[1], b[1]) >= rect.y
    );
  }
  function annotate(value,cx,cy,ink,dy=1,allowLeader=true) {
    const w = textWidth(value,13)+12;
    const rect = {x:cx-w/2,y:cy-10,w,h:20};
    while (obstacles.some(box => overlaps(box,rect))) rect.y += dy * 22;
    if (allowLeader && (dy > 0 ? rect.y > cy+12 : rect.y < cy-32)) {
      stroke("M"+cx+" "+cy+"V"+(dy > 0 ? rect.y : rect.y+20),ink,{"stroke-dasharray":"3 3"});
    }
    include(rect.x,rect.y);
    include(rect.x+w,rect.y+20);
    obstacles.push(rect);
    text(value,cx,rect.y+10,13,400,0.78);
  }
  for (const {tag,attrs} of notes) {
    const target = endpoint(ids,attrs.target,preview,boxes);
    if (!target) continue;
    const {x,y,w,h} = target.box;
    const side = target.side || attrs.side || "bottom";
    const ink = connector(attrs.tone);
    const hasLeader = attrs.leader !== "false" && attrs.leader !== "none";
    const allowLeader = tag === "brace" ? false : hasLeader;
    if (side === "left" || side === "right") {
      const dx = side === "left" ? -1 : 1, base = side === "left" ? x : x+w;
      const tw = textWidth(attrs.label, 14);
      if (tag === "brace") {
        stroke("M"+(base+dx*5)+" "+y+"h"+dx*8+"v"+h+"h"+(-dx*8),ink);
      } else if (hasLeader) {
        stroke("M"+base+" "+(y+h/2)+"h"+dx*16,ink);
      }
      const dist = tag === "brace" || hasLeader ? 24 : 12;
      annotate(attrs.label,base+dx*(dist+tw/2),y+h/2,ink,1,allowLeader);
    } else {
      const top = side === "top";
      const dy = top ? -1 : 1, base = top ? y : y+h;
      if (tag === "brace") {
        stroke("M"+x+" "+(base+dy*5)+"v"+dy*8+"h"+w+"v"+(-dy*8),ink);
      } else if (hasLeader) {
        stroke("M"+(x+w/2)+" "+base+"v"+dy*16,ink);
      }
      const dist = tag === "brace" || hasLeader ? 28 : 16;
      annotate(attrs.label,x+w/2,base+dy*dist,ink,dy,allowLeader);
    }
  }
  const lanes = {...bounds};
  const resolved = [];
  const outCount = new Map();
  const inBuckets = new Map();
  for (const link of links) {
    const from = endpoint(ids,link.from,preview,boxes), to = endpoint(ids,link.to,preview,boxes);
    if (!from || !to) continue;
    outCount.set(from.box, (outCount.get(from.box) || 0) + 1);
    const entry = {link, from, to, toOffset: 0};
    resolved.push(entry);
    if (link.direction !== "both" && link.direction !== "none" && to.side) {
      const key = boxes.indexOf(to.box) + ":" + to.side;
      if (!inBuckets.has(key)) inBuckets.set(key, []);
      inBuckets.get(key).push(entry);
    }
  }
  // Spread multiple arrowed links landing on the same box edge to keep parallel tracks & arrowheads distinct.
  for (const bucket of inBuckets.values()) {
    if (bucket.length < 2) continue;
    const horizEdge = bucket[0].to.side === "top" || bucket[0].to.side === "bottom";
    bucket.sort((a, b) => horizEdge
      ? (a.from.box.x + a.from.box.w/2) - (b.from.box.x + b.from.box.w/2)
      : (a.from.box.y + a.from.box.h/2) - (b.from.box.y + b.from.box.h/2));
    const span = horizEdge ? bucket[0].to.box.w : bucket[0].to.box.h;
    const step = Math.min(24, Math.max(0,span - 18) / (bucket.length - 1));
    bucket.forEach((item, i) => { item.toOffset = (i - (bucket.length - 1) / 2) * step; });
  }
  // An unlabelled hierarchy fork with explicit, facing ports can share a trunk.
  const forkGroups = new Map(), forked = new Set();
  for (const item of resolved) {
    const {link,from,to} = item;
    if (link.direction !== "none" || link.relation === "maps-to" || link.label || link.dashed === "true" ||
        (link.route && link.route !== "orthogonal") || from.side !== "bottom" || to.side !== "top") continue;
    const key = JSON.stringify([boxes.indexOf(from.box), link.tone || "", to.box.y]);
    if (!forkGroups.has(key)) forkGroups.set(key, []);
    forkGroups.get(key).push(item);
  }
  if (!inline) for (const items of forkGroups.values()) {
    if (items.length < 2 || new Set(items.map(item => item.to.box)).size < 2) continue;
    const source = items[0].from.box, targets = items.map(item => item.to.box);
    if (source.children.length || targets.some(box => box.children.length)) continue;
    const sy = source.y+source.h, ty = targets[0].y;
    if (ty-sy < 16) continue;
    const x = source.x+source.w/2, xs = targets.map(box => box.x+box.w/2), y = (sy+ty)/2;
    const segments = [
      [[x,sy],[x,y]],
      [[Math.min(x,...xs),y],[Math.max(x,...xs),y]],
      ...xs.map(tx => [[tx,y],[tx,ty]])
    ].filter(([a,b]) => a[0] !== b[0] || a[1] !== b[1]);
    const blocked = ([a,b]) => obstacles.some(box => overlaps(box, {
      x:Math.min(a[0],b[0])-2, y:Math.min(a[1],b[1])-2,
      w:Math.abs(a[0]-b[0])+4, h:Math.abs(a[1]-b[1])+4
    }) && !(box === source && a[1] === sy && a[0] === x) &&
      !(targets.includes(box) && b[1] === ty && b[0] === box.x+box.w/2));
    if (segments.some(blocked)) continue;
    if (segments.some(([a,b]) => hitsRouted({
      x:Math.min(a[0],b[0])-2, y:Math.min(a[1],b[1])-2,
      w:Math.abs(a[0]-b[0])+4, h:Math.abs(a[1]-b[1])+4
    }))) continue;
    stroke(segments.map(segment => pathData(segment,false)).join(" "),connector(items[0].link.tone),{"stroke-width":1.7});
    segments.forEach(([a,b]) => routed.push({a,b,fromBox:source}));
    items.forEach(item => forked.add(item));
  }
  // Rank-aligned targets can use separate ports and nested elbow lanes.
  // Accept the entire fan only if all legs clear the existing obstacles.
  const fans=new Map();
  for (const item of resolved) {
    const {from,to,link}=item;
    if (link.direction!=="forward" || (link.route && link.route!=="orthogonal") ||
        from.side || to.side || to.box.y-from.box.y-from.box.h<28) continue;
    if (!fans.has(from.box)) fans.set(from.box,[]);
    fans.get(from.box).push(item);
  }
  for (const [source,items] of fans) {
    const n=items.length;
    if (n<2 || new Set(items.map(i=>i.to.box)).size!==n ||
        items.some(i=>resolved.some(other=>other.to.box===i.to.box && other.from.box!==source &&
          other.from.box.y+other.from.box.h<i.to.box.y)) ||
        items.some(i=>i.to.box.y!==items[0].to.box.y)) continue;
    const bottom=source.y+source.h, top=items[0].to.box.y;
    const pitch=Math.min(20,(source.w-16)/(n-1));
    if (pitch<7 || top-bottom<22+5*Math.floor((n-1)/2)) continue;
    const center=b=>b.x+b.w/2;
    items.sort((a,b)=>center(a.to.box)-center(b.to.box));
    const paths=items.map(({to},i)=>{
      const x=center(source)+(i-(n-1)/2)*pitch, tx=center(to.box);
      const lane=tx<x ? i : n-1-i;
      const y=bottom+8+(top-bottom-20)*(lane+1)/(n+1);
      return x===tx ? [[x,bottom],[tx,top]] : [[x,bottom],[x,y],[tx,y],[tx,top]];
    });
    if (paths.some(p=>routeConflicts(p,obstacles,true))) continue;
    items.forEach((item,i)=>item.fanPath=paths[i]);
  }
  const pendingLabels = [];
  for (const item of resolved) {
    if (forked.has(item)) continue;
    const {link, from, to, toOffset} = item;
    const both = link.direction === "both";
    const fanOut = (outCount.get(from.box) || 0) > 1;
    const linkTarget = inline ? draw("g", {
      "data-kind": "link",
      "data-relation": link.relation,
      "data-from": from.box.attrs.id || link.from.split(".")[0],
      "data-to": to.box.attrs.id || link.to.split(".")[0],
      ...(link.id ? {"data-id": link.id} : {}),
    }) : svg;
    for (const offset of both ? [-5,5] : [0]) {
      const active = offset>0 ? link.highlightReverse : link.highlight;
      const ink = active ? color("blue") : connector(link.tone);
      let points = item.fanPath || route(from,to,obstacles,lanes,offset,fanOut,groups,routed,both ? offset : toOffset);
      if (!points) throw new SvgFormatError("连接端口重合 " + link.from);
      if (offset > 0) points.reverse();
      const arrow = link.direction !== "none";
      if (link.route === "straight") {
        const straight = [points[0],points.at(-1)];
        if (!routeConflicts(straight,obstacles,arrow)) points = straight;
      }
      conflicts += routeConflicts(points,obstacles,arrow);
      const xs = points.map(p => p[0]);
      if (Math.min(...xs) < lanes.left) lanes.left = Math.min(...xs) - 10;
      if (Math.max(...xs) > lanes.right) lanes.right = Math.max(...xs) + 10;
      for (const [x,y] of points) include(x,y);
      for (let i = 1; i < points.length; i++) routed.push({a: points[i-1], b: points[i], fromBox: from.box});
      const style = {"stroke-width":active ? 3.4 : 1.7};
      if (link.dashed === "true") style["stroke-dasharray"] = "5 4";
      stroke(pathData(points,link.route === "curve"),ink,style,linkTarget);
      if (link.direction !== "none") {
        const [x,y] = points.at(-1), [px,py] = points.at(-2);
        const len = Math.hypot(x-px, y-py) || 1;
        const tx = x - ((x-px)/len) * 0.8, ty = y - ((y-py)/len) * 0.8;
        const angle = Math.atan2(y-py,x-px)*180/Math.PI;
        stroke("M-7 -4L0 0L-7 4",ink,{transform:"translate("+tx+" "+ty+") rotate("+angle+")","stroke-width":1.7},linkTarget);
      }
      if (link.label && offset <= 0) pendingLabels.push({points, label: link.label, from, to, direction:link.direction});
    }
  }
  // Place link labels after all segments are routed so labels avoid covering any connector line.
  const crossesFrame = rect => groups.some(({x,y,w,h}) => {
    const right = rect.x+rect.w, bottom = rect.y+rect.h;
    return ((rect.x < x && right > x || rect.x < x+w && right > x+w) && rect.y < y+h && bottom > y) ||
      ((rect.y < y && bottom > y || rect.y < y+h && bottom > y+h) && rect.x < x+w && right > x);
  });
  for (const {points, label, from, to, direction} of pendingLabels) {
    const w = textWidth(label,13)+12, h = 20;
    const segments = points.slice(1).map(([x,y],i) => {
      const [px,py] = points[i];
      return {px, py, dx:x-px, dy:y-py, span:Math.hypot(x-px,y-py)};
    }).sort((a,b) => b.span-a.span);
    let position;
    const candidates = [];
    for (const {px,py,dx,dy,span} of segments) {
      if (!span) continue;
      const nx = -dy/span, ny = dx/span;
      const clearance = Math.abs(nx)*w/2 + Math.abs(ny)*h/2 + 3;
      for (const t of [0.5, 0.33, 0.67, 0.2, 0.8]) {
        for (const side of [-1, 1]) {
          const cx = px + dx*t + side*nx*clearance;
          const cy = py + dy*t + side*ny*clearance;
          candidates.push({x:cx-w/2,y:cy-h/2,w,h});
        }
      }
    }
    for (const rect of candidates) {
      if (!obstacles.some(box => overlaps(box,rect)) && !hitsRouted(rect) && !crossesFrame(rect)) {
        position = rect;
        break;
      }
    }
    let value = label;
    // Preserve the meaning of the edge in a caption if there is no safe place
    // to attach its label without drawing over the diagram.
    if (!position) {
      const name = ({box}) => (box.attrs.label || box.attrs.title || box.text || box.attrs.id).split(/\n|\\n/)[0];
      const symbol = direction === "none" ? " — " : direction === "both" ? " ↔ " : " → ";
      value = name(from) + symbol + name(to) + " · " + label;
      const captionWidth = textWidth(value,13)+12;
      position = {x:bounds.left,y:bounds.bottom+6,w:captionWidth,h};
    }
    include(position.x,position.y);
    include(position.x+position.w,position.y+h);
    obstacles.push(position);
    text(value,position.x+position.w/2,position.y+h/2,13,400,0.78);
  }
  svg.setAttribute("viewBox",[bounds.left-14,bounds.top-14,
    bounds.right-bounds.left+28,bounds.bottom-bounds.top+28].join(" "));
  const structure = {materialized,bindings,checks,derived,coverage,implicit:snapshot?.implicit,share:root.attrs.share,view:root.attrs.view,
    graphLayouts:boxes.concat(root).filter(b=>b.graphLayout).length,
    unused:[...objects.keys()].filter(id=>!byObject.has(id)),
    expected:links.length, resolved:resolved.length, implied:links.filter(link=>link.implied).length};
  return {svg:validateSvg(new XMLSerializer().serializeToString(svg), { inline }), conflicts,clearance,structure,snapshot};
}
