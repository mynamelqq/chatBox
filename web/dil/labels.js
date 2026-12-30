function hasTransformInChain(el, stop) {
  for (let cur = el; cur && cur !== stop; cur = cur.parentElement) {
    if (cur.hasAttribute?.("transform")) return true;
  }
  return false;
}

function parseViewBox(raw) {
  const parts = raw?.trim().split(/[,\s]+/).map(Number);
  return parts && parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0
    ? parts
    : null;
}

// Shift left-margin axis/row labels out of adjacent <rect> borders and expand the left
// viewBox edge so the diagram body stays untouched while row labels never collide.
function fitLeftGutterLabels(svg) {
  const rawVB = svg.getAttribute("viewBox");
  if (!rawVB) return;
  const origVB = (svg.__dilOrigViewBox &&
      (rawVB === svg.__dilExpandedViewBox || rawVB === svg.__dilBalancedViewBox))
    ? svg.__dilOrigViewBox
    : (svg.__dilOrigViewBox = rawVB);
  const parts = parseViewBox(origVB);
  if (!parts) return;
  const [vx, vy, vw, vh] = parts;

  const allTexts = Array.from(svg.querySelectorAll("text"));
  for (const el of allTexts) {
    if (el.dataset.dilMoved === "left-gutter") {
      el.style.removeProperty("translate");
      delete el.dataset.dilMoved;
    }
  }

  const rects = [];
  for (const r of svg.querySelectorAll("rect")) {
    if (r.closest("defs,marker") || hasTransformInChain(r, svg)) continue;
    const b = r.getBBox();
    if (!(b.width > 24) || !(b.height > 20)) continue;
    if (b.width > vw * 0.94 && b.height > vh * 0.88) continue;
    rects.push(b);
  }
  if (!rects.length) return;

  const candidates = [];
  for (const el of allTexts) {
    if (el.closest("defs,marker") || el.childElementCount || el.hasAttribute("rotate") || hasTransformInChain(el, svg)) continue;
    if (el.dataset.dilMoved === "note") continue;
    const box = el.getBBox();
    const style = getComputedStyle(el);
    if (!box.width || !box.height || style.visibility !== "visible") continue;
    // A centered label can overhang its node. Exclude it before grouping
    // columns so a nearby axis label cannot pull it out of the node.
    if (style.textAnchor === "middle") {
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      if (rects.some(r => Math.abs(cx - r.x - r.width / 2) <= 3 &&
          cy >= r.y && cy <= r.y + r.height)) continue;
    }
    candidates.push({ el, box });
  }

  const hits = [];
  const hitRects = [];
  for (const item of candidates) {
    const { box } = item;
    if (box.x > vx + vw * 0.18 || box.width > vw * 0.28) continue;
    const hit = rects.find(r =>
      box.x < r.x - 1 &&
      box.x + box.width > r.x - 5 &&
      box.y < r.y + r.height + 6 &&
      box.y + box.height > r.y - 6
    );
    if (hit) {
      hits.push(item);
      hitRects.push(hit);
    }
  }

  if (!hits.length) {
    if ((svg.__dilExpandedViewBox || svg.__dilBalancedViewBox) && rawVB !== origVB) {
      svg.setAttribute("viewBox", origVB);
    }
    svg.__dilExpandedViewBox = null;
    svg.__dilBalancedViewBox = null;
    return;
  }

  const colLeft = Math.min(...hits.map(h => h.box.x));
  const rectLeft = Math.min(...hitRects.map(r => r.x));
  const gutterCol = candidates.filter(({ box }) =>
    Math.abs(box.x - colLeft) <= 10 &&
    box.x < rectLeft - 1 &&
    box.width < vw * 0.28
  );
  const maxRight = Math.max(...gutterCol.map(({ box }) => box.x + box.width));
  const shift = Math.min(120, Math.max(0, Math.ceil(maxRight - (rectLeft - 8))));
  if (!shift) return;

  for (const { el } of gutterCol) {
    el.style.translate = `-${shift}px 0`;
    el.dataset.dilMoved = "left-gutter";
  }
  const minAfter = Math.min(...gutterCol.map(({ box }) => box.x)) - shift;
  const expandLeft = Math.max(0, Math.ceil((vx + 6) - minAfter));
  const nextVB = expandLeft > 0 ? `${vx - expandLeft} ${vy} ${vw + expandLeft} ${vh}` : origVB;
  svg.__dilExpandedViewBox = expandLeft > 0 ? nextVB : null;
  svg.__dilBalancedViewBox = null;
  if (svg.getAttribute("viewBox") !== nextVB) {
    svg.setAttribute("viewBox", nextVB);
  }
}

// Harmonize lopsided or excessive dead whitespace around static SVG content
// without distorting small icons, animated scenes, or full-canvas backdrops.
function balanceViewBoxMargins(svg) {
  if (svg.__motionAttrs) return;
  const baseVB = svg.__dilExpandedViewBox || svg.__dilOrigViewBox || svg.getAttribute("viewBox");
  const parts = parseViewBox(baseVB);
  if (!parts) return;
  const [vx, vy, vw, vh] = parts;
  if (vw < 180 || vh < 90) return;

  const nodes = Array.from(svg.querySelectorAll("rect, circle, ellipse, line, path, polyline, polygon, text"));
  if (nodes.length < 3) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let visibleCount = 0, shapeCount = 0;

  for (const el of nodes) {
    if (el.__motionAttrs) return;
    if (el.closest?.("defs,marker")) continue;
    if (hasTransformInChain(el, svg)) return;
    if (typeof el.getBBox !== "function") return;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
    const b = el.getBBox();
    if (!(b.width > 0 || b.height > 0)) continue;
    if (el.localName === "rect" && b.width >= vw * 0.96 && b.height >= vh * 0.96) return;
    const tr = el.style?.translate?.trim().split(/\s+/).map(parseFloat) || [];
    const tx = Number.isFinite(tr[0]) ? tr[0] : 0;
    const ty = Number.isFinite(tr[1]) ? tr[1] : 0;
    const x1 = b.x + tx, y1 = b.y + ty, x2 = b.x + b.width + tx, y2 = b.y + b.height + ty;
    if (x1 < minX) minX = x1;
    if (y1 < minY) minY = y1;
    if (x2 > maxX) maxX = x2;
    if (y2 > maxY) maxY = y2;
    visibleCount++;
    if (el.localName !== "text") shapeCount++;
  }
  if (visibleCount < 3 || shapeCount < 2 || !Number.isFinite(minX) || maxX <= minX || maxY <= minY) return;

  const mLeft = minX - vx;
  const mRight = (vx + vw) - maxX;
  const mTop = minY - vy;
  const mBottom = (vy + vh) - maxY;
  const lopsidedX = Math.max(mLeft, mRight) > 36 && Math.abs(mLeft - mRight) > 18;
  const lopsidedY = Math.max(mTop, mBottom) > 36 && Math.abs(mTop - mBottom) > 16;
  const excessVoid = mBottom > 42 || mRight > 42;
  const cramped = Math.min(mLeft, mRight, mTop, mBottom) < 8 && Math.min(mLeft, mRight, mTop, mBottom) > -20;
  if (!lopsidedX && !lopsidedY && !excessVoid && !cramped) return;

  const padX = 18, padY = 16;
  const nextX = Math.floor(minX - padX);
  const nextY = Math.floor(minY - padY);
  const nextW = Math.ceil((maxX - minX) + padX * 2);
  const nextH = Math.ceil((maxY - minY) + padY * 2);
  if (nextW < vw * 0.45 || nextH < vh * 0.45 || nextW > vw * 1.18 || nextH > vh * 1.18) return;
  if (Math.abs(nextX - vx) < 8 && Math.abs(nextY - vy) < 8 &&
      Math.abs(nextW - vw) < 8 && Math.abs(nextH - vh) < 8) return;

  const nextVB = `${nextX} ${nextY} ${nextW} ${nextH}`;
  svg.__dilBalancedViewBox = nextVB;
  if (svg.getAttribute("viewBox") !== nextVB) {
    svg.setAttribute("viewBox", nextVB);
  }
}

// Work only on plain, untransformed annotations in the root coordinate system.
// Leave geometry, connectors, text paths and authored transforms intact.
export function fitFigureLabels(svg, wrap) {
  for (const label of svg.querySelectorAll("[data-dil-free]")) {
    const lines = label.__dilLines;
    if (lines && label.firstChild === lines.first) label.replaceChildren(...lines.original);
    delete label.__dilLines;
    label.style.removeProperty("translate");
    label.style.removeProperty("display");
    delete label.dataset.dilFree;
  }
  for (const label of svg.querySelectorAll("[data-dil-stack]")) {
    label.style.removeProperty("translate");
    delete label.dataset.dilStack;
  }
  // Measure the authored sizes afresh after a resize or reactive update.
  for (const label of svg.querySelectorAll("[data-dil-enlarged]")) {
    label.style.removeProperty("font-size");
    delete label.dataset.dilEnlarged;
  }
  fitLeftGutterLabels(svg);
  const view = svg.viewBox.baseVal;
  const children = Array.from(svg.children);
  const texts = children.filter(el => el.localName === "text");
  for (const el of texts) {
    if (el.dataset.dilMoved && el.dataset.dilMoved !== "left-gutter") {
      el.style.removeProperty("translate");
      el.style.removeProperty("display");
      delete el.dataset.dilMoved;
    }
  }
  const notes = wrap.querySelector(".dil-svg-notes");
  if (notes) notes.hidden = true;
  if (!view.width || !view.height || !texts.length || texts.length > 80 || children.length > 400) return;
  const opaque = children.filter(el => {
    if (!["rect","circle","ellipse","path","polygon"].includes(el.localName) || el.hasAttribute("transform")) return false;
    const s = getComputedStyle(el);
    return s.fill.startsWith("rgb(") && s.opacity === "1" && s.fillOpacity === "1" &&
      s.visibility === "visible" && s.display !== "none";
  });
  const labels = [], covered = [];
  const intersects = (a, b, dy = 0) => a.x < b.x + b.width + 4 && b.x < a.x + a.width + 4 &&
    a.y + dy < b.y + b.height + 3 && b.y < a.y + dy + a.height + 3;
  for (const el of texts) {
    if (el.childElementCount || el.hasAttribute("transform") || el.hasAttribute("rotate") || el.id) continue;
    const box = el.getBBox();
    if (!box.width || !box.height || getComputedStyle(el).visibility !== "visible") continue;
    const samples = [0,.5,1].flatMap(x => [0,.5,1].map(y =>
      new DOMPoint(box.x + box.width*x, box.y + box.height*y)));
    // Text entirely painted over by a later layer can be read below the
    // figure without changing the z-order or inventing an attachment point.
    if (opaque.some(shape => (el.compareDocumentPosition(shape) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        samples.every(point => shape.isPointInFill(point)))) {
      covered.push(el);
      continue;
    }
    labels.push({el, box});
  }
  if (covered.length) {
    const legend = notes || document.createElement("div");
    legend.className = "dil-svg-notes";
    legend.hidden = false;
    legend.textContent = covered.map(el => el.textContent.trim()).join(" · ");
    if (!notes) wrap.append(legend);
    for (const el of covered) {
      el.dataset.dilMoved = "note";
      el.style.display = "none";
    }
  }
  // Move a colliding free-standing annotation as a group. Avoid detaching
  // labels from leaders, moving text between regions, or covering a stroke.
  const shapes = children.filter(el => el instanceof SVGGeometryElement);
  const obstacles = shapes.map(el => el.getBBox()).filter(b =>
    b.width < view.width * .95 || b.height < view.height * .95);
  const groups = [];
  for (const label of labels) {
    const prev = groups.at(-1)?.at(-1);
    if (prev && prev.el.nextElementSibling === label.el &&
        Math.abs(prev.box.x - label.box.x) < 4 && label.box.y > prev.box.y &&
        label.box.y - prev.box.y < 1.8 * prev.box.height) groups.at(-1).push(label);
    else groups.push([label]);
  }
  for (const group of groups) {
    const others = labels.filter(label => !group.includes(label));
    const collide = dy => group.some(({box}) => others.some(other => intersects(box, other.box, dy)));
    const crossesLine = group.some(({box}) => obstacles.some(b =>
      b.height === 0 && intersects(box, b) && b.y > box.y && b.y < box.y + box.height));
    if (!collide(0) && !crossesLine) continue;
    const blocked = dy => group.some(({box}) => box.y + dy < view.y + 2 ||
      box.y + box.height + dy > view.y + view.height - 2 ||
      obstacles.some(obstacle => intersects(box, obstacle, dy)));
    if (group.some(({box}) => obstacles.some(b => b.height > 0 && intersects(box, b)))) continue;
    const lineHeight = group[0].box.height;
    const maxShift = Math.min(Math.max(view.height * .12, lineHeight + 6), lineHeight * 3);
    let offset = 0;
    for (let step = 2; step <= maxShift && !offset; step += 2) {
      for (const dy of [-step,step]) {
        if (!blocked(dy) && !collide(dy)) { offset = dy; break; }
      }
    }
    if (offset) for (const {el, box} of group) {
      el.style.translate = "0 " + offset + "px";
      el.dataset.dilMoved = "offset";
      box.y += offset;
    }
  }
  balanceViewBoxMargins(svg);
}

// Split a single centered label at a word or punctuation boundary. Keep the
// original characters so selection, zoom and subsequent VNode updates agree.
function wrapNodeLabel(el, box, scale) {
  const text = el.textContent;
  const x = el.getAttribute("x");
  if (!x || text.length > 256 || el.hasAttribute("dy")) return false;
  const cuts = [...text.matchAll(/[\s:：,，、;；]|\p{Script=Han}(?=\p{Script=Han})/gu)]
    .map(m => m.index + m[0].length)
    .filter(i => i > 0 && i < text.length && !/^[\s/]/.test(text.slice(i).trimStart()));
  const width = el.getComputedTextLength();
  const room = box.width / scale - 12;
  let cut = 0, best = Infinity;
  for (const i of cuts) {
    if (!text.slice(0, i).trim() || !text.slice(i).trim()) continue;
    // SVG character indexing can differ from UTF-16 for collapsed whitespace.
    if (i >= el.getNumberOfChars()) continue;
    const left = el.getSubStringLength(0, i);
    const score = Math.max(left, width - left) * (/[：:]$/.test(text.slice(0, i)) ? 0.7 : 1);
    if (Math.max(left, width - left) <= room && score < best) {
      best = score;
      cut = i;
    }
  }
  if (!cut) return false;
  const original = [...el.childNodes];
  const lines = [text.slice(0, cut), text.slice(cut)].map((part, i) => {
    const span = document.createElementNS(el.namespaceURI, "tspan");
    span.setAttribute("x", x);
    span.setAttribute("dy", i ? "1.3em" : "-0.65em");
    span.textContent = part;
    return span;
  });
  el.replaceChildren(...lines);
  const rect = el.getBoundingClientRect();
  if (rect.left >= box.left + 3 && rect.right <= box.right - 3 &&
      rect.top >= box.top + 2 && rect.bottom <= box.bottom - 2) return true;
  el.replaceChildren(...original);
  return false;
}

// Only redistribute a single column of plain, centered rows. Keep their
// authored order and fail closed if any new row touches another object.
function spaceNodeRows(labels, bounds, scale) {
  const columns = new Map();
  for (const label of labels) {
    if (!label.frame) continue;
    if (!columns.has(label.frame)) columns.set(label.frame, []);
    columns.get(label.frame).push(label);
  }
  for (const [frame, rows] of columns) {
    if (rows.length < 2 || rows.length > 6) continue;
    for (const row of rows) row.box = row.el.getBoundingClientRect();
    rows.sort((a,b) => a.box.top+a.box.bottom-b.box.top-b.box.bottom);
    if (!rows.some(({box},i) => i && box.top < rows[i-1].box.bottom + 1)) continue;
    if (rows.some(({el,box}) => el.childElementCount || el.style.translate || el.hasAttribute("dy") ||
        el.closest("[transform]:not([data-dil-nudge]),[rotate]") || getComputedStyle(el).textAnchor !== "middle" ||
        !box.width || Math.abs(box.left+box.right-frame.left-frame.right) > 6*scale ||
        box.left < frame.left+2 || box.right > frame.right-2)) continue;
    // Distribute spare space before considering any font changes. A tight
    // two-line cell can have room for the glyphs but not the preferred padding.
    const spare = frame.height - rows.reduce((h,r)=>h+r.box.height,0);
    const gap = Math.min(Math.max(3, 4.5*scale), spare/(rows.length + 0.5));
    if (gap < 1) continue;
    const total = () => rows.reduce((h,r)=>h+r.box.height,0)+gap*(rows.length-1);
    let height = total();
    const left = Math.min(...rows.map(r=>r.box.left)), right = Math.max(...rows.map(r=>r.box.right));
    const intersects = b => b.width+b.height > 0 && b.left < right+2 && b.right > left-2 &&
      b.top < frame.bottom-.5 && b.bottom > frame.top+.5;
    if (bounds.some(({box}) => box !== frame && intersects(box) &&
        !(box.left <= frame.left && box.top <= frame.top && box.right >= frame.right && box.bottom >= frame.bottom)) ||
        labels.some(l => !rows.includes(l) && intersects(l.box))) continue;
    // The ordinary enlargement pass backs off on collisions. Once the rows
    // have separate slots, reclaim available room without changing hierarchy.
    const gaps = gap*(rows.length-1);
    const factor = Math.min((frame.height-6-gaps)/(height-gaps),
      ...rows.map(({box}) => (frame.width-8)/box.width),
      16/Math.max(...rows.map(r => parseFloat(getComputedStyle(r.el).fontSize)*scale)));
    if (factor > 1.05) {
      const sizes = rows.map(r => parseFloat(getComputedStyle(r.el).fontSize));
      const prior = rows.map(r => r.el.style.fontSize);
      rows.forEach(({el},i) => { el.style.fontSize = sizes[i]*factor+"px"; });
      for (const row of rows) row.box = row.el.getBoundingClientRect();
      if (total()+4 > frame.height || rows.some(({box}) => box.left < frame.left+2 || box.right > frame.right-2)) {
        rows.forEach(({el},i) => { el.style.fontSize = prior[i]; });
        for (const row of rows) row.box = row.el.getBoundingClientRect();
      } else {
        for (const row of rows) row.el.dataset.dilEnlarged = "1";
        height = total();
      }
    }
    let top = frame.top+(frame.height-height)/2;
    for (const {el,box} of rows) {
      el.style.translate = "0 " + (top-box.top)/scale + "px";
      el.dataset.dilStack = "1";
      top += box.height+gap;
    }
  }
}

// Free annotations may sit inside an elbow's bounding box without touching
// its stroke. Sample only relevant paths and reuse the samples for each trial.
function fitAnnotations(svg, labels, bounds, canvas, scale) {
  const obstacles = bounds.filter(({el}) => !el.closest("marker,defs"));
  const notes = [];
  const hits = (a,b,gap) => a.left < b.right+gap && a.right > b.left-gap &&
    a.top < b.bottom+gap && a.bottom > b.top-gap;
  function touches(b, shape) {
    const {el,box} = shape;
    if (!hits(b,box,2)) return false;
    if (el.localName === "rect" && box.width > canvas.width*.9 && box.height > canvas.height*.85) return false;
    if (!["line","polyline","path","polygon"].includes(el.localName)) return true;
    if (!shape.samples) {
      const matrix = el.getScreenCTM();
      if (!matrix) return true;
      const length = el.getTotalLength();
      const count = Math.max(1,Math.min(192, Math.ceil(length*Math.hypot(matrix.a,matrix.b)/3)));
      shape.samples = Array.from({length:count+1},(_,i) =>
        el.getPointAtLength(i*length/count).matrixTransform(matrix));
    }
    return shape.samples.some(p => p.x>b.left-1 && p.x<b.right+1 && p.y>b.top-1 && p.y<b.bottom+1);
  }
  const contained = b => b.left >= canvas.left && b.right <= canvas.right &&
    b.top >= canvas.top && b.bottom <= canvas.bottom;
  for (const l of labels) {
    l.box = l.el.getBoundingClientRect();
    l.originalLeft = l.box.left;
  }
  for (const label of labels) {
    const {el,box,frame} = label;
    const gutter = el.dataset.dilMoved === "left-gutter";
    if (frame && (frame.width < canvas.width*.9 || frame.height < canvas.height*.85)) continue;
    if (!box.width || el.childElementCount || (!gutter && (el.style.translate || el.dataset.dilMoved)) ||
        el.closest("defs,marker,[transform],[rotate],[textLength]") || el.hasAttribute("dy")) continue;
    const clipped = !contained(box);
    const conflicts = (b,gap) => labels.some(l => l !== label && l.box.width && hits(b,l.box,
      b.top === box.top && Math.abs(l.originalLeft-box.left)<1 ? -1.5 : gap)) ||
      obstacles.some(shape => touches(b,shape));
    if (!clipped && !conflicts(box,-1)) continue;
    const link = obstacles.some(s => s.el.hasAttribute("marker-end") && touches(box,s));
    const limit = link ? Math.min(50,box.height*2.25) : Math.min(42,box.height*1.65);
    const clampX = Math.max(canvas.left+3-box.left, Math.min(0,canvas.right-3-box.right));
    const clampY = Math.max(canvas.top+3-box.top, Math.min(0,canvas.bottom-3-box.bottom));
    function place(area, reach) {
      for (let d=0; d<=reach; d+=area===box ? 2 : 1) {
        for (const [a,b] of (d ? [[0,-d],[0,d],[d,0],[-d,0]] : [[0,0]])) {
          const dx = a+clampX, dy = b+clampY;
          if (Math.abs(dx)>box.width+limit || Math.abs(dy)>limit) continue;
          const next = new DOMRect(box.left+(box.width-area.width)/2+dx,
            box.top+(box.height-area.height)/2+dy,area.width,area.height);
          if (!contained(next) || conflicts(next,2)) continue;
          const shift = gutter ? parseFloat(el.style.translate)||0 : 0;
          // Remove subpixel cancellation noise from screen-space subtraction
          // so replaying the same diagram at a different page offset is stable.
          const x = Math.round(((next.left-area.left)/scale+shift)*100)/100;
          const y = Math.round((next.top-area.top)/scale*100)/100;
          el.style.translate = x+"px "+y+"px";
          el.dataset.dilFree = "1";
          label.box = next;
          return true;
        }
      }
      return false;
    }
    const reach = link ? Math.max(limit,Math.min(80*scale,box.width*.65)) : limit;
    let placed = place(box,reach);
    // A narrow corridor can fit two short lines where a single line would
    // cross both edges. Keep the original nodes for the next layout pass.
    if (!placed && link && el.hasAttribute("x") && !el.id && !el.hasAttribute("dx") &&
        box.width > box.height*3 && el.textContent.length <= 80) {
      const value = el.textContent;
      const cuts = [...value.matchAll(/[\s、，：]|\p{Script=Han}(?=\p{Script=Han})/gu)]
        .map(m=>m.index+m[0].length).filter(i=>i>1 && i<value.length-1);
      const cut = cuts.sort((a,b)=>Math.abs(a-value.length/2)-Math.abs(b-value.length/2))[0];
      if (cut) {
        const original = [...el.childNodes];
        const spans = [value.slice(0,cut),value.slice(cut)].map((part,i) => {
          const span = document.createElementNS(el.namespaceURI,"tspan");
          span.setAttribute("x",el.getAttribute("x"));
          span.setAttribute("dy",i ? "1.3em" : "-0.65em");
          span.textContent = part;
          return span;
        });
        el.replaceChildren(...spans);
        placed = place(el.getBoundingClientRect(),reach);
        if (placed) el.__dilLines = {first:spans[0],original};
        else el.replaceChildren(...original);
      }
    }
    // Preserve an otherwise truncated annotation in the visible figure notes.
    const edgeCaption = box.width > canvas.width*.35 && (box.top < canvas.top+box.height ||
      box.bottom > canvas.bottom-box.height);
    const longNote = box.width > canvas.width*.35 && el.textContent.length >= 12 && /[，。；：,;:]/.test(el.textContent);
    if (!placed && (clipped || edgeCaption || (longNote && link)) &&
        (el.parentElement === svg || (longNote && el.parentElement.localName === "g")) &&
        !el.id && !el.firstChild?.__motionAttrs && hits(box,canvas,0)) {
      notes.push(el.textContent);
      el.dataset.dilFree = "1";
      el.style.display = "none";
      // The legend no longer occupies space in the drawing.
      label.box = new DOMRect();
    }
  }
  if (notes.length) {
    const wrap = svg.parentElement.parentElement;
    let legend = wrap.querySelector(".dil-svg-notes");
    if (!legend) {
      legend = document.createElement("div");
      legend.className = "dil-svg-notes";
      legend.hidden = true;
      wrap.append(legend);
    }
    legend.textContent = [legend.hidden ? "" : legend.textContent,...notes].filter(Boolean).join(" · ");
    legend.hidden = false;
  }
}

// Enlarge compact node labels only when their actual glyph bounds still fit.
export function fitNodeLabels(svg) {
  const viewport = svg.parentElement?.classList?.contains("dil-svg-viewport") ? svg.parentElement : null;
  if (svg.dataset?.dilScrollWidth === "1") {
    svg.style?.removeProperty("min-width");
    delete svg.dataset.dilScrollWidth;
    if (viewport) {
      delete viewport.dataset.scrollable;
      viewport.parentElement?.removeAttribute("data-scrollable");
    }
  }
  const texts = [...svg.querySelectorAll("text")];
  const shapes = [...svg.querySelectorAll("rect, circle, ellipse, line, path, polygon, polyline")]
    .filter(el => !el.closest("defs, marker"));
  if (texts.length > 80 || shapes.length > 200) return ["图元数量超过布局检查范围"];
  const scale = svg.getScreenCTM()?.a;
  if (!(scale > 0)) return;
  const bounds = shapes.map(el => ({ el, box: el.getBoundingClientRect() }));
  const frames = bounds.filter(({el,box}) => el.localName === "rect" &&
    box.width && box.height && !hasTransformInChain(el, svg))
    .sort((a,b) => a.box.width*a.box.height - b.box.width*b.box.height);
  const inside = (a, b, gap) => a.left >= b.left + gap && a.right <= b.right - gap &&
    a.top >= b.top + gap && a.bottom <= b.bottom - gap;
  const overlaps = (a, b) => a.left < b.right + 1 && b.left < a.right + 1 &&
    a.top < b.bottom + 1 && b.top < a.bottom + 1;
  const labels = texts.map(el => ({ el, box: el.getBoundingClientRect(), original: parseFloat(getComputedStyle(el).fontSize) }));
  const primarySizes = labels.filter(l => l.box.width && l.original > 0 && l.el.getAttribute?.("fill") !== "var(--muted)")
    .map(l => l.original).sort((a,b) => a-b);
  const allSizes = labels.filter(l => l.box.width && l.original > 0).map(l => l.original).sort((a,b) => a-b);
  const sizes = primarySizes.length ? primarySizes : allSizes;
  const body = sizes[Math.floor((sizes.length - 1) / 2)] || 15;
  for (const label of labels) {
    const { el, box } = label;
    if (!box.width || el.dataset.dilMoved ||
        el.closest("defs, marker, [transform]:not([data-dil-nudge]), [rotate], [textLength]")) continue;
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const anchor = style.textAnchor;
    const x = anchor === "middle" ? (box.left+box.right)/2 :
      (anchor === "end") !== (style.direction === "rtl") ? box.right : box.left;
    const y = (box.top+box.bottom)/2;
    const anchorY = el.y?.baseVal.numberOfItems === 1 && !el.hasAttribute("dy")
      ? el.y.baseVal.getItem(0).value*scale + el.getScreenCTM().f : y;
    const frame = frames.find(({box:r}) => x > r.left && x < r.right &&
      y >= r.top && y <= r.bottom && anchorY >= r.top && anchorY <= r.bottom)?.box;
    label.frame = frame;
    if (frame && !inside(box, frame, 0) && (anchor !== "middle" || el.childElementCount)) {
      // Scale about the actual anchor. Explicit tspan offsets may not scale,
      // so verify the resulting browser bounds again below.
      const ratio = Math.min(1, x > box.left ? (x-frame.left-2)/(x-box.left) : 1,
        x < box.right ? (frame.right-x-2)/(box.right-x) : 1);
      const fit = Math.max(11/scale, size*ratio);
      if (fit < size && fit > 0) {
        label.size = fit;
        label.shrinking = true;
      }
      continue;
    }
    if (el.childElementCount) continue;
    // A multiline node may have just one overflowing row. Match its own
    // frame by horizontal center and vertical containment, not mid-height.
    const centered = bounds.filter(shape => shape.el.localName === "rect" &&
      !shape.el.closest("[transform]") && box.width > shape.box.width - 8 &&
      Math.abs(box.left + box.right - shape.box.left - shape.box.right) < 6 &&
      box.top >= shape.box.top && box.bottom <= shape.box.bottom &&
      shape.box.width > 24 && shape.box.height >= box.height + 4)
      .sort((a,b) => a.box.width - b.box.width)[0];
    if (centered && getComputedStyle(el).textAnchor === "middle") {
      const frame = centered.box;
      if (frame.height >= size * scale * 2.65 &&
          !labels.some(other => other !== label && overlaps(frame, other.box)) &&
          wrapNodeLabel(el, frame, scale)) continue;
      label.size = Math.min(size, Math.max(Math.min(11 / scale, size * 0.6), size * (frame.width - Math.min(10, 10 * scale)) / box.width));
      label.shrinking = true;
      continue;
    }
    const isMuted = el.getAttribute?.("fill") === "var(--muted)";
    const target = isMuted
      ? Math.min(14, Math.max(11.5, 13.5 * size / body))
      : Math.min(22, Math.max(13, 15.5 * size / body));
    if (size * scale >= target) continue;
    // Bound the first attempt by the space available, especially on phones.
    label.size = Math.min(target / scale, size * (frame ? 1.9 : 1.55));
  }
  for (const { el, size } of labels) {
    if (!size) continue;
    el.dataset.dilEnlarged = "1";
    el.style.fontSize = size + "px";
  }
  for (const label of labels) {
    if (label.size) label.box = label.el.getBoundingClientRect();
  }
  const canvas = svg.getBoundingClientRect();
  // Back off conflicting labels together, measuring only after each batch.
  let pending = labels.filter(l => l.size && !l.shrinking);
  for (const fraction of [0.75, 0.5, 0.25, 0.125, 0]) {
    pending = pending.filter(({el, box}) => !inside(box, canvas, 1) ||
      labels.some(other => other.el !== el && overlaps(box, other.box)) ||
      bounds.some(shape => overlaps(box, shape.box) &&
        !(shape.el.localName === "rect" && inside(box, shape.box, 3))));
    if (!pending.length) break;
    for (const {el, size, original} of pending) {
      if (fraction) el.style.fontSize = (original + fraction * (size - original)) + "px";
      else {
        el.style.removeProperty("font-size");
        delete el.dataset.dilEnlarged;
      }
    }
    for (const label of pending) label.box = label.el.getBoundingClientRect();
  }
  fitAnnotations(svg, labels, bounds, canvas, scale);
  spaceNodeRows(labels, bounds, scale);
  const issues = new Set();
  const rows = [];
  for (const {el,frame} of labels) {
    if (el.closest("defs,marker") || el.dataset.dilMoved) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (!inside(box, canvas, -1)) issues.add("文字超出画布");
    if (frame && !inside(box, frame, -1)) issues.add("文字超出节点");
    if (!frame) continue;
    const spans = [...el.querySelectorAll("tspan")].filter(t => !t.childElementCount);
    for (const line of spans.length ? spans : [el]) {
      const b = line.getBoundingClientRect();
      if (rows.some(row => row.frame === frame && overlaps(row.b,b) &&
          Math.min(row.b.bottom,b.bottom)-Math.max(row.b.top,b.top) > 1 &&
          Math.min(row.b.right,b.right)-Math.max(row.b.left,b.left) > 1)) issues.add("节点内文字重叠");
      rows.push({frame,b});
    }
  }
  // A group is not a clipping region. Report likely protrusions without
  // moving geometry or disconnecting arrows from their endpoints.
  for (const {el,box} of bounds) {
    if (!["rect","circle","ellipse","polygon"].includes(el.localName) ||
        !box.width || !box.height || hasTransformInChain(el,svg)) continue;
    if (!inside(box,canvas,-1)) issues.add("图元超出画布");
    const host = frames.find(({el:r,box:b}) => r.parentNode === el.parentNode &&
      b.width > box.width && b.height > box.height &&
      Math.min(box.right,b.right)-Math.max(box.left,b.left) >= box.width*.75 &&
      Math.min(box.bottom,b.bottom)-Math.max(box.top,b.top) >= box.height*.75);
    if (host && !inside(box,host.box,-1)) issues.add("图元可能超出容器");
  }
  // On narrow viewports, allow dense wide diagrams to pan horizontally inside
  // their own viewport rather than crushing median text below readable size.
  if (viewport && viewport.clientWidth > 0 && viewport.clientWidth < 520 && svg.style) {
    const rendered = [];
    for (const { el } of labels) {
      if (el.closest?.("defs,marker") || el.style?.display === "none") continue;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      const px = parseFloat(getComputedStyle(el).fontSize) * scale;
      if (px > 0) rendered.push(px);
    }
    if (rendered.length >= 6) {
      rendered.sort((a, b) => a - b);
      const medianPx = (rendered[(rendered.length - 1) >> 1] + rendered[rendered.length >> 1]) / 2;
      if (medianPx > 0 && medianPx < 11) {
        // Restore authored font proportions before scaling the whole SVG so
        // sparse labels do not balloon disproportionately over dense ones.
        for (const l of labels) {
          if (l.el.dataset?.dilEnlarged === "1" && !l.shrinking) {
            l.el.style.removeProperty("font-size");
            delete l.el.dataset.dilEnlarged;
          }
        }
        const authored = labels
          .filter(l => !l.el.closest?.("defs,marker") && l.el.style?.display !== "none" && l.box.width > 0 && l.original > 0)
          .map(l => l.original * scale)
          .sort((a, b) => a - b);
        const baseMedian = authored.length
          ? (authored[(authored.length - 1) >> 1] + authored[authored.length >> 1]) / 2
          : medianPx;
        const vbW = svg.viewBox?.baseVal?.width || canvas.width;
        const targetW = Math.ceil(Math.min(
          viewport.clientWidth * 1.9,
          vbW * 1.05,
          canvas.width * (12 / Math.max(1, baseMedian))
        ));
        if (targetW > viewport.clientWidth + 16) {
          svg.style.minWidth = targetW + "px";
          svg.dataset.dilScrollWidth = "1";
          viewport.dataset.scrollable = "1";
          viewport.parentElement?.setAttribute("data-scrollable", "1");
        }
      }
    }
  }
  return [...issues];
}
