import { catalog } from "./catalog.js";
import { advancePastMath, consumeTopLevelDilConstruct, parseDil, repeatedCloseEnd } from "../dil/parser.js";

function decode(fence, source, phase) {
  const kind = Object.entries(catalog.fences).find(([, name]) => name === fence.info)?.[0];
  const unavailable = /^(?:html|app|chart|three|svg|image)-render$/.test(fence.info);
  return { kind: kind || (unavailable ? "unavailable" : "code"), language: fence.info.split(/\s+/)[0],
    source, phase, start: fence.start, state: null };
}

// Use only visible content from the corresponding rendered message. Never
// execute expressions or put the component source on the plain-text clipboard.
function dilPlainText(host) {
  const mount = host.querySelector(".dil-card-host")?.shadowRoot?.querySelector(".dil-mount");
  if (!mount) return "";
  const parts = [];
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.hidden ||
        node.matches("button, input, textarea, select, [aria-hidden=true]")) return;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return;
    if (node.matches(".dil-svg-wrap")) {
      const caption = node.querySelector(".dil-svg-caption:not([hidden])")?.textContent.trim();
      const svg = node.querySelector(".dil-svg-viewport > svg");
      const description = caption || svg?.querySelector("desc, title")?.textContent.trim() ||
        [...(svg?.querySelectorAll("text") || [])].filter(t => !t.closest("defs, marker") && t.getClientRects().length)
          .map(t => t.textContent.trim()).filter(Boolean).join(" · ");
      if (description) parts.push("\n图示：" + description + "\n");
      return;
    }
    if (node.matches("img")) parts.push(node.alt);
    const line = node.localName === "br" || !style.display.startsWith("inline");
    if (line) parts.push("\n");
    node.childNodes.forEach(visit);
    if (line) parts.push("\n");
  }
  visit(mount);
  return parts.join("").replace(/\n[ \t\n]+/g, "\n").trim();
}

// A deferred card may not have mounted yet. Read static captions only.
function staticCaptions(source) {
  const lines = [];
  function visit(node) {
    if (node.type !== "element") return;
    if (node.tag === "svg") {
      const caption = node.attrs.find(a => a.name === "caption" && a.kind === "string");
      if (caption?.value.trim()) lines.push("图示：" + caption.value.trim());
    } else node.children.forEach(visit);
  }
  try { parseDil(source).children.forEach(visit); } catch { return ""; }
  return lines.join("\n");
}

export function messageText(markdown, content = null) {
  let text = "", cursor = 0;
  const hosts = new Map(Array.from(content?.children || [], node => [node.blockStart, node]));
  for (const block of splitMarkdown(markdown, false)) {
    if (block.kind === "prose" && content?.webSources && block.source.includes("[[web:")) {
      // Keep literal examples in backticks. Copy usable URLs instead of reply-local IDs.
      text += markdown.slice(cursor, block.start) + block.source.replace(
        /(\x60+)[\s\S]*?\1|\\\[|\[\[web:(\d{1,3})\]\]/g, (match, ticks, id) => {
          if (!id) return match;
          const source = content.webSources.find(item => item.id === Number(id));
          return source ? " (" + source.url + ")" : "";
        });
      cursor = block.end;
      continue;
    }
    if (block.kind === "prose" || block.kind === "code") continue;
    const host = hosts.get(block.start);
    let summary = "";
    if (block.kind === "dil") {
      if (host?.blockKind === "dil" && host.blockEnd === block.end) summary = dilPlainText(host);
      if (!summary) summary = staticCaptions(block.source);
    }
    text += markdown.slice(cursor, block.start) + (summary || "[可视化组件]") + "\n";
    cursor = block.end ?? markdown.length;
  }
  return text + markdown.slice(cursor);
}

// A following non-DIL token seals a closed island. Keep that token in the
// cache guard, not the cached blocks, so edits can still extend the island.
export function splitMessageBlocks(markdown, streaming, cache = null) {
  if (!streaming) return { blocks: splitMarkdown(markdown, false), reused: 0, cache: null };
  if (cache && !markdown.startsWith(cache.guard)) cache = null;
  const offset = cache?.offset ?? 0;
  const reused = cache?.blocks.length ?? 0;
  const tail = splitMarkdown(markdown.slice(offset), true);
  for (const block of tail) {
    if (block.start != null) block.start += offset;
    if (block.end != null) block.end += offset;
  }
  const blocks = cache ? cache.blocks.concat(tail) : tail;
  for (let i = blocks.length - 1; i >= reused; i--) {
    const block = blocks[i];
    // An SVG's optional caption may still arrive in the next chunk.
    if (block.phase !== "final" || block.end == null || block.kind === "svg") continue;
    let end = block.end, guardEnd = end;
    if (block.kind === "dil") {
      const newline = /^[ \t]*\r?\n/.exec(markdown.slice(end));
      if (!newline) continue;
      end += newline[0].length;
      let next = end;
      while (next < markdown.length && /\s/.test(markdown[next])) next++;
      if (next === markdown.length || markdown[next] === "<" || markdown[next] === "{") continue;
      guardEnd = next + 1;
    }
    cache = { guard: markdown.slice(0, guardEnd), offset: end, blocks: blocks.slice(0, i + 1) };
    break;
  }
  return { blocks, reused, cache };
}

// Single-pass top-level document splitter:
// - Top-level code fences (``` / ~~~) and legacy *-render fences stay isolated as fenced blocks.
// - Top-level DIL constructs (starting at line start with allowlisted tags or @body/#if/#each)
//   consume their entire subtree INCLUDING any nested Markdown code fences inside <card>/<box>.
export function splitMarkdown(markdown, streaming) {
  const blocks = [];
  let fence = null;
  let start = 0;
  let pos = 0;
  const len = markdown.length;

  function emitProse(endPos) {
    if (endPos <= start) return;
    const prose = markdown.slice(start, endPos);
    if (prose.trim()) blocks.push({ kind: "prose", source: prose, start, end: endPos });
  }

  while (pos < len) {
    const nl = markdown.indexOf("\n", pos);
    const lineEnd = nl < 0 ? len : nl + 1;
    const rawLine = markdown.slice(pos, lineEnd);
    const body = rawLine.replace(/\r?\n$/, "");

    if (!fence) {
      const previous = blocks.at(-1);
      if (previous?.kind === "svg" && !previous.caption && body.includes("*")) {
        // Accept one optional blank line, with or without a caption prefix.
        const caption = /^ {0,3}\*([^\s*](?:[^*\r\n]*[^\s*])?)\*[ \t]*$/.exec(body);
        if (caption && (pos === start || /^[ \t]*\r?\n$/.test(markdown.slice(start, pos)))) {
          previous.caption = caption[1];
          start = lineEnd;
          pos = lineEnd;
          continue;
        }
      }

      // 1. Top-level fenced code block / legacy *-render fence
      const match = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(body);
      if (match && !(match[1][0] === "\x60" && match[2].includes("\x60"))) {
        emitProse(pos);
        fence = { start: pos, marker: match[1], info: match[2].trim() };
        start = lineEnd;
        pos = lineEnd;
        continue;
      }

      const math = /^ {0,3}(?:\$\$|\\[[(])/.exec(body);
      if (math) {
        const end = advancePastMath(markdown, pos + math[0].length - 2, streaming);
        if (end > pos) {
          const nextLine = markdown.indexOf("\n", end);
          pos = nextLine < 0 ? len : nextLine + 1;
          continue;
        }
      }
      // 2. Top-level DIL construct starting on this line (ignoring up to 3 spaces indentation)
      const indentMatch = /^( {0,3})([<{])/.exec(body);
      if (indentMatch) {
        const dilStart = pos + indentMatch[1].length;
        const first = consumeTopLevelDilConstruct(markdown, dilStart, streaming);
        if (first.status !== "invalid") {
          let dilEnd = first.end;
          let phase = first.status === "ok" ? "final" : (streaming ? "drawing" : "incomplete");
          // Merge consecutive top-level DIL constructs separated only by whitespace
          while (phase === "final") {
            let probe = dilEnd;
            while (probe < len && /\s/.test(markdown[probe])) probe++;
            if (probe >= len) break;
            const repeated = repeatedCloseEnd(markdown, dilEnd, probe);
            if (repeated > dilEnd) { dilEnd = repeated; continue; }
            // Must be at line start (ignoring indentation)
            let lineCheck = probe - 1;
            while (lineCheck >= 0 && probe - lineCheck <= 3 && markdown[lineCheck] === " ") lineCheck--;
            const atLineStart = lineCheck < 0 || markdown[lineCheck] === "\n";
            if (atLineStart && (markdown[probe] === "<" || markdown[probe] === "{")) {
              const next = consumeTopLevelDilConstruct(markdown, probe, streaming);
              if (next.status !== "invalid") {
                dilEnd = next.end;
                if (next.status !== "ok") phase = streaming ? "drawing" : "incomplete";
                continue;
              }
            }
            break;
          }
          emitProse(dilStart);
          blocks.push({
            kind: "dil",
            source: markdown.slice(dilStart, dilEnd),
            phase,
            start: dilStart,
            end: dilEnd,
          });
          start = dilEnd;
          pos = dilEnd;
          // Advance past trailing horizontal whitespace + single newline so next line starts cleanly
          while (pos < len && (markdown[pos] === " " || markdown[pos] === "\t" || markdown[pos] === "\r")) pos++;
          if (pos < len && markdown[pos] === "\n") {
            pos++;
            start = pos;
          }
          continue;
        }
      }

      pos = lineEnd;
    } else {
      const close = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(body);
      // Some responses use the static fence name as the XML closing tag
      // and omit the Markdown delimiter. Keep subsequent prose outside it.
      const svgEnd = fence.info === "svg-render" && /^[ \t]*<\/svg-render>[ \t]*$/i.test(body);
      if (svgEnd) {
        const next = /^ {0,3}(\x60{3,}|~{3,})[ \t]*(?:\r?\n|$)/.exec(markdown.slice(lineEnd));
        if (next?.[1].startsWith(fence.marker) || (streaming && !rawLine.endsWith("\n"))) {
          pos = lineEnd;
          continue;
        }
      } else if (!close?.[1].startsWith(fence.marker)) {
        pos = lineEnd;
        continue;
      }
      if (streaming && [catalog.fences.app, catalog.fences.image].includes(fence.info) && !rawLine.endsWith("\n")) {
        pos = lineEnd;
        continue;
      }
      blocks.push(decode(fence, markdown.slice(start, svgEnd ? lineEnd : pos), "final"));
      if (rawLine.endsWith("\n")) blocks.at(-1).end = lineEnd;
      start = lineEnd;
      pos = lineEnd;
      fence = null;
    }
  }

  if (fence) {
    blocks.push(decode(fence, markdown.slice(start), streaming ? "drawing" : "incomplete"));
  } else if (start < len) {
    emitProse(len);
  }
  return blocks;
}
