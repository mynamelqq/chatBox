import { app } from "../render/catalog.js";
import { HtmlScriptError, layout } from "./validate.js?v=interactive-8";
import { controls } from "./controls.js?v=interactive-3";
import { dependency } from "../app-frame/dependencies.js";
import { createLoadingState } from "../render/loading.js";

let theme;
async function getTheme() {
  const css = await fetch(new URL("./theme.css?v=9", import.meta.url));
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
  for (const [key,value] of Object.entries(app.theme)) element.style.setProperty(key,value);
  const root = element.attachShadow({ mode: "open" });
  const status = createLoadingState(element);
  const restore = [];
  function release() { while (restore.length) restore.pop()(); }
  function compose(visuals) {
    for (const target of root.querySelectorAll("[data-visual-ref]")) {
      const id = target.dataset.visualRef;
      const node = visuals?.get(id);
      if (!node || node.hidden || node.visualAnchor || node.parentElement !== element.parentElement?.parentElement) {
        if (!target.textContent.trim()) target.textContent = "未找到可用的图示 " + id;
        continue;
      }
      const anchor = document.createElement("div");
      Object.assign(anchor,{hidden:true,renderer:node.renderer,blockKind:node.blockKind,blockStart:node.blockStart});
      node.visualAnchor = anchor;
      node.replaceWith(anchor);
      const slot = document.createElement("slot");
      node.slot = slot.name = id;
      target.replaceChildren(slot);
      element.append(node);
      restore.push(()=>{
        delete node.visualAnchor;
        node.removeAttribute("slot");
        if (anchor.parentNode) anchor.replaceWith(node);
        else node.remove();
      });
    }
  }
  let latest, timer, runtime, controlBridge, destroyed = false;
  function disposeRuntime() {
    runtime?.dispose();
    runtime = null;
    controlBridge?.dispose();
    controlBridge = null;
  }
  function reportScriptFailure(reason) {
    disposeRuntime();
    status.end(reason);
    element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:reason}));
    resize();
  }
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
      disposeRuntime();
      root.adoptedStyleSheets = result.sheet ? [...sheets, result.sheet] : sheets;
      release();
      reconcile(root, result.nodes);
      const scriptAnchors = extractScriptAnchors(root);
      if (!partial) {
        enhance(root);
        const hasScripts = Boolean(result.scripts?.length);
        controlBridge = controls(root, resize, { hasScripts });
        compose(block.visuals);
        if (hasScripts) {
          if (block.allowApp === false) {
            reportScriptFailure("回答未正常结束，交互脚本未启动");
            return;
          }
          status.begin("正在初始化交互");
          let runtimeFailed = false;
          try {
            const { runHtmlScripts } = await import("./sandbox.js?v=interactive-8");
            if (destroyed || latest !== block) return;
            const instance = await runHtmlScripts(root, result.scripts, {
              resize,
              bridge: controlBridge,
              scriptAnchors,
              onError(detail) {
                runtimeFailed = true;
                if (destroyed || latest !== block) return;
                reportScriptFailure(detail);
              },
            });
            if (destroyed || latest !== block) {
              instance.dispose();
              return;
            }
            if (!runtimeFailed) {
              runtime = instance;
              status.end();
            }
          } catch (error) {
            if (destroyed || latest !== block) return;
            const reason = error instanceof HtmlScriptError ? error.message : "交互脚本初始化失败";
            reportScriptFailure(reason);
            return;
          }
        } else {
          status.end();
        }
      }
    } catch (error) {
      if (destroyed || latest !== block || partial) return;
      disposeRuntime();
      release();
      status.end();
      root.adoptedStyleSheets = [];
      element.style.overflowWrap = "anywhere";
      const reason = block.phase === "incomplete"
        ? "卡片围栏未闭合"
        : error instanceof HtmlScriptError ? error.message : "布局为空、超出限制或样式资源不可用";
      root.textContent = reason;
      element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:reason}));
    }
    resize();
  }
  return { element, indicator:status.element, update(block) {
    if (latest?.source === block.source && latest.phase === block.phase) return;
    latest = block;
    if (block.phase === "drawing") {
      if (/<script[\s>]/i.test(block.source)) status.begin("正在生成交互逻辑");
      else if (!root.hasChildNodes()) status.begin("正在排版");
      timer ??= setTimeout(flush, root.hasChildNodes() ? 64 : 32);
    } else { clearTimeout(timer); status.begin("正在完成排版"); flush(); }
  }, destroy() { destroyed = true; disposeRuntime(); release(); clearTimeout(timer); status.end(); } };
}

function extractScriptAnchors(root) {
  const anchors = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const markers = [];
  let node;
  while ((node = walker.nextNode())) {
    const match = /^__script_(\d+)$/.exec(node.data);
    if (match) markers.push({ index: Number(match[1]), node });
  }
  for (const { index, node: marker } of markers) {
    anchors[index] = {
      parent: marker.parentNode,
      prev: marker.previousElementSibling,
      next: marker.nextElementSibling,
    };
    marker.remove();
  }
  return anchors;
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
