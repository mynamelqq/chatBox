// Work on evaluated, static SVG coordinates only. Never infer a link from
// label text, node order, or a nearest neighbour in another coordinate space.
const number = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const scalar = new RegExp("^" + number + "$");
const command = new RegExp("([MLHV])\\s*(" + number + ")(?:[ ,]+(" + number + "))?", "gy");
const numeric = v => scalar.test(String(v)) ? Number(v) : NaN;
const valid = n => Number.isFinite(n) && Math.abs(n) <= 1e5;

function vertices(tag, p) {
  if (tag === "line") return [[p.x1,p.y1],[p.x2,p.y2]].map(pt => pt.map(numeric));
  if (tag === "polyline" && typeof p.points === "string" && p.points.length <= 512) {
    const a = p.points.trim().split(/[\s,]+/).map(numeric);
    if (a.length % 2 === 0) return Array.from({length:a.length/2}, (_,i) => a.slice(i*2,i*2+2));
  }
  if (tag !== "path" || typeof p.d !== "string" || p.d.length > 512) return [];
  const d = p.d.trim().replace(/\s+/g," ");
  const points = [];
  for (let i = 0; i < d.length;) {
    command.lastIndex = i;
    const m = command.exec(d);
    if (!m || (m[1] === "M") !== !points.length || ("ML".includes(m[1]) !== (m[3] != null))) return [];
    const [,op,a,b] = m;
    const prev = points.at(-1);
    points.push(op === "H" ? [+a,prev[1]] : op === "V" ? [prev[0],+a] : [+a,+b]);
    i = command.lastIndex;
    if (d[i] === " ") i++;
  }
  return points;
}

// Intersect the outgoing ray with a face, keeping intentional off-centre ports.
// Supports orthogonal and diagonal rays as well as near-boundary dangling snap.
function port(boxes, point, next, tip) {
  const dx = next[0]-point[0], dy = next[1]-point[1];
  const length = Math.hypot(dx,dy);
  if (!length) return;
  const unit = [dx/length,dy/length];
  const hits = [];
  for (const box of boxes) {
    const [x,y] = point.map((v,i) => v-box.center[i]);
    const [w,h] = box.half;
    let distance;
    if (dx && dy) {
      if (box.round) {
        const A = (unit[0]/w)**2 + (unit[1]/h)**2;
        const B = 2*(x*unit[0]/(w*w) + y*unit[1]/(h*h));
        const C = (x/w)**2 + (y/h)**2 - 1;
        const disc = B*B - 4*A*C;
        if (disc < 0) continue;
        const tExit = (-B + Math.sqrt(disc))/(2*A);
        if (C <= 0) distance = tExit;
        else if (tExit < 0 && tExit >= -14) distance = tExit;
        else continue;
      } else {
        const tx1 = (-w-x)/unit[0], tx2 = (w-x)/unit[0];
        const ty1 = (-h-y)/unit[1], ty2 = (h-y)/unit[1];
        const tEnter = Math.max(Math.min(tx1,tx2), Math.min(ty1,ty2));
        const tExit = Math.min(Math.max(tx1,tx2), Math.max(ty1,ty2));
        if (tEnter > tExit) continue;
        if (Math.abs(x) <= w && Math.abs(y) <= h) distance = tExit;
        else if (tExit < 0 && tExit >= -14) distance = tExit;
        else continue;
      }
    } else {
      const axis = dx ? 0 : 1;
      if ((dx ? x : y)*unit[axis] < -1) continue;
      const offset = (dx ? y/h : x/w);
      if (Math.abs(offset) > .78) continue;
      distance = box.half[axis]*(box.round ? Math.sqrt(Math.max(0, 1-offset**2)) : 1) -
        (dx ? x : y)*unit[axis];
    }
    if (distance < -14 || distance > length-4) continue;
    const move = distance < 0 && distance >= -4 ? 0 : distance + (tip ? 2 : 0);
    hits.push({box, point:point.map((v,i) => +(v+unit[i]*move).toFixed(3))});
  }
  if (hits.length === 1) return hits[0];
}

// A single axis-aligned link can bypass solid obstacles through an empty
// corridor. Reject an occupied corridor instead of guessing a crossing order.
function bypass(a, b, boxes, texts, vb) {
  const axis = a[1] === b[1] ? 0 : a[0] === b[0] ? 1 : -1;
  if (axis < 0) return;
  const cross = 1-axis, y = a[cross];
  const left = Math.min(a[axis],b[axis]), right = Math.max(a[axis],b[axis]);
  const obstacles = boxes.map(({center:c,half:h}) => ({
    l:c[axis]-h[axis], r:c[axis]+h[axis], t:c[cross]-h[cross], b:c[cross]+h[cross],
  })).filter(o => o.r > left && o.l < right);
  const hits = obstacles.filter(o => o.t <= y && y <= o.b);
  if (!hits.length) return;
  const x1 = Math.min(...hits.map(o=>o.l))-10, x2 = Math.max(...hits.map(o=>o.r))+10;
  if (x1-left < 12 || right-x2 < 12) return;
  const freeTexts = texts.filter(pt => !boxes.some(({center,half}) =>
    Math.abs(pt[0]-center[0]) < half[0] && Math.abs(pt[1]-center[1]) < half[1]));
  const textBlocked = z => freeTexts.some(pt => {
    const px = pt[axis], py = pt[cross];
    const txL = px - 26, txR = px + 26, tyT = py - 11, tyB = py + 11;
    const hitLane = txR > x1 && txL < x2 && tyT < z && tyB > z;
    const hitRise = (txL < x1 && txR > x1 || txL < x2 && txR > x2) &&
      tyT < Math.max(y,z) && tyB > Math.min(y,z);
    return hitLane || hitRise;
  });
  const lanes = [Math.min(...hits.map(o=>o.t))-12, Math.max(...hits.map(o=>o.b))+12];
  const lane = lanes.sort((u,v)=>Math.abs(u-y)-Math.abs(v-y)).find(z =>
    z >= vb[cross]+6 && z <= vb[cross]+vb[cross+2]-6 &&
    !textBlocked(z) &&
    !obstacles.some(o => o.r+4 > x1 && o.l-4 < x2 &&
      (o.t-4 < z && o.b+4 > z || (o.l-4 < x1 || o.r+4 > x2) &&
        o.t-4 < Math.max(y,z) && o.b+4 > Math.min(y,z))));
  if (lane == null) return;
  const bends = [[x1,y],[x1,lane],[x2,lane],[x2,y]];
  if (a[axis] > b[axis]) bends.reverse();
  return axis ? bends.map(pt=>pt.reverse()) : bends;
}

// Smooth 90-degree bends on open orthogonal connectors with tight architectural Q fillets.
function formatRoundedPath(rawPts, maxRadius = 4.5) {
  const pts = [];
  for (const pt of rawPts) {
    const prev = pts.at(-1);
    if (prev && prev[0] === pt[0] && prev[1] === pt[1]) continue;
    if (pts.length >= 2) {
      const a = pts.at(-2), b = pts.at(-1);
      if ((a[0] === b[0] && b[0] === pt[0]) || (a[1] === b[1] && b[1] === pt[1])) {
        pts[pts.length - 1] = pt;
        continue;
      }
    }
    pts.push(pt);
  }
  if (pts.length < 3) return "M" + pts.map(pt => pt.join(" ")).join(" L");
  const fmt = n => +n.toFixed(2);
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], curr = pts[i], next = pts[i + 1];
    const dx1 = curr[0] - prev[0], dy1 = curr[1] - prev[1];
    const dx2 = next[0] - curr[0], dy2 = next[1] - curr[1];
    const len1 = Math.hypot(dx1, dy1), len2 = Math.hypot(dx2, dy2);
    const ortho = (dx1 === 0 && dy2 === 0 && dy1 !== 0 && dx2 !== 0) ||
      (dy1 === 0 && dx2 === 0 && dx1 !== 0 && dy2 !== 0);
    const r = ortho ? Math.min(maxRadius, len1 * 0.35, len2 * 0.35) : 0;
    if (r >= 3.5) {
      const p1x = curr[0] - (dx1 / len1) * r, p1y = curr[1] - (dy1 / len1) * r;
      const p2x = curr[0] + (dx2 / len2) * r, p2y = curr[1] + (dy2 / len2) * r;
      d += ` L${fmt(p1x)} ${fmt(p1y)} Q${fmt(curr[0])} ${fmt(curr[1])} ${fmt(p2x)} ${fmt(p2y)}`;
    } else {
      d += ` L${fmt(curr[0])} ${fmt(curr[1])}`;
    }
  }
  const last = pts.at(-1);
  return `${d} L${fmt(last[0])} ${fmt(last[1])}`;
}

// A closed four-vertex decision node offers explicit ports at its vertices.
function diamond(tag, p) {
  let pts;
  if (tag === "polygon") pts = vertices("polyline",p);
  else if (tag === "path" && typeof p.d === "string" && /[zZ]\s*$/.test(p.d)) {
    pts = vertices(tag,{d:p.d.trim().slice(0,-1)});
  }
  if (pts?.length !== 4 || !pts.every(pt=>pt.every(valid))) return;
  if (pts[0][0] !== pts[2][0]) pts.push(pts.shift());
  const [u,v,w,z] = pts;
  if (u[0] !== w[0] || v[1] !== z[1] || v[0]+z[0] !== 2*u[0] || u[1]+w[1] !== 2*v[1] ||
      v[0] === z[0] || u[1] === w[1]) return;
  return pts;
}

export function fitDiagram({props, children}, custom, builtinRefs) {
  const vb = String(props.viewBox ?? props.viewbox ?? "").trim().split(/[\s,]+/).map(numeric);
  if (vb.length !== 4 || !vb.every(valid) || vb[2] <= 0 || vb[3] <= 0) return;
  const shapes = [], texts = [], arrows = [], decisions = [], markers = new Set();
  let count = 0;
  function collect({tag,props:p,children}) {
    if (++count > 300 || !p || p.transform || p.transition ||
        p["marker-start"] || p.markerStart || p["marker-mid"] || p.markerMid) return false;
    if (p.opacity != null && Number(p.opacity) === 0) return true;
    if (tag === "defs") {
      for (const n of children) {
        if (n.tag !== "marker") continue;
        const m = n.props;
        if (m.id && m.orient === "auto" && !m.viewBox && !m.viewbox &&
            +m.refX >= +m.markerWidth*.75 && +m.refX <= +m.markerWidth &&
            +m.refY*2 === +m.markerHeight && +m.markerWidth > 0 && +m.markerHeight > 0) {
          markers.add("url(#"+m.id+")");
        }
      }
      return true;
    }
    if (tag === "title" || tag === "desc") return true;
    if (tag === "g" || tag === "svg") return !p.markerEnd && !p["marker-end"] &&
      children.every(n => n.vtype === "text" ? !n.text.trim() : n.tag !== "svg" && collect(n));
    if (tag === "text") texts.push([numeric(p.x),numeric(p.y)]);
    if (["rect","circle","ellipse"].includes(tag)) {
      const round = tag !== "rect";
      const half = round ? [numeric(p.r ?? p.rx),numeric(p.r ?? p.ry)] :
        [numeric(p.width)/2,numeric(p.height)/2];
      const center = round ? [numeric(p.cx),numeric(p.cy)] :
        [numeric(p.x ?? 0)+half[0],numeric(p.y ?? 0)+half[1]];
      if (![...center,...half].every(valid) || half.some(v => v <= 0)) return false;
      shapes.push({center,half,round});
    }
    const ref = p["marker-end"] ?? p.markerEnd;
    if (!p.id && !children.length && ref) arrows.push({tag,p,ref});
    else if (!ref) {
      const ports = diamond(tag,p);
      if (ports) decisions.push(ports);
    }
    return true;
  }
  if (!collect({tag:"svg",props,children}) || !arrows.length || shapes.length > 80) return;
  // Exclude backdrop container rects that strictly enclose another shape.
  const contains = (outer, inner) => outer !== inner && !outer.round &&
    outer.center[0] - outer.half[0] <= inner.center[0] - inner.half[0] - 2 &&
    outer.center[0] + outer.half[0] >= inner.center[0] + inner.half[0] + 2 &&
    outer.center[1] - outer.half[1] <= inner.center[1] - inner.half[1] - 2 &&
    outer.center[1] + outer.half[1] >= inner.center[1] + inner.half[1] + 2;
  const leafShapes = shapes.filter(s => !shapes.some(other => contains(s, other)));
  const boxes = leafShapes.filter(({center,half}) => texts.some(pt =>
    Math.abs(pt[0]-center[0]) <= half[0]*.6 && Math.abs(pt[1]-center[1]) <= half[1]*.85));
  const connected = new Set();
  for (const {tag,p,ref} of arrows) {
    if (!(custom ? markers : builtinRefs).has(ref)) continue;
    const pts = vertices(tag,p);
    if (pts.length < 2 || pts.length > 24 || !pts.every(pt => pt.every(valid))) continue;
    let changed = false;
    if (boxes.length && boxes.length + decisions.length >= 2) {
      let start = port(boxes,pts[0],pts[1],false);
      const end = port(boxes,pts.at(-1),pts.at(-2),true);
      if (!start && end && pts.length === 2) {
        const [x,y] = pts[0], [tx,ty] = pts[1];
        const matches = decisions.filter(ports => ports.some(([px,py],i) =>
          x === px && y === py && (i%2 ? y === ty && (tx-x)*(x-ports[0][0]) > 0 :
            x === tx && (ty-y)*(y-ports[1][1]) > 0)));
        if (matches.length === 1) start = {point:pts[0]};
      }
      if (start && end && start.box !== end.box) {
        // For a custom marker only expose a buried tip. Preserve existing gaps,
        // marker definitions, curves and compound paths.
        const skipCustom = custom && (start.box || end.box.round ||
            !pts.at(-1).every((v,i)=>Math.abs(v-end.box.center[i]) < end.box.half[i]-2));
        if (!skipCustom) {
          const a = start.point, b = end.point;
          let ok = true;
          if (pts.length === 2) {
            const dx = pts[1][0]-pts[0][0], dy = pts[1][1]-pts[0][1];
            if ((b[0]-a[0])*dx+(b[1]-a[1])*dy < 10*Math.hypot(dx,dy)) ok = false;
          }
          if (ok) {
            if (start.box) connected.add(start.box);
            connected.add(end.box);
            const bends = tag === "path" && pts.length === 2 &&
              bypass(a,b,leafShapes.filter(box=>box!==start.box && box!==end.box),texts,vb);
            if (bends || !a.every((v,i)=>v===pts[0][i]) || !b.every((v,i)=>v===pts.at(-1)[i])) {
              pts[0] = a;
              pts[pts.length-1] = b;
              if (bends) pts.splice(1,0,...bends);
              changed = true;
            }
          }
        }
      }
    }
    const shouldRound = tag === "path" && !custom && pts.length >= 3;
    if (!changed && !shouldRound) continue;
    if (tag === "line") [p.x1,p.y1,p.x2,p.y2] = [...pts[0],...pts[1]];
    else if (tag === "polyline") p.points = pts.map(pt=>pt.join(",")).join(" ");
    else p.d = shouldRound ? formatRoundedPath(pts) : "M"+pts.map(pt=>pt.join(" ")).join(" L");
  }
  if (!connected.size) return;
  // Correct small canvas overruns without moving the nodes or their edges.
  const next = vb.slice();
  for (let i=0; i<2; i++) {
    let low = vb[i], high = low+vb[i+2];
    for (const {center,half} of connected) {
      if (center[i]-half[i] < vb[i]) low = Math.min(low,center[i]-half[i]-8);
      if (center[i]+half[i] > vb[i]+vb[i+2]) high = Math.max(high,center[i]+half[i]+8);
    }
    if (high-low > vb[i+2]+Math.min(64,vb[i+2]*.25)) return;
    next[i] = low;
    next[i+2] = high-low;
  }
  if (next.some((v,i)=>v!==vb[i])) props[props.viewBox != null ? "viewBox" : "viewbox"] = next.join(" ");
}
