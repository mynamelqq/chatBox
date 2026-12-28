// Restricted inline JavaScript execution engine for html-render Shadow DOM components.
// Provides:
// 1. AST static validation + computed-key & loop-step instrumentation (via local Acorn)
// 2. Shadow-DOM-scoped safe DOM facade (no raw DOM nodes, sanitized innerHTML/style/attrs)
// 3. Lifecycle-managed timers, rAF, event listeners, and cleanup hooks
// 4. Isolated exception handling with automatic teardown on runtime failure

import { html } from "../render/catalog.js";
import { has, HtmlScriptError, parseSafeNodes, sanitizeAttribute } from "./validate.js?v=interactive-8";
import { applySafeStyle, inlineStyle } from "./styles.js?v=interactive-4";

const MAX_STEPS_PER_TURN = 200_000;
const MAX_ACTIVE_TIMERS = 64;
const MIN_INTERVAL_MS = 16;
const MAX_DOM_NODES = 2000;
const IDENTIFIER = /^[a-zA-Z_][\w-]{0,79}$/;

const FORBIDDEN_KEYS = new Set([
  "constructor", "__proto__", "prototype",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "caller", "callee", "arguments",
  "ownerDocument", "defaultView",
  "outerHTML", "insertAdjacentHTML", "srcdoc",
]);

const INTERNAL_NAMES = new Set(["__k", "__tick"]);

const FORBIDDEN_GLOBALS = [
  "window", "self", "globalThis", "top", "parent", "frames", "opener",
  "location", "history", "navigator", "screen",
  "localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore",
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource",
  "Worker", "SharedWorker", "ServiceWorker", "BroadcastChannel", "MessageChannel", "MessagePort", "RTCPeerConnection",
  "eval", "Function", "Proxy", "Reflect", "WebAssembly", "importScripts",
  "alert", "confirm", "prompt", "open", "close", "print", "postMessage", "queueMicrotask",
  "URL", "Blob", "File", "FileReader", "Audio", "Image", "FontFace",
  "customElements", "MutationObserver", "IntersectionObserver", "ResizeObserver", "PerformanceObserver",
  "CSS", "crypto", "AbortController", "HTMLElement", "Element", "Node", "Document", "EventTarget", "ShadowRoot",
];
const FORBIDDEN_GLOBAL_SET = new Set(FORBIDDEN_GLOBALS);
// Strict mode forbids naming a function parameter "eval" or "arguments";
// both are still blocked statically by AST validation above.
const SHADOWED_GLOBALS = FORBIDDEN_GLOBALS.filter(name => name !== "eval" && name !== "arguments");

const ALLOWED_EVENTS = new Set([
  "click", "dblclick", "input", "change", "keydown", "keyup",
  "pointerdown", "pointermove", "pointerup", "pointerenter", "pointerleave",
  "mouseenter", "mouseleave", "focus", "blur", "toggle",
  "animationstart", "animationend", "animationiteration", "transitionend",
]);

const HANDLER_EVENTS = [
  "click", "dblclick", "input", "change", "keydown", "keyup",
  "pointerdown", "pointermove", "pointerup", "focus", "blur", "toggle",
];

const SAFE_OBJECT = Object.freeze({
  keys: Object.keys,
  values: Object.values,
  entries: Object.entries,
  assign: Object.assign,
  fromEntries: Object.fromEntries,
  freeze: Object.freeze,
  isFrozen: Object.isFrozen,
  hasOwn: Object.hasOwn,
  is: Object.is,
});

const SAFE_CONSOLE = Object.freeze({
  log() {}, info() {}, warn() {}, error() {}, debug() {},
});

const SAFE_MEDIA_QUERIES = new Set([
  "(prefers-reduced-motion: reduce)",
  "(prefers-color-scheme: dark)",
  "(prefers-color-scheme: light)",
]);

let acornPromise;
function loadAcorn() {
  return (acornPromise ??= import("../vendor/acorn.js"));
}

function collectPatternNames(node, target) {
  if (!node) return;
  switch (node.type) {
    case "Identifier":
      if (INTERNAL_NAMES.has(node.name)) throw new HtmlScriptError("脚本不允许使用保留标识符 " + node.name);
      target.add(node.name);
      return;
    case "RestElement":
      collectPatternNames(node.argument, target);
      return;
    case "AssignmentPattern":
      collectPatternNames(node.left, target);
      return;
    case "ArrayPattern":
      for (const el of node.elements) collectPatternNames(el, target);
      return;
    case "ObjectPattern":
      for (const prop of node.properties) {
        if (prop.type === "RestElement") collectPatternNames(prop.argument, target);
        else collectPatternNames(prop.value, target);
      }
      return;
  }
}

function collectVars(node, target) {
  if (!node || typeof node !== "object") return;
  if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression" || node.type === "ClassDeclaration" ||
      node.type === "ClassExpression" || node.type === "StaticBlock") return;
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    for (const decl of node.declarations) collectPatternNames(decl.id, target);
    return;
  }
  for (const key of Object.keys(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) collectVars(item, target);
    } else if (value && typeof value === "object" && value.type) {
      collectVars(value, target);
    }
  }
}

function collectBlockDeclarations(statements, fnScope, blockScope) {
  for (const stmt of statements) {
    if (!stmt) continue;
    if (stmt.type === "VariableDeclaration") {
      const target = stmt.kind === "var" ? fnScope : blockScope;
      for (const decl of stmt.declarations) collectPatternNames(decl.id, target);
    } else if (stmt.type === "FunctionDeclaration" && stmt.id) {
      collectPatternNames(stmt.id, blockScope);
      collectPatternNames(stmt.id, fnScope);
    } else if (stmt.type === "ClassDeclaration" && stmt.id) {
      collectPatternNames(stmt.id, blockScope);
    } else {
      collectVars(stmt, fnScope);
    }
  }
}

function compileScript(acorn, code, index) {
  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: 2022, sourceType: "script" });
  } catch (error) {
    if (error instanceof SyntaxError && error.loc) {
      throw new HtmlScriptError(`第 ${index + 1} 段脚本第 ${error.loc.line} 行第 ${error.loc.column + 1} 列存在语法错误`);
    }
    throw new HtmlScriptError("脚本解析失败");
  }

  const edits = [];
  let wrapDepth = 0;

  function wrapRange(start, end, open, close) {
    const d = ++wrapDepth;
    edits.push({ pos: start, order: d, text: open });
    edits.push({ pos: end, order: -d, text: close });
  }

  function insertAt(pos, text, order = -1_000_000) {
    edits.push({ pos, order, text });
  }

  function checkIdentifierRef(name, scopes) {
    if (INTERNAL_NAMES.has(name)) {
      throw new HtmlScriptError("脚本不允许使用保留标识符 " + name);
    }
    if (!FORBIDDEN_GLOBAL_SET.has(name)) return;
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) return;
    }
    throw new HtmlScriptError("脚本不允许访问受限对象 " + name);
  }

  function guardComputedKey(expr, scopes, fnScope) {
    if (expr.type === "Literal") {
      if (FORBIDDEN_KEYS.has(String(expr.value))) {
        throw new HtmlScriptError("脚本不允许访问受限属性 " + expr.value);
      }
      return;
    }
    wrapRange(expr.start, expr.end, "__k(", ")");
    visit(expr, scopes, fnScope);
  }

  function visitPattern(node, scopes, fnScope) {
    if (!node) return;
    switch (node.type) {
      case "Identifier":
        return;
      case "RestElement":
        visitPattern(node.argument, scopes, fnScope);
        return;
      case "AssignmentPattern":
        visitPattern(node.left, scopes, fnScope);
        visit(node.right, scopes, fnScope);
        return;
      case "ArrayPattern":
        for (const el of node.elements) visitPattern(el, scopes, fnScope);
        return;
      case "ObjectPattern":
        for (const prop of node.properties) {
          if (prop.type === "RestElement") {
            visitPattern(prop.argument, scopes, fnScope);
            continue;
          }
          if (prop.computed) {
            guardComputedKey(prop.key, scopes, fnScope);
          } else {
            const keyName = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
            if (FORBIDDEN_KEYS.has(keyName)) {
              throw new HtmlScriptError("脚本不允许访问受限属性 " + keyName);
            }
          }
          visitPattern(prop.value, scopes, fnScope);
        }
        return;
      default:
        visit(node, scopes, fnScope);
    }
  }

  function guardLoopBody(body, scopes, fnScope) {
    if (body.type === "BlockStatement") {
      insertAt(body.start + 1, "__tick();");
    } else {
      wrapRange(body.start, body.end, "{__tick();", "}");
    }
    visit(body, scopes, fnScope);
  }

  function visit(node, scopes, fnScope) {
    if (!node) return;
    switch (node.type) {
      case "Program": {
        const rootScope = new Set();
        collectBlockDeclarations(node.body, rootScope, rootScope);
        const nextScopes = [...scopes, rootScope];
        for (const stmt of node.body) visit(stmt, nextScopes, rootScope);
        return;
      }
      case "BlockStatement": {
        const blockScope = new Set();
        collectBlockDeclarations(node.body, fnScope, blockScope);
        const nextScopes = [...scopes, blockScope];
        for (const stmt of node.body) visit(stmt, nextScopes, fnScope);
        return;
      }
      case "StaticBlock": {
        const staticScope = new Set();
        collectBlockDeclarations(node.body, staticScope, staticScope);
        const nextScopes = [...scopes, staticScope];
        for (const stmt of node.body) visit(stmt, nextScopes, staticScope);
        return;
      }
      case "WithStatement":
        throw new HtmlScriptError("脚本不支持 with 语句");
      case "DebuggerStatement":
        throw new HtmlScriptError("脚本不支持 debugger 语句");
      case "ImportExpression":
        throw new HtmlScriptError("脚本不支持动态 import");
      case "MetaProperty":
        throw new HtmlScriptError("脚本不支持元属性");
      case "Identifier":
        checkIdentifierRef(node.name, scopes);
        return;
      case "Literal":
      case "ThisExpression":
      case "Super":
      case "PrivateIdentifier":
      case "EmptyStatement":
      case "BreakStatement":
      case "ContinueStatement":
        return;
      case "ExpressionStatement":
        visit(node.expression, scopes, fnScope);
        return;
      case "ReturnStatement":
      case "ThrowStatement":
      case "YieldExpression":
      case "AwaitExpression":
      case "UnaryExpression":
      case "UpdateExpression":
      case "SpreadElement":
        visit(node.argument, scopes, fnScope);
        return;
      case "LabeledStatement":
        visit(node.body, scopes, fnScope);
        return;
      case "IfStatement":
        visit(node.test, scopes, fnScope);
        visit(node.consequent, scopes, fnScope);
        visit(node.alternate, scopes, fnScope);
        return;
      case "SwitchStatement": {
        visit(node.discriminant, scopes, fnScope);
        const switchScope = new Set();
        for (const c of node.cases) collectBlockDeclarations(c.consequent, fnScope, switchScope);
        const nextScopes = [...scopes, switchScope];
        for (const c of node.cases) {
          visit(c.test, nextScopes, fnScope);
          for (const stmt of c.consequent) visit(stmt, nextScopes, fnScope);
        }
        return;
      }
      case "WhileStatement":
      case "DoWhileStatement":
        visit(node.test, scopes, fnScope);
        guardLoopBody(node.body, scopes, fnScope);
        return;
      case "ForStatement": {
        const loopScope = new Set();
        if (node.init?.type === "VariableDeclaration") {
          const target = node.init.kind === "var" ? fnScope : loopScope;
          for (const d of node.init.declarations) collectPatternNames(d.id, target);
        }
        const nextScopes = [...scopes, loopScope];
        visit(node.init, nextScopes, fnScope);
        visit(node.test, nextScopes, fnScope);
        visit(node.update, nextScopes, fnScope);
        guardLoopBody(node.body, nextScopes, fnScope);
        return;
      }
      case "ForInStatement":
      case "ForOfStatement": {
        const loopScope = new Set();
        if (node.left.type === "VariableDeclaration") {
          const target = node.left.kind === "var" ? fnScope : loopScope;
          for (const d of node.left.declarations) collectPatternNames(d.id, target);
        }
        const nextScopes = [...scopes, loopScope];
        if (node.left.type === "VariableDeclaration") visit(node.left, nextScopes, fnScope);
        else visitPattern(node.left, nextScopes, fnScope);
        visit(node.right, nextScopes, fnScope);
        guardLoopBody(node.body, nextScopes, fnScope);
        return;
      }
      case "TryStatement":
        visit(node.block, scopes, fnScope);
        if (node.handler) {
          const catchScope = new Set();
          if (node.handler.param) collectPatternNames(node.handler.param, catchScope);
          const nextScopes = [...scopes, catchScope];
          visitPattern(node.handler.param, nextScopes, fnScope);
          visit(node.handler.body, nextScopes, fnScope);
        }
        visit(node.finalizer, scopes, fnScope);
        return;
      case "VariableDeclaration":
        for (const decl of node.declarations) {
          visitPattern(decl.id, scopes, fnScope);
          visit(decl.init, scopes, fnScope);
        }
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const localFnScope = new Set();
        if (node.id) collectPatternNames(node.id, localFnScope);
        for (const p of node.params) collectPatternNames(p, localFnScope);
        const nextScopes = [...scopes, localFnScope];
        for (const p of node.params) visitPattern(p, nextScopes, localFnScope);
        if (node.body.type === "BlockStatement") {
          collectBlockDeclarations(node.body.body, localFnScope, localFnScope);
          for (const stmt of node.body.body) visit(stmt, nextScopes, localFnScope);
        } else {
          visit(node.body, nextScopes, localFnScope);
        }
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const classScope = new Set();
        if (node.id) collectPatternNames(node.id, classScope);
        const nextScopes = [...scopes, classScope];
        visit(node.superClass, nextScopes, fnScope);
        for (const item of node.body.body) {
          if (item.type === "StaticBlock") {
            visit(item, nextScopes, fnScope);
            continue;
          }
          if (item.computed) guardComputedKey(item.key, nextScopes, fnScope);
          visit(item.value, nextScopes, fnScope);
        }
        return;
      }
      case "SequenceExpression":
        for (const expr of node.expressions) visit(expr, scopes, fnScope);
        return;
      case "BinaryExpression":
      case "LogicalExpression":
        visit(node.left, scopes, fnScope);
        visit(node.right, scopes, fnScope);
        return;
      case "AssignmentExpression":
        if (node.left.type === "Identifier") checkIdentifierRef(node.left.name, scopes);
        else visitPattern(node.left, scopes, fnScope);
        visit(node.right, scopes, fnScope);
        return;
      case "ConditionalExpression":
        visit(node.test, scopes, fnScope);
        visit(node.consequent, scopes, fnScope);
        visit(node.alternate, scopes, fnScope);
        return;
      case "CallExpression":
      case "NewExpression":
        visit(node.callee, scopes, fnScope);
        for (const arg of node.arguments) visit(arg, scopes, fnScope);
        return;
      case "ChainExpression":
        visit(node.expression, scopes, fnScope);
        return;
      case "MemberExpression":
        visit(node.object, scopes, fnScope);
        if (node.computed) {
          guardComputedKey(node.property, scopes, fnScope);
        } else if (node.property.type === "Identifier" && FORBIDDEN_KEYS.has(node.property.name)) {
          throw new HtmlScriptError("脚本不允许访问受限属性 " + node.property.name);
        }
        return;
      case "ArrayExpression":
        for (const el of node.elements) visit(el, scopes, fnScope);
        return;
      case "ObjectExpression":
        for (const prop of node.properties) {
          if (prop.type === "SpreadElement") {
            visit(prop.argument, scopes, fnScope);
            continue;
          }
          if (prop.computed) {
            guardComputedKey(prop.key, scopes, fnScope);
          } else {
            const keyName = prop.key.type === "Identifier" ? prop.key.name : String(prop.key.value);
            if (keyName === "__proto__") throw new HtmlScriptError("脚本不允许修改原型属性");
          }
          visit(prop.value, scopes, fnScope);
        }
        return;
      case "TemplateLiteral":
        for (const expr of node.expressions) visit(expr, scopes, fnScope);
        return;
      case "TaggedTemplateExpression":
        visit(node.tag, scopes, fnScope);
        visit(node.quasi, scopes, fnScope);
        return;
      default:
        throw new HtmlScriptError("脚本包含不支持的语法结构: " + node.type);
    }
  }

  visit(ast, [], new Set());

  if (!edits.length) return code;
  edits.sort((a, b) => a.pos - b.pos || a.order - b.order);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += code.slice(cursor, edit.pos) + edit.text;
    cursor = edit.pos;
  }
  return out + code.slice(cursor);
}

function toKebab(prop) {
  return prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
}

function toDataAttr(camelKey) {
  return "data-" + String(camelKey).replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
}

function createDomFacade(shadowRoot, { invoke, trackListener, untrackListener, scheduleResize }) {
  const rawToSafe = new WeakMap();
  const safeToRaw = new WeakMap();
  const handlerRegistry = new WeakMap();

  function inShadow(node) {
    if (!node) return false;
    if (node === shadowRoot) return true;
    return node.getRootNode?.() === shadowRoot;
  }

  function ensureNodeBudget(extra = 0) {
    if (shadowRoot.querySelectorAll("*").length + extra > MAX_DOM_NODES) {
      throw new HtmlScriptError("组件节点数量超出限制");
    }
  }

  function unwrapArg(arg) {
    if (typeof arg === "string" || typeof arg === "number") return document.createTextNode(String(arg));
    const raw = safeToRaw.get(arg);
    if (!raw) throw new HtmlScriptError("仅支持插入组件内创建的安全节点");
    return raw;
  }

  function wrapAnimation(anim) {
    if (!anim) return null;
    return Object.freeze({
      play() { anim.play(); },
      pause() { anim.pause(); },
      cancel() { anim.cancel(); },
      finish() { anim.finish(); },
      reverse() { anim.reverse(); },
      get playState() { return anim.playState; },
      get animationName() { return anim.animationName; },
      get playbackRate() { return anim.playbackRate; },
      set playbackRate(v) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= -10 && n <= 10) anim.playbackRate = n;
      },
      get currentTime() { return anim.currentTime; },
      set currentTime(v) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) anim.currentTime = n;
      },
    });
  }

  function wrapEvent(event, currentTarget) {
    return Object.freeze({
      type: event.type,
      target: wrap(inShadow(event.target) ? event.target : null),
      currentTarget: wrap(currentTarget),
      key: event.key,
      code: event.code,
      shiftKey: Boolean(event.shiftKey),
      ctrlKey: Boolean(event.ctrlKey),
      altKey: Boolean(event.altKey),
      metaKey: Boolean(event.metaKey),
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: event.offsetX,
      offsetY: event.offsetY,
      pointerId: event.pointerId,
      button: event.button,
      buttons: event.buttons,
      detail: event.detail,
      animationName: event.animationName,
      propertyName: event.propertyName,
      preventDefault() { event.preventDefault(); },
      stopPropagation() { event.stopPropagation(); },
    });
  }

  function addTrackedListener(rawTarget, type, listener, options) {
    if (!ALLOWED_EVENTS.has(type) || typeof listener !== "function") return;
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    const once = typeof options === "object" && Boolean(options?.once);
    const wrapped = event => {
      invoke(() => listener(wrapEvent(event, rawTarget)));
      scheduleResize();
    };
    trackListener(rawTarget, type, listener, wrapped, { capture, once });
  }

  function removeTrackedListener(rawTarget, type, listener, options) {
    if (!ALLOWED_EVENTS.has(type) || typeof listener !== "function") return;
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    untrackListener(rawTarget, type, listener, capture);
  }

  function createStyleFacade(raw) {
    const base = {
      setProperty(prop, value) {
        applySafeStyle(raw.style, String(prop), value);
        scheduleResize();
      },
      getPropertyValue(prop) {
        return raw.style.getPropertyValue(String(prop));
      },
      removeProperty(prop) {
        const prev = raw.style.removeProperty(String(prop));
        scheduleResize();
        return prev;
      },
      get cssText() { return raw.style.cssText; },
      set cssText(value) {
        raw.style.cssText = inlineStyle(String(value ?? ""), false);
        scheduleResize();
      },
    };
    return new Proxy(base, {
      get(target, prop) {
        if (typeof prop === "symbol" || FORBIDDEN_KEYS.has(String(prop))) return undefined;
        if (prop in target) return target[prop];
        return raw.style.getPropertyValue(toKebab(String(prop)));
      },
      set(target, prop, value) {
        if (typeof prop === "symbol" || FORBIDDEN_KEYS.has(String(prop))) return false;
        if (prop === "cssText") { target.cssText = value; return true; }
        applySafeStyle(raw.style, toKebab(String(prop)), value);
        scheduleResize();
        return true;
      },
    });
  }

  function createDatasetFacade(raw) {
    return new Proxy(Object.create(null), {
      get(_, prop) {
        if (typeof prop === "symbol" || FORBIDDEN_KEYS.has(String(prop))) return undefined;
        return raw.dataset[prop];
      },
      set(_, prop, value) {
        if (typeof prop === "symbol" || FORBIDDEN_KEYS.has(String(prop))) return false;
        const attr = toDataAttr(prop);
        const cleaned = sanitizeAttribute(raw.localName, attr, String(value ?? ""), {});
        if (cleaned !== undefined) {
          raw.setAttribute(attr, cleaned);
          scheduleResize();
        }
        return true;
      },
      deleteProperty(_, prop) {
        if (typeof prop === "symbol") return false;
        raw.removeAttribute(toDataAttr(prop));
        scheduleResize();
        return true;
      },
      has(_, prop) {
        return typeof prop === "string" && prop in raw.dataset;
      },
      ownKeys() {
        return Object.keys(raw.dataset);
      },
      getOwnPropertyDescriptor(_, prop) {
        if (typeof prop !== "string" || !(prop in raw.dataset)) return undefined;
        return { enumerable: true, configurable: true, value: raw.dataset[prop] };
      },
    });
  }

  function createClassListFacade(raw) {
    const valid = name => IDENTIFIER.test(String(name));
    return Object.freeze({
      add(...names) {
        const ok = names.map(String).filter(valid);
        if (ok.length) { raw.classList.add(...ok); scheduleResize(); }
      },
      remove(...names) {
        const ok = names.map(String).filter(valid);
        if (ok.length) { raw.classList.remove(...ok); scheduleResize(); }
      },
      toggle(name, force) {
        if (!valid(name)) return false;
        const res = force === undefined ? raw.classList.toggle(String(name)) : raw.classList.toggle(String(name), Boolean(force));
        scheduleResize();
        return res;
      },
      contains(name) { return valid(name) && raw.classList.contains(String(name)); },
      replace(oldName, newName) {
        if (!valid(oldName) || !valid(newName)) return false;
        const res = raw.classList.replace(String(oldName), String(newName));
        scheduleResize();
        return res;
      },
      toString() { return raw.className; },
    });
  }

  function syncProgressCompletion(raw) {
    if (raw.localName === "progress" && Number.isFinite(raw.max) && raw.max > 0) {
      const pct = Math.max(0, Math.min(100, (raw.value / raw.max) * 100));
      raw.style.setProperty("--completion", pct + "%");
    }
  }

  function wrap(raw) {
    if (!raw) return null;
    if (raw === shadowRoot) return safeRoot;
    const existing = rawToSafe.get(raw);
    if (existing) return existing;

    if (raw.nodeType === Node.TEXT_NODE) {
      const safeText = {
        get nodeType() { return 3; },
        get textContent() { return raw.data; },
        set textContent(v) { raw.data = String(v ?? ""); scheduleResize(); },
        get data() { return raw.data; },
        set data(v) { raw.data = String(v ?? ""); scheduleResize(); },
        remove() { raw.remove(); scheduleResize(); },
      };
      rawToSafe.set(raw, safeText);
      safeToRaw.set(safeText, raw);
      return safeText;
    }

    if (raw.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      const safeFrag = {
        get nodeType() { return 11; },
        get children() { return Array.from(raw.children, wrap); },
        get childNodes() { return Array.from(raw.childNodes, wrap); },
        append(...items) { raw.append(...items.map(unwrapArg)); },
        prepend(...items) { raw.prepend(...items.map(unwrapArg)); },
        appendChild(child) { raw.appendChild(unwrapArg(child)); return child; },
        querySelector(sel) { return wrap(raw.querySelector(String(sel))); },
        querySelectorAll(sel) { return Array.from(raw.querySelectorAll(String(sel)), wrap); },
      };
      rawToSafe.set(raw, safeFrag);
      safeToRaw.set(safeFrag, raw);
      return safeFrag;
    }

    if (raw.nodeType !== Node.ELEMENT_NODE) return null;

    const styleFacade = createStyleFacade(raw);
    const datasetFacade = createDatasetFacade(raw);
    const classListFacade = createClassListFacade(raw);
    const inlineHandlers = Object.create(null);
    handlerRegistry.set(raw, inlineHandlers);

    const safeEl = {
      get nodeType() { return 1; },
      get tagName() { return raw.tagName; },
      get localName() { return raw.localName; },
      get id() { return raw.id; },
      set id(v) {
        const cleaned = sanitizeAttribute(raw.localName, "id", String(v ?? ""), {});
        if (cleaned !== undefined) raw.id = cleaned;
        else if (!v) raw.removeAttribute("id");
      },
      get className() { return raw.className; },
      set className(v) {
        const cleaned = sanitizeAttribute(raw.localName, "class", String(v ?? ""), {});
        raw.className = cleaned || "";
        scheduleResize();
      },
      get classList() { return classListFacade; },
      get dataset() { return datasetFacade; },
      get style() { return styleFacade; },
      get textContent() { return raw.textContent; },
      set textContent(v) { raw.textContent = String(v ?? ""); scheduleResize(); },
      get innerText() { return raw.textContent; },
      set innerText(v) { raw.textContent = String(v ?? ""); scheduleResize(); },
      get innerHTML() { return raw.innerHTML; },
      set innerHTML(v) {
        const nodes = parseSafeNodes(String(v ?? ""));
        ensureNodeBudget(nodes.length);
        raw.replaceChildren(...nodes);
        scheduleResize();
      },
      get hidden() { return raw.hidden; },
      set hidden(v) { raw.hidden = Boolean(v); scheduleResize(); },
      get disabled() { return Boolean(raw.disabled); },
      set disabled(v) { if ("disabled" in raw) raw.disabled = Boolean(v); },
      get checked() { return Boolean(raw.checked); },
      set checked(v) { if ("checked" in raw) raw.checked = Boolean(v); },
      get selected() { return Boolean(raw.selected); },
      set selected(v) { if ("selected" in raw) raw.selected = Boolean(v); },
      get readOnly() { return Boolean(raw.readOnly); },
      set readOnly(v) { if ("readOnly" in raw) raw.readOnly = Boolean(v); },
      get open() { return Boolean(raw.open); },
      set open(v) { if (raw.localName === "details") { raw.open = Boolean(v); scheduleResize(); } },
      get value() { return raw.value; },
      set value(v) {
        if (raw.localName === "progress") {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 0) {
            raw.value = Math.min(n, raw.max || n);
            syncProgressCompletion(raw);
          }
        } else if ("value" in raw) {
          raw.value = String(v ?? "");
        }
        scheduleResize();
      },
      get valueAsNumber() { return raw.valueAsNumber; },
      get min() { return raw.min; },
      set min(v) { if ("min" in raw && /^-?\d+(?:\.\d+)?$/.test(String(v))) raw.min = String(v); },
      get max() { return raw.max; },
      set max(v) {
        if (raw.localName === "progress") {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) {
            raw.max = n;
            syncProgressCompletion(raw);
          }
        } else if ("max" in raw && /^-?\d+(?:\.\d+)?$/.test(String(v))) {
          raw.max = String(v);
        }
      },
      get step() { return raw.step; },
      set step(v) { if ("step" in raw && (v === "any" || /^\d+(?:\.\d+)?$/.test(String(v)))) raw.step = String(v); },
      get selectedIndex() { return raw.selectedIndex; },
      set selectedIndex(v) { if ("selectedIndex" in raw && Number.isInteger(+v)) raw.selectedIndex = +v; },
      get type() { return raw.type; },
      get name() { return raw.name; },
      get title() { return raw.title; },
      set title(v) { raw.title = String(v ?? "").slice(0, 240); },
      get tabIndex() { return raw.tabIndex; },
      set tabIndex(v) { if (v === 0 || v === -1 || v === "0" || v === "-1") raw.tabIndex = Number(v); },
      get offsetWidth() { return raw.offsetWidth; },
      get offsetHeight() { return raw.offsetHeight; },
      get offsetTop() { return raw.offsetTop; },
      get offsetLeft() { return raw.offsetLeft; },
      get clientWidth() { return raw.clientWidth; },
      get clientHeight() { return raw.clientHeight; },
      get scrollWidth() { return raw.scrollWidth; },
      get scrollHeight() { return raw.scrollHeight; },
      get scrollTop() { return raw.scrollTop; },
      set scrollTop(v) { if (Number.isFinite(+v)) raw.scrollTop = +v; },
      get scrollLeft() { return raw.scrollLeft; },
      set scrollLeft(v) { if (Number.isFinite(+v)) raw.scrollLeft = +v; },
      getBoundingClientRect() {
        const r = raw.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height, x: r.x, y: r.y };
      },
      get parentElement() { return inShadow(raw.parentElement) ? wrap(raw.parentElement) : null; },
      get parentNode() { return inShadow(raw.parentNode) ? wrap(raw.parentNode) : null; },
      get children() { return Array.from(raw.children, wrap); },
      get childNodes() { return Array.from(raw.childNodes, wrap); },
      get childElementCount() { return raw.childElementCount; },
      get firstElementChild() { return wrap(raw.firstElementChild); },
      get lastElementChild() { return wrap(raw.lastElementChild); },
      get nextElementSibling() { return wrap(raw.nextElementSibling); },
      get previousElementSibling() { return wrap(raw.previousElementSibling); },
      getAttribute(name) { return raw.getAttribute(String(name)); },
      hasAttribute(name) { return raw.hasAttribute(String(name)); },
      removeAttribute(name) { raw.removeAttribute(String(name)); scheduleResize(); },
      setAttribute(name, value) {
        const key = String(name).toLowerCase();
        const cleaned = sanitizeAttribute(raw.localName, key, String(value ?? ""), { role: raw.getAttribute("role"), "data-ui": raw.getAttribute("data-ui"), "data-name": raw.getAttribute("data-name") });
        if (cleaned !== undefined) {
          raw.setAttribute(key, cleaned);
          if (raw.localName === "progress" && (key === "value" || key === "max")) syncProgressCompletion(raw);
          scheduleResize();
        }
      },
      toggleAttribute(name, force) {
        const key = String(name).toLowerCase();
        const cleaned = sanitizeAttribute(raw.localName, key, "", {});
        if (cleaned === undefined) return false;
        const res = force === undefined ? raw.toggleAttribute(key) : raw.toggleAttribute(key, Boolean(force));
        scheduleResize();
        return res;
      },
      querySelector(sel) { return wrap(raw.querySelector(String(sel))); },
      querySelectorAll(sel) { return Array.from(raw.querySelectorAll(String(sel)), wrap); },
      getRootNode() { return safeRoot; },
      matches(sel) { return raw.matches(String(sel)); },
      closest(sel) {
        const found = raw.closest(String(sel));
        return found && inShadow(found) ? wrap(found) : null;
      },
      contains(other) {
        const target = safeToRaw.get(other);
        return Boolean(target && raw.contains(target));
      },
      append(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.append(...nodes);
        scheduleResize();
      },
      prepend(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.prepend(...nodes);
        scheduleResize();
      },
      replaceChildren(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.replaceChildren(...nodes);
        scheduleResize();
      },
      appendChild(child) {
        const node = unwrapArg(child);
        ensureNodeBudget(1);
        raw.appendChild(node);
        scheduleResize();
        return child;
      },
      insertBefore(child, ref) {
        const node = unwrapArg(child);
        const refRaw = ref == null ? null : safeToRaw.get(ref);
        ensureNodeBudget(1);
        raw.insertBefore(node, refRaw || null);
        scheduleResize();
        return child;
      },
      removeChild(child) {
        const node = safeToRaw.get(child);
        if (node && node.parentNode === raw) {
          raw.removeChild(node);
          scheduleResize();
        }
        return child;
      },
      before(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.before(...nodes);
        scheduleResize();
      },
      after(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.after(...nodes);
        scheduleResize();
      },
      replaceWith(...items) {
        const nodes = items.map(unwrapArg);
        ensureNodeBudget(nodes.length);
        raw.replaceWith(...nodes);
        scheduleResize();
      },
      remove() { raw.remove(); scheduleResize(); },
      cloneNode(deep = false) {
        const clone = raw.cloneNode(Boolean(deep));
        return wrap(clone);
      },
      focus() { raw.focus(); },
      blur() { raw.blur(); },
      click() { raw.click(); },
      getAnimations(opts) {
        return raw.getAnimations({ subtree: Boolean(opts?.subtree) }).map(wrapAnimation);
      },
      addEventListener(type, fn, opts) { addTrackedListener(raw, String(type), fn, opts); },
      removeEventListener(type, fn, opts) { removeTrackedListener(raw, String(type), fn, opts); },
    };

    for (const ev of HANDLER_EVENTS) {
      Object.defineProperty(safeEl, "on" + ev, {
        enumerable: true,
        get() { return inlineHandlers[ev] || null; },
        set(fn) {
          if (inlineHandlers[ev]) removeTrackedListener(raw, ev, inlineHandlers[ev], false);
          inlineHandlers[ev] = typeof fn === "function" ? fn : null;
          if (inlineHandlers[ev]) addTrackedListener(raw, ev, inlineHandlers[ev], false);
        },
      });
    }

    rawToSafe.set(raw, safeEl);
    safeToRaw.set(safeEl, raw);
    return safeEl;
  }

  function createElement(tag) {
    const name = String(tag).toLowerCase();
    if (!has(html.tags, name)) {
      throw new HtmlScriptError("不支持动态创建标签 <" + name.slice(0, 40) + ">");
    }
    const el = document.createElement(name);
    if (name === "button") el.type = "button";
    return wrap(el);
  }

  const safeRoot = {
    querySelector(sel) { return wrap(shadowRoot.querySelector(String(sel))); },
    querySelectorAll(sel) { return Array.from(shadowRoot.querySelectorAll(String(sel)), wrap); },
    getElementById(id) { return wrap(shadowRoot.getElementById(String(id))); },
    get activeElement() { return wrap(shadowRoot.activeElement); },
    get children() { return Array.from(shadowRoot.children, wrap); },
    get firstElementChild() { return wrap(shadowRoot.firstElementChild); },
    get lastElementChild() { return wrap(shadowRoot.lastElementChild); },
    createElement,
    createTextNode(text) { return wrap(document.createTextNode(String(text ?? ""))); },
    createDocumentFragment() { return wrap(document.createDocumentFragment()); },
    append(...items) {
      const nodes = items.map(unwrapArg);
      ensureNodeBudget(nodes.length);
      shadowRoot.append(...nodes);
      scheduleResize();
    },
    prepend(...items) {
      const nodes = items.map(unwrapArg);
      ensureNodeBudget(nodes.length);
      shadowRoot.prepend(...nodes);
      scheduleResize();
    },
    addEventListener(type, fn, opts) {
      if (type === "DOMContentLoaded" && typeof fn === "function") {
        Promise.resolve().then(() => invoke(() => fn({ type: "DOMContentLoaded" })));
        return;
      }
      addTrackedListener(shadowRoot, String(type), fn, opts);
    },
    removeEventListener(type, fn, opts) {
      removeTrackedListener(shadowRoot, String(type), fn, opts);
    },
    getAnimations() {
      return shadowRoot.getAnimations().map(wrapAnimation);
    },
    closest() { return null; },
    matches() { return false; },
  };

  function createCurrentScript(anchor) {
    return Object.freeze({
      tagName: "SCRIPT",
      nodeName: "SCRIPT",
      nodeType: 1,
      getRootNode() { return safeRoot; },
      get parentElement() {
        const parent = anchor?.parent;
        return parent && parent !== shadowRoot && inShadow(parent) ? wrap(parent) : safeRoot;
      },
      get parentNode() {
        const parent = anchor?.parent;
        return parent && parent !== shadowRoot && inShadow(parent) ? wrap(parent) : safeRoot;
      },
      get previousElementSibling() {
        const prev = anchor?.prev;
        return prev && inShadow(prev) ? wrap(prev) : null;
      },
      get nextElementSibling() {
        const next = anchor?.next;
        return next && inShadow(next) ? wrap(next) : null;
      },
      closest(sel) {
        const parent = anchor?.parent;
        if (!parent || parent === shadowRoot || !inShadow(parent)) return null;
        const found = parent.closest(String(sel));
        return found && inShadow(found) ? wrap(found) : null;
      },
      matches(sel) {
        return String(sel || "").trim().toLowerCase() === "script";
      },
    });
  }

  let activeScript = createCurrentScript(null);
  function setScriptAnchor(anchor) {
    activeScript = createCurrentScript(anchor);
  }

  const safeDocument = Object.freeze({
    ...safeRoot,
    get body() { return safeRoot; },
    get documentElement() { return safeRoot; },
    get currentScript() { return activeScript; },
    get readyState() { return "complete"; },
  });

  function safeGetComputedStyle(target, pseudo) {
    const raw = safeToRaw.get(target);
    if (!raw || raw.nodeType !== Node.ELEMENT_NODE || !inShadow(raw)) return null;
    const style = window.getComputedStyle(raw, pseudo ? String(pseudo) : null);
    return new Proxy(Object.create(null), {
      get(_, prop) {
        if (typeof prop === "symbol" || FORBIDDEN_KEYS.has(String(prop))) return undefined;
        if (prop === "getPropertyValue") return name => style.getPropertyValue(String(name));
        return style.getPropertyValue(toKebab(String(prop)));
      },
    });
  }

  return { safeRoot, safeDocument, safeGetComputedStyle, setScriptAnchor };
}

export async function runHtmlScripts(shadowRoot, scripts, { resize, onError, bridge = null, scriptAnchors = [] }) {
  const acorn = await loadAcorn();
  const compiled = scripts.map((code, index) => compileScript(acorn, code, index));

  let disposed = false;
  let steps = 0;
  let invokeDepth = 0;
  let resizeQueued = false;
  const timeouts = new Set();
  const intervals = new Set();
  const rafs = new Set();
  const listenerRecords = [];
  const cleanups = [];

  function scheduleResize() {
    if (disposed || resizeQueued) return;
    resizeQueued = true;
    Promise.resolve().then(() => {
      resizeQueued = false;
      if (!disposed) resize();
    });
  }

  function activeTimerCount() {
    return timeouts.size + intervals.size + rafs.size;
  }

  function fail(error) {
    if (disposed) return;
    dispose();
    const detail = error instanceof HtmlScriptError
      ? error.message
      : "交互脚本运行异常：" + String(error?.message || "未知错误").slice(0, 140);
    onError?.(detail);
  }

  function invoke(fn) {
    if (disposed) return;
    if (invokeDepth === 0) steps = 0;
    invokeDepth++;
    try {
      const result = fn();
      if (result && typeof result.catch === "function") {
        result.catch(fail);
      }
    } catch (error) {
      fail(error);
    } finally {
      invokeDepth--;
    }
  }

  function __k(key) {
    if (typeof key === "number" || typeof key === "symbol") return key;
    const s = String(key);
    if (FORBIDDEN_KEYS.has(s)) throw new HtmlScriptError("脚本不允许访问受限属性 " + s);
    return s;
  }

  function __tick() {
    if (disposed) throw new HtmlScriptError("组件已销毁，脚本中止");
    if (++steps > MAX_STEPS_PER_TURN) {
      throw new HtmlScriptError("脚本执行步数超限，已自动中止");
    }
  }

  function trackListener(target, type, userFn, wrappedFn, opts) {
    if (disposed) return;
    target.addEventListener(type, wrappedFn, opts);
    listenerRecords.push({ target, type, userFn, wrappedFn, capture: Boolean(opts?.capture) });
  }

  function untrackListener(target, type, userFn, capture) {
    for (let i = listenerRecords.length - 1; i >= 0; i--) {
      const rec = listenerRecords[i];
      if (rec.target === target && rec.type === type && rec.userFn === userFn && rec.capture === capture) {
        rec.target.removeEventListener(rec.type, rec.wrappedFn, rec.capture);
        listenerRecords.splice(i, 1);
      }
    }
  }

  function safeSetTimeout(fn, delay = 0, ...args) {
    if (disposed || typeof fn !== "function") return 0;
    if (activeTimerCount() >= MAX_ACTIVE_TIMERS) {
      fail(new HtmlScriptError("定时器数量超出限制"));
      return 0;
    }
    const ms = Math.max(0, Math.min(60_000, Number(delay) || 0));
    const id = window.setTimeout(() => {
      timeouts.delete(id);
      invoke(() => fn(...args));
    }, ms);
    timeouts.add(id);
    return id;
  }

  function safeClearTimeout(id) {
    if (timeouts.delete(id)) window.clearTimeout(id);
  }

  function safeSetInterval(fn, delay = 100, ...args) {
    if (disposed || typeof fn !== "function") return 0;
    if (activeTimerCount() >= MAX_ACTIVE_TIMERS) {
      fail(new HtmlScriptError("定时器数量超出限制"));
      return 0;
    }
    const ms = Math.max(MIN_INTERVAL_MS, Math.min(60_000, Number(delay) || MIN_INTERVAL_MS));
    const id = window.setInterval(() => {
      invoke(() => fn(...args));
    }, ms);
    intervals.add(id);
    return id;
  }

  function safeClearInterval(id) {
    if (intervals.delete(id)) window.clearInterval(id);
  }

  function safeRequestAnimationFrame(fn) {
    if (disposed || typeof fn !== "function") return 0;
    if (activeTimerCount() >= MAX_ACTIVE_TIMERS) {
      fail(new HtmlScriptError("动画帧回调数量超出限制"));
      return 0;
    }
    const id = window.requestAnimationFrame(ts => {
      rafs.delete(id);
      invoke(() => fn(ts));
    });
    rafs.add(id);
    return id;
  }

  function safeCancelAnimationFrame(id) {
    if (rafs.delete(id)) window.cancelAnimationFrame(id);
  }

  function safeMatchMedia(query) {
    const normalized = String(query).trim();
    const matches = SAFE_MEDIA_QUERIES.has(normalized) ? Boolean(window.matchMedia?.(normalized).matches) : false;
    return Object.freeze({ matches, media: normalized });
  }

  function onCleanup(fn) {
    if (!disposed && typeof fn === "function") cleanups.push(fn);
  }

  const safePerformance = Object.freeze({ now: () => performance.now() });
  const { safeRoot, safeDocument, safeGetComputedStyle, setScriptAnchor } = createDomFacade(shadowRoot, {
    invoke, trackListener, untrackListener, scheduleResize,
  });

  const TONE_MAP = Object.freeze({
    neutral: Object.freeze({ color: "#64748b", bg: "color-mix(in srgb, #64748b 10%, var(--surface))", border: "color-mix(in srgb, #64748b 35%, var(--edge))" }),
    blue: Object.freeze({ color: "#2563eb", bg: "color-mix(in srgb, #2563eb 10%, var(--surface))", border: "color-mix(in srgb, #2563eb 35%, var(--edge))" }),
    green: Object.freeze({ color: "#16a34a", bg: "color-mix(in srgb, #16a34a 10%, var(--surface))", border: "color-mix(in srgb, #16a34a 35%, var(--edge))" }),
    orange: Object.freeze({ color: "#d97706", bg: "color-mix(in srgb, #d97706 10%, var(--surface))", border: "color-mix(in srgb, #d97706 35%, var(--edge))" }),
    cyan: Object.freeze({ color: "#0891b2", bg: "color-mix(in srgb, #0891b2 10%, var(--surface))", border: "color-mix(in srgb, #0891b2 35%, var(--edge))" }),
    purple: Object.freeze({ color: "#7c3aed", bg: "color-mix(in srgb, #7c3aed 10%, var(--surface))", border: "color-mix(in srgb, #7c3aed 35%, var(--edge))" }),
  });

  function resolveHost(target, fallbackSelector) {
    if (typeof target === "string") return safeRoot.querySelector(target);
    if (target && typeof target.append === "function") return target;
    if (fallbackSelector) {
      const existing = safeRoot.querySelector(fallbackSelector);
      if (existing) return existing;
    }
    const created = safeRoot.createElement("div");
    const container = safeRoot.querySelector('[data-ui="card"]') || safeRoot;
    container.append(created);
    return created;
  }

  const safeUi = Object.freeze({
    state(initial = {}, onChange) {
      const local = new Map();
      const allKeys = new Set(bridge ? bridge.keys() : []);
      if (initial && typeof initial === "object") {
        for (const [k, v] of Object.entries(initial)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          allKeys.add(k);
          if (bridge) {
            if (!bridge.has(k)) bridge.define(k, v);
          } else {
            local.set(k, v);
          }
        }
      }
      const store = {};
      let syncing = false;
      for (const k of allKeys) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        Object.defineProperty(store, k, {
          enumerable: true,
          get() { return bridge ? bridge.get(k) : local.get(k); },
          set(next) {
            if (bridge) {
              syncing = true;
              try { bridge.set(k, next); }
              finally { syncing = false; }
            } else {
              local.set(k, next);
            }
            if (typeof onChange === "function") invoke(() => onChange(store, k));
          },
        });
      }
      if (bridge) {
        bridge.refresh();
        if (typeof onChange === "function") {
          const unsub = bridge.subscribe(changedKey => {
            if (!syncing && !disposed) invoke(() => onChange(store, changedKey));
          });
          onCleanup(unsub);
        }
      }
      if (typeof onChange === "function") {
        Promise.resolve().then(() => {
          if (!disposed) invoke(() => onChange(store, null));
        });
      }
      return store;
    },
    label(key) { return bridge ? bridge.label(String(key)) : undefined; },
    value(key) { return bridge ? bridge.cssValue(String(key)) : undefined; },
    on(target, event, handler) {
      if (typeof handler !== "function") return () => {};
      const nodes = typeof target === "string"
        ? safeRoot.querySelectorAll(target)
        : target && typeof target.addEventListener === "function" ? [target] : [];
      const type = String(event);
      for (const node of nodes) node.addEventListener(type, handler);
      return () => {
        for (const node of nodes) node.removeEventListener(type, handler);
      };
    },
    steps(count, draw, host) {
      if (!Number.isSafeInteger(count) || count < 1 || typeof draw !== "function") {
        throw new TypeError("ui.steps 需要正整数步数和绘制函数");
      }
      const container = resolveHost(host, ".ui-steps");
      container.classList.add("ui-steps");
      let current = 1;
      const progress = safeRoot.createElement("output");
      progress.setAttribute("aria-live", "polite");
      function makeBtn(text, onClick) {
        const btn = safeRoot.createElement("button");
        btn.textContent = text;
        btn.addEventListener("click", onClick);
        return btn;
      }
      const prevBtn = makeBtn("上一步", () => show(current - 1));
      const nextBtn = makeBtn("下一步", () => show(current === count ? 1 : current + 1));
      function show(value) {
        current = Math.max(1, Math.min(count, Math.round(Number(value) || 1)));
        prevBtn.disabled = current === 1;
        progress.textContent = "第 " + current + " / " + count + " 步";
        progress.style.setProperty("--step-progress", (100 * current / count) + "%");
        nextBtn.textContent = current === count ? "重新演示" : "下一步";
        draw(current);
        scheduleResize();
      }
      container.replaceChildren(prevBtn, progress, nextBtn);
      show(1);
      return Object.freeze({
        get step() { return current; },
        next() { show(current === count ? 1 : current + 1); },
        prev() { show(current - 1); },
        go(n) { show(n); },
      });
    },
    loop(tick, opts = {}) {
      if (typeof tick !== "function") throw new TypeError("ui.loop 需要回调函数");
      const interval = Math.max(0, Number(opts?.interval) || 0);
      const reduced = safeMatchMedia("(prefers-reduced-motion: reduce)").matches;
      let playing = false;
      let timerId = 0;
      let rafId = 0;
      let lastTs = 0;
      let elapsed = 0;
      let frame = 0;
      let playBtn = null;

      function syncBtn() {
        if (!playBtn) return;
        playBtn.textContent = playing ? "暂停" : "播放";
        playBtn.setAttribute("aria-pressed", String(playing));
      }
      function stopHandles() {
        if (timerId) { safeClearInterval(timerId); timerId = 0; }
        if (rafId) { safeCancelAnimationFrame(rafId); rafId = 0; }
      }
      function stepOnce(dt) {
        frame++;
        elapsed += dt;
        invoke(() => tick(dt, elapsed, frame));
      }
      function rafStep(ts) {
        if (!playing || disposed) return;
        const dt = lastTs ? Math.min(0.05, Math.max(0, (ts - lastTs) / 1000)) : 0.016;
        lastTs = ts;
        stepOnce(dt);
        if (playing && !disposed) rafId = safeRequestAnimationFrame(rafStep);
      }
      function play() {
        if (playing || disposed) return;
        playing = true;
        syncBtn();
        if (interval > 0) {
          const ms = Math.max(MIN_INTERVAL_MS, interval);
          timerId = safeSetInterval(() => stepOnce(ms / 1000), ms);
        } else {
          lastTs = 0;
          rafId = safeRequestAnimationFrame(rafStep);
        }
      }
      function pause() {
        if (!playing) return;
        playing = false;
        stopHandles();
        syncBtn();
      }
      function reset() {
        elapsed = 0;
        frame = 0;
        lastTs = 0;
        if (typeof opts?.onReset === "function") invoke(() => opts.onReset());
        else stepOnce(0);
      }
      if (opts?.controls) {
        const host = resolveHost(opts.controls === true ? null : opts.controls, null);
        host.classList.add("ui-row");
        playBtn = safeRoot.createElement("button");
        playBtn.addEventListener("click", () => (playing ? pause() : play()));
        const stepBtn = safeRoot.createElement("button");
        stepBtn.textContent = "单步";
        stepBtn.addEventListener("click", () => { pause(); stepOnce(interval > 0 ? interval / 1000 : 0.016); });
        const resetBtn = safeRoot.createElement("button");
        resetBtn.textContent = "重置";
        resetBtn.addEventListener("click", reset);
        host.replaceChildren(playBtn, stepBtn, resetBtn);
        syncBtn();
      }
      onCleanup(pause);
      if (opts?.autoplay !== false && !reduced) play();
      return Object.freeze({
        get playing() { return playing; },
        play,
        pause,
        toggle() { if (playing) pause(); else play(); },
        step() { pause(); stepOnce(interval > 0 ? interval / 1000 : 0.016); },
        reset,
      });
    },
    tone(name) {
      return TONE_MAP[String(name)] || TONE_MAP.neutral;
    },
  });

  const envEntries = [
    ["root", safeRoot],
    ["document", safeDocument],
    ["ui", safeUi],
    ["setTimeout", safeSetTimeout],
    ["clearTimeout", safeClearTimeout],
    ["setInterval", safeSetInterval],
    ["clearInterval", safeClearInterval],
    ["requestAnimationFrame", safeRequestAnimationFrame],
    ["cancelAnimationFrame", safeCancelAnimationFrame],
    ["getComputedStyle", safeGetComputedStyle],
    ["matchMedia", safeMatchMedia],
    ["performance", safePerformance],
    ["onCleanup", onCleanup],
    ["console", SAFE_CONSOLE],
    ["Object", SAFE_OBJECT],
    ["__k", __k],
    ["__tick", __tick],
    ...SHADOWED_GLOBALS.map(name => [name, undefined]),
  ];

  const paramNames = envEntries.map(([name]) => name);
  const paramValues = envEntries.map(([, value]) => value);

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const id of timeouts) window.clearTimeout(id);
    timeouts.clear();
    for (const id of intervals) window.clearInterval(id);
    intervals.clear();
    for (const id of rafs) window.cancelAnimationFrame(id);
    rafs.clear();
    for (const rec of listenerRecords) {
      rec.target.removeEventListener(rec.type, rec.wrappedFn, rec.capture);
    }
    listenerRecords.length = 0;
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* ignore cleanup errors */ }
    }
  }

  for (let i = 0; i < compiled.length; i++) {
    if (disposed) break;
    setScriptAnchor(scriptAnchors[i]);
    // Run inside a block scope so top-level let/const/class declarations
    // (e.g. `const root = ...` or `const open = false`) can safely shadow
    // sandbox parameters without triggering a redeclaration SyntaxError.
    const runner = new Function(...paramNames, '"use strict";\n{\n' + compiled[i] + '\n}');
    invoke(() => runner(...paramValues));
  }
  setScriptAnchor(null);

  return { dispose };
}
