// DIL 2.0 Transactional Renderer & Keyed VNode Diff Engine.
// Executes a 6-step atomic transaction per update:
//   1. Parse (Streaming AST or Committed AST)
//   2. Compile (L2 AST subset + Dependency Graph)
//   3. Plan (Reactive VNode evaluation with stable nodeId)
//   4. Verify (Node/depth limits + capability checks)
//   5. Commit (Keyed DOM Patch with focus/input preservation; abort on mid-stream error)
//   6. Reconcile (State lifecycle + Telemetry + 3-level diagnostic reporting)

import { effect } from "../vendor/vue-reactivity.js";
import { DEFAULT_DIL_TAGS, DEFAULT_SVG_TAGS, SVG_SHORTHANDS } from "./catalog.js";
import { fitDiagram } from "./connectors.js";
import { compileBodyStatement, compileExpression, createEventInvoker, DilDiagnosticError, evaluateAst } from "./expr.js";
import { parseDil } from "./parser.js";
import { MAX_MOTION_BINDINGS, observeMotion } from "./animation.js";

const movable = new Set(("x y x1 x2 y1 y2 cx cy fx fy r rx ry width height d points transform opacity fill stroke stroke-width stroke-dashoffset fill-opacity stroke-opacity offset stop-color stop-opacity").split(" "));

const SVG_NS = "http://www.w3.org/2000/svg";

export const BUILTIN_SVG_MARKERS = [
  { id: "dil-arrow", stroke: "var(--svg-arrow)", kind: "open" },
  { id: "dil-arrow-muted", stroke: "var(--svg-line)", kind: "open" },
  { id: "dil-arrow-blue", stroke: "var(--svg-arrow-blue)", kind: "open" },
  { id: "dil-arrow-green", stroke: "var(--svg-arrow-green)", kind: "open" },
  { id: "dil-arrow-amber", stroke: "var(--svg-arrow-amber)", kind: "open" },
  { id: "dil-arrow-solid", stroke: "var(--svg-arrow)", kind: "solid" },
  ...["neutral","teal","orange","purple","rose"].map(tone => ({
    id: "dil-arrow-"+tone, stroke: "var(--svg-"+tone+"-accent)", kind: "open",
  })),
];
const builtinRefs = new Set(BUILTIN_SVG_MARKERS.map(m=>"url(#"+m.id+")"));

const shapeTones = new Set(["neutral","blue","green","teal","amber","orange","purple","rose"]);
const enabled = value => value === true || value === "true" || value === "";
const SVG_STYLE_PROPS = new Set([
  "fill", "stroke", "opacity", "fill-opacity", "stroke-opacity", "stroke-width",
  "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "font-size", "font-weight",
  "font-style", "text-anchor", "dominant-baseline", "letter-spacing",
]);

function applySafeSvgStyleString(props, styleText) {
  if (typeof styleText !== "string" || styleText.length > 512) return;
  for (const decl of styleText.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const key = decl.slice(0, colon).trim().toLowerCase();
    let val = decl.slice(colon + 1).trim();
    if (!SVG_STYLE_PROPS.has(key) || !val || val.length > 96) continue;
    if ((key === "font-size" || key === "stroke-width") && /^\d+(?:\.\d+)?px$/i.test(val)) {
      val = val.slice(0, -2);
    }
    props[key] ??= val;
  }
}

function tryCompileQuotedSvgExpr(raw, frames) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 512 || !trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return null;
  try {
    const compiled = compileExpression(inner);
    if (!compiled.deps.length) return null;
    const hasBinding = compiled.deps.some(name =>
      frames.some(frame => (typeof frame.has === "function" ? frame.has(name) : Object.hasOwn(frame, name))));
    return hasBinding ? compiled : null;
  } catch {
    return null;
  }
}

// Expand before connector normalization. The adapter still validates and
// namespaces every attribute, and supplies inherited/default arrow paint.
function expandSvgShorthands(tag, props) {
  const {tone, soft, focus, arrow, center, muted, heading} = props;
  // Never pass the style object or raw CSS string to the SVG DOM.
  if (typeof props.style === "string") applySafeSvgStyleString(props, props.style);
  else if (Number.isFinite(props.style?.opacity)) props.opacity ??= Math.max(0, Math.min(1, props.style.opacity));
  delete props.style;
  const isSoft = enabled(soft);
  const isFocus = enabled(focus);
  if (tag !== "g" && SVG_SHORTHANDS.tone.includes(tag)) {
    if (isFocus) {
      const t = shapeTones.has(tone) ? tone : "blue";
      props.fill ??= `var(--svg-${t}-fill)`;
      props.stroke ??= `var(--svg-${t}-accent)`;
      if (props.strokeWidth == null) props["stroke-width"] ??= "1.8";
    } else if (isSoft) {
      const t = shapeTones.has(tone) ? tone : "neutral";
      props.fill ??= `var(--svg-${t}-soft)`;
      props.stroke ??= `var(--svg-${t}-stroke)`;
      if (props.strokeOpacity == null) props["stroke-opacity"] ??= t === "neutral" ? "0.55" : "0.45";
      if (props.strokeWidth == null) props["stroke-width"] ??= "1.1";
    } else if (shapeTones.has(tone)) {
      props.fill ??= `var(--svg-${tone}-fill)`;
      props.stroke ??= `var(--svg-${tone}-stroke)`;
    }
  }
  if (arrow != null && SVG_SHORTHANDS.arrow.includes(tag) && props.markerEnd == null && props["marker-end"] == null) {
    const marker = enabled(arrow) ? BUILTIN_SVG_MARKERS[0]
      : typeof arrow === "string" && BUILTIN_SVG_MARKERS.find(m =>
        m.id === `dil-arrow-${arrow}` || arrow === "#"+m.id);
    if (marker) props["marker-end"] = `url(#${marker.id})`;
  }
  if (SVG_SHORTHANDS.size.includes(tag) && props.size != null) {
    const size = props.size;
    if (props.fontSize == null && (typeof size === "number" || typeof size === "string")) {
      props["font-size"] ??= size;
    }
    delete props.size;
  }
  if (enabled(heading) && SVG_SHORTHANDS.heading.includes(tag)) {
    if (props.fontSize == null) props["font-size"] ??= "18";
    if (props.fontWeight == null) props["font-weight"] ??= "600";
  }
  if (enabled(center) && SVG_SHORTHANDS.center.includes(tag)) {
    if (props.textAnchor == null) props["text-anchor"] ??= "middle";
    if (props.dominantBaseline == null) props["dominant-baseline"] ??= "central";
  }
  if (enabled(muted) && SVG_SHORTHANDS.muted.includes(tag)) props.fill ??= "var(--muted)";
  delete props.tone;
  delete props.soft;
  delete props.focus;
  delete props.arrow;
  delete props.center;
  delete props.muted;
  delete props.heading;
}

// A diagram can bind its annotations without binding its geometry. Report
// only the unambiguous case; never infer coordinates from variable names.
function fixedDrawing(node) {
  if (node.type === "if" || node.type === "each") return false;
  if (node.type !== "element") return true;
  return !node.attrs.some(attr => attr.kind === "expr") && node.children.every(fixedDrawing);
}

// Keep user keys in a single path segment. Duplicate siblings retain separate
// identities by occurrence, while unique keys can freely reorder.
function siblingKey(counts, kind, value) {
  const segment = kind + ":" + typeof value + ":" + String(value).replaceAll("%", "%25").replaceAll("/", "%2F");
  const n = counts.get(segment) || 0;
  counts.set(segment, n + 1);
  return segment + "%" + n;
}

// SVG puts marker-end on the last vertex of the entire path. Recover only
// disjoint straight connectors. Leave compound drawings and junctions intact.
const coord = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
const sep = "(?:\\s*,\\s*|\\s+)";
const straightLink = new RegExp(
  "^M\\s*(" + coord + ")" + sep + "(" + coord + ")\\s*([LlHhVv])\\s*(" + coord + ")(?:" + sep + "(" + coord + "))?$"
);

function separateLinks(node) {
  const p = node.props;
  if (node.tag !== "path" || node.children.length || p.id != null ||
      p["marker-start"] || p.markerStart || p["marker-mid"] || p.markerMid ||
      !builtinRefs.has(p["marker-end"] ?? p.markerEnd) ||
      typeof p.d !== "string" || p.d.length > 4096) return node;
  const parts = p.d.trim().split(/(?=M)/);
  if (parts.length < 2 || parts.length > 64) return node;
  const links = [];
  for (const part of parts) {
    const match = straightLink.exec(part.trim());
    if (!match) return node;
    const [, x, y, op, a, b] = match;
    const command = op.toUpperCase();
    if ((command === "L") !== (b !== undefined)) return node;
    const relative = op !== command;
    const x2 = command === "V" ? +x : +a + (relative ? +x : 0);
    const y2 = command === "H" ? +y : Number(b ?? a) + (relative ? +y : 0);
    if (![+x, +y, x2, y2].every(Number.isFinite) || (+x === x2 && +y === y2)) return node;
    links.push([[+x, +y], [x2, y2]]);
  }
  // A branch may start midway along a trunk, not just at its endpoint.
  for (const link of links) for (const [x, y] of link) {
    for (const other of links) {
      if (link === other) continue;
      const [[a, b], [c, d]] = other;
      if ((x-a)*(x-c) <= 0 && (y-b)*(y-d) <= 0 && (x-a)*(d-b) === (y-b)*(c-a)) return node;
    }
  }
  return parts.map((d, i) => {
    const key = i ? node.key + "/link:" + i : node.key;
    return { ...node, key, nodeId: key, props: { ...p, d: d.trim() } };
  });
}

// Only infer a shared bus for static, matching arrows between sibling boxes.
// Preserve each tip's clearance and marker, including locally defined markers.
const pair = "(" + coord + ")" + sep + "(" + coord + ")";
const branchPath = new RegExp("^M\\s*" + pair + "\\s*(?:H\\s*(" + coord +
  ")|L\\s*" + pair + "|C\\s*" + pair + sep + pair + sep + pair + ")$");

function routeBranches({props, children}, budget) {
  if (budget <= 0 || props["marker-start"] || props.markerStart || props["marker-mid"] || props.markerMid ||
      props["marker-end"] || props.markerEnd) return 0;
  let added = 0;
  for (const child of children) {
    if (child.tag === "g") added += routeBranches(child, budget - added);
  }
  const boxes = [], paths = [], labels = [];
  for (const node of children) {
    const p = node.props;
    if (!node.tag || node.tag === "defs" || node.tag === "title" || node.tag === "desc") continue;
    if (p.transform || p.transition) return added;
    if (node.tag === "rect") {
      const x = +(p.x ?? 0), y = +(p.y ?? 0), w = +p.width, h = +p.height;
      if (![x,y,w,h].every(Number.isFinite) || w <= 0 || h <= 0) return added;
      boxes.push({x, right:x+w, y, bottom:y+h, cy:y+h/2, h});
    } else if (node.tag === "text") labels.push(p);
    else if (node.tag === "path") paths.push(node);
    else return added;
  }
  if (boxes.length < 3 || paths.length < 2 || paths.length * boxes.length > 65536) return added;
  const groups = new Map();
  for (const node of paths) {
    const p = node.props;
    if (node.children.length || typeof p.d !== "string" || p.d.length > 512 ||
        !/^url\(#[^)]+\)$/.test(p["marker-end"] ?? p.markerEnd) || !p.stroke || p.fill !== "none" ||
        Object.keys(p).some(k => !["d","stroke","stroke-width","strokeWidth","fill","marker-end","markerEnd"].includes(k))) continue;
    const m = branchPath.exec(p.d.trim());
    if (!m) continue;
    const coords = m.slice(1).filter(v => v !== undefined).map(Number);
    if (!coords.every(Number.isFinite)) continue;
    const [x,y,a,b,c,d] = coords;
    const [end,tip] = coords.length === 3 ? [a,y] : coords.slice(-2);
    // Only straighten cubics with horizontal tangents and no backtracking.
    if (end-x < 24 || (coords.length === 8 && !(x <= a && a <= c && c <= end && b === y && d === tip))) continue;
    const from = boxes.filter(r => Math.abs(r.right-x) <= 1 && Math.abs(r.cy-y) < r.h/2);
    const to = boxes.filter(r => r.x >= end && r.x-end <= 12 && Math.abs(r.cy-tip) <= r.h/4);
    if (from.length !== 1 || to.length !== 1) continue;
    if (!groups.has(from[0])) groups.set(from[0], []);
    groups.get(from[0]).push({node, target:to[0], end});
  }
  for (const [source, edges] of groups) {
    if (added >= budget || edges.length < 2) continue;
    edges.sort((a,b) => a.target.y - b.target.y);
    const {node, target} = edges[0], p = node.props;
    const mid = (source.right + target.x)/2;
    if (edges.some(({node:n,target:t,end}, i) => t.x !== target.x || end-mid < 10 ||
        (i && edges[i-1].target.bottom >= t.y) ||
        ["stroke","stroke-width","strokeWidth","marker-end","markerEnd"].some(k => n.props[k] !== p[k]))) continue;
    const top = Math.min(source.cy, target.cy), bottom = Math.max(source.cy, edges.at(-1).target.cy);
    if (boxes.some(r => r.right > source.right && r.x < target.x && r.bottom >= top && r.y <= bottom) ||
        labels.some(t => +t.x > source.right && +t.x < target.x)) continue;
    const key = node.key + "/trunk";
    const trunk = {...p, d:`M${source.right} ${source.cy} H${mid} M${mid} ${top} V${bottom}`};
    delete trunk["marker-end"];
    delete trunk.markerEnd;
    children.splice(children.indexOf(node), 0, {...node, key, nodeId:key, props:trunk});
    for (const edge of edges) edge.node.props.d = `M${mid} ${edge.target.cy} H${edge.end}`;
    added++;
  }
  return added;
}

// Evaluate an AST into a lightweight VNode tree with deterministic stable nodeIds.
export function evaluateAstToVNodes(astChildren, runtime, {
  scopeId = "root",
  localFrames = [],
  pathPrefix = "r",
  limits = runtime.limits,
  onRuntimeError = null,
} = {}) {
  let producedNodes = 0;
  const activeWidgetKeys = new Set();
  const drawings = [];
  const bindings = [];
  function bind(read, clocks, name) {
    if (bindings.length >= MAX_MOTION_BINDINGS) throw new DilDiagnosticError("runtime","ANIMATION_LIMIT","单块动态绑定超过 " + MAX_MOTION_BINDINGS + " 个");
    const binding = { read, clocks, name };
    bindings.push(binding);
    return binding;
  }

  function nextFrameStack(currScopeId, extras) {
    return [runtime.buildScopeFrame(currScopeId), ...extras];
  }

  // Bind only data references in inline code. Never execute example statements,
  // setters or arbitrary calls. Preserve literal braces for unbound examples.
  function inlineCode(value, frames) {
    const content = value.replace(/\{([^{}\n]{1,256})\}/g, (literal, code) => {
      try {
        const {ast, deps} = compileExpression(code);
        const reference = node => node.type === "Identifier" ||
          (node.type === "MemberExpression" && (!node.computed || node.property.type === "Literal") && reference(node.object));
        const json = ast.type === "CallExpression" && ast.callee.type === "MemberExpression" &&
          !ast.callee.computed && ast.callee.object.name === "JSON" && ast.callee.property.name === "stringify" &&
          ast.arguments.length === 1 && reference(ast.arguments[0]);
        if ((!reference(ast) && !json) || !deps.length) return literal;
        const data = evaluateAst(ast, frames, {limits, allowSideEffects:false});
        return ["string","number","boolean"].includes(typeof data) ? String(data).replace(/[\r\n]/g, " ") : literal;
      } catch { return literal; }
    });
    if (content.includes("\x60")) return "\x60" + value + "\x60";
    return "\x60" + content + "\x60";
  }

  function evalNodes(nodes, currScopeId, extras, prefix, depth, groupTone) {
    if (depth > limits.maxDepth) {
      throw new DilDiagnosticError("runtime", "MAX_DEPTH_EXCEEDED", `渲染嵌套深度超过安全上限 (${limits.maxDepth})`);
    }
    const out = [];
    const tagOrdinals = new Map();
    let i = 0;

    while (i < nodes.length) {
      const node = nodes[i];
      if (node.type === "body") {
        i++;
        continue;
      }

      if (node.type === "text" && node.raw) {
        out.push({ vtype: "text", key: `${prefix}/raw:${i}`, text: node.value, raw: true });
        i++;
        continue;
      }

      // Coalesce contiguous text + inline {expr} nodes (outside SVG) so inline Markdown
      // like `**{count} 对**` evaluates cleanly to `**3 对**` before Markdown formatting!
      if (["text","expr","inlineCode"].includes(node.type) && !prefix.includes("/svg:")) {
        let combined = "";
        let hasExpr = false;
        const parts = [], clocks = new Set();
        const startIdx = i;
        while (i < nodes.length && ["text","expr","inlineCode"].includes(nodes[i].type)) {
          const cur = nodes[i];
          if (cur.type === "inlineCode") {
            const code = inlineCode(cur.value, nextFrameStack(currScopeId, extras));
            parts.push(code);
            combined += code;
          } else if (cur.type === "text") {
            parts.push(cur.value);
            combined += cur.value;
          } else {
            hasExpr = true;
            const compiled = compileExpression(cur.code);
            const frames = nextFrameStack(currScopeId, extras);
            const read = () => String(evaluateAst(compiled.ast, frames, {limits, allowSideEffects:false}) ?? "");
            const sample = runtime.captureMotion(read);
            for (const clock of sample.clocks) clocks.add(clock);
            parts.push(sample.clocks.size ? read : sample.value);
            combined += sample.value;
          }
          i++;
        }
        if (clocks.size || combined.trim() || (hasExpr && combined !== "")) {
          producedNodes += 1;
          if (producedNodes > limits.maxNodes) {
            throw new DilDiagnosticError("runtime", "MAX_NODES_EXCEEDED", "渲染节点总数超过安全上限");
          }
          out.push({
            vtype: "markdown",
            motion: clocks.size ? [bind(() => parts.map(p => typeof p === "function" ? p() : p).join(""), clocks, null)] : null,
            key: `${prefix}/md:${startIdx}`,
            text: combined,
            scopeId: currScopeId,
          });
        }
        continue;
      }

      // Inside SVG, emit plain text VNodes (no Markdown parsing).
      if (node.type === "text" || node.type === "expr") {
        let combined = "";
        const parts = [], clocks = new Set();
        const startIdx = i;
        while (i < nodes.length && (nodes[i].type === "text" || nodes[i].type === "expr")) {
          const cur = nodes[i];
          if (cur.type === "text") { combined += cur.value; parts.push(cur.value); }
          else {
            const compiled = compileExpression(cur.code);
            const frames = nextFrameStack(currScopeId, extras);
            const read = () => evaluateAst(compiled.ast, frames, { limits });
            const sampled = runtime.captureMotion(read);
            const val = sampled.value;
            for (const c of sampled.clocks) clocks.add(c);
            // Braced lists of unbound symbols also parse as JS comma expressions.
            // Preserve the label only when no symbol resolves to a binding or global.
            const literal = val === undefined && compiled.ast.type === "SequenceExpression" &&
              compiled.ast.expressions.every(expr => expr.type === "Identifier" &&
                compiled.deps.includes(expr.name) && !frames.some(frame =>
                  typeof frame.has === "function" ? frame.has(expr.name) : Object.hasOwn(frame, expr.name)));
            const part = literal ? "{ " + compiled.source + " }" : String(val ?? "");
            combined += part;
            parts.push(sampled.clocks.size ? read : part);
          }
          i++;
        }
        if (combined || clocks.size) {
          if (++producedNodes > limits.maxNodes) {
            throw new DilDiagnosticError("runtime", "MAX_NODES_EXCEEDED", "渲染节点总数超过安全上限");
          }
          const motion = clocks.size ? [bind(()=>parts.map(p=>typeof p==="function"?p():p).join(""), clocks, null)] : null;
          out.push({ vtype: "text", key: `${prefix}/t:${startIdx}`, text: combined, isSvg: true, motion });
        }
        continue;
      }

      if (node.type === "if") {
        const ord = (tagOrdinals.get("#if") || 0) + 1;
        tagOrdinals.set("#if", ord);
        let matched = false;
        for (let b = 0; b < node.branches.length; b++) {
          const branch = node.branches[b];
          const compiled = compileExpression(branch.test);
          const truthy = evaluateAst(compiled.ast, nextFrameStack(currScopeId, extras), {
            limits,
            allowSideEffects: false,
          });
          if (truthy) {
            matched = true;
            out.push(...evalNodes(branch.children, currScopeId, extras, `${prefix}/if${ord}:b${b}`, depth + 1, groupTone));
            break;
          }
        }
        if (!matched && node.elseChildren) {
          out.push(...evalNodes(node.elseChildren, currScopeId, extras, `${prefix}/if${ord}:else`, depth + 1, groupTone));
        }
        i++;
        continue;
      }

      if (node.type === "each") {
        const ord = (tagOrdinals.get("#each") || 0) + 1;
        tagOrdinals.set("#each", ord);
        const compiledList = compileExpression(node.listExpr);
        const listVal = evaluateAst(compiledList.ast, nextFrameStack(currScopeId, extras), {
          limits,
          allowSideEffects: false,
        });
        if (Array.isArray(listVal)) {
          const count = Math.min(listVal.length, limits.maxArrayItems);
          const compiledKey = node.keyExpr ? compileExpression(node.keyExpr) : null;
          for (let idx = 0; idx < count; idx++) {
            const itemFrame = Object.create(null);
            itemFrame[node.itemName] = listVal[idx];
            if (node.indexName) itemFrame[node.indexName] = idx;
            const itemExtras = [...extras, itemFrame];
            let itemKey = idx;
            if (compiledKey) {
              const kv = evaluateAst(compiledKey.ast, nextFrameStack(currScopeId, itemExtras), {
                limits,
                allowSideEffects: false,
              });
              if (kv !== null && kv !== undefined) itemKey = kv;
            }
            const segment = siblingKey(tagOrdinals, "each" + ord, itemKey);
            out.push(...evalNodes(node.children, currScopeId, itemExtras, prefix + "/" + segment, depth + 1, groupTone));
          }
        }
        i++;
        continue;
      }

      if (node.type === "element") {
        producedNodes += 1;
        if (producedNodes > limits.maxNodes) {
          throw new DilDiagnosticError("runtime", "MAX_NODES_EXCEEDED", "渲染节点总数超过安全上限");
        }
        const props = Object.create(null);
        const motion = [];
        const frames = nextFrameStack(currScopeId, extras);
        for (const attr of node.attrs) {
          if (attr.kind === "bool" || attr.kind === "string") {
            if (attr.name === "onClick" || attr.name === "onChange") {
              throw new DilDiagnosticError("compile", "INVALID_HANDLER", "事件处理函数需要使用表达式：" + attr.name);
            }
            const quotedExpr = node.isSvg && attr.kind === "string"
              ? tryCompileQuotedSvgExpr(attr.value, frames) : null;
            if (quotedExpr) {
              const read = () => evaluateAst(quotedExpr.ast, frames, { limits, allowSideEffects: false });
              const sample = movable.has(attr.name) ? runtime.captureMotion(read) : null;
              if (sample?.clocks.size) motion.push(bind(read, sample.clocks, attr.name));
              props[attr.name] = sample ? sample.value : read();
            } else {
              props[attr.name] = attr.value;
            }
          } else if (attr.kind === "expr") {
            const compiled = compileExpression(attr.value);
            const read = () => evaluateAst(compiled.ast, frames, { limits, allowSideEffects: false });
            const animated = node.isSvg ? movable.has(attr.name) :
              (attr.name === "style" && ["text","caption","title","box","row","col","card"].includes(node.tag)) ||
              (node.tag === "progress" && ["value","max","label"].includes(attr.name)) ||
              (node.tag === "metric" && ["value","delta","label"].includes(attr.name));
            const sample = animated ? runtime.captureMotion(read) : null;
            if (sample?.clocks.size) motion.push(bind(read,sample.clocks,attr.name));
            const val = sample ? sample.value : read();
            if (attr.name === "onClick" || attr.name === "onChange") {
              props[attr.name] = val
                ? createEventInvoker(val, { limits, onError: onRuntimeError })
                : null;
            } else {
              props[attr.name] = val;
            }
          }
        }

        const childGroup = node.isSvg && node.tag === "g"
          ? (() => {
              const own = props.tone != null || props.soft != null || props.focus != null;
              if (own) return {
                tone: props.tone ?? groupTone?.tone,
                soft: props.soft ?? (props.focus != null ? undefined : groupTone?.soft),
                focus: props.focus ?? (props.soft != null ? undefined : groupTone?.focus),
              };
              return props.fill == null && props.stroke == null ? groupTone : undefined;
            })()
          : undefined;
        if (node.isSvg) {
          if (groupTone && props.fill == null && props.stroke == null) {
            if (groupTone.tone != null) props.tone ??= groupTone.tone;
            if (props.focus == null && groupTone.soft != null) props.soft ??= groupTone.soft;
            if (props.soft == null && groupTone.focus != null) props.focus ??= groupTone.focus;
          }
          expandSvgShorthands(node.tag, props);
        }
        const ord = (tagOrdinals.get(node.tag) || 0) + 1;
        tagOrdinals.set(node.tag, ord);
        const nodeId = props.key != null
          ? prefix + "/" + siblingKey(tagOrdinals, node.tag + "#", props.key)
          : `${prefix}/${node.tag}:${ord}`;

        // `<scope id="...">` establishes an isolated child scope for its subtree.
        let childScopeId = currScopeId;
        if (node.tag === "scope") {
          childScopeId = node.resolvedScope ?? (props.id ? String(props.id) : `scope:${nodeId}`);
          runtime.ensureScope(childScopeId, currScopeId);
        }

        const childPrefix = node.isSvg ? `${nodeId}/svg:${node.tag}` : nodeId;
        const children = evalNodes(node.children, childScopeId, extras, childPrefix, depth + 1, childGroup);

        if (["tabs", "accordion-item", "slider", "checkbox", "switch", "input", "select", "segmented-control", "radio-group"].includes(node.tag)) {
          activeWidgetKeys.add(nodeId);
        }

        const fixed = node.tag === "svg" && !node.implicitClose && fixedDrawing(node);
        if (node.tag === "svg") drawings.push({ props, children, fixed });
        out.push({
          vtype: "element",
          tag: node.tag,
          key: nodeId,
          nodeId,
          scopeId: childScopeId,
          isSvg: Boolean(node.isSvg),
          motion,
          transitions: node.isSvg && props.transition ? bindings : null,
          fixedDrawing: fixed,
          props,
          children,
          implicitClose: Boolean(node.implicitClose),
        });
        i++;
        continue;
      }

      i++;
    }
    return out;
  }

  const vnodes = runtime.motionPass(()=>evalNodes(astChildren, scopeId, localFrames, pathPrefix, 0));
  function hasMarkers(nodes) {
    return nodes.some(n => n.tag === "marker" || (n.children && hasMarkers(n.children)));
  }
  // Faded alternative diagrams still obscure the active one. Only resolve
  // untransformed sibling layers with conflicting labels at identical anchors.
  function separateAlternatives(children) {
    const labels = new Map();
    for (const layer of children) {
      if (layer.tag !== "g" || layer.props.transform || layer.motion?.length ||
          layer.props.opacity == null || !layer.props.transition) continue;
      const alpha = Number(layer.props.opacity);
      if (!(alpha > 0 && alpha <= 1)) continue;
      for (const label of layer.children) {
        if (label.tag !== "text" || label.props.transform || label.motion?.length) continue;
        const {x,y} = label.props;
        if (x == null || y == null || label.children.length !== 1) continue;
        const text = label.children[0].text?.trim();
        if (!text || label.children[0].motion?.length) continue;
        const key = JSON.stringify([x,y]);
        const prior = labels.get(key);
        if (prior && prior.text !== text && prior.layer !== layer &&
            Math.max(alpha, prior.alpha) === 1 && Math.min(alpha, prior.alpha) < 1) {
          (alpha < 1 ? layer : prior.layer).props.opacity = 0;
        }
        if (!prior || prior.alpha < alpha) labels.set(key, {layer,alpha,text});
      }
    }
  }
  // Snap nearly centered static labels to cells only when an entire row
  // matches a set of full-height vertical dividers, one label per cell.
  function alignCellLabels(children) {
    const coordinate = value => typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    const rows = new Map();
    for (const node of children) {
      if (node.tag !== "g" || node.props.transform || node.props["text-anchor"] !== "middle") continue;
      const labels = node.children.filter(c => c.tag === "text");
      if (labels.length < 2 || labels.some(c => c.props.transform || c.motion?.length ||
          c.props.textAnchor || c.props["text-anchor"] || c.props.y !== labels[0].props.y)) continue;
      rows.set(coordinate(labels[0].props.y), labels);
    }
    if (!rows.size) return;
    const cells = new Map();
    for (const node of children) {
      if (node.props?.transform || node.motion?.length) continue;
      if (node.tag === "rect") {
        const {x=0,y=0,width,height} = node.props;
        const mid = coordinate(y) + coordinate(height)/2;
        if (rows.has(mid)) cells.set(mid, {left:coordinate(x),right:coordinate(x) + coordinate(width),top:coordinate(y)});
      }
    }
    for (const node of children) {
      if (node.tag !== "path" || node.props.transform || node.motion?.length || typeof node.props.d !== "string") continue;
      const d = node.props.d;
      const cuts = [...d.matchAll(/M\s*([-\d.]+)[ ,]+([-\d.]+)\s*V\s*([-\d.]+)/g)];
      if (!cuts.length || cuts.map(m=>m[0]).join("").replace(/\s/g,"") !== d.replace(/\s/g,"")) continue;
      const mid = (+cuts[0][2] + +cuts[0][3])/2;
      const box = cells.get(mid), labels = rows.get(mid);
      if (!box || cuts.length + 1 !== labels.length ||
          cuts.some(m => +m[2] !== box.top || +m[3] !== 2*mid-box.top)) continue;
      const edges = [box.left, ...cuts.map(m=>+m[1]), box.right];
      const centers = labels.map((_,i)=>(edges[i]+edges[i+1])/2);
      if (labels.every((label,i)=>Math.abs(coordinate(label.props.x)-centers[i]) < (edges[i+1]-edges[i])*0.15)) {
        labels.forEach((label,i)=>{ label.props.x = centers[i]; });
      }
    }
  }
  function normalize({ props, children }) {
    alignCellLabels(children);
    separateAlternatives(children);
    if (props["marker-start"] || props.markerStart || props["marker-mid"] || props.markerMid) return;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.tag === "g") normalize(child);
      if (child.tag !== "path" || child.motion?.length || producedNodes >= limits.maxNodes) continue;
      const split = separateLinks(child);
      if (!Array.isArray(split) || producedNodes + split.length - 1 > limits.maxNodes) continue;
      producedNodes += split.length - 1;
      children.splice(i, 1, ...split);
    }
  }
  // Custom markers can shadow a built-in id. Keep their original SVG semantics.
  for (const drawing of drawings) {
    const custom = hasMarkers(drawing.children);
    if (!custom) normalize(drawing);
    if (drawing.fixed) fitDiagram(drawing, custom, builtinRefs);
    if (drawing.fixed) producedNodes += routeBranches(drawing, limits.maxNodes - producedNodes);
  }
  return { vnodes, producedNodes, activeWidgetKeys, bindings };
}

// Collect all top-level and nested `<scope>` `{@body ...}` declarations grouped by scopeId.
export function collectScopedBodyDecls(astChildren, rootScopeId = "root", blockId = "r", runtime = null) {
  const byScope = new Map();
  function add(scopeId, decls) {
    if (!byScope.has(scopeId)) byScope.set(scopeId, []);
    byScope.get(scopeId).push(...decls);
  }
  function walk(nodes, scopeId, prefix) {
    const ordinals = new Map();
    for (const node of nodes) {
      if (node.type === "body") {
        const decls = compileBodyStatement(node.code);
        add(scopeId, decls);
      } else if (node.type === "if") {
        node.branches.forEach((branch, i) => walk(branch.children, scopeId, `${prefix}/if:${node.start}:${i}`));
        if (node.elseChildren) walk(node.elseChildren, scopeId, `${prefix}/else:${node.start}`);
      } else if (node.type === "each") {
        walk(node.children, scopeId, `${prefix}/each:${node.start}`);
      } else if (node.type === "element") {
        let nextScope = scopeId;
        const ord = (ordinals.get(node.tag) || 0) + 1;
        ordinals.set(node.tag, ord);
        const nodeId = `${prefix}/${node.tag}:${ord}`;
        if (node.tag === "scope") {
          const idAttr = node.attrs.find(a => a.name === "id" && a.kind === "string");
          nextScope = idAttr?.value || `scope:${nodeId}`;
          node.resolvedScope = nextScope;
          runtime?.ensureScope(nextScope, scopeId);
        }
        walk(node.children, nextScope, nodeId);
      }
    }
  }
  walk(astChildren, rootScopeId, blockId);
  return byScope;
}

// ---- Keyed DOM Diff & Patch Engine ----
// `adapter` maps each VNode to a real DOM node (or updates it in-place) so DOM elements,
// active inputs, sliders, loaded images, and ECharts instances are reused seamlessly.

function disposeTree(node) {
  if (node.__dilDispose) node.__dilDispose();
  else for (const child of Array.from(node.childNodes || [])) disposeTree(child);
}

export function patchVNodeList(container, nextVNodes, adapter, telemetry = null) {
  const prevMap = new Map();
  for (const child of Array.from(container.childNodes)) {
    if (child.__dilKey) prevMap.set(child.__dilKey, child);
  }

  let reused = 0;
  const nextDomNodes = [];

  for (const vnode of nextVNodes) {
    const existing = prevMap.get(vnode.key);
    let dom;
    if (existing && existing.__dilType === (vnode.vtype === "element" ? vnode.tag : vnode.vtype)) {
      prevMap.delete(vnode.key);
      dom = adapter.update(existing, vnode, (subContainer, subChildren) => {
        patchVNodeList(subContainer, subChildren, adapter, telemetry);
      });
      reused += 1;
    } else {
      dom = adapter.create(vnode, (subContainer, subChildren) => {
        patchVNodeList(subContainer, subChildren, adapter, telemetry);
      });
      dom.__dilKey = vnode.key;
      dom.__dilType = vnode.vtype === "element" ? vnode.tag : vnode.vtype;
    }
    if (vnode.isSvg || vnode.motion?.length || vnode.props?.style || dom.__dilStyled) adapter.bindMotion?.(dom,vnode);
    nextDomNodes.push(dom);
  }

  // Dispose removed nodes cleanly (cleans up ECharts, ResizeObservers, AbortControllers).
  for (const stale of prevMap.values()) {
    disposeTree(stale);
    stale.remove();
  }

  // Minimal DOM moves preserving focus & slider drag!
  for (let i = 0; i < nextDomNodes.length; i++) {
    const desired = nextDomNodes[i];
    const current = container.childNodes[i];
    if (current === desired) continue;
    if (desired.parentNode === container && container.moveBefore) container.moveBefore(desired, current ?? null);
    else if (current) container.insertBefore(desired, current);
    else container.appendChild(desired);
  }

  // Remove any leftover unmanaged nodes
  while (container.childNodes.length > nextDomNodes.length) {
    const last = container.lastChild;
    disposeTree(last);
    last.remove();
  }

  telemetry?.recordDomPatch(nextVNodes.length, reused);
  return { total: nextVNodes.length, reused };
}

// ---- Transactional DIL Block Controller ----
// Can run headless (in Node unit tests with a custom adapter) or mounted in browser Shadow DOM.

export function createTransactionalDilController({
  blockId,
  mountContainer,
  runtime,
  adapter,
  allowedTags = DEFAULT_DIL_TAGS,
  svgTags = DEFAULT_SVG_TAGS,
  onDiagnostic = null,
  onCommit = null,
}) {
  let currentAst = null;
  let stopEffect = null;
  let committedSource = null;
  let lastPhase = null;
  let lastMode = null;
  let syncing = false;
  let lastError = null;
  let destroyed = false;
  let stopMotion = null;

  function now() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  function clearEffect() {
    if (stopEffect) {
      stopEffect();
      stopEffect = null;
    }
  }

  function renderVNodesReactive(ast, committed) {
    let initialError = null;
    const runner = effect(() => {
      if (destroyed || syncing) return;
      const t0 = now();
      let plan;
      try {
        plan = evaluateAstToVNodes(ast.children, runtime, {
          scopeId: "root",
          pathPrefix: blockId,
          limits: runtime.limits,
          onRuntimeError(err) {
            runtime.telemetry.recordFailure(err);
            onDiagnostic?.({
              phase: err.phase || "runtime",
              code: err.code || "RUNTIME_ERROR",
              message: err.message,
            });
          },
        });
      } catch (err) {
        initialError = err;
        runtime.telemetry.recordFailure(err);
        if (committed) {
          onDiagnostic?.({
            phase: err.phase || "runtime",
            code: err.code || "RUNTIME_ERROR",
            message: err.message,
          });
        }
        return;
      }

      const patchResult = patchVNodeList(mountContainer, plan.vnodes, adapter, runtime.telemetry);
      stopMotion?.();
      stopMotion = observeMotion(mountContainer,plan.bindings,runtime,err=>{
        runtime.telemetry.recordFailure(err);
        onDiagnostic?.({phase:"runtime",code:err.code || "ANIMATION_ERROR",message:err.message});
      });
      if (committed && !lastError) onDiagnostic?.(ast.diagnostics.find(d => d.severity === "error") ?? null);
      runtime.markWidgetStatesLifecycle(blockId, plan.activeWidgetKeys);
      runtime.telemetry.recordPatch(now() - t0);
      if (plan.vnodes.length > 0) {
        runtime.telemetry.markVisualPaint();
        if (hasInteractiveVNode(plan.vnodes)) runtime.telemetry.markInteractivePaint();
      }
      onCommit?.(patchResult, committed);
    });
    const stopCandidate = runtime.registerEffect(runner);
    if (initialError && stopEffect) {
      stopCandidate();
      return initialError;
    }
    clearEffect();
    stopEffect = stopCandidate;
    return initialError;
  }

  function update(source, { phase = "final", streaming = false } = {}) {
    if (destroyed) return { committed: false, aborted: true };
    const mode = streaming || phase === "drawing" ? "streaming" : "committed";
    if (!lastError && source === committedSource && phase === lastPhase && mode === lastMode) {
      return { committed: true, unchanged: true };
    }

    // Step 1: Parse
    const tParse = now();
    const ast = parseDil(source, {
      mode,
      allowedTags,
      svgTags,
      limits: runtime.limits,
    });
    runtime.telemetry.recordParse(now() - tParse);

    const fatalParse = ast.diagnostics.filter(d => d.severity === "error");
    const limitError = fatalParse.find(d => d.code.startsWith("MAX_"));
    if (limitError || (fatalParse.length > 0 && mode === "streaming")) {
      if (limitError && mode === "committed") {
        lastError = limitError;
        onDiagnostic?.(limitError);
      }
      // Abort transaction mid-stream: keep previous committed DOM intact!
      runtime.telemetry.recordTransaction(false);
      return { committed: false, aborted: true, diagnostics: fatalParse };
    }

    // Step 2: Compile & sync @body scopes + explicit dependency graph
    const tCompile = now();
    try {
      const scopedDecls = collectScopedBodyDecls(ast.children, "root", blockId, runtime);
      syncing = true;
      // Keep the previous frame interactive if new declarations break evaluation.
      const verify = stopEffect
        ? () => evaluateAstToVNodes(ast.children, runtime, { pathPrefix: blockId })
        : null;
      runtime.syncBlock(blockId, scopedDecls, mode === "committed", verify);
    } catch (err) {
      runtime.telemetry.recordCompile(now() - tCompile);
      runtime.telemetry.recordTransaction(false);
      lastError = err;
      if (mode === "committed") {
        onDiagnostic?.({
          phase: err.phase || "compile",
          code: err.code || "COMPILE_ERROR",
          message: err.message,
        });
      }
      return { committed: false, aborted: true, error: err };
    } finally {
      syncing = false;
    }
    runtime.telemetry.recordCompile(now() - tCompile);

    // Step 3-6: Plan -> Verify -> Commit -> Reconcile
    lastError = null;
    const error = renderVNodesReactive(ast, mode === "committed");
    if (error) {
      lastError = error;
      runtime.telemetry.recordTransaction(false);
      return { committed: false, aborted: true, error };
    }
    currentAst = ast;
    committedSource = source;
    lastPhase = phase;
    lastMode = mode;
    lastError = null;
    runtime.telemetry.recordTransaction(true);

    return { committed: true, ast, diagnostics: ast.diagnostics };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopMotion?.();
    clearEffect();
    runtime.syncBlock(blockId, new Map(), true);
    runtime.markWidgetStatesLifecycle(blockId, null);
    for (const child of Array.from(mountContainer.childNodes || [])) {
      disposeTree(child);
      child.remove?.();
    }
  }

  return {
    update,
    destroy,
    getAst: () => currentAst,
    getLastError: () => lastError,
  };
}

function hasInteractiveVNode(vnodes) {
  for (const v of vnodes) {
    if (v.vtype === "element") {
      if (["slider", "segmented-control", "radio-group", "checkbox", "switch", "button", "input", "select", "tabs", "accordion", "WebApp"].includes(v.tag)) {
        return true;
      }
      if (v.children?.length && hasInteractiveVNode(v.children)) return true;
    }
  }
  return false;
}

export { SVG_NS };
