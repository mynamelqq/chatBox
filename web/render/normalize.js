// Only unwrap a complete, matching inner fence. Never extract a substring
// from prose or attempt to complete a truncated program.
export function unwrap(source, language) {
  const text = source.trim();
  const first = text.indexOf("\n"), last = text.lastIndexOf("\n");
  if (first < 0 || first === last) return source;
  const start = /^(\x60{3,}|~{3,})[ \t]*(json|html)?$/i.exec(text.slice(0, first).trim());
  if (!start || (start[2] && start[2].toLowerCase() !== language) ||
      text.slice(last + 1).trim() !== start[1]) return source;
  return text.slice(first + 1, last);
}

// Tokenize strings atomically so comments, commas and quotes inside labels
// or queries survive repair. JSON.parse remains the only data interpreter.
export function readData(source) {
  const text = unwrap(source, "json").trim();
  try { return JSON.parse(text); } catch { /* retry common serialization errors */ }
  const token = /"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|\s+|[A-Za-z_][\w-]*|[^"']/y;
  const out = [];
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match) throw new SyntaxError("字符串未闭合");
    let value = match[0];
    if (!value.trim() || value.startsWith("//") || value.startsWith("/*")) {
      out.push(" ");
      continue;
    }
    if (value.startsWith("'")) {
      value = '"' + value.slice(1,-1).replace(/\\.|"/g, s =>
        s === "\\'" ? "'" : s === '"' ? '\\"' : s) + '"';
    } else if (/^[A-Za-z_]/.test(value) && /^(?:\s*):/.test(text.slice(token.lastIndex))) {
      value = JSON.stringify(value);
    }
    if (value === "]" || value === "}") {
      while (out.at(-1) === " ") out.pop();
      if (out.at(-1) === "," && !["[","{",","].includes(out.at(-2))) out.pop();
    }
    out.push(value);
  }
  return JSON.parse(out.join(""));
}

export const keyword = value => typeof value === "string" ? value.trim().toLowerCase() : value;
export const asList = value => value && typeof value === "object" && !Array.isArray(value) ? [value] : value;
export function numeric(value) {
  if (typeof value !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return value;
  const n = Number(value);
  return Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) ? n : value;
}
