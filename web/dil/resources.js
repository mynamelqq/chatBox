// DIL 2.0 Frontend Resource Scheduler (DilResourceScheduler).
// Manages external async resources (starting with AsyncImage, extensible to data/API resources)
// with priority queuing, config-isolated caching, deduplication, cancellation, and per-message budgets.

import { DEFAULT_SECURITY_LIMITS } from "./catalog.js";

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

export function createResourceScheduler({
  limits = DEFAULT_SECURITY_LIMITS,
  configVersion = "v1",
  telemetry = null,
  fetcher = null,
} = {}) {
  const resolvedLimits = { ...DEFAULT_SECURITY_LIMITS, ...limits };
  const cache = new Map(); // cacheKey -> { id, kind, status, data, error, updatedAt, promise }
  const queue = []; // pending tasks sorted by priority
  const activeTasks = new Set();
  let activeCount = 0;
  let totalScheduled = 0;
  let disposed = false;

  function makeCacheKey(kind, params) {
    const normalized = {
      kind,
      type: params.type || "web",
      query: String(params.query || "").trim().replace(/\s+/g, " "),
      count: Number(params.count || 5),
      v: configVersion,
    };
    return JSON.stringify(normalized);
  }

  function pump() {
    if (disposed) return;
    queue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    while (activeCount < resolvedLimits.maxConcurrentResources && queue.length > 0) {
      const task = queue.shift();
      if (task.aborted) continue;
      runTask(task);
    }
  }

  function runTask(task) {
    activeCount += 1;
    const controller = new AbortController();
    task.controller = controller;
    activeTasks.add(task);
    const timeoutId = setTimeout(() => controller.abort(), task.timeoutMs);

    const doFetch = fetcher || defaultImageFetcher;
    Promise.resolve()
      .then(() => doFetch(task.kind, task.params, controller.signal))
      .then(data => {
        if (disposed || task.aborted) return;
        const entry = {
          id: task.cacheKey,
          kind: task.kind,
          status: "success",
          data,
          error: null,
          updatedAt: Date.now(),
        };
        cache.set(task.cacheKey, entry);
        task.resolve(entry);
      })
      .catch(err => {
        if (disposed || task.aborted) return;
        const entry = {
          id: task.cacheKey,
          kind: task.kind,
          status: "error",
          data: null,
          error: err?.message || "资源加载失败",
          updatedAt: Date.now(),
        };
        // Do not pin failed entries in cache so user retry always hits fresh network.
        cache.delete(task.cacheKey);
        task.resolve(entry);
      })
      .finally(() => {
        clearTimeout(timeoutId);
        activeTasks.delete(task);
        activeCount = Math.max(0, activeCount - 1);
        pump();
      });
  }

  let seq = 0;

  function abortTask(task) {
    task.aborted = true;
    task.controller?.abort();
    if (cache.get(task.cacheKey)?.task === task) cache.delete(task.cacheKey);
    task.resolve({ id: task.cacheKey, kind: task.kind, status: "cancelled", data: null });
  }

  function subscribe(task) {
    task.subscribers++;
    let cancelled = false;
    return { promise: task.promise, cancel() {
      if (cancelled) return;
      cancelled = true;
      const idx = queue.indexOf(task);
      if (--task.subscribers === 0 && idx >= 0) {
        queue.splice(idx, 1);
        abortTask(task);
      }
    } };
  }

  // Request a resource. Returns { promise, cancel() }.
  function request(kind, params, { priority = "normal", timeoutMs = 8000, bypassCache = false } = {}) {
    if (disposed) {
      return {
        promise: Promise.resolve({ id: "", kind, status: "error", data: null, error: "已销毁", updatedAt: Date.now() }),
        cancel() {},
      };
    }
    const cacheKey = makeCacheKey(kind, params);
    const existing = cache.get(cacheKey);

    if (!bypassCache && existing && existing.status === "success") {
      telemetry?.recordResourceRequest(true);
      return { promise: Promise.resolve(existing), cancel() {} };
    }
    if (existing && existing.status === "loading" && existing.promise) {
      telemetry?.recordResourceRequest(true);
      return subscribe(existing.task);
    }

    if (totalScheduled >= resolvedLimits.maxResourcesPerMessage) {
      telemetry?.recordResourceRequest(false);
      return {
        promise: Promise.resolve({
          id: cacheKey,
          kind,
          status: "error",
          data: null,
          error: `单条消息外部资源请求已达上限 (${resolvedLimits.maxResourcesPerMessage})`,
          updatedAt: Date.now(),
        }),
        cancel() {},
      };
    }

    totalScheduled += 1;
    telemetry?.recordResourceRequest(false);

    let resolveFn;
    const promise = new Promise(resolve => { resolveFn = resolve; });
    const task = {
      seq: ++seq,
      rank: PRIORITY_RANK[priority] ?? 1,
      kind,
      params,
      cacheKey,
      timeoutMs,
      aborted: false,
      controller: null,
      resolve: resolveFn,
      promise,
      subscribers: 0,
    };

    cache.set(cacheKey, {
      id: cacheKey,
      kind,
      status: "loading",
      task,
      data: null,
      error: null,
      updatedAt: Date.now(),
      promise,
    });

    queue.push(task);
    pump();

    return subscribe(task);
  }

  function disposeAll() {
    disposed = true;
    for (const task of queue) abortTask(task);
    queue.length = 0;
    for (const task of activeTasks) abortTask(task);
    activeTasks.clear();
    cache.clear();
  }

  return {
    request,
    disposeAll,
    getStats: () => ({ totalScheduled, cached: cache.size, activeCount, queued: queue.length }),
  };
}

async function defaultImageFetcher(kind, params, signal) {
  if (kind !== "image") throw new Error(`不支持的资源类型: ${kind}`);
  const response = await fetch("/api/images/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: String(params.query || "").trim(),
      type: params.type === "stock" ? "stock" : "web",
      count: Math.max(1, Math.min(10, Number(params.count) || 5)),
    }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(data.images)) {
    throw new Error(typeof data.detail === "string" ? data.detail : "图片搜索失败");
  }
  return data;
}
