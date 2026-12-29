function hasTransformInChain(el, stop) {
  for (let cur = el; cur && cur !== stop; cur = cur.parentElement) {
    if (cur.hasAttribute?.("transform")) return true;
  }
  return false;
}

// Shift left-margin axis/row labels out of adjacent <rect> borders and expand the left
// viewBox edge so the diagram body stays untouched while row labels never collide.
function fitLeftGutterLabels(svg) {
  const rawVB = svg.getAttribute("viewBox");
  if (!rawVB) return;
  const origVB = (svg.__dilOrigViewBox && rawVB === svg.__dilExpandedViewBox)
    ? svg.__dilOrigViewBox
    : (svg.__dilOrigViewBox = rawVB);
  const parts = origVB.trim().split(/[,\s]+/).map(Number);
  if (parts.length !== 4 || !(parts[2] > 0) || !(parts[3] > 0)) return;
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
    if (svg.__dilExpandedViewBox && rawVB !== origVB) {
      svg.setAttribute("viewBox", origVB);
    }
    svg.__dilExpandedViewBox = null;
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
  if (svg.getAttribute("viewBox") !== nextVB) {
    svg.setAttribute("viewBox", nextVB);
  }
}

// Work only on plain, untransformed annotations in the root coordinate system.
// Leave geometry, connectors, text paths and authored transforms intact.
export function fitFigureLabels(svg, wrap) {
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

// Enlarge compact node labels only when their actual glyph bounds still fit.
export function fitNodeLabels(svg) {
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
  const sizes = labels.filter(l => l.box.width && l.original > 0).map(l => l.original).sort((a,b) => a-b);
  const body = sizes[Math.floor((sizes.length - 1) / 2)] || 16;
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
    const frame = frames.find(({box:r}) => x > r.left && x < r.right &&
      y >= r.top && y <= r.bottom)?.box;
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
    const target = Math.min(22, Math.max(13, 15.7 * size / body));
    if (size * scale >= target) continue;
    // Bound the first attempt by the space available, especially on phones.
    label.size = Math.min(target / scale, size * 1.9);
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
  return [...issues];
}
