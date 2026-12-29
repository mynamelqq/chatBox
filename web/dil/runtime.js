// DIL 2.0 Scoped Reactive Runtime (State Lifecycle + Explicit Dependency Graph + Unified Data Tiers).
// Powered by local @vue/reactivity (ref, computed, effect, stop) with strict Active/Suspended/Disposed lifecycle.

import { computed, ref, shallowRef, stop } from "../vendor/vue-reactivity.js";
import { DEFAULT_SECURITY_LIMITS, getRuntimeCapabilities } from "./catalog.js";
import { createDependencyGraph } from "./graph.js";
import { evaluateAst, invokeCallable, isSafeClosure, markHostFn, DilDiagnosticError } from "./expr.js";
import { createDilTelemetry } from "./telemetry.js";
import { createClock, motionFunctions } from "./animation.js";

function createScopeRecord(scopeId, parentId = null) {
  return {
    id: scopeId,
    parentId,
    graph: createDependencyGraph(),
    // slotKey -> { slotKey, name, setterName, ref, set, initAst, status: "active"|"suspended"|"disposed", generation }
    states: new Map(),
    // name -> slotKey (active variable binding -> stable slot)
    varToSlot: new Map(),
    // setterName -> hostFn
    setters: new Map(),
    // name -> { computedRef, ast, source, status }
    deriveds: new Map(),
    // widgetId::key -> { ref, status: "active"|"suspended"|"disposed", generation }
    widgetStates: new Map(),
    // Tracks structural binding changes so readers can re-evaluate when new @body decls stream in.
    revision: shallowRef(0),
    // Stores all synced body decls per blockId so multiple DIL islands in the same message share root scope cleanly.
    blockBodies: new Map(),
  };
}

export function createDilRuntime({
  capabilities = null,
  limits = DEFAULT_SECURITY_LIMITS,
  telemetry = null,
  resourceScheduler = null,
  actionRegistry = null,
} = {}) {
  const scopes = new Map();
  const activeEffects = new Set();
  const motionDisposers = new Set();
  function onMotionDispose(dispose) {
    motionDisposers.add(dispose);
    return () => { if (motionDisposers.delete(dispose)) dispose(); };
  }
  const metrics = telemetry || createDilTelemetry();
  let generation = 0;
  let disposed = false;

  const resolvedLimits = { ...DEFAULT_SECURITY_LIMITS, ...limits };
  const resolvedCaps = capabilities || getRuntimeCapabilities();
  const helpers = motionFunctions(resolvedLimits);
  let collecting = null;
  let samples = null;
  // Capture actual reads, including transitive @body dependencies and closures.
  function captureMotion(read) {
    const parent = collecting;
    const clocks = collecting = new Set();
    try { return { value: read(), clocks }; }
    finally {
      collecting = parent;
      if (parent) for (const clock of clocks) parent.add(clock);
    }
  }
  function motionPass(read) {
    const previous = samples;
    samples = new Map();
    try { return read(); } finally { samples = previous; }
  }
  function readDerived(d) {
    let result = samples?.get(d);
    if (!result) {
      result = d.live ? captureMotion(d.evaluate) : d.computedRef.value;
      if (result.clocks.size) {
        d.live = true;
        samples?.set(d, result);
      }
    }
    if (collecting) for (const clock of result.clocks) collecting.add(clock);
    return result.value;
  }

  function ensureScope(scopeId = "root", parentId = null) {
    let rec = scopes.get(scopeId);
    if (!rec) {
      rec = createScopeRecord(scopeId, scopeId === "root" ? null : (parentId || "root"));
      scopes.set(scopeId, rec);
    }
    return rec;
  }

  ensureScope("root", null);

  // Build DIL namespace object exposed to L2 expressions & callbacks.
  function makeDilNamespace(scopeId) {
    const ns = Object.assign(Object.create(null), helpers);
    ns.action = markHostFn((name, params = null) => {
      if (!actionRegistry) {
        throw new DilDiagnosticError("runtime", "ACTION_UNAVAILABLE", "当前环境未启用宿主动作系统");
      }
      return actionRegistry.dispatch(String(name), params, {
        runtime: api,
        scopeId,
        capabilities: resolvedCaps,
      });
    }, { sideEffect: true, name: "DIL.action" });
    return Object.freeze(ns);
  }

  function buildScopeFrame(scopeId = "root") {
    const rec = ensureScope(scopeId);
    const parentFrame = rec.parentId ? buildScopeFrame(rec.parentId) : null;
    const dilNs = makeDilNamespace(scopeId);

    return {
      has(name) {
        if (name === "DIL") return true;
        // Track scope structural revision so new streaming @body bindings re-trigger effects.
        void rec.revision.value;
        if (rec.varToSlot.has(name)) return true;
        if (rec.setters.has(name)) return true;
        if (rec.deriveds.has(name)) return true;
        return parentFrame ? parentFrame.has(name) : false;
      },
      get(name) {
        if (name === "DIL") return dilNs;
        void rec.revision.value;
        if (rec.varToSlot.has(name)) {
          const slot = rec.states.get(rec.varToSlot.get(name));
          if (slot && slot.status !== "disposed") return slot.ref.value;
        }
        if (rec.setters.has(name)) return rec.setters.get(name);
        if (rec.deriveds.has(name)) {
          const d = rec.deriveds.get(name);
          if (d && d.status !== "disposed") return readDerived(d);
        }
        return parentFrame ? parentFrame.get(name) : undefined;
      },
    };
  }

  // Merge all @body declarations belonging to `scopeId` across blocks and sync them transactionally.
  function syncScopeBodies(scopeId, blockId, declarations, { committed = false, pending = null } = {}) {
    if (disposed) return;
    const rec = ensureScope(scopeId);
    const prevBlockDecls = rec.blockBodies.get(blockId);
    rec.blockBodies.set(blockId, declarations);

    // Flatten ordered declarations for this scope across its blocks.
    const merged = [];
    for (const list of rec.blockBodies.values()) {
      for (const d of list) merged.push(d);
    }

    let plan;
    try {
      plan = rec.graph.sync(merged);
    } catch (err) {
      // Rollback block declaration table on compile/cycle failure so runtime stays intact!
      if (prevBlockDecls) rec.blockBodies.set(blockId, prevBlockDecls);
      else rec.blockBodies.delete(blockId);
      metrics.recordFailure(err);
      throw err;
    }

    generation += 1;
    const touchedSlots = new Set();
    const touchedVars = new Set();
    const touchedSetters = new Set();
    const touchedDeriveds = new Set();

    const frame = buildScopeFrame(scopeId);

    for (const name of plan.order) {
      const entry = plan.nodes.get(name);
      const decl = entry.decl;
      if (decl.kind === "state") {
        const slotKey = decl.explicitKey || decl.name;
        touchedSlots.add(slotKey);
        touchedVars.add(decl.name);

        let slot = rec.states.get(slotKey);
        if (slot && slot.status !== "disposed") {
          // Preserve existing reactive Ref and user value across streaming updates!
          slot.name = decl.name;
          slot.setterName = decl.setterName;
          slot.initAst = decl.initAst;
          slot.status = "active";
          slot.generation = generation;
        } else {
          const initVal = evaluateAst(decl.initAst, [frame], {
            limits: resolvedLimits,
            allowSideEffects: false,
          });
          const stateRef = ref(initVal);
          const set = markHostFn((ctx, next) => {
            if (disposed) return;
            if (isSafeClosure(next)) {
              stateRef.value = invokeCallable(next, [stateRef.value], ctx);
            } else {
              stateRef.value = next;
            }
          }, { sideEffect: true, contextual: true, name: decl.setterName || `set_${decl.name}` });
          slot = {
            slotKey,
            name: decl.name,
            setterName: decl.setterName,
            ref: stateRef,
            set,
            initAst: decl.initAst,
            status: "active",
            generation,
          };
          rec.states.set(slotKey, slot);
        }

        rec.varToSlot.set(decl.name, slotKey);
        if (decl.setterName) {
          rec.setters.set(decl.setterName, slot.set);
          touchedSetters.add(decl.setterName);
        }
      } else if (decl.kind === "derived") {
        touchedDeriveds.add(decl.name);
        const existing = rec.deriveds.get(decl.name);
        if (!existing || existing.status === "disposed" || plan.invalidated.has(decl.name)) {
          const callee = decl.ast.type === "CallExpression" && decl.ast.callee;
          const hook = callee?.object?.name === "DIL" && !callee.computed && callee.property.name;
          let evaluate = () => evaluateAst(decl.ast, [frame], { limits: resolvedLimits });
          if (hook === "useTime" || hook === "useTimeline") {
            const arg = decl.ast.arguments[0];
            const options = arg ? evaluateAst(arg, [frame], {limits:resolvedLimits}) : null;
            const clock = createClock(hook,options,()=>{if (!disposed) rec.revision.value++;});
            evaluate = () => {
              collecting?.add(clock);
              return clock.sample();
            };
          }
          const computedRef = computed(() => captureMotion(evaluate));
          rec.deriveds.set(decl.name, {
            computedRef, evaluate,
            ast: decl.ast,
            source: decl.source,
            status: "active",
          });
        } else {
          existing.status = "active";
        }
      }
    }

    // Lifecycle transitions for untouched states/deriveds:
    // - Streaming / temporary absence -> "suspended" (value retained!)
    // - Committed permanent removal -> "disposed" (and var binding removed)
    for (const [slotKey, slot] of rec.states) {
      if (!touchedSlots.has(slotKey) && slot.status !== "disposed") {
        slot.status = committed ? "disposed" : "suspended";
      }
    }
    for (const [varName] of [...rec.varToSlot]) {
      if (!touchedVars.has(varName) && committed) rec.varToSlot.delete(varName);
    }
    for (const [setterName] of [...rec.setters]) {
      if (!touchedSetters.has(setterName) && committed) rec.setters.delete(setterName);
    }
    for (const [name, d] of rec.deriveds) {
      if (!touchedDeriveds.has(name) && d.status !== "disposed") {
        d.status = committed ? "disposed" : "suspended";
        if (committed) rec.deriveds.delete(name);
      }
    }

    if (pending) pending.add(rec);
    else rec.revision.value += 1;
    return plan;
  }

  // Publish structural changes only after all scopes have compiled and initialized.
  function syncBlock(blockId, bodies, committed, verify = null) {
    if (disposed) return;
    const pending = new Set();
    const backups = new Map();
    const retained = [];
    const ids = new Set(bodies.keys());
    for (const rec of scopes.values()) {
      if (rec.blockBodies.has(blockId)) ids.add(rec.id);
    }
    try {
      for (const id of ids) {
        const rec = ensureScope(id);
        const before = rec.blockBodies.get(blockId) || [];
        const after = bodies.get(id) || [];
        for (const decl of after) {
          if (decl.kind !== "state") continue;
          const key = decl.explicitKey || decl.name;
          const slot = rec.states.get(key);
          if (slot && slot.status !== "disposed") {
            retained.push({ rec, key, ref: slot.ref, value: slot.ref.value });
          }
        }
        if (before.length === after.length && before.every((d, i) => d.source === after[i].source)
            && !(committed && [rec.states, rec.deriveds].some(map =>
              [...map.values()].some(entry => entry.status === "suspended")))) continue;
        const backup = {};
        for (const key of ["blockBodies", "states", "varToSlot", "setters", "deriveds"]) {
          backup[key] = rec[key];
          rec[key] = new Map(rec[key]);
        }
        backups.set(rec, backup);
        for (const map of [rec.states, rec.deriveds]) {
          for (const [key, entry] of map) map.set(key, { ...entry });
        }
        syncScopeBodies(id, blockId, after, { committed, pending });
        if (committed && !after.length) rec.blockBodies.delete(blockId);
      }
      if (pending.size) verify?.();
    } catch (err) {
      for (const [rec, backup] of backups) {
        Object.assign(rec, backup);
        rec.graph.sync([...rec.blockBodies.values()].flat());
      }
      throw err;
    }
    for (const { rec, key, ref, value } of retained) {
      const current = rec.states.get(key);
      metrics.recordStatePreservation(current?.status === "active" &&
        current.ref === ref && Object.is(current.ref.value, value));
    }
    for (const rec of pending) rec.revision.value++;
  }

  // Managed state for uncontrolled L1 widgets (e.g. <tabs defaultValue>, <accordion-item>)
  // so user interactions survive streaming updates and conditional hide/show (Suspended).
  function useWidgetState(scopeId, widgetKey, initialValue) {
    const rec = ensureScope(scopeId);
    let entry = rec.widgetStates.get(widgetKey);
    if (!entry || entry.status === "disposed") {
      entry = { ref: ref(initialValue), initialValue, status: "active", generation };
      rec.widgetStates.set(widgetKey, entry);
    } else {
      entry.status = "active";
      entry.generation = generation;
      entry.initialValue = initialValue;
    }
    return entry.ref;
  }

  function markWidgetStatesLifecycle(blockId, activeKeys) {
    for (const rec of scopes.values()) {
      for (const [key, entry] of rec.widgetStates) {
        if (!key.startsWith(blockId + "/")) continue;
        if (!activeKeys) rec.widgetStates.delete(key);
        else entry.status = activeKeys.has(key) ? "active" : "suspended";
      }
    }
  }

  function resetScope(scopeId = "root", { inherit = false } = {}) {
    const rec = scopes.get(scopeId);
    if (!rec) return false;
    // An implicit reset inside a layout scope follows inherited state to its nearest owner.
    if (inherit && !rec.varToSlot.size && rec.parentId) {
      const visited = new Set([scopeId]);
      let parent = scopes.get(rec.parentId);
      while (parent && !visited.has(parent.id)) {
        if (parent.varToSlot.size) {
          resetScope(parent.id);
          break;
        }
        visited.add(parent.id);
        parent = scopes.get(parent.parentId);
      }
    }
    const frame = buildScopeFrame(scopeId);
    // Reset dependencies before dependent initializers even after a reorder.
    for (const name of rec.graph.order()) {
      const slot = rec.states.get(rec.varToSlot.get(name));
      if (!slot || slot.status !== "active") continue;
      slot.ref.value = evaluateAst(slot.initAst, [frame], {
        limits: resolvedLimits,
        allowSideEffects: false,
      });
    }
    for (const entry of [...rec.widgetStates.values()]) entry.ref.value = entry.initialValue;
    return true;
  }

  function getStateSnapshot(scopeId = "root") {
    const rec = scopes.get(scopeId);
    if (!rec) return {};
    const out = {};
    for (const [k, slot] of rec.states) {
      out[k] = { value: slot.ref.value, status: slot.status, name: slot.name };
    }
    return out;
  }

  function registerEffect(runner) {
    activeEffects.add(runner);
    return () => {
      stop(runner);
      activeEffects.delete(runner);
    };
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    for (const dispose of motionDisposers) dispose();
    motionDisposers.clear();
    for (const runner of activeEffects) stop(runner);
    activeEffects.clear();
    for (const rec of scopes.values()) {
      for (const slot of rec.states.values()) slot.status = "disposed";
      for (const entry of rec.widgetStates.values()) entry.status = "disposed";
      rec.graph.clear();
    }
    scopes.clear();
    resourceScheduler?.disposeAll?.();
  }

  const api = {
    captureMotion, motionPass, onMotionDispose,
    capabilities: resolvedCaps,
    limits: resolvedLimits,
    telemetry: metrics,
    resourceScheduler,
    actionRegistry,
    ensureScope,
    syncScopeBodies,
    syncBlock,
    buildScopeFrame,
    useWidgetState,
    markWidgetStatesLifecycle,
    resetScope,
    getStateSnapshot,
    registerEffect,
    destroy,
    get isDisposed() { return disposed; },
  };

  return api;
}
