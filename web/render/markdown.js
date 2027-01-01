// Only markdown-it and KaTeX produce markup. Never load remote images from a reply.
import { createTokenSpan, patchProseDom, prefersReducedMotion, unwrapTokens } from "./stream.js?v=1";
import { installCitations, decorateCitations } from "./sources.js";
const md = window.markdownit?.({ html: false, linkify: true, maxNesting: 32 });
const resources = new Map();
// Some copied replies have lost the escapes around the display brackets.
// Require a leading TeX command so ordinary headings and links stay Markdown.
const bareDisplay = /^(?:#\s+)?\[[ \t]*\\[a-zA-Z]+/;

function displayMath(state, start, end, silent) {
  if (state.sCount[start] - state.blkIndent >= 4) return false;
  const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]);
  const open = first.startsWith("\\[") ? "\\[" : first.startsWith("$$") ? "$$" :
    bareDisplay.test(first) ? first.slice(0, first.indexOf("[") + 1) : null;
  if (!open) return false;
  const close = open === "\\[" ? "\\]" : open === "$$" ? "$$" : "]";
  const lines = [];
  let size = 0;
  for (let line = start; line < end; line++) {
    const raw = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
    if (line > start && raw && state.sCount[line] < state.blkIndent) return false;
    const part = line === start ? first.slice(open.length) : raw;
    size += part.length + 1;
    if (size > 8192) return false;
    const at = part.indexOf(close);
    if (at < 0) {
      lines.push(part);
      continue;
    }
    if (part.slice(at + close.length).trim()) return false;
    lines.push(part.slice(0, at));
    const content = lines.join("\n").trim();
    if (!content) return false;
    if (silent) return true;
    const token = state.push("math", "", 0);
    token.content = content;
    token.markup = state.getLines(start, line + 1, state.blkIndent, false);
    token.meta = {displayMode:true};
    token.map = [start, line + 1];
    state.line = line + 1;
    return true;
  }
  return false;
}
function loadLibrary(name, exts = ["css", "js"]) {
  if (!resources.has(name)) {
    const url = new URL("../vendor/" + name + ".min.", import.meta.url).href;
    resources.set(name, Promise.all(exts.map(ext => new Promise((resolve,reject) => {
      const node = document.createElement(ext === "js" ? "script" : "link");
      node.onload = resolve;
      node.onerror = () => { node.remove(); reject(Error("本地资源不可用")); };
      if (ext === "js") node.src = url + ext;
      else { node.rel = "stylesheet"; node.href = url + ext; }
      document.head.append(node);
    }))).catch(() => { resources.delete(name); }));
  }
  return resources.get(name);
}
export function loadMath() {
  return loadLibrary("katex");
}
if (md) {
  installCitations(md);
  md.validateLink = url => /^(https?:\/\/|mailto:)/i.test(url);
  md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
    tokens[i].attrSet("rel", "noopener noreferrer nofollow");
    tokens[i].attrSet("target", "_blank");
    return renderer.renderToken(tokens, i, options);
  };
  md.disable("image");
  // Capture whole displays before an isolated "=" becomes a Setext heading.
  md.block.ruler.before("heading", "display_math", displayMath, {alt:["paragraph"]});
  md.renderer.rules.table_open = () => '<div class="table-scroll"><table>';
  md.renderer.rules.table_close = () => "</table></div>";
  // CommonMark treats quotes next to Han characters as punctuation boundaries.
  // Accept matching plain or copied, escaped markers around a quoted phrase.
  const quotedStrong = /(\*\*|\\\*\\\*)(“[^“”*\x60\\$\n]+”|‘[^‘’*\x60\\$\n]+’|「[^「」*\x60\\$\n]+」|『[^『』*\x60\\$\n]+』)\1/y;
  md.inline.ruler.before("escape", "quoted_strong", (state, silent) => {
    quotedStrong.lastIndex = state.pos;
    const match = quotedStrong.exec(state.src);
    if (!match || quotedStrong.lastIndex > state.posMax) return false;
    if (!silent) {
      state.push("strong_open", "strong", 1);
      state.push("text", "", 0).content = match[2];
      state.push("strong_close", "strong", -1);
    }
    state.pos += match[0].length;
    return true;
  });
  md.inline.ruler.before("escape", "math", (state, silent) => {
    const {src, pos} = state;
    const open = src.slice(pos, pos + 2);
    const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" :
      open === "$$" ? "$$" : src[pos] === "$" ? "$" : null;
    if (!close || !window.katex) return false;
    const start = pos + close.length;
    if (close === "$" && /\s/.test(src[start])) return false;
    let end = src.indexOf(close, start);
    while (end > 0 && src[end - 1] === "\\") end = src.indexOf(close, end + close.length);
    if (end <= start || end + close.length > state.posMax || end - start > 8192) return false;
    if (close === "$" && (/\s/.test(src[end - 1]) || /\d/.test(src[end + 1]))) return false;
    if (!silent) {
      const token = state.push("math", "", 0);
      token.content = src.slice(start, end);
      token.markup = src.slice(pos, end + close.length);
      token.meta = {displayMode: close === "$$" || close === "\\]"};
    }
    state.pos = end + close.length;
    return true;
  });
  md.renderer.rules.math = (tokens, i) => {
    const token = tokens[i];
    try {
      return window.katex.renderToString(token.content, {
        ...token.meta, trust: false, maxExpand: 500, maxSize: 20, strict: "ignore",
      });
    } catch {
      return md.utils.escapeHtml(token.markup);
    }
  };
}

// Main sections only. Preserve the author's numbering of nested topics.
function formatSections(node) {
  const digits = "零一二三四五六七八九";
  for (const heading of node.querySelectorAll(":scope > h2")) {
    if (!/\p{Script=Han}/u.test(heading.textContent)) continue;
    const first = heading.firstChild;
    const text = first?.nodeName === "STRONG" ? first.firstChild : first;
    if (text?.nodeType !== Node.TEXT_NODE) continue;
    text.data = text.data.replace(/^([1-9]\d?)(?:[、）)]|[.．](?!\d))\s*/, (_, n) => {
      const tens = Math.floor(n / 10);
      const units = n % 10;
      return (tens > 1 ? digits[tens] : "") + (tens ? "十" : "") + (units ? digits[units] : "") + "、";
    });
  }
}

export function renderInlineMarkdown(source) {
  if (!md) return null;
  try {
    return md.renderInline(String(source ?? ""));
  } catch {
    return null;
  }
}

export function renderBlockMarkdown(source) {
  if (!md) return null;
  try {
    return md.render(String(source ?? ""));
  } catch {
    return null;
  }
}

// Infer only consistent numeric columns. Markdown alignment always takes priority.
const quantity = /^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(%|‰|ms|s|min|h|[KMGT]?i?B|[kmc]?m|kg|g|元|秒|毫秒|次|人)?$/u;
function formatTables(root) {
  for (const table of root.querySelectorAll(".table-scroll > table")) {
    const headers = table.tHead?.rows[0]?.cells;
    const rows = table.tBodies[0]?.rows;
    if (!headers || !rows?.length) continue;
    if (rows.length > 12) table.parentElement.classList.add("table-long");
    for (const header of headers) {
      if (header.style.textAlign) continue;
      const cells = [];
      let unit;
      for (const row of rows) {
        const cell = row.cells[header.cellIndex];
        if (!cell || cell.style.textAlign || cell.querySelector("code, a, .katex")) break;
        const match = quantity.exec(cell.textContent.trim());
        if (!match || (cells.length && unit !== match[1])) break;
        unit = match[1];
        cells.push(cell);
      }
      if (cells.length >= 2 && cells.length === rows.length) {
        header.classList.add("table-number");
        for (const cell of cells) cell.classList.add("table-number");
      }
    }
    const actions = document.createElement("div");
    actions.className = "table-actions";
    for (const label of ["复制表格", "展开表格"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", label);
      actions.append(button);
    }
    table.parentElement.after(actions);
  }
}

function handleTableAction(event) {
  const button = event.target.closest(".table-actions > button");
  if (!button) return;
  const scroll = button.parentElement.previousElementSibling;
  const table = scroll?.querySelector("table");
  if (!table) return;
  if (button === button.parentElement.firstChild) {
    copyTable(table, button);
    return;
  }
  const dialog = document.createElement("dialog");
  dialog.className = "table-dialog";
  dialog.setAttribute("aria-label", "展开表格");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭";
  close.onclick = () => dialog.close();
  const view = document.createElement("div");
  view.className = "message-content";
  view.append(scroll.cloneNode(true));
  dialog.append(close, view);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

async function copyTable(table, button) {
  const tsv = Array.from(table.rows, row => Array.from(row.cells, cell => {
    const value = cell.innerText.replace(/[\r\n\t]+/g, " ").trim();
    // Keep model-supplied formulas as text when pasted into a spreadsheet.
    return /^[=+@-]/.test(value) && !quantity.test(value) ? "'" + value : value;
  }).join("\t")).join("\n");
  try {
    await navigator.clipboard.writeText(tsv);
    button.dataset.status = "已复制";
  } catch {
    button.dataset.status = "复制失败";
  }
  setTimeout(() => delete button.dataset.status, 1800);
}

export function renderProse(node, source, resize, streaming = false) {
  if (!md) { node.textContent = source; return; }
  if (!window.katex && !node.waitingForMath &&
      (/\$[^$]+\$|\\[[(]/.test(source) || source.split("\n").some(line=>bareDisplay.test(line.trimStart())))) {
    node.waitingForMath = true;
    loadLibrary("katex").then(() => {
      node.waitingForMath = false;
      if (window.katex && node.isConnected) {
        const activeStreaming = Boolean(node.closest(".message.is-streaming"));
        renderProse(node, node.blockSource, resize, activeStreaming);
        resize();
      }
    });
  }
  try {
    const temp = document.createElement("div");
    const webSources = node.parentElement?.webSources;
    temp.innerHTML = md.render(source, { webSources });
    decorateCitations(temp, webSources);
    formatTables(temp);
    node.addEventListener("click", handleTableAction);
    formatSections(temp);
    for (const li of temp.querySelectorAll("li")) {
      const text = (li.querySelector(":scope > p:first-child") || li).firstChild;
      if (text?.nodeType !== Node.TEXT_NODE || !/^\[[ xX]\]\s/.test(text.data)) continue;
      const box = document.createElement("input");
      box.type = "checkbox";
      box.disabled = true;
      box.checked = text.data[1] !== " ";
      text.deleteData(0, 3);
      text.before(box);
      li.classList.add("task-item");
    }
    if (streaming) {
      patchProseDom(node, temp, true);
    } else {
      node.replaceChildren(...temp.childNodes);
    }
  } catch { node.textContent = source; }
}

const codeCopyIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const codeCheckIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';

export function createCode() {
  const element = document.createElement("div");
  element.className = "code-block";
  const bar = document.createElement("div");
  bar.className = "code-bar";
  const lang = document.createElement("span");
  lang.className = "code-lang";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "code-copy";
  copy.innerHTML = `${codeCopyIcon}<span>复制代码</span>`;
  copy.setAttribute("aria-label", "复制代码");
  bar.append(lang, copy);
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  pre.append(code);
  element.append(bar, pre);
  let revision = 0;
  let latestSource = "";
  let renderedSource = "";
  let highlighted = false;
  let copyTimer = null;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(latestSource);
      copy.classList.add("copied");
      copy.innerHTML = `${codeCheckIcon}<span>已复制</span>`;
    } catch {
      copy.classList.remove("copied");
      copy.innerHTML = `${codeCopyIcon}<span>复制失败</span>`;
    }
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copy.classList.remove("copied");
      copy.innerHTML = `${codeCopyIcon}<span>复制代码</span>`;
    }, 1800);
  };
  return { element, async update({source, language, phase}) {
    const current = ++revision;
    latestSource = source;
    const label = (language || "").trim();
    lang.textContent = /^(?:text|plaintext|txt)$/i.test(label) ? "" : label.toLowerCase();
    const drawing = phase === "drawing";
    element.classList.toggle("is-drawing", drawing);
    if (drawing) {
      highlighted = false;
      for (const cursor of code.querySelectorAll(".stream-cursor")) cursor.remove();
      if (!prefersReducedMotion() && source.startsWith(renderedSource) && source.length > renderedSource.length) {
        const delta = source.slice(renderedSource.length);
        if (renderedSource.length === 0) code.replaceChildren(createTokenSpan(delta));
        else code.append(createTokenSpan(delta));
        unwrapTokens(code);
      } else if (source !== renderedSource) {
        code.textContent = source;
      }
      renderedSource = source;
      return;
    }
    if (source !== renderedSource || !highlighted) {
      if (source === renderedSource) {
        unwrapTokens(code, true);
      } else {
        code.textContent = source;
        renderedSource = source;
      }
    }
    if (!language || phase !== "final" || source.length > 65536) return;
    if (highlighted && source === renderedSource) return;
    if (!window.hljs) await loadLibrary("highlight", ["js"]);
    if (current !== revision) return;
    const hl = window.hljs;
    if (phase === "final" && source.length <= 65536 && hl?.getLanguage(language)) {
      try {
        code.innerHTML = hl.highlight(source, {language, ignoreIllegals: true}).value;
        highlighted = true;
        return;
      } catch { /* preserve the original code */ }
    }
    code.textContent = source;
  }, destroy() { revision++; window.clearTimeout(copyTimer); } };
}
