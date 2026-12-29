// DIL 2.0 Two-Phase Deterministic Parser & Fence-less Document Region Splitter.
// Phase A (mode: "streaming"): tolerant parsing with implicit container closing & tail parking.
// Phase B (mode: "committed"): full structural verification & explicit parse diagnostics.
// Also provides exact UTF-16 <-> Unicode codepoint offset conversions for repair spans.

import { DEFAULT_DIL_TAGS, DEFAULT_SVG_TAGS, DEFAULT_SECURITY_LIMITS } from "./catalog.js";

// ---- UTF-16 <-> Unicode Code Point Offset Helpers ----

export function utf16ToCodePoint(text, utf16Index) {
  const clamped = Math.max(0, Math.min(utf16Index, text.length));
  let cp = 0;
  for (let i = 0; i < clamped; i++) {
    const code = text.charCodeAt(i);
    cp += 1;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < clamped) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
  }
  return cp;
}

export function codePointToUtf16(text, cpIndex) {
  let cp = 0;
  let i = 0;
  while (i < text.length && cp < cpIndex) {
    const code = text.charCodeAt(i);
    i += (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length &&
      text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) ? 2 : 1;
    cp += 1;
  }
  return i;
}

// ---- Low-level Balanced Scanners ----

// Scan balanced `{ ... }` starting at `source[start] === "{"`.
// Respects JS string literals, template literals, and comments.
// Returns index right AFTER closing `}`, or -1 if unclosed.
function scanBalancedBrace(source, start) {
  let depth = 0;
  let quote = "";
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") { inBlockComment = false; i++; }
      continue;
    }
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (quote === "`" && ch === "$" && next === "{") {
        // Nested interpolation inside template literal
        const end = scanBalancedBrace(source, i + 1);
        if (end < 0) return -1;
        i = end - 1;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "/") { inLineComment = true; i++; continue; }
    if (ch === "/" && next === "*") { inBlockComment = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

const TAG_NAME_RE = /^[A-Za-z][A-Za-z0-9-]*/;
const ATTR_NAME_RE = /^[A-Za-z_:][A-Za-z0-9_.:-]*/;
const RAW_DIL_TAGS = new Set(["WebApp"]);

function findRawCloseTag(source, from, tag) {
  const re = new RegExp(`</${tag}\\s*>`, "g");
  re.lastIndex = from;
  const match = re.exec(source);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

// Parse an opening JSX tag starting at `source[start] === "<"`.
// Returns { status: "ok" | "incomplete" | "invalid", tag, attrs, selfClosing, end }.
function parseOpeningTag(source, start, allowedTags) {
  if (source[start] !== "<") return { status: "invalid" };
  let i = start + 1;
  const nameMatch = TAG_NAME_RE.exec(source.slice(i));
  if (!nameMatch) return { status: "invalid" };
  const tag = nameMatch[0];
  i += tag.length;

  // In streaming mode, a prefix of an allowed tag right at EOF could still be typing (e.g. `<segm`).
  if (i === source.length) {
    for (const candidate of allowedTags) {
      if (candidate.startsWith(tag)) return { status: "incomplete" };
    }
    return { status: "invalid" };
  }

  if (!allowedTags.has(tag)) return { status: "invalid" };
  // Must be followed by whitespace, `/`, or `>`.
  if (!/[\s/>]/.test(source[i])) return { status: "invalid" };

  const attrs = [];
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) return { status: "incomplete" };

    if (source[i] === ">") {
      return { status: "ok", tag, attrs, selfClosing: false, end: i + 1 };
    }
    if (source[i] === "/") {
      if (i + 1 >= source.length) return { status: "incomplete" };
      if (source[i + 1] === ">") {
        return { status: "ok", tag, attrs, selfClosing: true, end: i + 2 };
      }
      return { status: "invalid" };
    }

    const attrStart = i;
    const attrMatch = ATTR_NAME_RE.exec(source.slice(i));
    if (!attrMatch) return { status: "invalid" };
    const name = attrMatch[0];
    i += name.length;
    while (i < source.length && /\s/.test(source[i])) i++;

    if (i >= source.length) return { status: "incomplete" };
    if (source[i] !== "=") {
      // Boolean shorthand attribute, e.g. `border`, `block`
      attrs.push({ name, kind: "bool", value: true, start: attrStart, end: i });
      continue;
    }

    i++; // consume `=`
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) return { status: "incomplete" };

    if (source[i] === '"' || source[i] === "'") {
      const q = source[i++];
      const valStart = i;
      let val = "";
      let closed = false;
      while (i < source.length) {
        const ch = source[i++];
        if (ch === q) { closed = true; break; }
        val += ch;
      }
      if (!closed) return { status: "incomplete" };
      attrs.push({ name, kind: "string", value: val, start: attrStart, end: i, valueStart: valStart });
    } else if (source[i] === "{") {
      const closeAfter = scanBalancedBrace(source, i);
      if (closeAfter < 0) return { status: "incomplete" };
      const exprCode = source.slice(i + 1, closeAfter - 1).trim();
      attrs.push({ name, kind: "expr", value: exprCode, start: attrStart, end: closeAfter });
      i = closeAfter;
    } else {
      return { status: "invalid" };
    }
  }
  return { status: "incomplete" };
}

function parseClosingTag(source, start) {
  if (source[start] !== "<" || source[start + 1] !== "/") return { status: "invalid" };
  let i = start + 2;
  if (i >= source.length) return { status: "incomplete" };
  const nameMatch = TAG_NAME_RE.exec(source.slice(i));
  if (!nameMatch) return { status: "invalid" };
  const tag = nameMatch[0];
  i += tag.length;
  while (i < source.length && /\s/.test(source[i])) i++;
  if (i >= source.length) return { status: "incomplete" };
  if (source[i] !== ">") return { status: "invalid" };
  return { status: "ok", tag, end: i + 1 };
}

// Parse `{@body ...}`, `{#if ...}`, `{:else if ...}`, `{:else}`, `{/if}`, `{#each ...}`, `{/each}`, `{/* ... */}`
function parseDirective(source, start) {
  if (source[start] !== "{") return { status: "invalid" };
  const next = source[start + 1];
  if (!next) return { status: "incomplete" };
  if (next === "/" && source[start + 2] === "*") {
    const end = source.indexOf("*/}", start + 3);
    if (end < 0) return { status: "incomplete" };
    return { status: "ok", kind: "comment", end: end + 3 };
  }
  if (!["@", "#", ":", "/"].includes(next)) return { status: "invalid" };

  const closeAfter = scanBalancedBrace(source, start);
  if (closeAfter < 0) {
    // Only treat as incomplete directive if it starts like a valid DIL directive keyword.
    const head = source.slice(start + 1, Math.min(source.length, start + 14));
    if (/^(?:@b|@bo|@bod|@body\b|#i|#if\b|#e|#ea|#eac|#each\b|:e|:el|:els|:else\b|\/i|\/if\b|\/e|\/ea|\/eac|\/each\b)/.test(head)) {
      return { status: "incomplete" };
    }
    return { status: "invalid" };
  }
  const inner = source.slice(start + 1, closeAfter - 1).trim();

  if (inner.startsWith("@body")) {
    const rest = inner.slice(5);
    if (rest && !/^\s/.test(rest)) return { status: "invalid" };
    return { status: "ok", kind: "body", code: rest.trim(), end: closeAfter };
  }
  if (/^#if\s+/.test(inner)) {
    return { status: "ok", kind: "if", test: inner.slice(3).trim(), end: closeAfter };
  }
  if (/^:else\s+if\s+/.test(inner)) {
    return { status: "ok", kind: "else-if", test: inner.replace(/^:else\s+if\s+/, "").trim(), end: closeAfter };
  }
  if (/^:else$/.test(inner)) {
    return { status: "ok", kind: "else", end: closeAfter };
  }
  if (/^\/if$/.test(inner)) {
    return { status: "ok", kind: "end-if", end: closeAfter };
  }
  if (/^#each\s+/.test(inner)) {
    const rest = inner.slice(5).trim();
    // Parse `<listExpr> as <item> [, <index>] [(<keyExpr>)]`
    const m = /^([\s\S]+?)\s+as\s+([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?(?:\s*\(([^)]+)\))?$/.exec(rest);
    if (!m) return { status: "invalid" };
    return {
      status: "ok",
      kind: "each",
      listExpr: m[1].trim(),
      itemName: m[2],
      indexName: m[3] || null,
      keyExpr: m[4] ? m[4].trim() : null,
      end: closeAfter,
    };
  }
  if (/^\/each$/.test(inner)) {
    return { status: "ok", kind: "end-each", end: closeAfter };
  }
  return { status: "invalid" };
}

// ---- Phase A & B: Two-Phase DIL AST Parser ----

export function parseDil(source, {
  mode = "committed",
  allowedTags = DEFAULT_DIL_TAGS,
  svgTags = DEFAULT_SVG_TAGS,
  limits = DEFAULT_SECURITY_LIMITS,
} = {}) {
  const streaming = mode === "streaming";
  const diagnostics = [];
  const rootChildren = [];
  let nodeCount = 0;
  let maxDepthObserved = 0;
  let incompleteTail = false;

  if (source.length > limits.maxBytes || (source.length * 3 > limits.maxBytes &&
      new TextEncoder().encode(source).byteLength > limits.maxBytes)) {
    diagnostics.push({
      phase: "parse",
      severity: "error",
      code: "MAX_BYTES_EXCEEDED",
      message: `DIL 源码长度超出上限 (${limits.maxBytes})`,
      start: 0,
      end: source.length,
    });
    return { mode, children: [], diagnostics, incompleteTail: false, nodeCount: 0, maxDepth: 0 };
  }

  // Stack frames represent open containers:
  // - { kind: "root", children: rootChildren, inSvg: false }
  // - { kind: "element", node, children: node.children, inSvg }
  // - { kind: "if", node, children: currentBranchChildren, inSvg }
  // - { kind: "each", node, children: node.children, inSvg }
  const stack = [{ kind: "root", children: rootChildren, inSvg: false }];

  function currentFrame() { return stack[stack.length - 1]; }
  function pushNode(node) {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      diagnostics.push({
        phase: "parse",
        severity: "error",
        code: "MAX_NODES_EXCEEDED",
        message: `DIL 节点数超过安全上限 (${limits.maxNodes})`,
        start: node.start,
        end: node.end,
      });
      return false;
    }
    currentFrame().children.push(node);
    return true;
  }
  function pushFrame(frame) {
    stack.push(frame);
    const depth = stack.length - 1;
    if (depth > maxDepthObserved) maxDepthObserved = depth;
    if (depth > limits.maxDepth) {
      diagnostics.push({
        phase: "parse",
        severity: "error",
        code: "MAX_DEPTH_EXCEEDED",
        message: `DIL 嵌套深度超过安全上限 (${limits.maxDepth})`,
        start: frame.node?.start ?? 0,
        end: frame.node?.end ?? source.length,
      });
      return false;
    }
    return true;
  }

  let textBuf = "";
  let textStart = 0;

  function flushText(endPos) {
    if (!textBuf) return;
    const value = currentFrame().inSvg
      ? textBuf.replace(/&(amp|lt|gt|quot|apos);/g, (_, key) =>
          ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[key])
      : textBuf;
    pushNode({ type: "text", value, start: textStart, end: endPos });
    textBuf = "";
  }

  function appendText(ch, pos) {
    if (!textBuf) textStart = pos;
    textBuf += ch;
  }

  let i = 0;
  let inlineCodeTick = 0; // protect inline backtick spans inside DIL prose!
  let innerFenceChar = "";
  let innerFenceLen = 0;

  while (i < source.length) {
    if (nodeCount > limits.maxNodes || maxDepthObserved > limits.maxDepth) break;
    const ch = source[i];
    const frame = currentFrame();

    // Protect fenced code blocks (``` / ~~~) nested inside non-SVG DIL containers (e.g. inside <card>/<box>).
    if (!frame.inSvg && inlineCodeTick === 0 && (i === 0 || source[i - 1] === "\n")) {
      const lineEnd = source.indexOf("\n", i);
      const rawLine = lineEnd < 0 ? source.slice(i) : source.slice(i, lineEnd);
      const trimmedLine = rawLine.replace(/\r$/, "");
      if (!innerFenceChar) {
        const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(trimmedLine);
        if (fm && !(fm[1][0] === "`" && fm[2].includes("`"))) {
          innerFenceChar = fm[1][0];
          innerFenceLen = fm[1].length;
          const endOfLine = lineEnd < 0 ? source.length : lineEnd + 1;
          for (let k = i; k < endOfLine; k++) appendText(source[k], k);
          i = endOfLine;
          continue;
        }
      } else {
        const closeRe = new RegExp(`^ {0,3}${innerFenceChar === "`" ? "`" : "~"}{${innerFenceLen},}[ \\t]*$`);
        const endOfLine = lineEnd < 0 ? source.length : lineEnd + 1;
        for (let k = i; k < endOfLine; k++) appendText(source[k], k);
        i = endOfLine;
        if (closeRe.test(trimmedLine)) {
          innerFenceChar = "";
          innerFenceLen = 0;
        }
        continue;
      }
    }
    if (innerFenceChar) {
      appendText(ch, i);
      i++;
      continue;
    }

    // Protect inline code spans (`...`) inside non-SVG text
    if (!frame.inSvg && ch === "`") {
      let ticks = 0;
      while (source[i + ticks] === "`") ticks++;
      if (!inlineCodeTick && ticks === 1) {
        const end = source.indexOf("\x60", i + 1);
        if (end > i && source[end + 1] !== "\x60") {
          const span = source.slice(i + 1, end);
          if (!span.includes("\n") && span.includes("{")) {
            flushText(i);
            pushNode({type: "inlineCode", value: span, start: i, end: end + 1});
            i = end + 1;
            continue;
          }
        }
      }
      if (inlineCodeTick === 0) inlineCodeTick = ticks;
      else if (inlineCodeTick === ticks) inlineCodeTick = 0;
      for (let k = 0; k < ticks; k++) appendText("`", i + k);
      i += ticks;
      continue;
    }
    if (inlineCodeTick > 0) {
      if (ch === "\n" && source[i + 1] === "\n") inlineCodeTick = 0;
      appendText(ch, i);
      i++;
      continue;
    }

    if (!frame.inSvg && (ch === "$" || ch === "\\")) {
      const end = advancePastMath(source, i, streaming);
      if (end > i) {
        appendText(source.slice(i, end), i);
        i = end;
        continue;
      }
    }
    if (streaming && ch === "<" && i + 1 === source.length) {
      incompleteTail = true;
      break;
    }
    // Accept only inert typographic tags with no attributes. The Markdown
    // renderer still forbids HTML, and code spans and fences stay literal.
    if (!frame.inSvg && ch === "<") {
      const marker = /^<(\/?)(strong|b|em|i)>|^<br\s*\/?>/i.exec(source.slice(i, i + 12));
      if (marker) {
        const emphasis = marker[2] && /^(strong|b)$/i.test(marker[2]) ? "**" : "*";
        appendText(marker[2] ? emphasis : "  \n", i);
        i += marker[0].length;
        continue;
      }
    }
    // HTML / XML comment: <!-- ... -->
    if (ch === "<" && source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end < 0) {
        if (streaming) {
          incompleteTail = true;
          break;
        }
        diagnostics.push({ phase: "parse", severity: "warning", code: "UNCLOSED_COMMENT", message: "注释未闭合", start: i, end: source.length });
        break;
      }
      flushText(i);
      i = end + 3;
      continue;
    }

    // Directives & Interpolations `{...}`
    if (ch === "{") {
      const dir = parseDirective(source, i);
      if (dir.status === "incomplete") {
        if (streaming) {
          incompleteTail = true;
          break;
        }
        diagnostics.push({ phase: "parse", severity: "error", code: "UNCLOSED_DIRECTIVE", message: "指令大括号未闭合", start: i, end: source.length });
        break;
      }
      if (dir.status === "ok") {
        flushText(i);
        if (dir.kind === "comment") {
          i = dir.end;
          continue;
        }
        if (dir.kind === "body") {
          pushNode({ type: "body", code: dir.code, start: i, end: dir.end });
          i = dir.end;
          continue;
        }
        if (dir.kind === "if") {
          const branchChildren = [];
          const node = {
            type: "if",
            branches: [{ test: dir.test, children: branchChildren, start: i, end: dir.end }],
            elseChildren: null,
            implicitClose: false,
            start: i,
            end: dir.end,
          };
          if (pushNode(node)) {
            pushFrame({ kind: "if", node, children: branchChildren, inSvg: frame.inSvg });
          }
          i = dir.end;
          continue;
        }
        if (dir.kind === "else-if") {
          if (frame.kind === "if" && frame.node.elseChildren === null) {
            const branchChildren = [];
            frame.node.branches.push({ test: dir.test, children: branchChildren, start: i, end: dir.end });
            frame.children = branchChildren;
          } else {
            diagnostics.push({ phase: "parse", severity: "error", code: "UNEXPECTED_ELSE_IF", message: "意外的 {:else if}", start: i, end: dir.end });
          }
          i = dir.end;
          continue;
        }
        if (dir.kind === "else") {
          if (frame.kind === "if" && frame.node.elseChildren === null) {
            const elseChildren = [];
            frame.node.elseChildren = elseChildren;
            frame.children = elseChildren;
          } else {
            diagnostics.push({ phase: "parse", severity: "error", code: "UNEXPECTED_ELSE", message: "意外的 {:else}", start: i, end: dir.end });
          }
          i = dir.end;
          continue;
        }
        if (dir.kind === "end-if" || dir.kind === "end-each") {
          const kind = dir.kind.slice(4);
          if (frame.kind === kind) {
            frame.node.end = dir.end;
            stack.pop();
          } else {
            // A matching ancestor means crossed nesting, not a redundant close.
            const crossed = stack.some(parent => parent.kind === kind);
            diagnostics.push({
              phase: "parse", severity: crossed ? "error" : "warning",
              code: kind === "if" ? "UNMATCHED_END_IF" : "UNMATCHED_END_EACH",
              message: crossed ? `闭合顺序错误 {/${kind}}` : `已忽略多余的 {/${kind}}`,
              start: i, end: dir.end,
            });
          }
          i = dir.end;
          continue;
        }
        if (dir.kind === "each") {
          const children = [];
          const node = {
            type: "each",
            listExpr: dir.listExpr,
            itemName: dir.itemName,
            indexName: dir.indexName,
            keyExpr: dir.keyExpr,
            children,
            implicitClose: false,
            start: i,
            end: dir.end,
          };
          if (pushNode(node)) {
            pushFrame({ kind: "each", node, children, inSvg: frame.inSvg });
          }
          i = dir.end;
          continue;
        }
      }

      // Otherwise treat `{expr}` as inline interpolation ONLY inside a DIL element/control block
      // (or root of a DIL island when non-empty).
      const closeAfter = scanBalancedBrace(source, i);
      if (closeAfter < 0) {
        if (streaming) {
          incompleteTail = true;
          break;
        }
        appendText(ch, i);
        i++;
        continue;
      }
      const exprCode = source.slice(i + 1, closeAfter - 1).trim();
      if (exprCode && stack.length > 1) {
        flushText(i);
        pushNode({ type: "expr", code: exprCode, start: i, end: closeAfter });
        i = closeAfter;
        continue;
      }
      appendText(ch, i);
      i++;
      continue;
    }

    // Closing tag `</tag>`
    if (ch === "<" && source[i + 1] === "/") {
      const close = parseClosingTag(source, i);
      if (close.status === "incomplete") {
        if (streaming) {
          incompleteTail = true;
          break;
        }
        diagnostics.push({ phase: "parse", severity: "error", code: "UNCLOSED_CLOSE_TAG", message: "闭合标签不完整", start: i, end: source.length });
        break;
      }
      if (close.status === "ok") {
        const activeTags = frame.inSvg ? svgTags : allowedTags;
        if (activeTags.has(close.tag)) {
          flushText(i);
          // Find nearest matching element on stack
          let matchIdx = -1;
          for (let s = stack.length - 1; s >= 1; s--) {
            if (stack[s].kind === "element" && stack[s].node.tag === close.tag) {
              matchIdx = s;
              break;
            }
          }
          if (matchIdx >= 1) {
            // Any unclosed inner frames get flagged in committed mode
            while (stack.length - 1 > matchIdx) {
              const unclosed = stack.pop();
              unclosed.node.implicitClose = true;
              unclosed.node.end = i;
              if (!streaming) {
                diagnostics.push({
                  phase: "parse",
                  severity: "error",
                  code: "UNCLOSED_BLOCK",
                  message: `未闭合的 ${unclosed.kind === "element" ? `<${unclosed.node.tag}>` : unclosed.kind}`,
                  start: unclosed.node.start,
                  end: i,
                });
              }
            }
            const matched = stack.pop();
            matched.node.end = close.end;
          } else {
            diagnostics.push({
              phase: "parse",
              severity: "warning",
              code: "UNMATCHED_CLOSE_TAG",
              message: `已忽略多余的闭合标签 </${close.tag}>`,
              start: i,
              end: close.end,
            });
          }
          i = close.end;
          continue;
        }
      }
      appendText(ch, i);
      i++;
      continue;
    }

    // Opening tag `<tag ...>`
    if (ch === "<") {
      const activeTags = frame.inSvg ? svgTags : allowedTags;
      const open = parseOpeningTag(source, i, activeTags);
      if (open.status === "incomplete") {
        if (streaming) {
          incompleteTail = true;
          break;
        }
        diagnostics.push({ phase: "parse", severity: "error", code: "INCOMPLETE_TAG", message: "组件标签未闭合", start: i, end: source.length });
        break;
      }
      if (open.status === "ok") {
        flushText(i);
        if (!frame.inSvg && RAW_DIL_TAGS.has(open.tag) && !open.selfClosing) {
          const close = findRawCloseTag(source, open.end, open.tag);
          const rawEnd = close ? close.start : source.length;
          const rawText = source.slice(open.end, rawEnd);
          const children = rawText ? [{ type: "text", value: rawText, raw: true, start: open.end, end: rawEnd }] : [];
          const node = {
            type: "element",
            tag: open.tag,
            attrs: open.attrs,
            children,
            selfClosing: false,
            implicitClose: !close,
            isSvg: false,
            start: i,
            end: close ? close.end : source.length,
          };
          pushNode(node);
          if (!close && !streaming) {
            diagnostics.push({
              phase: "parse",
              severity: "error",
              code: "UNCLOSED_BLOCK",
              message: `未闭合的 <${open.tag}>`,
              start: i,
              end: source.length,
            });
          }
          i = close ? close.end : source.length;
          continue;
        }
        const isSvg = frame.inSvg || open.tag === "svg";
        const children = [];
        const node = {
          type: "element",
          tag: open.tag,
          attrs: open.attrs,
          children,
          selfClosing: open.selfClosing,
          implicitClose: false,
          isSvg,
          start: i,
          end: open.end,
        };
        const ok = pushNode(node);
        if (ok && !open.selfClosing) {
          pushFrame({ kind: "element", node, children, inSvg: isSvg });
        }
        i = open.end;
        continue;
      }
    }

    appendText(ch, i);
    i++;
  }

  if (!incompleteTail) {
    flushText(i);
  } else {
    // Flush accumulated complete text before the parked incomplete tail.
    flushText(i);
  }

  // Handle remaining open stack frames
  while (stack.length > 1) {
    const unclosed = stack.pop();
    unclosed.node.implicitClose = true;
    unclosed.node.end = i;
    if (!streaming) {
      diagnostics.push({
        phase: "parse",
        severity: "error",
        code: "UNCLOSED_CONTAINER",
        message: `未闭合的 ${unclosed.kind === "element" ? `<${unclosed.node.tag}>` : `{#${unclosed.kind}}`}`,
        start: unclosed.node.start,
        end: i,
      });
    }
  }

  return {
    mode,
    children: rootChildren,
    diagnostics,
    incompleteTail,
    nodeCount,
    maxDepth: maxDepthObserved,
  };
}

// ---- Fence-less Document Splitter (4-layer anti-false-positive boundary) ----
// Splits a non-fenced Markdown segment into alternating `prose` and `dil` blocks.
// Every returned block carries { kind: "prose"|"dil", source, phase, start, end }.

function isLineStart(text, pos) {
  let j = pos - 1;
  while (j >= 0 && pos - j <= 3 && text[j] === " ") j--;
  return j < 0 || text[j] === "\n";
}

function advancePastInlineCode(text, pos) {
  let ticks = 0;
  while (text[pos + ticks] === "`") ticks++;
  const close = text.indexOf("`".repeat(ticks), pos + ticks);
  if (close < 0) return pos + ticks;
  return close + ticks;
}

export function advancePastMath(text, pos, streaming = false) {
  const open = text.slice(pos, pos + 2);
  const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" :
    open === "$$" ? "$$" : text[pos] === "$" ? "$" : null;
  if (!close || text[pos - 1] === "\\") return -1;
  const start = pos + close.length;
  if (close === "$" && /\s/.test(text[start])) return -1;
  const window = text.slice(start, start + 8192 + close.length);
  let at = window.indexOf(close);
  while (at > 0 && window[at - 1] === "\\") at = window.indexOf(close, at + close.length);
  if (at < 0) return streaming && close !== "$" && text.length - start <= 8192 ? text.length : -1;
  if (!at || (close === "$" && (/\s/.test(window[at - 1]) || /\d/.test(window[at + 1])))) return -1;
  return start + at + close.length;
}

// Consume one complete top-level DIL construct starting at `pos`.
// Respects nested fenced code blocks (``` / ~~~) inside DIL containers.
// Returns { status: "ok"|"incomplete"|"invalid", end }.
export function consumeTopLevelDilConstruct(text, pos, streaming, allowedTags = DEFAULT_DIL_TAGS, svgTags = DEFAULT_SVG_TAGS) {
  function skipInnerFenceIfAny(index, fenceState) {
    if (index !== 0 && text[index - 1] !== "\n") return -1;
    const lineEnd = text.indexOf("\n", index);
    const rawLine = (lineEnd < 0 ? text.slice(index) : text.slice(index, lineEnd)).replace(/\r$/, "");
    const nextPos = lineEnd < 0 ? text.length : lineEnd + 1;
    if (!fenceState.char) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine);
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
        fenceState.char = m[1][0];
        fenceState.len = m[1].length;
        return nextPos;
      }
      return -1;
    }
    const closeRe = new RegExp(`^ {0,3}${fenceState.char === "`" ? "`" : "~"}{${fenceState.len},}[ \\t]*$`);
    if (closeRe.test(rawLine)) {
      fenceState.char = "";
      fenceState.len = 0;
    }
    return nextPos;
  }

  if (text[pos] === "{") {
    const dir = parseDirective(text, pos);
    if (dir.status === "invalid") return { status: "invalid" };
    if (dir.status === "incomplete") {
      const recognized = /^\{(?:@body|#if|#each)\b/.test(text.slice(pos, pos + 8));
      return streaming || recognized ? { status: "incomplete", end: text.length } : { status: "invalid" };
    }
    if (dir.kind === "body") return { status: "ok", end: dir.end };
    if (dir.kind !== "if" && dir.kind !== "each") return { status: "invalid" };

    // Balance nested `{#if}/{/if}` or `{#each}/{/each}`
    const stack = [dir.kind];
    let i = dir.end;
    let inlineTick = 0;
    const fenceState = { char: "", len: 0 };
    while (i < text.length && stack.length > 0) {
      if (inlineTick === 0) {
        const afterFence = skipInnerFenceIfAny(i, fenceState);
        if (afterFence >= 0) { i = afterFence; continue; }
      }
      if (fenceState.char) { i++; continue; }
      if (text[i] === "`") {
        let t = 0;
        while (text[i + t] === "`") t++;
        if (inlineTick === 0) inlineTick = t;
        else if (inlineTick === t) inlineTick = 0;
        i += t;
        continue;
      }
      if (inlineTick > 0) {
        if (text[i] === "\n" && text[i + 1] === "\n") inlineTick = 0;
        i++;
        continue;
      }
      if (text[i] === "$" || text[i] === "\\") {
        const end = advancePastMath(text, i, streaming);
        if (end > i) { i = end; continue; }
      }
      if (text[i] === "{") {
        const sub = parseDirective(text, i);
        if (sub.status === "incomplete") return { status: "incomplete", end: text.length };
        if (sub.status === "ok") {
          if (sub.kind === "if" || sub.kind === "each") stack.push(sub.kind);
          else if (sub.kind === "end-if" && stack[stack.length - 1] === "if") stack.pop();
          else if (sub.kind === "end-each" && stack[stack.length - 1] === "each") stack.pop();
          i = sub.end;
          continue;
        }
        const end = scanBalancedBrace(text, i);
        if (end < 0) return { status: "incomplete", end: text.length };
        i = end;
        continue;
      }
      i++;
    }
    return stack.length === 0 ? { status: "ok", end: i } : { status: "incomplete", end: text.length };
  }

  if (text[pos] === "<") {
    const open = parseOpeningTag(text, pos, allowedTags);
    if (open.status === "invalid") return { status: "invalid" };
    if (open.status === "incomplete") {
      const tag = TAG_NAME_RE.exec(text.slice(pos + 1))?.[0];
      return streaming || allowedTags.has(tag) ? { status: "incomplete", end: text.length } : { status: "invalid" };
    }
    if (open.selfClosing) return { status: "ok", end: open.end };
    if (RAW_DIL_TAGS.has(open.tag)) {
      const close = findRawCloseTag(text, open.end, open.tag);
      return close ? { status: "ok", end: close.end } : { status: "incomplete", end: text.length };
    }

    // Track tag nesting until matching closing tag of root `open.tag`
    const stack = [{ tag: open.tag, inSvg: open.tag === "svg" }];
    let i = open.end;
    let inlineTick = 0;
    const fenceState = { char: "", len: 0 };
    while (i < text.length && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top.inSvg && inlineTick === 0) {
        const afterFence = skipInnerFenceIfAny(i, fenceState);
        if (afterFence >= 0) { i = afterFence; continue; }
      }
      if (fenceState.char) { i++; continue; }
      if (!top.inSvg && text[i] === "`") {
        let t = 0;
        while (text[i + t] === "`") t++;
        if (inlineTick === 0) inlineTick = t;
        else if (inlineTick === t) inlineTick = 0;
        i += t;
        continue;
      }
      if (inlineTick > 0) {
        if (text[i] === "\n" && text[i + 1] === "\n") inlineTick = 0;
        i++;
        continue;
      }
      if (!top.inSvg && (text[i] === "$" || text[i] === "\\")) {
        const end = advancePastMath(text, i, streaming);
        if (end > i) { i = end; continue; }
      }
      // Comparisons and tag-looking strings inside expressions are not markup.
      if (text[i] === "{") {
        const end = scanBalancedBrace(text, i);
        if (end < 0) return { status: "incomplete", end: text.length };
        i = end;
        continue;
      }
      if (text[i] === "<" && text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4);
        if (end < 0) return { status: "incomplete", end: text.length };
        i = end + 3;
        continue;
      }
      if (text[i] === "<" && text[i + 1] === "/") {
        const close = parseClosingTag(text, i);
        if (close.status === "incomplete") return { status: "incomplete", end: text.length };
        if (close.status === "ok") {
          const active = top.inSvg ? svgTags : allowedTags;
          if (active.has(close.tag)) {
            let matchIdx = -1;
            for (let s = stack.length - 1; s >= 0; s--) {
              if (stack[s].tag === close.tag) { matchIdx = s; break; }
            }
            if (matchIdx >= 0) stack.length = matchIdx;
            i = close.end;
            continue;
          }
        }
      } else if (text[i] === "<") {
        const active = top.inSvg ? svgTags : allowedTags;
        const sub = parseOpeningTag(text, i, active);
        if (sub.status === "incomplete") return { status: "incomplete", end: text.length };
        if (sub.status === "ok") {
          if (!top.inSvg && RAW_DIL_TAGS.has(sub.tag) && !sub.selfClosing) {
            const close = findRawCloseTag(text, sub.end, sub.tag);
            if (!close) return { status: "incomplete", end: text.length };
            i = close.end;
            continue;
          }
          if (!sub.selfClosing) stack.push({ tag: sub.tag, inSvg: top.inSvg || sub.tag === "svg" });
          i = sub.end;
          continue;
        }
      }
      i++;
    }
    return stack.length === 0 ? { status: "ok", end: i } : { status: "incomplete", end: text.length };
  }
  return { status: "invalid" };
}

// Keep an exact repeated terminator in the preceding DIL region. A lone
// closing token in Markdown is never sufficient to start a region.
export function repeatedCloseEnd(text, end, probe) {
  if (!text.startsWith("</", probe) && !text.startsWith("{/", probe)) return end;
  const close = text[probe] === "<" ? parseClosingTag(text, probe) : parseDirective(text, probe);
  if (close.status !== "ok" || (!close.tag && !["end-if","end-each"].includes(close.kind))) return end;
  return text.endsWith(text.slice(probe, close.end), end) ? close.end : end;
}

export function splitDilRegions(text, streaming = false, {
  baseOffset = 0,
  allowedTags = DEFAULT_DIL_TAGS,
  svgTags = DEFAULT_SVG_TAGS,
} = {}) {
  // Zero-cost fast path for pure Markdown prose without any `<` or `{@` / `{#`.
  if (!text.includes("<") && !text.includes("{@") && !text.includes("{#")) {
    return text.trim() ? [{ kind: "prose", source: text, start: baseOffset, end: baseOffset + text.length }] : [];
  }

  const blocks = [];
  let proseStart = 0;
  let i = 0;

  function emitProse(end) {
    if (end <= proseStart) return;
    const slice = text.slice(proseStart, end);
    if (slice.trim()) {
      blocks.push({ kind: "prose", source: slice, start: baseOffset + proseStart, end: baseOffset + end });
    }
  }

  while (i < text.length) {
    const ch = text[i];

    // Layer 1 protection: inline code spans and LaTeX math
    if (ch === "`") {
      i = advancePastInlineCode(text, i);
      continue;
    }
    if (ch === "$" || ch === "\\") {
      const afterMath = advancePastMath(text, i, streaming);
      if (afterMath > i) { i = afterMath; continue; }
    }

    // Layer 2 protection: top-level DIL triggers only at line start (ignoring indentation).
    if ((ch === "<" || ch === "{") && isLineStart(text, i)) {
      const first = consumeTopLevelDilConstruct(text, i, streaming, allowedTags, svgTags);
      if (first.status !== "invalid") {
        // Group consecutive top-level DIL constructs separated only by whitespace into one island.
        let dilStart = i;
        let dilEnd = first.end;
        let phase = first.status === "ok" ? "final" : (streaming ? "drawing" : "incomplete");

        while (phase === "final") {
          let probe = dilEnd;
          while (probe < text.length && /\s/.test(text[probe])) probe++;
          if (probe >= text.length) break;
          const repeated = repeatedCloseEnd(text, dilEnd, probe);
          if (repeated > dilEnd) { dilEnd = repeated; continue; }
          if ((text[probe] === "<" || text[probe] === "{") && isLineStart(text, probe)) {
            const next = consumeTopLevelDilConstruct(text, probe, streaming, allowedTags, svgTags);
            if (next.status !== "invalid") {
              dilEnd = next.end;
              if (next.status !== "ok") {
                phase = streaming ? "drawing" : "incomplete";
              }
              continue;
            }
          }
          break;
        }

        emitProse(dilStart);
        blocks.push({
          kind: "dil",
          source: text.slice(dilStart, dilEnd),
          phase,
          start: baseOffset + dilStart,
          end: baseOffset + dilEnd,
        });
        proseStart = dilEnd;
        i = dilEnd;
        continue;
      }
    }

    i++;
  }

  emitProse(text.length);
  return blocks;
}
