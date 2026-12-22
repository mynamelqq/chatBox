import { createLoadingState } from "./loading.js";

export function createImageCard() {
  const element = document.createElement("div");
  element.className = "image-card";
  const loading = createLoadingState(element);
  const tile = document.createElement("div");
  tile.className = "image-tile";
  tile.setAttribute("role", "status");
  const copy = document.createElement("div");
  const credit = document.createElement("a");
  credit.target = "_blank";
  credit.rel = "noopener noreferrer";
  let controller, timer, previous;

  function destroy() {
    controller?.abort();
    clearTimeout(timer);
    loading.end();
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
      const response = await fetch("/api/images/search", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify(params), signal
      });
      const data = await response.json();
      if (signal.aborted) return;
      if (!response.ok) return fail(typeof data.detail === "string" ? data.detail : "搜索失败");
      let index = 0;
      function next() {
        if (signal.aborted) return;
        const candidate = data.images[index++];
        if (!candidate) return fail(data.images.length ? "图片加载失败" : "未找到图片");
        const image = new Image();
        image.alt = params.query;
        image.referrerPolicy = "no-referrer";
        image.onload = () => {
          if (signal.aborted) return;
          clearTimeout(timer);
          tile.classList.remove("pending");
          tile.replaceChildren(image);
          credit.href = candidate.source;
          credit.textContent = candidate.credit;
          copy.append(credit);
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

  function update({phase, source, skipSearch}) {
    if (phase === "drawing") {
      loading.begin("正在准备图片");
      return;
    }
    if (previous === source) return;
    previous = source;
    destroy();
    element.replaceChildren();
    let item;
    try { item = JSON.parse(source); } catch { item = null; }
    const query = typeof item?.query === "string" ? item.query.trim() : "";
    const count = item?.count === undefined ? 5 : item.count;
    if (phase !== "final" || !query || Array.from(query).length > 160 ||
        !["web", "stock"].includes(item.type) || !Number.isInteger(count) || count < 1 || count > 10) {
      loading.end("图片搜索参数不完整或无效");
      element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:"需要完整的 query、type 和有效的 count"}));
      return;
    }
    copy.replaceChildren();
    for (const [tag, value] of [["strong", item.title], ["div", item.subtitle], ["div", item.description]]) {
      if (typeof value !== "string" || !value.trim()) continue;
      const line = document.createElement(tag);
      line.textContent = value;
      copy.append(line);
    }
    if (!copy.childElementCount) copy.textContent = query;
    element.append(tile, copy);
    if (skipSearch) {
      tile.classList.remove("pending");
      tile.textContent = "已达本条配图上限";
    } else search({query, type:item.type, count});
  }
  return {element, indicator:loading.element, update, destroy};
}
