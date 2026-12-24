import { createLoadingState } from "./loading.js";
import { asList, keyword, numeric, readData, previewData } from "./normalize.js";

const layouts = new Set(["single", "list", "grid", "row", "hero", "masonry", "carousel"]);

export function prepareGallery(source, searches, cached) {
  let data = cached?.data;
  if (!data) {
    if (source.length > 131072) return null;
    try { data = readData(source); } catch { return null; }
  }
  const items = asList(data?.items === undefined ? data : data.items);
  if (!Array.isArray(items) || !items.length || items.length > 6) return null;
  let layout = keyword(data?.layout) ?? (items.length === 1 ? "list" : "grid");
  if (!layouts.has(layout)) return null;
  if (layout === "single" && items.length > 1) layout = "grid";
  const entries = [];
  for (const item of items) {
    const query = typeof item?.query === "string" ? item.query.trim() : "";
    const count = numeric(item?.count ?? data?.count ?? 5);
    const type = keyword(item?.type ?? data?.type);
    if (!query || Array.from(query).length > 160 || !["web", "stock"].includes(type) ||
        !Number.isInteger(count) || count < 1 || count > 10) return null;
    entries.push({item, params:{query, type, count}});
  }
  for (const [i, entry] of entries.entries()) {
    const key = JSON.stringify(entry.params);
    if (!searches.has(key) && searches.size < 6) searches.set(key, cached?.entries[i].request || {});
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
        if (!draft && Array.isArray(items) && items.length > 1 && items.length <= 6) {
          const ready = items.slice(0,-1);
          draft = prepareGallery(JSON.stringify(Array.isArray(data) ? ready : {...data,items:ready}),new Map());
        }
        if (!draft) return;
        signature = key;
        show(draft,true);
        loading.detail(draft.entries.length + " 张配图");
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
    element.style.setProperty("--cols", n === 4 ? 2 : Math.min(3, n));
    cards = entries.map((entry,i) => {
      const key = JSON.stringify([layout,entry.item]);
      if (preview && cards[i]?.key === key) return cards[i];
      return {...createTile(entry, layout === "hero",preview),key};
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

function createTile({item, params, request}, hero, preview) {
  const element = document.createElement("div");
  element.className = "image-card";
  const tile = document.createElement("div");
  tile.className = "image-tile";
  tile.setAttribute("role", "status");
  const copy = document.createElement("div");
  const credit = document.createElement("a");
  credit.target = "_blank";
  credit.rel = "noopener noreferrer";
  let controller, timer;

  function destroy() {
    controller?.abort();
    clearTimeout(timer);
  }

  async function search(params) {
    destroy();
    controller = new AbortController();
    const {signal} = controller;
    tile.textContent = "搜索中…";
    tile.classList.add("pending");
    credit.remove();
    function fail(message) {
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
      function next() {
        if (signal.aborted) return;
        const candidate = data.images[index++];
        if (!candidate) return fail(data.images.length ? "图片加载失败" : "未找到图片");
        const image = new Image();
        image.alt = params.query;
        if (hero) image.title = image.alt = [item.title, item.subtitle, item.description]
          .filter(value => typeof value === "string" && value.trim()).join(" · ") || params.query;
        image.referrerPolicy = "no-referrer";
        image.onload = () => {
          if (signal.aborted) return;
          clearTimeout(timer);
          tile.classList.remove("pending");
          tile.replaceChildren(image);
          credit.href = candidate.source;
          credit.textContent = candidate.credit;
          (hero ? element : copy).append(credit);
        };
        image.onerror = () => {
          if (signal.aborted) return;
          clearTimeout(timer);
          image.onload = image.onerror = null;
          next();
        };
        timer = setTimeout(image.onerror, 6000);
        image.src = candidate.thumbnail;
      }
      next();
    } catch {
      if (!signal.aborted) fail("搜索失败");
    }
  }

  for (const [tag, value] of [["strong", item.title], ["div", item.subtitle], ["div", item.description]]) {
    if (typeof value !== "string" || !value.trim()) continue;
    const line = document.createElement(tag);
    line.textContent = value;
    copy.append(line);
  }
  if (!copy.childElementCount) copy.textContent = params.query;
  element.append(tile);
  if (!hero) element.append(copy);
  if (preview) {
    tile.classList.add("pending");
    if (hero) tile.append(copy);
  } else if (request) search(params);
  else tile.textContent = "已达本条配图上限";
  return {element, destroy};
}
