// Only markdown-it and KaTeX produce markup. Never load remote images from a reply.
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
function loadLibrary(name) {
  if (!resources.has(name)) {
    const url = new URL("../vendor/" + name + ".min.", import.meta.url).href;
    resources.set(name, Promise.all(["css","js"].map(ext => new Promise((resolve,reject) => {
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
if (md) {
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

// Format existing section numbers only. Keep lists, versions and source text intact.
function formatSections(node) {
  const digits = "零一二三四五六七八九";
  for (const heading of node.querySelectorAll(":scope > :is(h1,h2,h3)")) {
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

export function renderProse(node, source, resize) {
  if (!md) { node.textContent = source; return; }
  if (!window.katex && !node.waitingForMath &&
      (/\$[^$]+\$|\\[[(]/.test(source) || source.split("\n").some(line=>bareDisplay.test(line.trimStart())))) {
    node.waitingForMath = true;
    loadLibrary("katex").then(() => {
      node.waitingForMath = false;
      if (window.katex && node.isConnected) {
        renderProse(node, node.blockSource, resize);
        resize();
      }
    });
  }
  try {
    node.innerHTML = md.render(source);
    formatSections(node);
    for (const li of node.querySelectorAll("li")) {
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
  } catch { node.textContent = source; }
}

export function createCode() {
  const element = document.createElement("pre");
  const code = document.createElement("code");
  element.append(code);
  let revision = 0;
  return { element, async update({source, language, phase}) {
    const current = ++revision;
    code.textContent = source;
    if (!language || phase !== "final" || source.length > 65536) return;
    if (!window.hljs) await loadLibrary("highlight");
    if (current !== revision) return;
    const hl = window.hljs;
    if (phase === "final" && source.length <= 65536 && hl?.getLanguage(language)) {
      try {
        code.innerHTML = hl.highlight(source, {language, ignoreIllegals: true}).value;
        return;
      } catch { /* preserve the original code */ }
    }
    code.textContent = source;
  }, destroy() { revision++; } };
}
