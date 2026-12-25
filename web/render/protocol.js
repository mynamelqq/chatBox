import { catalog } from "./catalog.js";

function decode(fence, source, phase) {
  const kind = Object.entries(catalog.fences).find(([, name]) => name === fence.info)?.[0];
  const unavailable = /^(?:html|app|chart|three|svg|image)-render$/.test(fence.info);
  return { kind: kind || (unavailable ? "unavailable" : "code"), language: fence.info.split(/\s+/)[0],
    source, phase, start: fence.start, state: null };
}

export function messageText(markdown) {
  let text = "", cursor = 0;
  for (const block of splitMarkdown(markdown, false)) {
    if (block.kind === "prose" || block.kind === "code") continue;
    text += markdown.slice(cursor, block.start) + "[可视化组件]\n";
    cursor = block.end ?? markdown.length;
  }
  return text + markdown.slice(cursor);
}

// Parse Markdown before escaping. Only explicitly tagged fences create diagrams.
export function splitMarkdown(markdown, streaming) {
  const blocks = [];
  let fence = null;
  let start = 0;
  for (const line of markdown.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!line[0]) break;
    const end = line.index + line[0].length;
    const body = line[0].replace(/\r?\n$/, "");
    if (!fence) {
      const previous = blocks.at(-1);
      if (previous?.kind === "svg" && !previous.caption && body.includes("*")) {
        // Accept one optional blank line, with or without a caption prefix.
        const caption = /^ {0,3}\*([^\s*](?:[^*\r\n]*[^\s*])?)\*[ \t]*$/.exec(body);
        if (caption && (line.index === start || /^[ \t]*\r?\n$/.test(markdown.slice(start, line.index)))) {
          previous.caption = caption[1];
          start = end;
          continue;
        }
      }
      const match = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(body);
      if (!match || (match[1][0] === "\x60" && match[2].includes("\x60"))) continue;
      const prose = markdown.slice(start, line.index);
      if (prose.trim()) blocks.push({ kind: "prose", source: prose });
      fence = { start: line.index, marker: match[1], info: match[2].trim() };
      start = end;
    } else {
      const close = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(body);
      // Some responses use the static fence name as the XML closing tag
      // and omit the Markdown delimiter. Keep subsequent prose outside it.
      const svgEnd = fence.info === "svg-render" && /^[ \t]*<\/svg-render>[ \t]*$/i.test(body);
      if (svgEnd) {
        const next = /^ {0,3}(\x60{3,}|~{3,})[ \t]*(?:\r?\n|$)/.exec(markdown.slice(end));
        if (next?.[1].startsWith(fence.marker) || (streaming && !line[0].endsWith("\n"))) continue;
      } else if (!close?.[1].startsWith(fence.marker)) continue;
      if (streaming && [catalog.fences.app, catalog.fences.image].includes(fence.info) && !line[0].endsWith("\n")) continue;
      blocks.push(decode(fence, markdown.slice(start, svgEnd ? end : line.index), "final"));
      if (line[0].endsWith("\n")) blocks.at(-1).end = end;
      start = end;
      fence = null;
    }
  }
  if (fence) {
    blocks.push(decode(fence, markdown.slice(start), streaming ? "drawing" : "incomplete"));
  } else if (start < markdown.length) {
    blocks.push({ kind: "prose", source: markdown.slice(start) });
  }
  return blocks;
}
