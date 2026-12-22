import { app } from "../render/catalog.js";
import { layout } from "./validate.js";
import { dependency } from "../app-frame/dependencies.js";
import { createLoadingState } from "../render/loading.js";

let theme;
async function getTheme() {
  const css = await fetch(new URL("./theme.css", import.meta.url));
  if (!css.ok) throw Error();
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(await css.text());
  return sheet;
}

let iconTheme;
async function getIcons() {
  const sheet = new CSSStyleSheet();
  const icons = app.libs.lucide ? await dependency("lucide") : {};
  for (const [name, svg] of Object.entries(icons)) {
    sheet.insertRule('[data-name="' + name + '"]{--icon:url("data:image/svg+xml,' + encodeURIComponent(svg) + '")}');
  }
  return sheet;
}

// Controls belong to the host. The model supplies only headings and validated content.
function enhance(root) {
  for (const group of root.querySelectorAll('[data-ui="tabs"],[data-ui="accordion"]')) {
    const items = [...group.children];
    if (!items.length || !items.every(item=>item.matches("section") && item.firstElementChild?.matches("h2,h3,h4,strong"))) continue;
    if (group.dataset.ui === "accordion") {
      for (const item of items) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = item.firstElementChild.textContent;
        item.firstElementChild.remove();
        item.replaceWith(details);
        details.append(summary,item);
      }
      continue;
    }
    const list = document.createElement("div");
    list.setAttribute("role","tablist");
    list.setAttribute("aria-label",group.getAttribute("aria-label") || "内容切换");
    function select(index) {
      items.forEach((item,i)=>{
        item.hidden = i !== index;
        list.children[i].setAttribute("aria-selected",String(i === index));
        list.children[i].tabIndex = i === index ? 0 : -1;
      });
    }
    items.forEach((item,i)=>{
      const tab = document.createElement("button");
      tab.type = "button";
      tab.textContent = item.firstElementChild.textContent;
      item.firstElementChild.remove();
      tab.setAttribute("role","tab");
      item.setAttribute("role","tabpanel");
      item.setAttribute("aria-label",tab.textContent);
      tab.onclick = () => select(i);
      tab.onkeydown = e => {
        const next = {ArrowLeft:(i+items.length-1)%items.length, ArrowRight:(i+1)%items.length,
          Home:0, End:items.length-1}[e.key];
        if (!Number.isInteger(next)) return;
        e.preventDefault();
        select(next);
        list.children[next].focus();
      };
      list.append(tab);
    });
    group.prepend(list);
    select(0);
  }
}

export function createLayout(resize) {
  const element = document.createElement("div");
  element.className = "layout-card";
  const root = element.attachShadow({ mode: "open" });
  const status = createLoadingState(element);
  let latest, timer, destroyed = false;
  async function flush() {
    timer = null;
    const block = latest;
    const partial = block.phase === "drawing";
    try {
      if (block.phase === "incomplete") throw Error();
      const result = layout(block.source, partial);
      if (partial && !result.nodes.length) return;
      const base = await (theme ??= getTheme().catch(error=>{theme=null; throw error;}));
      const sheets = [base];
      if (block.source.includes("data-name")) {
        const icons = await (iconTheme ??= getIcons().catch(()=>{iconTheme=null; return null;}));
        if (icons) sheets.push(icons);
      }
      if (destroyed || latest !== block) return;
      root.adoptedStyleSheets = result.sheet ? [...sheets, result.sheet] : sheets;
      reconcile(root, result.nodes);
      if (partial) status.begin("正在排版 · 预览未完成");
      else {
        enhance(root);
        status.end();
      }
    } catch {
      if (destroyed || latest !== block || partial) return;
      status.end();
      root.adoptedStyleSheets = [];
      element.style.overflowWrap = "anywhere";
      const reason = block.phase === "incomplete" ? "卡片围栏未闭合" : "布局为空、超出限制或样式资源不可用";
      root.textContent = reason;
      element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:reason}));
    }
    resize();
  }
  return { element, indicator:status.element, update(block) {
    if (latest?.source === block.source && latest.phase === block.phase) return;
    latest = block;
    if (block.phase === "drawing") {
      if (!root.hasChildNodes()) status.begin("正在排版");
      timer ??= setTimeout(flush, 120);
    } else { clearTimeout(timer); status.begin("正在完成排版"); flush(); }
  }, destroy() { destroyed = true; clearTimeout(timer); status.end(); } };
}

function reconcile(parent, children) {
  children.forEach((child, i) => {
    const old = parent.childNodes[i];
    if (!old) parent.append(child);
    else if (old.isEqualNode(child)) return;
    else if (old.nodeType === 1 && old.cloneNode().isEqualNode(child.cloneNode())) {
      reconcile(old, [...child.childNodes]);
    } else old.replaceWith(child);
  });
  while (parent.childNodes.length > children.length) parent.lastChild.remove();
}
