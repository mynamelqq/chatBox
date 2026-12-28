// DIL 2.0 Explicit Dependency Graph for @body State & Derived Declarations.
// Provides:
// - Static cycle detection (rejects circular derived definitions at compile time)
// - Deterministic topological evaluation order
// - Minimal invalidation propagation when streaming adds/updates/removes declarations

import { DilDiagnosticError } from "./expr.js";

export function createDependencyGraph() {
  // nodeName -> { kind: "state"|"derived", deps: Set<string>, source: string }
  let nodes = new Map();
  let sorted = [];

  function sync(declarations) {
    const nextNodes = new Map();
    const stateSetters = new Set();
    const slots = new Set();

    for (const decl of declarations) {
      if (nextNodes.has(decl.name) || stateSetters.has(decl.name)) {
        throw new DilDiagnosticError("compile", "DUPLICATE_DECLARATION", `同一作用域中重复声明了变量 ${decl.name}`);
      }
      nextNodes.set(decl.name, {
        kind: decl.kind,
        deps: new Set(decl.deps || []),
        source: decl.source || "",
        decl,
      });
      if (decl.kind === "state") {
        const key = decl.explicitKey || decl.name;
        if (slots.has(key)) throw new DilDiagnosticError("compile", "DUPLICATE_STATE_KEY", "同一作用域的状态键重复：" + key);
        slots.add(key);
        if (decl.setterName) {
          if (stateSetters.has(decl.setterName) || nextNodes.has(decl.setterName)) {
            throw new DilDiagnosticError("compile", "DUPLICATE_DECLARATION", "状态更新函数重名：" + decl.setterName);
          }
          stateSetters.add(decl.setterName);
        }
      }
    }

    // Build adjacency list only among declared variables in this scope.
    const dependents = new Map();
    for (const name of nextNodes.keys()) dependents.set(name, new Set());
    for (const [name, info] of nextNodes) {
      for (const dep of info.deps) {
        if (nextNodes.has(dep)) {
          dependents.get(dep).add(name);
        }
      }
    }

    // 3-color DFS cycle detection + topological ordering.
    const color = new Map(); // 0=unvisited, 1=visiting, 2=done
    const order = [];

    function visit(name, trail) {
      const c = color.get(name) || 0;
      if (c === 1) {
        const cycle = [...trail.slice(trail.indexOf(name)), name].join(" -> ");
        throw new DilDiagnosticError("compile", "CIRCULAR_DEPENDENCY", `检测到循环依赖：${cycle}`);
      }
      if (c === 2) return;
      color.set(name, 1);
      const info = nextNodes.get(name);
      for (const dep of info.deps) {
        if (nextNodes.has(dep)) visit(dep, [...trail, name]);
      }
      color.set(name, 2);
      order.push(name);
    }

    for (const name of nextNodes.keys()) {
      if (!color.get(name)) visit(name, []);
    }

    // Compute directly changed / added / removed keys and propagate invalidation downstream.
    const invalidated = new Set();
    const removed = new Set();

    for (const oldName of nodes.keys()) {
      if (!nextNodes.has(oldName)) {
        removed.add(oldName);
      }
    }

    for (const [name, info] of nextNodes) {
      const prev = nodes.get(name);
      if (!prev || prev.kind !== info.kind || prev.source !== info.source) {
        invalidated.add(name);
      } else {
        // Also invalidate if any of its deps was removed from this scope.
        for (const dep of info.deps) {
          if (removed.has(dep)) {
            invalidated.add(name);
            break;
          }
        }
      }
    }

    // Propagate invalidation along dependents edges (BFS).
    const queue = [...invalidated];
    while (queue.length) {
      const curr = queue.shift();
      for (const downstream of dependents.get(curr) || []) {
        if (!invalidated.has(downstream)) {
          invalidated.add(downstream);
          queue.push(downstream);
        }
      }
    }

    nodes = nextNodes;
    sorted = order;

    return {
      order,
      invalidated,
      removed,
      dependents,
      nodes: nextNodes,
      stateSetters,
    };
  }

  function snapshot() {
    const out = {};
    for (const [name, info] of nodes) {
      out[name] = { kind: info.kind, deps: [...info.deps] };
    }
    return out;
  }

  function clear() {
    nodes = new Map();
    sorted = [];
  }

  return { sync, snapshot, clear, order: () => sorted };
}
