// DIL 2.0 Local Observability & Quality Telemetry Collector.
// Pure in-memory metrics (zero network telemetry), exposed on globalThis.__dilMetrics
// for Playwright E2E assertions and developer diagnostics.

const MAX_SAMPLES = 200;

function pushSample(list, value) {
  if (!Number.isFinite(value)) return;
  list.push(value);
  if (list.length > MAX_SAMPLES) list.shift();
}

function summarize(list) {
  if (!list.length) return { count: 0, avgMs: 0, maxMs: 0 };
  let sum = 0;
  let max = 0;
  for (const v of list) {
    sum += v;
    if (v > max) max = v;
  }
  return {
    count: list.length,
    avgMs: Number((sum / list.length).toFixed(3)),
    maxMs: Number(max.toFixed(3)),
  };
}

export function createDilTelemetry() {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const data = {
    firstVisualPaintMs: null,
    firstInteractivePaintMs: null,
    parseSamples: [],
    compileSamples: [],
    patchSamples: [],
    statePreservationAttempts: 0,
    statePreservationHits: 0,
    domTotalNodes: 0,
    domReusedNodes: 0,
    componentFailures: 0,
    securityRejections: 0,
    resourceRequests: 0,
    resourceCacheHits: 0,
    transactionsCommitted: 0,
    transactionsAborted: 0,
  };

  function now() {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  const api = {
    markVisualPaint() {
      if (data.firstVisualPaintMs === null) {
        data.firstVisualPaintMs = Number((now() - startedAt).toFixed(2));
      }
    },
    markInteractivePaint() {
      if (data.firstInteractivePaintMs === null) {
        data.firstInteractivePaintMs = Number((now() - startedAt).toFixed(2));
      }
    },
    recordParse(ms) { pushSample(data.parseSamples, ms); },
    recordCompile(ms) { pushSample(data.compileSamples, ms); },
    recordPatch(ms) { pushSample(data.patchSamples, ms); },
    recordStatePreservation(preserved) {
      data.statePreservationAttempts += 1;
      if (preserved) data.statePreservationHits += 1;
    },
    recordDomPatch(total, reused) {
      data.domTotalNodes += total;
      data.domReusedNodes += reused;
    },
    recordFailure(err) {
      data.componentFailures += 1;
      if (err?.code && String(err.code).startsWith("SECURITY_")) {
        data.securityRejections += 1;
      }
    },
    recordSecurityRejection() { data.securityRejections += 1; },
    recordResourceRequest(cacheHit = false) {
      data.resourceRequests += 1;
      if (cacheHit) data.resourceCacheHits += 1;
    },
    recordTransaction(committed) {
      if (committed) data.transactionsCommitted += 1;
      else data.transactionsAborted += 1;
    },
    snapshot() {
      return {
        firstVisualPaintMs: data.firstVisualPaintMs,
        firstInteractivePaintMs: data.firstInteractivePaintMs,
        parse: summarize(data.parseSamples),
        compile: summarize(data.compileSamples),
        patch: summarize(data.patchSamples),
        statePreservationAttempts: data.statePreservationAttempts,
        statePreservationHits: data.statePreservationHits,
        statePreservationRate: data.statePreservationAttempts
          ? Number((data.statePreservationHits / data.statePreservationAttempts).toFixed(4))
          : null,
        domReuseRate: data.domTotalNodes
          ? Number((data.domReusedNodes / data.domTotalNodes).toFixed(4))
          : 1,
        componentFailures: data.componentFailures,
        securityRejections: data.securityRejections,
        resourceRequests: data.resourceRequests,
        resourceCacheHitRate: data.resourceRequests
          ? Number((data.resourceCacheHits / data.resourceRequests).toFixed(4))
          : 1,
        transactionsCommitted: data.transactionsCommitted,
        transactionsAborted: data.transactionsAborted,
      };
    },
  };

  if (typeof globalThis !== "undefined") {
    globalThis.__dilTelemetryRegistry ??= [];
    globalThis.__dilTelemetryRegistry.push(api);
    if (globalThis.__dilTelemetryRegistry.length > 32) {
      globalThis.__dilTelemetryRegistry.shift();
    }
    globalThis.__dilMetrics = () => api.snapshot();
  }

  return api;
}
