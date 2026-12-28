export { splitMarkdown } from "../render/protocol.js";

// Find a complete prefix, never repair a half-written attribute or path.
// The result still has to pass the same XML validator as a final document.
export function previewSource(source, rootOnly = false) {
  source=source.replace(/^(\s*)<native(?=[\s>])/,"$1<svg").replace(/<\/native>\s*$/, "</svg>");
  if (/^\s*<diagram\b/.test(source)) {
    source = source
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<([a-zA-Z]+)\b((?:"[^"]*"|'[^']*'|[^"'<>])*?)(\/?)>/g, (m, tag, attrs, slash) => {
        const fixed = attrs.split(/("[^"]*"|'[^']*')/).map((part, i) =>
          i % 2 ? part : part.replace(/(^|\s)dashed(?=\s|$)/g, '$1dashed="true"')
        ).join("");
        return `<${tag}${fixed}${slash}>`;
      })
      .replace(/<link\b((?:"[^"]*"|'[^']*'|[^"'<>])*?)>(?=\s*<(?!\/link\s*>))/gi,
        (match, attrs) => attrs.trimEnd().endsWith("/") ? match : `<link${attrs}/>`);
  }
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
    if (stack[0] === "diagram" && stack.every(name =>
        ["diagram","row","column","group","grid","strip"].includes(name)) &&
        tag[2] !== "title") {
      end = cursor;
      suffix = stack.slice().reverse().map(name => "</" + name + ">").join("");
    }
    if (stack[0] === "svg" && stack.every((name, n) => !n || name === "g") &&
        !["defs", "title", "desc"].includes(tag[2])) {
      end = cursor;
      suffix = "</g>".repeat(stack.length - 1) + "</svg>";
    }
  }
  // Only expose text after its opening tag is complete. Keep the same
  // validator and image-only rendering path as for a closed label.
  if (stack[0] === "svg" && stack.at(-1) === "text" &&
      stack.slice(1,-1).every(name => name === "g")) {
    const text = source.slice(cursor).split("<",1)[0].replace(/&(?:#x?[\da-f]*|[a-z]*)$/i,"");
    if (text.trim()) return source.slice(0,cursor) + text + "</text>" + "</g>".repeat(stack.length-2) + "</svg>";
  }
  return end ? source.slice(0, end) + suffix : "";
}
