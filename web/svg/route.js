const normals = {left:[-1,0], right:[1,0], top:[0,-1], bottom:[0,1]};
const sideNames = Object.keys(normals);
function port(box, side, offset = 0) {
  const [dx,dy] = normals[side];
  return [box.x + box.w * (1+dx)/2 + Math.abs(dy)*offset,
          box.y + box.h * (1+dy)/2 + Math.abs(dx)*offset];
}

function hits(a,b,box) {
  return Math.min(a[0], b[0]) < box.x + box.w + 3 && Math.max(a[0], b[0]) > box.x - 3 &&
         Math.min(a[1], b[1]) < box.y + box.h + 3 && Math.max(a[1], b[1]) > box.y - 3;
}

// Clip a segment to the interior of a box. Touching a port is allowed.
function enters(a,b,box) {
  let lo = 0, hi = 1;
  for (const [axis,start,size] of [[0,box.x,box.w],[1,box.y,box.h]]) {
    const delta = b[axis]-a[axis];
    const min = start+0.1-a[axis], max = start+size-0.1-a[axis];
    if (!delta) {
      if (min >= 0 || max <= 0) return false;
    } else {
      lo = Math.max(lo,Math.min(min/delta,max/delta));
      hi = Math.min(hi,Math.max(min/delta,max/delta));
    }
  }
  return hi > lo;
}

export function routeConflicts(points,obstacles,arrow) {
  let conflicts = 0;
  for (let i=1; i<points.length; i++) {
    const a = points[i-1], b = points[i];
    if (obstacles.some(box => enters(a,b,box))) conflicts++;
    if (arrow && i === points.length-1 && Math.hypot(a[0]-b[0],a[1]-b[1]) < 9) conflicts++;
  }
  return conflicts;
}

function step(p, side, dist = 12) {
  return p.map((x,i) => x + dist*normals[side][i]);
}

function segPenalty(a, b, routed, fromBox) {
  let pen = 0;
  const horiz = Math.abs(a[1] - b[1]) < 0.5, vert = Math.abs(a[0] - b[0]) < 0.5;
  if (!horiz && !vert) return 0;
  const minX = Math.min(a[0], b[0]), maxX = Math.max(a[0], b[0]);
  const minY = Math.min(a[1], b[1]), maxY = Math.max(a[1], b[1]);
  for (const s of routed) {
    const sh = Math.abs(s.a[1] - s.b[1]) < 0.5, sv = Math.abs(s.a[0] - s.b[0]) < 0.5;
    const sMinX = Math.min(s.a[0], s.b[0]), sMaxX = Math.max(s.a[0], s.b[0]);
    const sMinY = Math.min(s.a[1], s.b[1]), sMaxY = Math.max(s.a[1], s.b[1]);
    if (horiz && sh) {
      if (Math.abs(a[1] - s.a[1]) < 7 && Math.min(maxX, sMaxX) - Math.max(minX, sMinX) > 4) {
        if (s.fromBox !== fromBox) pen += 260;
      }
    } else if (vert && sv) {
      if (Math.abs(a[0] - s.a[0]) < 7 && Math.min(maxY, sMaxY) - Math.max(minY, sMinY) > 4) {
        if (s.fromBox !== fromBox) pen += 260;
      }
    } else if (horiz && sv) {
      if (s.a[0] > minX + 2 && s.a[0] < maxX - 2 && a[1] > sMinY + 2 && a[1] < sMaxY - 2) pen += 160;
    } else if (vert && sh) {
      if (a[0] > sMinX + 2 && a[0] < sMaxX - 2 && s.a[1] > minY + 2 && s.a[1] < maxY - 2) pen += 160;
    }
  }
  return pen;
}

function routes(a,b,start,end,bounds) {
  const opposite = normals[start].every((v,i) => v === -normals[end][i]);
  const axis = normals[start][0] ? 0 : 1;
  const gap = (b[axis] - a[axis]) * normals[start][axis];
  const dist = opposite && gap > 0 ? Math.min(12, Math.max(4, gap / 2)) : 12;
  const p = step(a,start,dist), q = step(b,end,dist);
  const distance = Math.hypot(a[0]-b[0],a[1]-b[1]);
  if (distance && distance <= 24 && opposite && normals[start][axis] * distance === b[axis]-a[axis]) return [[a,b]];
  const [x,y] = p, [u,v] = q;
  const options = [[[x,v]], [[u,y]]];
  for (const mid of [(x+u)/2, (x+u)/2 - 12, (x+u)/2 + 12, bounds.left-18, bounds.right+18]) {
    options.push([[mid,y],[mid,v]]);
  }
  for (const mid of [(y+v)/2, (y+v)/2 - 12, (y+v)/2 + 12, bounds.top-18, bounds.bottom+18]) {
    options.push([[x,mid],[u,mid]]);
  }
  // Enter a field below its group's heading from a clear side lane.
  for (const lane of [bounds.left-12,bounds.right+12]) {
    options.push([[lane,y],[lane,v]]);
  }
  return options.map(bends => [a,p,...bends,q,b].filter((point,i,all) =>
    !i || point[0] !== all[i-1][0] || point[1] !== all[i-1][1]));
}

function portPairs(fromBox, toBox, start, end, fromOffset, toOffset, fanOut) {
  const a = port(fromBox, start, fromOffset), b = port(toBox, end, toOffset);
  const pairs = [[a, b]];
  if (fromOffset !== 0 || !normals[start].every((v,i) => v === -normals[end][i])) return pairs;
  if (start === "bottom" || start === "top") {
    const fcx = fromBox.x + fromBox.w / 2, tx = b[0];
    if (toOffset === 0 && fromBox.w < toBox.w && fcx >= toBox.x + 14 && fcx <= toBox.x + toBox.w - 14) {
      pairs.push([[fcx, a[1]], [fcx, b[1]]]);
    } else if (!fanOut && tx >= fromBox.x + 14 && tx <= fromBox.x + fromBox.w - 14) {
      pairs.push([[tx, a[1]], [tx, b[1]]]);
    }
  } else {
    const fcy = fromBox.y + fromBox.h / 2, ty = b[1];
    if (toOffset === 0 && fromBox.h < toBox.h && fcy >= toBox.y + 10 && fcy <= toBox.y + toBox.h - 10) {
      pairs.push([[a[0], fcy], [b[0], fcy]]);
    } else if (!fanOut && ty >= fromBox.y + 10 && ty <= fromBox.y + fromBox.h - 10) {
      pairs.push([[a[0], ty], [b[0], ty]]);
    }
  }
  return pairs;
}

// Favor short interior channels, parallel spacing, minimal crossings, then external bypass lanes.
export function route(from, to, obstacles, bounds, offset = 0, fanOut = false, groups = [], routed = [], toOffset = offset) {
  let best, score = Infinity;
  const dx = to.box.x + to.box.w/2 - from.box.x - from.box.w/2;
  const dy = to.box.y + to.box.h/2 - from.box.y - from.box.h/2;
  const vertical = Math.abs(dy) - (from.box.h + to.box.h)/2;
  const horizontal = Math.abs(dx) - (from.box.w + to.box.w)/2;
  const entry = (vertical > 0 && vertical >= horizontal * 0.45) || vertical > horizontal
    ? (dy > 0 ? "top" : "bottom") : (dx > 0 ? "left" : "right");
  const exit = {top:"bottom", bottom:"top", left:"right", right:"left"}[entry];
  const contains = (outer, inner) => outer === inner || outer.children.some(c => contains(c, inner));
  const unrelatedGroups = groups.filter(g => !contains(g, from.box) && !contains(g, to.box));
  const blockedSide = (box, side, off) => {
    const p = port(box, side, off), q = step(p, side, 6);
    return obstacles.some(o => o !== box && hits(p, q, o));
  };
  const startSides = from.side ? (blockedSide(from.box, from.side, offset) ? sideNames : [from.side]) : sideNames;
  const endSides = to.side ? (blockedSide(to.box, to.side, toOffset) ? sideNames : [to.side]) : sideNames;
  for (const start of startSides) {
    for (const end of endSides) {
      if (from.box === to.box && start === end) continue;
      const sidePenalty = (from.side && start !== from.side ? 80 : 0) + (to.side && end !== to.side ? 80 : 0);
      for (const [a, b] of portPairs(from.box, to.box, start, end, offset, toOffset, fanOut)) {
        for (const path of routes(a,b,start,end,bounds)) {
          // Favor facing ports so a cross-layer reference does not merge with a sibling edge.
          let cost = sidePenalty + path.length * 6 + (start === exit ? 0 : 48) + (end === entry ? 0 : 64);
          for (let i=1; i<path.length && cost<score; i++) {
            const prev = path[i-1], next = path[i];
            cost += Math.abs(next[0]-prev[0]) + Math.abs(next[1]-prev[1]);
            if (routed.length) cost += segPenalty(prev, next, routed, from.box);
            for (const box of obstacles) {
              if (i === 1 && box === from.box || i === path.length-1 && box === to.box) continue;
              if (hits(prev,next,box)) cost += 10000;
            }
            for (const group of unrelatedGroups) {
              if (hits(prev,next,group)) cost += 600;
            }
            if (i === 1 || i === path.length-1) continue;
            if (from.box.children.length && hits(prev,next,from.box)) cost += 10000;
            if (to.box.children.length && hits(prev,next,to.box)) cost += 10000;
          }
          if (cost < score) {
            score = cost;
            best = path;
          }
        }
      }
    }
  }
  // Remove collinear waypoints before measuring segments for label placement.
  return best?.filter((p,i) => {
    if (!i || i === best.length-1) return true;
    const a = best[i-1], b = best[i+1];
    return ![0,1].some(axis => a[axis] === p[axis] && p[axis] === b[axis] &&
      (p[1-axis]-a[1-axis]) * (b[1-axis]-p[1-axis]) > 0);
  });
}

export function pathData(points, curve) {
  let d = "M" + points[0];
  for (let i=1; i<points.length; i++) {
    const p = points[i];
    if (!curve || i === points.length-1) {
      d += " L" + p;
      continue;
    }
    const toward = other => p.map((v,j) => v + Math.sign(other[j]-v) * Math.min(10,Math.abs(other[j]-v)/2));
    d += " L" + toward(points[i-1]) + " Q" + p + " " + toward(points[i+1]);
  }
  return d;
}
