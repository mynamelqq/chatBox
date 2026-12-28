import { createLoadingState } from "./loading.js";
import { asList, keyword, numeric, readData, previewData } from "./normalize.js";

const layouts = new Set(["single", "list", "grid", "row", "hero", "masonry", "carousel"]);

// Only the host supplies images and source links. Enable text formatting alone.
const caption = window.markdownit?.("zero", {html:false, breaks:true})
  .enable(["emphasis", "backticks", "newline"]);

function captionLine(tag, value) {
  const line = document.createElement(tag);
  if (caption && /[*_`\n]/.test(value)) {
    try {
      line.innerHTML = caption.renderInline(value);
      return line;
    } catch { /* preserve text on parse failure */ }
  }
  line.textContent = value;
  return line;
}

export function prepareGallery(source, searches, cached) {
  let data = cached?.data;
  if (!data) {
    if (source.length > 131072) return null;
    try { data = readData(source); } catch { return null; }
  }
  const items = asList(data?.items === undefined ? data : data.items);
  if (!Array.isArray(items) || !items.length) return null;
  let layout = keyword(data?.layout) ?? (items.length === 1 ? "list" : "grid");
  if (!layouts.has(layout)) return null;
  if (layout === "single" && items.length > 1) layout = "grid";
  // Long descriptions need room alongside the picture. Keep short captions in columns.
  if (layout === "row" && items.length >= 3 &&
      items.some(item => typeof item?.description === "string" &&
        item.description.trim().replace(/[^\x00-\x7f]/g, "xx").length > 36)) {
    layout = "list";
  }
  const entries = [];
  for (const item of items) {
    const query = typeof item?.query === "string" ? item.query.trim() : "";
    const count = numeric(item?.count ?? data?.count ?? 5);
    const rawType = item?.type ?? data?.type;
    const type = rawType === undefined ? "web" : keyword(rawType);
    if (!query || Array.from(query).length > 160 || !["web", "stock"].includes(type) ||
        !Number.isInteger(count) || count < 1) return null;
    entries.push({item, params:{query, type, count}});
  }
  for (const [i, entry] of entries.entries()) {
    const key = JSON.stringify([entry.params.type, entry.params.query.replace(/\s+/g, " "), entry.params.count]);
    if (!searches.has(key)) searches.set(key, cached?.entries[i].request || {});
    entry.request = searches.get(key);
  }
  return {data, layout, entries};
}

export function createImageCard(resize = () => {}) {
  const element = document.createElement("div");
  element.className = "image-gallery";
  const loading = createLoadingState(element);
  let previous, cards = [], timer, pending, signature;
  function destroy() {
    clearTimeout(timer);
    timer = pending = signature = null;
    cards.forEach(card => card.destroy());
    cards = [];
    loading.end();
  }
  function update({phase, source, gallery}) {
    if (phase === "drawing") {
      loading.begin("正在准备图片");
      pending = source;
      timer ??= setTimeout(() => {
        timer = null;
        const data = previewData(pending);
        if (!data) return;
        const key = JSON.stringify(data);
        if (key === signature) return;
        let draft = prepareGallery(key,new Map());
        // The next tile may have a title but no query yet.
        const items = Array.isArray(data) ? data : data.items;
        if (!draft && Array.isArray(items) && items.length > 1) {
          const ready = items.slice(0,-1);
          draft = prepareGallery(JSON.stringify(Array.isArray(data) ? ready : {...data,items:ready}),new Map());
        }
        if (!draft) return;
        signature = key;
        show(draft,true);
        resize();
      }, 64);
      return;
    }
    if (previous === source) return;
    previous = source;
    destroy();
    element.replaceChildren();
    if (!gallery) {
      loading.end("图片布局或搜索参数无效");
      element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:"请检查 layout、items 和每项的 query、type、count"}));
      return;
    }
    show(gallery,false);
  }
  function show({layout, entries}, preview) {
    element.dataset.layout = layout;
    const n = entries.length;
    const columns = n === 4 ? (layout === "row" ? 4 : 2) : Math.min(3, n);
    element.style.setProperty("--cols", columns);
    cards = entries.map((entry,i) => {
      const key = JSON.stringify([layout,entry.item]);
      if (preview && cards[i]?.key === key) return cards[i];
      return {...createTile(entry, layout, preview),key};
    });
    if (layout === "hero" && n > 1) {
      const side = document.createElement("div");
      side.className = "image-side";
      side.append(...cards.slice(1).map(card => card.element));
      element.replaceChildren(cards[0].element, side);
    } else element.replaceChildren(...cards.map(card => card.element));
  }
  return {element, indicator:loading.element, update, destroy};
}

function createTile({item, params, request}, layout, preview) {
  const hero = layout === "hero";
  const web = params.type === "web";
  const detailed = web && layout === "single";
  const element = document.createElement("div");
  element.className = "image-card";
  element.dataset.type = params.type;
  const tile = document.createElement("div");
  tile.className = "image-tile";
  tile.setAttribute("role", "status");
  const copy = document.createElement("div");
  const credit = document.createElement("a");
  credit.target = "_blank";
  credit.rel = "noopener noreferrer";
  let controller, timer, viewer;

  function enlarge(image, original) {
    if (viewer) return;
    const dialog = document.createElement("dialog");
    viewer = dialog;
    dialog.className = "diagram-viewer";
    dialog.setAttribute("aria-label", image.alt);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.onclick = () => dialog.close();
    const viewport = document.createElement("div");
    viewport.tabIndex = 0;
    const full = image.cloneNode();
    if (original && original !== image.src) {
      full.onerror = () => { full.onerror = null; full.src = image.src; };
      full.src = original;
    }
    viewport.append(full);
    dialog.append(close, viewport);
    document.body.append(dialog);
    dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    dialog.onclose = () => { dialog.remove(); viewer = null; };
    dialog.showModal();
    viewport.focus();
  }

  function destroy() {
    controller?.abort();
    clearTimeout(timer);
    viewer?.close();
  }

  async function search(params) {
    destroy();
    controller = new AbortController();
    const {signal} = controller;
    tile.replaceChildren();
    tile.setAttribute("aria-label","正在搜索图片");
    tile.classList.add("pending");
    credit.remove();
    function fail(message) {
      tile.removeAttribute("aria-label");
      tile.classList.remove("pending");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重试";
      retry.onclick = () => search(params);
      tile.replaceChildren(message, retry);
    }
    try {
      request.pending ??= fetch("/api/images/search", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify(params)
      }).then(async response => {
        const data = await response.json();
        if (!response.ok || !data.images?.length) request.pending = null;
        return data;
      }).catch(error => { request.pending = null; throw error; });
      const data = await request.pending;
      if (signal.aborted) return;
      if (!data.images) return fail(typeof data.detail === "string" ? data.detail : "搜索失败");
      let index = 0;
      function next(fallback) {
        if (signal.aborted) return;
        const candidate = fallback || data.images[index++];
        if (!candidate) return fail(data.images.length ? "图片加载失败" : "未找到图片");
        const original = detailed && !fallback && candidate.original;
        const image = new Image();
        image.alt = copy.querySelector(":scope > strong")?.textContent || params.query;
        if (hero) image.title = image.alt = Array.from(copy.children, line => line.textContent)
          .join(" · ") || params.query;
        image.referrerPolicy = "no-referrer";
        image.onload = () => {
          if (signal.aborted) return;
          tile.removeAttribute("aria-label");
          clearTimeout(timer);
          tile.classList.remove("pending");
          tile.classList.toggle("portrait", layout === "list" && image.naturalHeight >= image.naturalWidth);
          if (web) {
            const zoom = document.createElement("button");
            zoom.type = "button";
            zoom.className = "image-zoom";
            zoom.setAttribute("aria-label", "放大查看 " + image.alt);
            zoom.onclick = () => enlarge(image, candidate.original);
            zoom.append(image);
            tile.replaceChildren(zoom);
          } else tile.replaceChildren(image);
          credit.href = candidate.source;
          credit.textContent = candidate.credit;
          (detailed ? tile : hero ? element : copy).append(credit);
        };
        image.onerror = () => {
          if (signal.aborted) return;
          clearTimeout(timer);
          image.onload = image.onerror = null;
          next(original ? candidate : null);
        };
        timer = setTimeout(image.onerror, 6000);
        image.src = original || candidate.thumbnail;
      }
      next();
    } catch {
      if (!signal.aborted) fail("搜索失败");
    }
  }

  for (const [tag, value] of [["strong", item.title], ["div", item.subtitle], ["p", item.description]]) {
    if (typeof value !== "string" || !value.trim()) continue;
    copy.append(captionLine(tag, value));
  }
  if (!copy.childElementCount && !detailed) copy.textContent = params.query;
  element.append(tile);
  if (!hero && (!detailed || copy.childElementCount)) element.append(copy);
  if (preview) {
    tile.classList.add("pending");
    if (hero) tile.append(copy);
  } else search(params);
  return {element, destroy};
}
