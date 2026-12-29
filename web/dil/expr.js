// DIL 2.0 L2 Restricted Expression & Statement Interpreter.
// Pure Acorn ESTree AST-subset tree-walking interpreter:
// - ZERO eval(), ZERO new Function(), ZERO arbitrary JS execution.
// - Explicit AST node allowlist (blocks loops, new, this, class, async/await, regex, assignment).
// - Type-dispatched safe member/method allowlist (blocks prototype chain, constructor, getters).
// - Deterministic step counter, call depth limit, array & string bounds.

import * as acorn from "../vendor/acorn.js";
import { DEFAULT_SECURITY_LIMITS } from "./catalog.js";

export class DilDiagnosticError extends Error {
  constructor(phase, code, message, { start = null, end = null } = {}) {
    super(message);
    this.name = "DilDiagnosticError";
    this.phase = phase; // "parse" | "compile" | "runtime"
    this.code = code;
    this.start = start;
    this.end = end;
  }
}

const FORBIDDEN_KEYS = new Set([
  "constructor", "__proto__", "prototype",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "caller", "callee", "arguments",
  "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
]);

const FORBIDDEN_IDENTIFIERS = new Set([
  "window", "self", "globalThis", "document", "top", "parent", "frames", "opener",
  "location", "history", "navigator", "screen", "localStorage", "sessionStorage",
  "indexedDB", "caches", "cookieStore", "fetch", "XMLHttpRequest", "WebSocket",
  "EventSource", "Worker", "SharedWorker", "ServiceWorker", "BroadcastChannel",
  "MessageChannel", "MessagePort", "RTCPeerConnection", "eval", "Function",
  "Proxy", "Reflect", "WebAssembly", "importScripts", "alert", "confirm", "prompt",
  "open", "close", "print", "postMessage", "queueMicrotask", "setTimeout", "setInterval",
  "URL", "Blob", "File", "FileReader", "Audio", "Image", "Promise", "RegExp", "Symbol",
  "Error", "TypeError", "SyntaxError", "ReferenceError", "process", "global", "require",
  "module", "exports", "arguments", "this",
]);

const ALLOWED_UNARY_OPS = new Set(["!", "-", "+", "typeof"]);
const ALLOWED_BINARY_OPS = new Set([
  "+", "-", "*", "/", "%", "**",
  "===", "!==", "==", "!=", "<", "<=", ">", ">=",
]);
const ALLOWED_LOGICAL_OPS = new Set(["&&", "||", "??"]);

// Internal callable marker so only interpreter-created closures or host-registered safe functions run.
const SAFE_FN = Symbol("dilSafeFn");
const HOST_FN = Symbol("dilHostFn");

export function markHostFn(fn, { sideEffect = false, name = "hostFn", props = null, contextual = false } = {}) {
  const wrapper = Object.create(null);
  wrapper[HOST_FN] = true;
  wrapper.fn = fn;
  wrapper.contextual = contextual;
  wrapper.sideEffect = sideEffect;
  wrapper.name = name;
  if (props) {
    for (const [k, v] of Object.entries(props)) wrapper[k] = v;
  }
  return Object.freeze(wrapper);
}

function isHostFn(v) {
  return Boolean(v && typeof v === "object" && v[HOST_FN] === true);
}

export function isSafeClosure(v) {
  return Boolean(v && typeof v === "object" && v[SAFE_FN] === true);
}

// Frozen safe namespaces exposed to L2 expressions.
function createNullObj() {
  return Object.create(null);
}

const SAFE_MATH = (() => {
  const m = createNullObj();
  for (const k of ["PI", "E", "LN2", "LN10", "SQRT2", "SQRT1_2", "LOG2E", "LOG10E"]) m[k] = Math[k];
  for (const k of [
    "abs", "min", "max", "round", "floor", "ceil", "trunc",
    "pow", "sqrt", "cbrt", "log", "log2", "log10", "exp",
    "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sign", "hypot",
    "expm1", "log1p", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
    "imul", "clz32", "fround",
  ]) {
    m[k] = markHostFn((...args) => Math[k](...args.map(Number)), { name: `Math.${k}` });
  }
  return Object.freeze(m);
})();

const SAFE_OBJECT = (() => {
  const o = createNullObj();
  o.hasOwn = markHostFn((obj, key) => {
    if (obj == null) return false;
    const name = String(key);
    if (FORBIDDEN_KEYS.has(name)) throw new DilDiagnosticError("runtime", "SECURITY_FORBIDDEN_KEY", `禁止访问属性 ${name}`);
    return Object.hasOwn(obj, name);
  }, { name: "Object.hasOwn" });
  o.is = markHostFn((a, b) => Object.is(a, b), { name: "Object.is" });
  o.keys = markHostFn((obj) => (obj && typeof obj === "object" ? Object.keys(obj) : []), { name: "Object.keys" });
  o.values = markHostFn((obj) => (obj && typeof obj === "object" ? Object.values(obj) : []), { name: "Object.values" });
  o.entries = markHostFn((obj) => (obj && typeof obj === "object" ? Object.entries(obj) : []), { name: "Object.entries" });
  o.fromEntries = markHostFn((entries) => {
    const out = createNullObj();
    if (!Array.isArray(entries)) return out;
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const key = String(pair[0]);
      if (FORBIDDEN_KEYS.has(key)) throw new DilDiagnosticError("runtime", "SECURITY_FORBIDDEN_KEY", `禁止访问属性 ${key}`);
      out[key] = pair[1];
    }
    return out;
  }, { name: "Object.fromEntries" });
  return Object.freeze(o);
})();

const SAFE_ARRAY = (() => {
  const a = createNullObj();
  a.isArray = markHostFn((v) => Array.isArray(v), { name: "Array.isArray" });
  a.of = markHostFn((ctx, ...items) => {
    checkArrayLen(items.length, ctx);
    return items;
  }, { name: "Array.of", contextual: true });
  a.from = markHostFn((ctx, v, mapFn) => {
    if (typeof v === "string") v = Array.from(v);
    if (v && typeof v === "object" && Number.isInteger(v.length)) {
      const len = Math.max(0, Math.min(v.length, ctx.limits.maxArrayItems));
      const out = [];
      for (let i = 0; i < len; i++) {
        tick(ctx);
        const item = readOwnSafeProperty(v, String(i));
        out.push(mapFn ? invokeCallable(mapFn, [item, i], ctx) : item);
      }
      return out;
    }
    return [];
  }, { name: "Array.from", contextual: true });
  return Object.freeze(a);
})();

const SAFE_NUMBER = (() => {
  const n = createNullObj();
  for (const k of ["EPSILON", "MAX_SAFE_INTEGER", "MIN_SAFE_INTEGER", "MAX_VALUE", "MIN_VALUE", "NaN", "POSITIVE_INFINITY", "NEGATIVE_INFINITY"]) {
    n[k] = Number[k];
  }
  n.isSafeInteger = markHostFn(v => Number.isSafeInteger(v), { name: "Number.isSafeInteger" });
  n.isFinite = markHostFn((v) => Number.isFinite(v), { name: "Number.isFinite" });
  n.isNaN = markHostFn((v) => Number.isNaN(v), { name: "Number.isNaN" });
  n.isInteger = markHostFn((v) => Number.isInteger(v), { name: "Number.isInteger" });
  n.parseInt = markHostFn((s, r) => Number.parseInt(String(s), r), { name: "Number.parseInt" });
  n.parseFloat = markHostFn((s) => Number.parseFloat(String(s)), { name: "Number.parseFloat" });
  return Object.freeze(n);
})();

const SAFE_STRING = Object.freeze({
  fromCodePoint: markHostFn((ctx, ...codes) => {
    checkArrayLen(codes.length, ctx);
    return checkStringLen(String.fromCodePoint(...codes), ctx);
  }, { name: "String.fromCodePoint", contextual: true }),
  fromCharCode: markHostFn((ctx, ...codes) => {
    checkArrayLen(codes.length, ctx);
    return checkStringLen(String.fromCharCode(...codes), ctx);
  }, { name: "String.fromCharCode", contextual: true }),
});

const SAFE_GLOBALS = Object.freeze(Object.assign(createNullObj(), {
  Math: SAFE_MATH,
  Object: SAFE_OBJECT,
  Array: SAFE_ARRAY,
  JSON: Object.freeze({ stringify: markHostFn((ctx, value) => {
    let remaining = ctx.limits.maxStringLength;
    function copy(item, depth) {
      tick(ctx);
      if (isSafeClosure(item) || isHostFn(item) || typeof item === "function") return undefined;
      remaining -= 1 + (typeof item === "string" ? item.length : 0);
      if (remaining < 0) throw new DilDiagnosticError("runtime", "STRING_LIMIT_EXCEEDED", "序列化内容过长");
      if (!item || typeof item !== "object") return item;
      if (depth >= ctx.limits.maxDepth) throw new DilDiagnosticError("runtime", "MAX_DEPTH_EXCEEDED", "数据嵌套过深");
      if (Array.isArray(item)) {
        checkArrayLen(item.length, ctx);
        return Array.from({length:item.length}, (_, i) => copy(readOwnSafeProperty(item, String(i)), depth + 1));
      }
      const out = createNullObj();
      for (const key of Object.keys(item)) {
        remaining -= key.length;
        out[key] = copy(readOwnSafeProperty(item, key), depth + 1);
      }
      return out;
    }
    return checkStringLen(JSON.stringify(copy(value, 0)), ctx);
  }, { name: "JSON.stringify", contextual: true }) }),
  Number: markHostFn((v) => Number(v), { name: "Number", props: SAFE_NUMBER }),
  String: markHostFn((v) => String(v), { name: "String", props: SAFE_STRING }),
  Boolean: markHostFn((v) => Boolean(v), { name: "Boolean" }),
  parseInt: markHostFn((s, r) => Number.parseInt(String(s), r), { name: "parseInt" }),
  parseFloat: markHostFn((s) => Number.parseFloat(String(s)), { name: "parseFloat" }),
  isFinite: markHostFn((v) => Number.isFinite(Number(v)), { name: "isFinite" }),
  isNaN: markHostFn((v) => Number.isNaN(Number(v)), { name: "isNaN" }),
  Infinity,
  NaN,
  undefined,
}));

const BUILTIN_NAMES = new Set([...Object.keys(SAFE_GLOBALS), "DIL", "useState"]);

// One synchronous animation sample may evaluate many separately bounded expressions.
let frameSteps = null;
export function withFrameBudget(limit, read) {
  const previous = frameSteps;
  frameSteps = limit;
  try { return read(); } finally { frameSteps = previous; }
}

function tick(ctx) {
  if (frameSteps !== null && --frameSteps < 0) {
    throw new DilDiagnosticError("runtime", "FRAME_LIMIT", "动画单帧表达式预算已用尽");
  }
  ctx.steps += 1;
  if (ctx.steps > ctx.limits.maxStepsPerEval) {
    throw new DilDiagnosticError("runtime", "STEP_LIMIT_EXCEEDED", "表达式执行步数超过安全上限");
  }
}

function checkArrayLen(len, ctx) {
  if (len > ctx.limits.maxArrayItems) {
    throw new DilDiagnosticError("runtime", "ARRAY_LIMIT_EXCEEDED", `数组长度超过安全上限 (${ctx.limits.maxArrayItems})`);
  }
}

function checkStringLen(str, ctx) {
  if (typeof str === "string" && str.length > ctx.limits.maxStringLength) {
    throw new DilDiagnosticError("runtime", "STRING_LIMIT_EXCEEDED", "字符串长度超过安全上限");
  }
  return str;
}

// ---- Static AST Validation & Dependency Extraction ----

function validatePattern(pat, boundSet) {
  if (!pat) return;
  if (pat.type === "Identifier") {
    if (FORBIDDEN_IDENTIFIERS.has(pat.name)) {
      throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_ID", `禁止使用保留标识符 ${pat.name}`);
    }
    boundSet.add(pat.name);
    return;
  }
  if (pat.type === "ArrayPattern") {
    for (const el of pat.elements) {
      if (el) validatePattern(el, boundSet);
    }
    return;
  }
  if (pat.type === "ObjectPattern") {
    for (const prop of pat.properties) {
      if (prop.type === "RestElement") {
        validatePattern(prop.argument, boundSet);
      } else {
        if (prop.computed) {
          throw new DilDiagnosticError("compile", "UNSUPPORTED_SYNTAX", "解构不支持计算属性键");
        }
        const keyName = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
        if (FORBIDDEN_KEYS.has(keyName)) {
          throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_KEY", `禁止解构受限属性 ${keyName}`);
        }
        validatePattern(prop.value, boundSet);
      }
    }
    return;
  }
  if (pat.type === "AssignmentPattern") {
    validatePattern(pat.left, boundSet);
    return;
  }
  if (pat.type === "RestElement") {
    validatePattern(pat.argument, boundSet);
    return;
  }
  throw new DilDiagnosticError("compile", "UNSUPPORTED_PATTERN", `不支持的绑定模式 ${pat.type}`);
}

function validateAstNode(node, scopes, deps, { allowStatements = false } = {}) {
  if (!node) return;
  switch (node.type) {
    case "Literal":
      if (node.regex) {
        throw new DilDiagnosticError("compile", "SECURITY_REGEX_DISALLOWED", "L2 表达式不允许使用正则表达式字面量");
      }
      return;
    case "TemplateLiteral":
      for (const expr of node.expressions) validateAstNode(expr, scopes, deps, { allowStatements });
      return;
    case "Identifier": {
      if (FORBIDDEN_IDENTIFIERS.has(node.name)) {
        throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_GLOBAL", `L2 表达式禁止访问受限对象 ${node.name}`);
      }
      for (let i = scopes.length - 1; i >= 0; i--) {
        if (scopes[i].has(node.name)) return;
      }
      if (!BUILTIN_NAMES.has(node.name)) deps.add(node.name);
      return;
    }
    case "ArrayExpression":
      for (const el of node.elements) {
        if (!el) continue;
        if (el.type === "SpreadElement") validateAstNode(el.argument, scopes, deps, { allowStatements });
        else validateAstNode(el, scopes, deps, { allowStatements });
      }
      return;
    case "ObjectExpression":
      for (const prop of node.properties) {
        if (prop.type === "SpreadElement") {
          validateAstNode(prop.argument, scopes, deps, { allowStatements });
          continue;
        }
        if (prop.kind !== "init") {
          throw new DilDiagnosticError("compile", "SECURITY_ACCESSOR_DISALLOWED", "L2 表达式禁止定义 getter/setter");
        }
        if (prop.computed) {
          validateAstNode(prop.key, scopes, deps, { allowStatements });
        } else {
          const keyName = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
          if (FORBIDDEN_KEYS.has(keyName)) {
            throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_KEY", `禁止使用受限属性名 ${keyName}`);
          }
        }
        validateAstNode(prop.value, scopes, deps, { allowStatements });
      }
      return;
    case "UnaryExpression":
      if (!ALLOWED_UNARY_OPS.has(node.operator)) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_OPERATOR", `不支持的一元运算符 ${node.operator}`);
      }
      validateAstNode(node.argument, scopes, deps, { allowStatements });
      return;
    case "BinaryExpression":
      if (!ALLOWED_BINARY_OPS.has(node.operator)) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_OPERATOR", `不支持的二元运算符 ${node.operator}`);
      }
      validateAstNode(node.left, scopes, deps, { allowStatements });
      validateAstNode(node.right, scopes, deps, { allowStatements });
      return;
    case "LogicalExpression":
      if (!ALLOWED_LOGICAL_OPS.has(node.operator)) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_OPERATOR", `不支持的逻辑运算符 ${node.operator}`);
      }
      validateAstNode(node.left, scopes, deps, { allowStatements });
      validateAstNode(node.right, scopes, deps, { allowStatements });
      return;
    case "ConditionalExpression":
      validateAstNode(node.test, scopes, deps, { allowStatements });
      validateAstNode(node.consequent, scopes, deps, { allowStatements });
      validateAstNode(node.alternate, scopes, deps, { allowStatements });
      return;
    case "ChainExpression":
      validateAstNode(node.expression, scopes, deps, { allowStatements });
      return;
    case "MemberExpression":
      validateAstNode(node.object, scopes, deps, { allowStatements });
      if (node.computed) {
        validateAstNode(node.property, scopes, deps, { allowStatements });
      } else {
        const keyName = node.property.name;
        if (FORBIDDEN_KEYS.has(keyName)) {
          throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_KEY", `禁止访问受限属性 ${keyName}`);
        }
      }
      return;
    case "CallExpression":
      validateAstNode(node.callee, scopes, deps, { allowStatements });
      for (const arg of node.arguments) {
        if (arg.type === "SpreadElement") validateAstNode(arg.argument, scopes, deps, { allowStatements });
        else validateAstNode(arg, scopes, deps, { allowStatements });
      }
      return;
    case "SequenceExpression":
      for (const expr of node.expressions) validateAstNode(expr, scopes, deps, { allowStatements });
      return;
    case "ArrowFunctionExpression": {
      if (node.async || node.generator) {
        throw new DilDiagnosticError("compile", "SECURITY_ASYNC_DISALLOWED", "L2 表达式禁止 async/generator 函数");
      }
      const fnScope = new Set();
      for (const p of node.params) {
        if (p.type === "AssignmentPattern") validateAstNode(p.right, scopes, deps, { allowStatements: false });
        validatePattern(p, fnScope);
      }
      const nextScopes = [...scopes, fnScope];
      if (node.body.type === "BlockStatement") {
        validateAstNode(node.body, nextScopes, deps, { allowStatements: true });
      } else {
        validateAstNode(node.body, nextScopes, deps, { allowStatements: false });
      }
      return;
    }
    case "BlockStatement": {
      if (!allowStatements) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_STATEMENT", "表达式上下文不允许语句块");
      }
      const blockScope = new Set();
      const nextScopes = [...scopes, blockScope];
      for (const stmt of node.body) {
        validateAstNode(stmt, nextScopes, deps, { allowStatements: true });
      }
      return;
    }
    case "VariableDeclaration": {
      if (!allowStatements || node.kind === "var") {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_STATEMENT", "仅支持在回调或 @body 中使用 const/let 声明");
      }
      const currentScope = scopes[scopes.length - 1];
      for (const decl of node.declarations) {
        if (decl.init) validateAstNode(decl.init, scopes, deps, { allowStatements: false });
        validatePattern(decl.id, currentScope);
      }
      return;
    }
    case "ExpressionStatement":
      if (!allowStatements) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_STATEMENT", "表达式上下文不允许语句");
      }
      validateAstNode(node.expression, scopes, deps, { allowStatements: false });
      return;
    case "IfStatement":
      if (!allowStatements) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_STATEMENT", "表达式上下文不允许 if 语句");
      }
      validateAstNode(node.test, scopes, deps, { allowStatements: false });
      validateAstNode(node.consequent, scopes, deps, { allowStatements: true });
      if (node.alternate) validateAstNode(node.alternate, scopes, deps, { allowStatements: true });
      return;
    case "ReturnStatement":
      if (!allowStatements) {
        throw new DilDiagnosticError("compile", "UNSUPPORTED_STATEMENT", "表达式上下文不允许 return 语句");
      }
      if (node.argument) validateAstNode(node.argument, scopes, deps, { allowStatements: false });
      return;
    case "EmptyStatement":
      return;
    default:
      throw new DilDiagnosticError("compile", "SECURITY_UNSUPPORTED_AST", `L2 安全子集不支持语法节点 ${node.type}`);
  }
}

// ---- Compilation Entrypoints (with LRU-like cache) ----

const exprCache = new Map();
const MAX_CACHE_ENTRIES = 1024;

export function compileExpression(code) {
  const source = String(code ?? "").trim();
  if (!source) {
    throw new DilDiagnosticError("compile", "EMPTY_EXPRESSION", "表达式不能为空");
  }
  const cached = exprCache.get(source);
  if (cached) return cached;

  let program;
  try {
    program = acorn.parse(`(${source})`, { ecmaVersion: 2022, sourceType: "script" });
  } catch (err) {
    throw new DilDiagnosticError("compile", "SYNTAX_ERROR", `表达式语法错误：${err.message}`);
  }
  if (program.body.length !== 1 || program.body[0].type !== "ExpressionStatement") {
    throw new DilDiagnosticError("compile", "INVALID_EXPRESSION", "仅允许单个合法表达式");
  }
  const ast = program.body[0].expression;
  const deps = new Set();
  validateAstNode(ast, [], deps, { allowStatements: false });
  const compiled = Object.freeze({ source, ast, deps: Object.freeze([...deps]) });
  if (exprCache.size >= MAX_CACHE_ENTRIES) {
    exprCache.delete(exprCache.keys().next().value);
  }
  exprCache.set(source, compiled);
  return compiled;
}

function isUseStateCall(init) {
  if (!init || init.type !== "CallExpression") return false;
  if (init.callee.type === "Identifier" && init.callee.name === "useState") return true;
  if (
    init.callee.type === "MemberExpression" &&
    !init.callee.computed &&
    init.callee.object.type === "Identifier" &&
    init.callee.object.name === "DIL" &&
    init.callee.property.type === "Identifier" &&
    init.callee.property.name === "useState"
  ) {
    return true;
  }
  return false;
}

// Parse one `{@body ...}` block into structured state/derived declarations.
export function compileBodyStatement(code) {
  const source = String(code ?? "").trim();
  if (!source) return [];

  let program;
  try {
    program = acorn.parse(source, { ecmaVersion: 2022, sourceType: "script" });
  } catch (err) {
    throw new DilDiagnosticError("compile", "BODY_SYNTAX_ERROR", `@body 语法错误：${err.message}`);
  }

  const declarations = [];
  for (const stmt of program.body) {
    if (stmt.type === "EmptyStatement") continue;
    if (stmt.type !== "VariableDeclaration" || stmt.kind === "var") {
      throw new DilDiagnosticError("compile", "BODY_DECLARATION_ONLY", "@body 中仅允许使用 const / let 声明状态或派生值");
    }
    for (const decl of stmt.declarations) {
      if (!decl.init) {
        throw new DilDiagnosticError("compile", "BODY_MISSING_INIT", "@body 声明必须包含初始表达式");
      }
      if (isUseStateCall(decl.init)) {
        if (
          decl.id.type !== "ArrayPattern" ||
          decl.id.elements.length < 1 ||
          decl.id.elements.length > 2 ||
          decl.id.elements[0]?.type !== "Identifier" ||
          (decl.id.elements[1] && decl.id.elements[1].type !== "Identifier")
        ) {
          throw new DilDiagnosticError("compile", "INVALID_USESTATE_PATTERN", "DIL.useState 必须解构为 const [value, setValue] = DIL.useState(init)");
        }
        const valueName = decl.id.elements[0].name;
        const setterName = decl.id.elements[1]?.name || null;
        if (FORBIDDEN_IDENTIFIERS.has(valueName) || (setterName && FORBIDDEN_IDENTIFIERS.has(setterName))) {
          throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_ID", "状态名不能使用保留标识符");
        }
        const initAst = decl.init.arguments[0] || { type: "Identifier", name: "undefined" };
        const explicitKeyAst = decl.init.arguments[1] || null;
        const initDeps = new Set();
        validateAstNode(initAst, [], initDeps, { allowStatements: false });
        let explicitKey = null;
        if (explicitKeyAst) {
          if (explicitKeyAst.type !== "Literal" || typeof explicitKeyAst.value !== "string" || !explicitKeyAst.value.trim()) {
            throw new DilDiagnosticError("compile", "INVALID_STATE_KEY", "DIL.useState 第二参数必须为非空字符串稳定键");
          }
          explicitKey = explicitKeyAst.value.trim();
        }
        declarations.push({
          kind: "state",
          name: valueName,
          setterName,
          explicitKey,
          initAst,
          deps: [...initDeps],
          source: source.slice(decl.start, decl.end),
        });
      } else if (decl.id.type === "Identifier") {
        const name = decl.id.name;
        if (FORBIDDEN_IDENTIFIERS.has(name)) {
          throw new DilDiagnosticError("compile", "SECURITY_FORBIDDEN_ID", `禁止使用保留标识符 ${name}`);
        }
        const deps = new Set();
        validateAstNode(decl.init, [], deps, { allowStatements: false });
        declarations.push({
          kind: "derived",
          name,
          ast: decl.init,
          deps: [...deps],
          source: source.slice(decl.start, decl.end),
        });
      } else {
        throw new DilDiagnosticError("compile", "BODY_UNSUPPORTED_BINDING", "@body 派生声明需使用单一变量名");
      }
    }
  }
  return declarations;
}

// ---- Pure Tree-Walking Evaluator ----

function lookupIdentifier(name, frames) {
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (typeof frame.has === "function") {
      if (frame.has(name)) return frame.get(name);
    } else if (Object.hasOwn(frame, name)) {
      return frame[name];
    }
  }
  if (Object.hasOwn(SAFE_GLOBALS, name)) return SAFE_GLOBALS[name];
  return undefined;
}

function bindPattern(pat, value, frame, ctx) {
  if (!pat) return;
  if (pat.type === "Identifier") {
    frame[pat.name] = value;
    return;
  }
  if (pat.type === "AssignmentPattern") {
    const resolved = value === undefined ? evalNode(pat.right, ctx.frames, ctx) : value;
    bindPattern(pat.left, resolved, frame, ctx);
    return;
  }
  if (pat.type === "ArrayPattern") {
    const arr = Array.isArray(value) ? value : [];
    for (let i = 0; i < pat.elements.length; i++) {
      const el = pat.elements[i];
      if (!el) continue;
      if (el.type === "RestElement") {
        bindPattern(el.argument, arr.slice(i), frame, ctx);
      } else {
        bindPattern(el, arr[i], frame, ctx);
      }
    }
    return;
  }
  if (pat.type === "ObjectPattern") {
    const obj = value && typeof value === "object" ? value : createNullObj();
    const consumed = new Set();
    for (const prop of pat.properties) {
      if (prop.type === "RestElement") {
        const rest = createNullObj();
        for (const k of Object.keys(obj)) {
          if (!consumed.has(k) && !FORBIDDEN_KEYS.has(k)) rest[k] = readOwnSafeProperty(obj, k);
        }
        bindPattern(prop.argument, rest, frame, ctx);
      } else {
        const key = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
        consumed.add(key);
        bindPattern(prop.value, readOwnSafeProperty(obj, key), frame, ctx);
      }
    }
  }
}

function readOwnSafeProperty(obj, key) {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new DilDiagnosticError("runtime", "SECURITY_FORBIDDEN_KEY", `禁止访问受限属性 ${key}`);
  }
  if (!Object.hasOwn(obj, key)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc || typeof desc.get === "function" || typeof desc.set === "function") {
    throw new DilDiagnosticError("runtime", "SECURITY_GETTER_BLOCKED", `禁止访问访问器属性 ${key}`);
  }
  return desc.value;
}

function readMember(obj, keyRaw, ctx) {
  if (obj === null || obj === undefined) return undefined;
  const key = String(keyRaw);
  if (FORBIDDEN_KEYS.has(key)) {
    throw new DilDiagnosticError("runtime", "SECURITY_FORBIDDEN_KEY", `禁止访问受限属性 ${key}`);
  }

  // 1. Array safe properties & methods
  if (Array.isArray(obj)) {
    if (key === "length") return obj.length;
    if (/^\d+$/.test(key)) return obj[Number(key)];
    switch (key) {
      case "at":
        return markHostFn((idx) => obj.at(Number(idx)), { name: "Array.at" });
      case "includes":
        return markHostFn((v) => obj.includes(v), { name: "Array.includes" });
      case "indexOf":
        return markHostFn((v) => obj.indexOf(v), { name: "Array.indexOf" });
      case "lastIndexOf":
        return markHostFn((v, from = obj.length - 1) => obj.lastIndexOf(v, from), { name: "Array.lastIndexOf" });
      case "toReversed":
        return markHostFn((ctx) => {
          checkArrayLen(obj.length, ctx);
          return obj.slice().reverse();
        }, { name: "Array.toReversed", contextual: true });
      case "toSorted":
        return markHostFn((ctx, compare) => {
          checkArrayLen(obj.length, ctx);
          const copy = obj.slice();
          if (compare === undefined) {
            // Avoid implicit traversal of nested arrays during string conversion.
            if (copy.some(value => Array.isArray(value))) {
              throw new DilDiagnosticError("runtime", "SORT_COMPARATOR_REQUIRED", "嵌套数组排序需要比较函数");
            }
            return copy.sort();
          }
          return copy.sort((a, b) => Number(invokeCallable(compare, [a, b], ctx)));
        }, { name: "Array.toSorted", contextual: true });
      case "flatMap":
        return markHostFn((ctx, fn) => {
          checkArrayLen(obj.length, ctx);
          const out = [];
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            const item = invokeCallable(fn, [obj[i], i, obj], ctx);
            const values = Array.isArray(item) ? item : [item];
            checkArrayLen(out.length + values.length, ctx);
            out.push(...values);
          }
          return out;
        }, { name: "Array.flatMap", contextual: true });
      case "join":
        return markHostFn((sep = ",") => checkStringLen(obj.join(String(sep)), ctx), { name: "Array.join" });
      case "slice":
        return markHostFn((a, b) => obj.slice(a, b), { name: "Array.slice" });
      case "concat":
        return markHostFn((...args) => {
          const res = obj.concat(...args);
          checkArrayLen(res.length, ctx);
          return res;
        }, { name: "Array.concat" });
      case "flat":
        return markHostFn((ctx, depth = 1) => {
          const out = [];
          const append = (items, remaining) => {
            checkArrayLen(items.length, ctx);
            for (let i = 0; i < items.length; i++) {
              tick(ctx);
              if (!(i in items)) continue;
              const item = items[i];
              if (remaining > 0 && Array.isArray(item)) append(item, remaining - 1);
              else {
                checkArrayLen(out.length + 1, ctx);
                out.push(item);
              }
            }
          };
          append(obj, Math.min(4, Math.trunc(Number(depth))));
          return out;
        }, { name: "Array.flat", contextual: true });
      case "map":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          const out = [];
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            out.push(invokeCallable(fn, [obj[i], i, obj], ctx));
          }
          return out;
        }, { name: "Array.map" });
      case "filter":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          const out = [];
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            if (invokeCallable(fn, [obj[i], i, obj], ctx)) out.push(obj[i]);
          }
          return out;
        }, { name: "Array.filter" });
      case "find":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            if (invokeCallable(fn, [obj[i], i, obj], ctx)) return obj[i];
          }
          return undefined;
        }, { name: "Array.find" });
      case "findIndex":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            if (invokeCallable(fn, [obj[i], i, obj], ctx)) return i;
          }
          return -1;
        }, { name: "Array.findIndex" });
      case "some":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            if (invokeCallable(fn, [obj[i], i, obj], ctx)) return true;
          }
          return false;
        }, { name: "Array.some" });
      case "every":
        return markHostFn((fn) => {
          checkArrayLen(obj.length, ctx);
          for (let i = 0; i < obj.length; i++) {
            tick(ctx);
            if (!invokeCallable(fn, [obj[i], i, obj], ctx)) return false;
          }
          return true;
        }, { name: "Array.every" });
      case "reduce":
        return markHostFn((fn, ...rest) => {
          checkArrayLen(obj.length, ctx);
          let hasInit = rest.length > 0;
          if (!hasInit && obj.length === 0) throw new DilDiagnosticError("runtime", "REDUCE_EMPTY", "空数组 reduce 需要初始值");
          let acc = hasInit ? rest[0] : obj[0];
          for (let i = hasInit ? 0 : 1; i < obj.length; i++) {
            tick(ctx);
            acc = invokeCallable(fn, [acc, obj[i], i, obj], ctx);
          }
          return acc;
        }, { name: "Array.reduce" });
      default:
        return undefined;
    }
  }

  // 2. String safe properties & methods
  if (typeof obj === "string") {
    if (key === "length") return obj.length;
    if (/^\d+$/.test(key)) return obj[Number(key)];
    switch (key) {
      case "at": return markHostFn(i => obj.at(i), { name: "String.at" });
      case "charAt": return markHostFn(i => obj.charAt(i), { name: "String.charAt" });
      case "charCodeAt": return markHostFn(i => obj.charCodeAt(i), { name: "String.charCodeAt" });
      case "codePointAt": return markHostFn(i => obj.codePointAt(i), { name: "String.codePointAt" });
      case "lastIndexOf": return markHostFn((s, i) => obj.lastIndexOf(String(s), i), { name: "String.lastIndexOf" });
      case "trimStart": return markHostFn(() => obj.trimStart(), { name: "String.trimStart" });
      case "trimEnd": return markHostFn(() => obj.trimEnd(), { name: "String.trimEnd" });
      case "trim": return markHostFn(() => obj.trim(), { name: "String.trim" });
      case "toLowerCase": return markHostFn(() => obj.toLowerCase(), { name: "String.toLowerCase" });
      case "toUpperCase": return markHostFn(() => obj.toUpperCase(), { name: "String.toUpperCase" });
      case "slice": return markHostFn((a, b) => obj.slice(a, b), { name: "String.slice" });
      case "substring": return markHostFn((a, b) => obj.substring(a, b), { name: "String.substring" });
      case "split": return markHostFn((sep, lim) => {
        const res = obj.split(String(sep), lim === undefined ? ctx.limits.maxArrayItems : Math.min(Number(lim), ctx.limits.maxArrayItems));
        checkArrayLen(res.length, ctx);
        return res;
      }, { name: "String.split" });
      case "includes": return markHostFn((s) => obj.includes(String(s)), { name: "String.includes" });
      case "startsWith": return markHostFn((s) => obj.startsWith(String(s)), { name: "String.startsWith" });
      case "endsWith": return markHostFn((s) => obj.endsWith(String(s)), { name: "String.endsWith" });
      case "indexOf": return markHostFn((s) => obj.indexOf(String(s)), { name: "String.indexOf" });
      case "replace": return markHostFn((a, b) => checkStringLen(obj.replace(String(a), String(b)), ctx), { name: "String.replace" });
      case "replaceAll": return markHostFn((a, b) => checkStringLen(obj.replaceAll(String(a), String(b)), ctx), { name: "String.replaceAll" });
      case "padStart": return markHostFn((len, ch) => checkStringLen(obj.padStart(Math.min(Number(len), 256), ch), ctx), { name: "String.padStart" });
      case "padEnd": return markHostFn((len, ch) => checkStringLen(obj.padEnd(Math.min(Number(len), 256), ch), ctx), { name: "String.padEnd" });
      case "repeat": return markHostFn((n) => checkStringLen(obj.repeat(Math.max(0, Math.min(Number(n), 256))), ctx), { name: "String.repeat" });
      default: return undefined;
    }
  }

  // 3. Number safe methods
  if (typeof obj === "number") {
    switch (key) {
      case "toExponential":
        return markHostFn(d => obj.toExponential(d), { name: "Number.toExponential" });
      case "toFixed":
        return markHostFn((d = 0) => obj.toFixed(Math.max(0, Math.min(20, Number(d)))), { name: "Number.toFixed" });
      case "toPrecision":
        return markHostFn((p) => (p === undefined ? String(obj) : obj.toPrecision(Math.max(1, Math.min(21, Number(p))))), { name: "Number.toPrecision" });
      default:
        return undefined;
    }
  }

  // 4. Plain / null-proto / host namespace objects: ONLY own non-getter data properties.
  if (typeof obj === "object") {
    return readOwnSafeProperty(obj, key);
  }
  return undefined;
}

const RETURN_SIGNAL = Symbol("dilReturn");

function evalStatement(node, frames, ctx) {
  tick(ctx);
  switch (node.type) {
    case "EmptyStatement":
      return undefined;
    case "ExpressionStatement":
      evalNode(node.expression, frames, ctx);
      return undefined;
    case "VariableDeclaration": {
      const topFrame = frames[frames.length - 1];
      for (const decl of node.declarations) {
        const val = decl.init ? evalNode(decl.init, frames, ctx) : undefined;
        bindPattern(decl.id, val, topFrame, { ...ctx, frames });
      }
      return undefined;
    }
    case "BlockStatement": {
      const local = createNullObj();
      const nextFrames = [...frames, local];
      for (const stmt of node.body) {
        const sig = evalStatement(stmt, nextFrames, ctx);
        if (sig && sig[RETURN_SIGNAL]) return sig;
      }
      return undefined;
    }
    case "IfStatement": {
      if (evalNode(node.test, frames, ctx)) {
        return evalStatement(node.consequent, frames, ctx);
      }
      if (node.alternate) {
        return evalStatement(node.alternate, frames, ctx);
      }
      return undefined;
    }
    case "ReturnStatement":
      return { [RETURN_SIGNAL]: true, value: node.argument ? evalNode(node.argument, frames, ctx) : undefined };
    default:
      throw new DilDiagnosticError("runtime", "SECURITY_UNSUPPORTED_STMT", `禁止执行语句 ${node.type}`);
  }
}

export function invokeCallable(callee, args, ctx) {
  tick(ctx);
  if (ctx.depth >= ctx.limits.maxCallDepth) {
    throw new DilDiagnosticError("runtime", "CALL_DEPTH_EXCEEDED", "函数调用嵌套深度超过安全上限");
  }
  if (isHostFn(callee)) {
    if (callee.sideEffect && !ctx.allowSideEffects) {
      throw new DilDiagnosticError("runtime", "SIDE_EFFECT_IN_RENDER", `渲染求值阶段禁止执行副作用函数 ${callee.name}`);
    }
    ctx.depth += 1;
    try {
      return callee.contextual ? callee.fn(ctx, ...args) : callee.fn(...args);
    } finally {
      ctx.depth -= 1;
    }
  }
  if (isSafeClosure(callee)) {
    const local = createNullObj();
    const nextFrames = [...callee.capturedFrames, local];
    const nestedCtx = { ...ctx, frames: nextFrames };
    for (let i = 0; i < callee.params.length; i++) {
      const p = callee.params[i];
      if (p.type === "RestElement") {
        bindPattern(p.argument, args.slice(i), local, nestedCtx);
      } else {
        bindPattern(p, args[i], local, nestedCtx);
      }
    }
    ctx.depth += 1;
    try {
      if (callee.body.type === "BlockStatement") {
        const sig = evalStatement(callee.body, nextFrames, ctx);
        return sig && sig[RETURN_SIGNAL] ? sig.value : undefined;
      }
      return evalNode(callee.body, nextFrames, ctx);
    } finally {
      ctx.depth -= 1;
    }
  }
  throw new DilDiagnosticError("runtime", "NOT_CALLABLE", "目标不是允许调用的安全函数");
}

function evalNode(node, frames, ctx) {
  tick(ctx);
  switch (node.type) {
    case "Literal":
      return node.value;
    case "TemplateLiteral": {
      let out = "";
      for (let i = 0; i < node.quasis.length; i++) {
        out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
        if (i < node.expressions.length) {
          const val = evalNode(node.expressions[i], frames, ctx);
          out += val === undefined || val === null ? "" : String(val);
        }
      }
      return checkStringLen(out, ctx);
    }
    case "Identifier":
      return lookupIdentifier(node.name, frames);
    case "ArrayExpression": {
      const arr = [];
      for (const el of node.elements) {
        if (!el) { arr.push(undefined); continue; }
        if (el.type === "SpreadElement") {
          const spread = evalNode(el.argument, frames, ctx);
          if (!Array.isArray(spread)) throw new DilDiagnosticError("runtime", "SPREAD_NOT_ARRAY", "展开操作对象必须是数组");
          checkArrayLen(arr.length + spread.length, ctx);
          arr.push(...spread);
        } else {
          arr.push(evalNode(el, frames, ctx));
          checkArrayLen(arr.length, ctx);
        }
      }
      return arr;
    }
    case "ObjectExpression": {
      const obj = createNullObj();
      for (const prop of node.properties) {
        if (prop.type === "SpreadElement") {
          const src = evalNode(prop.argument, frames, ctx);
          if (src && typeof src === "object" && !Array.isArray(src)) {
            for (const k of Object.keys(src)) {
              if (!FORBIDDEN_KEYS.has(k)) obj[k] = readOwnSafeProperty(src, k);
            }
          }
          continue;
        }
        const key = prop.computed
          ? String(evalNode(prop.key, frames, ctx))
          : prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
        if (FORBIDDEN_KEYS.has(key)) {
          throw new DilDiagnosticError("runtime", "SECURITY_FORBIDDEN_KEY", `禁止使用受限属性名 ${key}`);
        }
        obj[key] = evalNode(prop.value, frames, ctx);
      }
      return obj;
    }
    case "UnaryExpression": {
      const v = evalNode(node.argument, frames, ctx);
      switch (node.operator) {
        case "!": return !v;
        case "-": return -v;
        case "+": return +v;
        case "typeof": return isHostFn(v) || isSafeClosure(v) ? "function" : typeof v;
      }
      return undefined;
    }
    case "BinaryExpression": {
      const l = evalNode(node.left, frames, ctx);
      const r = evalNode(node.right, frames, ctx);
      switch (node.operator) {
        case "+": {
          const res = l + r;
          return typeof res === "string" ? checkStringLen(res, ctx) : res;
        }
        case "-": return l - r;
        case "*": return l * r;
        case "/": return l / r;
        case "%": return l % r;
        case "**": return l ** r;
        case "===": return l === r;
        case "!==": return l !== r;
        case "==": return l == r;
        case "!=": return l != r;
        case "<": return l < r;
        case "<=": return l <= r;
        case ">": return l > r;
        case ">=": return l >= r;
      }
      return undefined;
    }
    case "LogicalExpression": {
      const l = evalNode(node.left, frames, ctx);
      if (node.operator === "&&") return l ? evalNode(node.right, frames, ctx) : l;
      if (node.operator === "||") return l ? l : evalNode(node.right, frames, ctx);
      if (node.operator === "??") return l !== null && l !== undefined ? l : evalNode(node.right, frames, ctx);
      return undefined;
    }
    case "ConditionalExpression":
      return evalNode(node.test, frames, ctx)
        ? evalNode(node.consequent, frames, ctx)
        : evalNode(node.alternate, frames, ctx);
    case "ChainExpression":
      return evalNode(node.expression, frames, ctx);
    case "MemberExpression": {
      const obj = evalNode(node.object, frames, ctx);
      if (node.optional && (obj === null || obj === undefined)) return undefined;
      const key = node.computed ? evalNode(node.property, frames, ctx) : node.property.name;
      return readMember(obj, key, ctx);
    }
    case "CallExpression": {
      const callee = evalNode(node.callee, frames, ctx);
      if (node.optional && (callee === null || callee === undefined)) return undefined;
      const args = [];
      for (const arg of node.arguments) {
        if (arg.type === "SpreadElement") {
          const spread = evalNode(arg.argument, frames, ctx);
          if (!Array.isArray(spread)) throw new DilDiagnosticError("runtime", "SPREAD_NOT_ARRAY", "展开参数必须是数组");
          checkArrayLen(args.length + spread.length, ctx);
          args.push(...spread);
        } else {
          args.push(evalNode(arg, frames, ctx));
        }
      }
      return invokeCallable(callee, args, ctx);
    }
    case "SequenceExpression": {
      let last;
      for (const expr of node.expressions) last = evalNode(expr, frames, ctx);
      return last;
    }
    case "ArrowFunctionExpression":
      return Object.freeze({
        [SAFE_FN]: true,
        params: node.params,
        body: node.body,
        capturedFrames: frames.slice(),
      });
    default:
      throw new DilDiagnosticError("runtime", "SECURITY_UNSUPPORTED_AST", `L2 运行时拒绝执行 ${node.type}`);
  }
}

export function createEvalContext({ limits = DEFAULT_SECURITY_LIMITS, allowSideEffects = false } = {}) {
  return {
    steps: 0,
    depth: 0,
    limits: { ...DEFAULT_SECURITY_LIMITS, ...limits },
    allowSideEffects,
  };
}

export function evaluateAst(ast, frames, options = {}) {
  const ctx = createEvalContext(options);
  return evalNode(ast, Array.isArray(frames) ? frames : [frames], ctx);
}

export function evaluateExpression(code, frames, options = {}) {
  const compiled = compileExpression(code);
  return evaluateAst(compiled.ast, frames, options);
}

export function createEventInvoker(callable, { limits = DEFAULT_SECURITY_LIMITS, onError } = {}) {
  return (...args) => {
    const ctx = createEvalContext({ limits, allowSideEffects: true });
    try {
      return invokeCallable(callable, args, ctx);
    } catch (err) {
      if (onError) {
        onError(err);
        return undefined;
      }
      throw err;
    }
  };
}
