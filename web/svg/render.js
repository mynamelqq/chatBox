import { previewSource } from "./protocol.js?v=svg-5";
import { MAX_SOURCE, validateSvg } from "./validate.js?v=svg-4";
import { scheme, imageUrl } from "./theme.js?v=svg-4";
import { computed, shallowRef, watch } from "../vendor/vue-reactivity.js";

function button(label, action) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  node.onclick = action;
  return node;
}

function zoom(image) {
  const dialog = document.createElement("dialog");
  dialog.className = "svg-zoom";
  dialog.setAttribute("aria-label", image.alt);
  const viewport = document.createElement("div");
  const large = image.cloneNode();
  viewport.append(large);
  let scale = 1;
  const resize = delta => {
    scale = Math.min(4, Math.max(1, scale + delta));
    large.style.width = scale * 100 + "%";
  };
  const bar = document.createElement("header");
  bar.append(button("缩小", () => resize(-0.5)), button("放大", () => resize(0.5)),
    button("关闭", () => dialog.close()));
  dialog.append(bar, viewport);
  dialog.onclose = () => dialog.remove();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function createDiagram(onResize) {
  const element = document.createElement("figure");
  element.className = "svg-card";
  const bar = document.createElement("div");
  bar.className = "svg-tools";
  const caption = document.createElement("figcaption");
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const stage = document.createElement("div");
  stage.className = "svg-stage";
  let source = "", phase = "", lastPreview = "", dialog, timer;
  const image = new Image();
  image.decoding = "async";
  const snapshot = shallowRef(null);
  const dark = shallowRef(scheme.matches);
  const url = computed(() => snapshot.value ? imageUrl(snapshot.value, dark.value) : "");
  const copy = button("复制源码", async () => {
    const original = source;
    try {
      await navigator.clipboard.writeText(original);
      copy.textContent = "已复制";
    } catch {
      copy.textContent = "复制失败";
    }
    setTimeout(() => { copy.textContent = "复制源码"; }, 1500);
  });
  const download = button("下载", () => {
    const link = document.createElement("a");
    link.download = "diagram.svg";
    link.href = image.src;
    link.click();
  });
  const expand = button("放大", () => { dialog = zoom(image); });
  bar.append(status, copy, download, expand);
  element.append(stage, caption, bar);

  function reserve(svg) {
    const [, , width, height] = svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
    stage.style.aspectRatio = width + " / " + height;
    image.style.aspectRatio = "auto " + width + " / " + height;
  }

  function reset() {
    clearTimeout(timer);
    timer = null;
    dialog?.close();
    dialog = null;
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
    status.textContent = reason;
    copy.hidden = false;
    download.hidden = expand.hidden = true;
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = source;
    pre.append(code);
    stage.append(pre);
    onResize();
  }

  function ready() {
    element.classList.remove("drawing");
    status.textContent = "";
    download.hidden = expand.hidden = copy.hidden = false;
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
    dialog?.close();
    image.alt = svg.querySelector("title")?.textContent.trim() || "SVG 图解";
    image.src = next;
    if (image.parentNode !== stage) stage.replaceChildren(image);
    if (phase === "final") ready();
    onResize();
  });

  function draw(raw) {
    try {
      const svg = validateSvg(raw);
      reserve(svg);
      snapshot.value = svg;
      // A preview may already be identical to the validated final document.
      if (phase === "final" && image.getAttribute("src") === url.value) ready();
    } catch {
      if (phase === "final") fallback("格式错误或内容不受支持");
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
      status.textContent = "正在绘制";
      element.classList.add("drawing");
      copy.hidden = expand.hidden = download.hidden = true;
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
    else draw(source);
  }

  function refreshTheme() { dark.value = scheme.matches; }
  scheme.addEventListener("change", refreshTheme);
  return { element, update, destroy() {
    scheme.removeEventListener("change", refreshTheme);
    reset();
    stop();
    source = "";
  } };
}
