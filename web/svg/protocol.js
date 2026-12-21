// A decoder returns {kind, source, phase, state}. A future SVG + JSON
// dialect can supply a separate state object, never mixed into XML.
const decoders = new Map([
  ["svg-render", (source, phase) => ({ kind: "svg", source, phase, state: null })],
]);

function decode(fence, source, phase) {
  const decoder = decoders.get(fence.info);
  return decoder ? decoder(source, phase) : { kind: "code", source, phase };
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
      if (line.index > start) blocks.push({ kind: "prose", source: markdown.slice(start, line.index) });
      fence = { marker: match[1], info: match[2].trim() };
      start = end;
    } else {
      const close = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(body);
      if (!close || !close[1].startsWith(fence.marker)) continue;
      blocks.push(decode(fence, markdown.slice(start, line.index), "final"));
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

// Find a complete prefix, never repair a half-written attribute or path.
// The result still has to pass the same XML validator as a final document.
export function previewSource(source, rootOnly = false) {
  const stack = [];
  let cursor = 0;
  let end = 0;
  let suffix = "";
  while (cursor < source.length) {
    const start = source.indexOf("<", cursor);
    if (start < 0) break;
    if (source.startsWith("<!--", start)) {
      const stop = source.indexOf("-->", start + 4);
      if (stop < 0) break;
      cursor = stop + 3;
      continue;
    }
    let quote = "";
    let i = start + 1;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (i === source.length) break;
    const tag = /^<(\/?)([a-zA-Z]+)(?=[\s/>])/.exec(source.slice(start, i + 1));
    if (!tag) break;
    cursor = i + 1;
    if (tag[1]) {
      if (stack.pop() !== tag[2]) break;
      if (!stack.length) return source.slice(0, cursor);
    } else if (source[i - 1] !== "/") {
      stack.push(tag[2]);
      if (rootOnly && stack.length === 1) {
        return tag[2] === "svg" ? source.slice(0, cursor) + "</svg>" : "";
      }
      if (stack.length > 32) break;
      continue;
    }
    if (stack[0] === "svg" && stack.every((name, n) => !n || name === "g") &&
        !["defs", "title", "desc"].includes(tag[2])) {
      end = cursor;
      suffix = "</g>".repeat(stack.length - 1) + "</svg>";
    }
  }
  return end ? source.slice(0, end) + suffix : "";
}
