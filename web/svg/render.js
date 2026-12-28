import { previewSource } from "./protocol.js?v=svg-24";
import { compileDiagram } from "./diagram.js?v=svg-36";
import { MAX_SOURCE, validateSvg, SvgFormatError } from "./validate.js?v=svg-36";
import { scheme, darkSurface, imageUrl, displayWidth } from "./theme.js?v=svg-25";
import { computed, shallowRef, watch } from "../vendor/vue-reactivity.js";
import { createLoadingState } from "../render/loading.js";

// Measure only the sanitized final drawing, isolated from chat CSS and document IDs.
// Keep the original scale and horizontal alignment. getBBox excludes stroke and markers.
function trimVerticalMargins(svg) {
  const [x, y, width, height] = svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
  if (height > width || svg.outerHTML.includes("%")) return;
  if (svg.querySelector("filter, [transform], [markerUnits='userSpaceOnUse']")) return;
  const stroke = Math.max(1, ...Array.from(svg.querySelectorAll("[stroke-width]"),
    el => Number(el.getAttribute("stroke-width"))));
  const marker = Math.max(3, ...Array.from(svg.querySelectorAll("marker"),
    el => Math.hypot(Number(el.getAttribute("markerHeight") || 3),
      Number(el.getAttribute("markerWidth") || 3))));
  const pad = Math.max(width * .03, stroke * (marker + 1));
  if (!Number.isFinite(pad)) return;
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;contain:strict";
  const copy = svg.cloneNode(true);
  copy.setAttribute("font-family", 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif');
  host.attachShadow({mode:"closed"}).append(copy);
  document.body.append(host);
  try {
    if (typeof copy.getBBox !== "function") return;
    const box = copy.getBBox();
    const top = Math.max(y, Math.floor(box.y - pad));
    const bottom = Math.min(y + height, Math.ceil(box.y + box.height + pad));
    if (box.height > 0 && bottom - top >= width / 30 && bottom - top < height * .8) {
      svg.setAttribute("viewBox", [x, top, width, bottom - top].join(" "));
      svg.setAttribute("height", String(Number(svg.getAttribute("width")) * (bottom - top) / width));
    }
  } finally {
    host.remove();
  }
}

function inspection(coverage) {
  const details=document.createElement("details");
  const summary=document.createElement("summary");
  summary.textContent="核对图中声明";
  details.append(summary);
  const line=text=>{
    const p=document.createElement("div");
    p.textContent=text;
    details.append(p);
  };
  if (!coverage) {
    line("原生 SVG 仅校验图形格式，内部关系与数据未核验。");
    return details;
  }
  const {edges,ranges,numbers,checks,unverified}=coverage;
  line("已声明 · "+edges.length+" 条连接，"+ranges.length+" 组区间，"+numbers.length+" 个数值");
  for (const e of edges) line(e.from+({forward:" → ",both:" ↔ ",none:" — "}[e.direction])+e.to+
    (e.label ? " · "+e.label : ""));
  for (const r of ranges) {
    line((r.checked?"已核对总长 ":"推算合计 ")+r.total+" · 零起点，区间不含右端");
    line(r.fields.map(f=>f.name+" ["+f.start+", "+(f.start+f.length)+")").join("　"));
  }
  const labels={order:"顺序",sum:"合计",sameValue:"等价数值",path:"有向路径",members:"成员",subsetOf:"有序子集"};
  if (edges.length) line("已检查连接端点是否存在且可唯一定位");
  if (numbers.length) line(numbers.map(n=>{
    const value=n.value+(n.unit?" "+n.unit:"");
    return n.name===value ? value : n.name+" = "+value;
  }).join("　"));
  if (checks.length) line("已核对 · "+[...new Set(checks)].map(k=>labels[k]||k).join("、"));
  for (const note of unverified) line(note);
  return details;
}

export function createDiagram(onResize) {
  let coverage;
  let views = new Map(), shared;
  const element = document.createElement("figure");
  element.className = "svg-card";
  const caption = document.createElement("figcaption");
  const status = createLoadingState(element);
  const stage = document.createElement("div");
  stage.className = "svg-stage";
  let source = "", phase = "", lastPreview = "", timer;
  const image = new Image();
  image.decoding = "async";
  const snapshot = shallowRef(null);
  const dark = shallowRef(darkSurface());
  const url = computed(() => snapshot.value ? imageUrl(snapshot.value, dark.value) : "");
  element.append(status.element, stage, caption);

  // Enlarge the validated image only. Keep the conversation at its current scroll position.
  let viewer;
  function enlarge() {
    if (phase !== "final" || !image.src || viewer) return;
    const dialog = document.createElement("dialog");
    dialog.className = "diagram-viewer";
    dialog.setAttribute("aria-label", image.alt);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.onclick = () => dialog.close();
    const viewport = document.createElement("div");
    viewport.tabIndex = 0;
    const copy = image.cloneNode();
    copy.style.maxWidth = "none";
    copy.style.width = Math.min(2400, Math.max(image.naturalWidth * 1.25, image.clientWidth * 1.6)) + "px";
    viewport.append(copy,inspection(coverage));
    dialog.append(close, viewport);
    document.body.append(dialog);
    viewer = dialog;
    dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    dialog.onclose = () => {
      dialog.remove();
      if (viewer === dialog) viewer = null;
    };
    dialog.showModal();
    viewport.focus();
  }
  stage.addEventListener("click", enlarge);
  stage.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      enlarge();
    }
  });

  function reserve(svg) {
    const [, , width, height] = svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
    const portrait = height > width;
    stage.classList.toggle("portrait", portrait);
    stage.style.aspectRatio = width + " / " + height;
    // Fill the framed stage cleanly on horizontal diagrams so SVG labels stay
    // crisp and prominent relative to body copy; keep portrait diagrams legible.
    const isDiagram = /^\s*<diagram\b/.test(source);
    const available=availableWidth();
    const pixels=phase==="final" ? displayWidth(svg,available,isDiagram) : available;
    image.style.width=pixels+"px";
    stage.classList.toggle("pan",pixels>available);
    if (stage.hasAttribute("role")) ready();
    image.style.aspectRatio = "auto " + width + " / " + height;
  }

  function reset() {
    viewer?.close();
    stage.removeAttribute("role");
    stage.removeAttribute("tabindex");
    stage.removeAttribute("aria-label");
    clearTimeout(timer);
    timer = null;
    snapshot.value = null;
    image.removeAttribute("src");
    stage.style.aspectRatio = "";
    stage.classList.remove("portrait");
    stage.classList.remove("pan");
    stage.scrollLeft=0;
    stage.replaceChildren();
    lastPreview = "";
  }

  function fallback(reason) {
    reset();
    element.classList.remove("drawing");
    element.classList.add("failed");
    element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:reason}));
    status.end(reason);
    onResize();
  }

  function ready() {
    stage.setAttribute("role", "button");
    stage.tabIndex = 0;
    stage.setAttribute("aria-label", (stage.classList.contains("pan")?"可横向滚动，":"")+"放大查看 " + image.alt);
    element.classList.remove("drawing");
    status.end();
  }

  // Decode offscreen. Vue invalidates the previous callback on a new URL
  // or disposal, so late frames cannot replace a newer snapshot.
  const stop = watch(url, async (next, previous, cleanup) => {
    if (!next) return;
    const pending = new Image();
    let stale = false;
    cleanup(() => {
      stale = true;
      pending.removeAttribute("src");
    });
    pending.src = next;
    try {
      await pending.decode();
    } catch {
      if (!stale) {
        snapshot.value = null;
        if (phase === "final") fallback("图片加载失败");
      }
      return;
    }
    if (stale) return;
    const svg = snapshot.value;
    image.alt = svg.querySelector("title")?.textContent.trim() || "SVG 图解";
    image.src = next;
    if (image.parentNode !== stage) stage.replaceChildren(image);
    if (phase === "final") ready();
    onResize();
  });

  let layoutWidth;
  function availableWidth() {
    return Math.max(1, (element.clientWidth || 640) - 24);
  }

  function draw(raw) {
    try {
      const declarative = /^\s*<diagram\b/.test(raw);
      layoutWidth = availableWidth();
      coverage=undefined;
      const svg = declarative ? compileDiagram(raw, {
        preview:phase !== "final", width:Math.max(300,layoutWidth),views,onShare:value=>{shared=value;},
        onAudit:report=>{coverage=report.coverage;}
      }) : validateSvg(raw);
      if (!declarative && phase === "final") trimVerticalMargins(svg);
      reserve(svg);
      snapshot.value = svg;
      // A preview may already be identical to the validated final document.
      if (phase === "final" && image.getAttribute("src") === url.value) ready();
    } catch (error) {
      if (phase === "final") fallback(error instanceof SvgFormatError ? error.message : "图解渲染失败");
    }
  }

  function preview() {
    timer = null;
    if (source.length > MAX_SOURCE) return;
    if (!stage.style.aspectRatio) {
      const root = previewSource(source, true);
      if (root) {
        try {
          reserve(validateSvg(root));
          onResize();
        } catch {
          // Some references can only be validated with their definitions.
        }
      }
    }
    const prefix = previewSource(source);
    if (!prefix || prefix === lastPreview) return;
    lastPreview = prefix;
    draw(prefix);
  }

  let captionSource = "";
  function updateCaption(label) {
    if (captionSource === label && phase !== "incomplete") return;
    captionSource = label;
    caption.replaceChildren();
    // Only create text and code nodes, even when the caption contains markup.
    for (const [index, part] of label.split(/\x60([^\x60]+)\x60/g).entries()) {
      if (index % 2) {
        const code = document.createElement("code");
        code.textContent = part;
        caption.append(code);
      } else if (part) caption.append(part);
    }
  }

  function update(block) {
    updateCaption(block.caption || "");
    const incoming=block.diagramViews;
    const changed=views.size!==(incoming?.size || 0) || [...views].some(([key,value])=>incoming.get(key)!==value);
    if (phase === block.phase && source === block.source && !changed) return;
    if (changed) { views=new Map(incoming); lastPreview=""; }
    shared=undefined;
    if (!phase || phase !== "drawing" || !block.source.startsWith(source)) {
      reset();
      element.classList.remove("failed");
      status.begin("正在绘制图解");
      element.classList.add("drawing");
    }
    source = block.source;
    phase = block.phase;
    if (phase === "drawing") {
      if (!timer) timer = setTimeout(preview, lastPreview ? 80 : 32);
      return;
    }
    clearTimeout(timer);
    timer = null;
    if (phase === "incomplete" && /^\s*<diagram\b/.test(source)) {
      preview();
      if (!snapshot.value) fallback("图解未完成");
      else {
        element.classList.remove("drawing");
        status.end();
        caption.textContent = "图解未完成 · 仅显示已生成的部分";
        element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:"图解未完成"}));
      }
    } else if (phase === "incomplete") fallback("代码块未闭合");
    else {
      status.begin("正在完成图解");
      draw(source);
    }
  }

  function refreshTheme() { dark.value = darkSurface(); }
  const observer = new ResizeObserver(() => {
    if (phase === "final" && layoutWidth && element.clientWidth && layoutWidth !== availableWidth()) draw(source);
  });
  observer.observe(element);
  scheme.addEventListener("change", refreshTheme);
  return { element, update, sharedView:()=>shared, destroy() {
    observer.disconnect();
    scheme.removeEventListener("change", refreshTheme);
    status.end();
    reset();
    stop();
    source = "";
  } };
}
