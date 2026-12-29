const byId = id => document.getElementById(id);
const roles = { title: "标题", user: "提问", assistant: "回答", code: "代码" };

function pattern(words) {
  return new RegExp(words.map(w => w.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("|"), "giu");
}

function marked(parent, text, words) {
  let start = 0;
  for (const match of text.matchAll(pattern(words))) {
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    parent.append(text.slice(start, match.index), mark);
    start = match.index + match[0].length;
  }
  parent.append(text.slice(start));
}

// Use ranges instead of wrapping live Markdown, controls and code in extra DOM.
function locate(root, words, places, host) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const pieces = [];
  let text = "";
  for (let node; (node = walker.nextNode());) {
    if (node.parentElement?.closest("style,script,button.message-copy,[hidden],.katex-mathml")) continue;
    pieces.push({ node, start: text.length });
    text += node.data;
  }
  let cursor = 0;
  for (const m of text.matchAll(pattern(words))) {
    const end = m.index + m[0].length;
    while (pieces[cursor + 1]?.start <= m.index) cursor++;
    const range = new Range();
    range.setStart(pieces[cursor].node, m.index - pieces[cursor].start);
    while (pieces[cursor + 1]?.start < end) cursor++;
    range.setEnd(pieces[cursor].node, end - pieces[cursor].start);
    places.push({ range, host });
  }
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot) locate(el.shadowRoot, words, places, host);
  }
}

export function setupSearch({ request, open, closeDrawer }) {
  const dialog = byId("chat-search"), input = byId("find-query"), list = byId("find-list");
  const status = byId("find-status"), terms = byId("find-terms"), nav = byId("find-nav");
  const engine = byId("find-engine");
  const refresh = byId("find-refresh");
  let timer, pending, selected = 0, savedTop = 0, composing = false, navigating = false;
  let activeSession = null, places = [], position = 0, previousHost;
  const rows = () => [...list.querySelectorAll(".find-row")];

  function clearNavigation() {
    previousHost?.classList.remove("find-current");
    CSS.highlights?.delete("chat-current");
    CSS.highlights?.delete("chat-all");
    places = [];
    activeSession = null;
    nav.hidden = true;
  }
  function move(step) {
    if (!places.length) return;
    position = (position + step + places.length) % places.length;
    const { range, host } = places[position];
    previousHost?.classList.remove("find-current");
    previousHost = host;
    host.classList.add("find-current");
    if (CSS.highlights) CSS.highlights.set("chat-current", new Highlight(...(range ? [range] : [])));
    byId("find-count").textContent = (position + 1) + " / " + places.length;
    const box = range?.getBoundingClientRect();
    const view = byId("conversation");
    if (box?.height && host !== byId("current-title")) {
      view.scrollTop += box.top - view.getBoundingClientRect().top - view.clientHeight * 0.4;
    } else host.scrollIntoView({ block: "center" });
  }
  async function enter(result) {
    if (navigating) return;
    navigating = true;
    savedTop = list.scrollTop;
    try {
      await open(result);
      clearNavigation();
      activeSession = result.id;
      dialog.close();
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (activeSession !== result.id) return;
      const targets = [[null, byId("current-title")], ...[...byId("messages").children]
        .map(el => [el.messageData?.id, el.querySelector(".message-content")])];
      let best = 0;
      for (const [id, host] of targets) {
        if (!host || !result.message_ids.includes(id)) continue;
        const before = places.length;
        if (id === result.best_id) best = before;
        locate(host, result.marks, places, host);
        if (before === places.length) places.push({ host });
      }
      nav.hidden = false;
      if (!places.length) byId("find-count").textContent = "内容已变更";
      if (CSS.highlights) {
        const all = new Highlight();
        places.forEach(p => { if (p.range) all.add(p.range); });
        CSS.highlights.set("chat-all", all);
      }
      position = best;
      move(0);
    } catch {
      status.textContent = "会话无法打开，请刷新搜索结果。";
    } finally {
      navigating = false;
    }
  }
  function show() {
    closeDrawer();
    if (dialog.open) { input.focus(); return; }
    dialog.showModal();
    input.focus();
    list.scrollTop = savedTop;
  }
  function select(index, scroll = true) {
    const items = rows();
    if (!items.length) return;
    selected = (index + items.length) % items.length;
    items.forEach((row, i) => row.classList.toggle("chosen", i === selected));
    if (scroll) items[selected].scrollIntoView({ block: "nearest" });
  }
  function addRow(result) {
    const button = document.createElement("button");
    button.className = "find-row";
    button.dataset.session = result.id;
    const title = document.createElement("strong"), date = document.createElement("time");
    const snippet = document.createElement("span");
    date.textContent = new Date(result.updated).toLocaleDateString("zh-CN");
    marked(title, result.title, result.marks);
    snippet.append(roles[result.role] + " · ");
    marked(snippet, result.snippet, result.marks);
    button.append(title, date, snippet);
    button.onclick = () => { select(rows().indexOf(button), false); void enter(result); };
    list.append(button);
  }
  async function load(offset = 0) {
    pending?.abort();
    const controller = pending = new AbortController();
    status.textContent = "正在搜索…";
    try {
      const data = await request("/api/search", {
        method: "POST", signal: controller.signal, headers: {"Content-Type": "application/json"},
        body: JSON.stringify({query: input.value, offset}),
      });
      if (controller.signal.aborted) return;
      if (offset && engine.dataset.source !== data.engine) {
        reset();
        return load();
      }
      engine.dataset.source = data.engine;
      refresh.hidden = false;
      engine.textContent = data.engine === "mysql" ? "MySQL 基础搜索" : "Elasticsearch";
      if (!offset) {
        list.replaceChildren();
        terms.replaceChildren();
        for (const value of data.suggestions) {
          const chip = document.createElement("button");
          chip.textContent = value;
          chip.onclick = () => { input.value = value; input.focus(); reset(); void load(); };
          terms.append(chip);
        }
      }
      list.querySelector(".find-more")?.remove();
      data.results.forEach(addRow);
      if (data.next_offset !== null) moreButton("加载更多", data.next_offset);
      const count = rows().length;
      status.textContent = count ? "已显示 " + count + " 个会话" :
        data.next_offset !== null ? "索引更新中，可继续加载" : "没有匹配的会话，试试更短的关键词。";
      select(selected, false);
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = "搜索失败，请稍后重试。";
      list.querySelector(".find-more")?.remove();
      moreButton("重试", offset);
    }
  }
  function moreButton(text, offset) {
    const button = document.createElement("button");
    button.className = "find-more";
    button.textContent = text;
    button.onclick = () => { button.disabled = true; void load(offset); };
    list.append(button);
  }
  function reset() {
    byId("find-clear").hidden = !input.value;
    clearTimeout(timer);
    pending?.abort();
    selected = savedTop = list.scrollTop = 0;
    list.replaceChildren();
    terms.replaceChildren();
    engine.textContent = "";
    refresh.hidden = true;
    status.textContent = "用空格分隔多个关键词，可跨消息匹配。";
  }
  function schedule() {
    reset();
    if (!input.value.trim() || composing) return;
    if (input.value.trim().split(/\s+/).length > 12) {
      status.textContent = "最多输入 12 个关键词。";
      return;
    }
    status.textContent = "正在搜索…";
    timer = setTimeout(load, 220);
  }
  input.oncompositionstart = () => { composing = true; reset(); };
  refresh.onclick = () => { reset(); input.focus(); void load(); };
  input.oncompositionend = () => { composing = false; schedule(); };
  input.oninput = schedule;
  input.onkeydown = event => {
    if (event.isComposing || composing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(selected + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (rows().length) rows()[selected].click();
      else if (input.value.trim() && input.value.trim().split(/\s+/).length <= 12) {
        clearTimeout(timer);
        void load();
      }
    }
  };
  list.addEventListener("scroll", () => { if (dialog.open) savedTop = list.scrollTop; });
  byId("find-close").onclick = () => dialog.close();
  byId("find-clear").onclick = () => { input.value = ""; reset(); input.focus(); };
  byId("find-chat").onclick = byId("find-mobile").onclick = byId("find-return").onclick = show;
  byId("find-prev").onclick = () => move(-1);
  byId("find-next").onclick = () => move(1);
  byId("find-end").onclick = clearNavigation;
  document.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      if (document.querySelector("dialog[open]:not(#chat-search):not(#navigation)")) return;
      event.preventDefault();
      show();
    } else if (event.key === "Escape" && !document.querySelector("dialog[open]")) clearNavigation();
  });
  return {
    sessionChanged(id, rebuilding) {
      if (activeSession && (id !== activeSession || rebuilding)) clearNavigation();
    },
    remove(id) {
      const row = rows().find(item => item.dataset.session === id);
      if (!row) return;
      row.remove();
      terms.replaceChildren();
      list.querySelector(".find-more")?.remove();
      select(0, false);
      status.textContent = "会话已删除，请刷新结果。";
    },
  };
}
