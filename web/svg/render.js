import { previewSource } from "./protocol.js?v=svg-5";
import { MAX_SOURCE, validateSvg, SvgFormatError } from "./validate.js?v=svg-8";
import { scheme, darkSurface, imageUrl } from "./theme.js?v=svg-5";
import { computed, shallowRef, watch } from "../vendor/vue-reactivity.js";
import { createLoadingState } from "../render/loading.js";

export function createDiagram(onResize) {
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

  function reserve(svg) {
    const [, , width, height] = svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
    stage.style.aspectRatio = width + " / " + height;
    stage.style.maxWidth = Math.max(340, width * 1.25) + "px";
    image.style.aspectRatio = "auto " + width + " / " + height;
  }

  function reset() {
    clearTimeout(timer);
    timer = null;
    snapshot.value = null;
    image.removeAttribute("src");
    stage.style.aspectRatio = "";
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
    else status.begin("正在绘制图解 · 预览未完成");
    onResize();
  });

  function draw(raw) {
    try {
      const svg = validateSvg(raw);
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
    if (captionSource === label) return;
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
    if (phase === block.phase && source === block.source) return;
    if (!phase || phase !== "drawing" || !block.source.startsWith(source)) {
      reset();
      element.classList.remove("failed");
      status.begin("正在绘制图解");
      element.classList.add("drawing");
    }
    source = block.source;
    phase = block.phase;
    if (phase === "drawing") {
      if (!timer) timer = setTimeout(preview, 120);
      return;
    }
    clearTimeout(timer);
    timer = null;
    if (phase === "incomplete") fallback("代码块未闭合");
    else {
      status.begin("正在完成图解");
      draw(source);
    }
  }

  function refreshTheme() { dark.value = darkSurface(); }
  scheme.addEventListener("change", refreshTheme);
  return { element, update, destroy() {
    scheme.removeEventListener("change", refreshTheme);
    status.end();
    reset();
    stop();
    source = "";
  } };
}
