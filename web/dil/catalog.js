// Single-source DIL 2.0 protocol loader & capability merger (browser + Node safe).

let cachedCatalog = null;
let runtimeCapabilities = null;

async function readLocalCatalogJson() {
  if (typeof window !== "undefined" && typeof fetch === "function") {
    const res = await fetch(new URL("./catalog.json", import.meta.url));
    if (!res.ok) throw new Error("Failed to load DIL catalog.json");
    return res.json();
  }
  const { readFile } = await import("node:fs/promises");
  const raw = await readFile(new URL("./catalog.json", import.meta.url), "utf8");
  return JSON.parse(raw);
}

export async function loadDilCatalog() {
  if (!cachedCatalog) {
    cachedCatalog = await readLocalCatalogJson();
  }
  return cachedCatalog;
}

export function setRuntimeCapabilities(caps) {
  runtimeCapabilities = caps ? structuredClone(caps) : null;
}

export function getRuntimeCapabilities(catalog = cachedCatalog) {
  const base = catalog?.capabilities || {
    animation: true,
    svg: true,
    charts: true,
    images: { web: true, stock: true },
    interactive: true,
    webapp: true,
    three: false,
    actions: ["copyText", "resetScope"],
    externalActions: false,
  };
  if (!runtimeCapabilities) return base;
  return {
    ...base,
    ...runtimeCapabilities,
    images: {
      ...(base.images || {}),
      ...(runtimeCapabilities.images || {}),
    },
  };
}

export function getAllowedDilTags(catalog) {
  const tags = new Set();
  const groups = catalog?.components || {};
  for (const group of Object.values(groups)) {
    for (const tag of Object.keys(group)) tags.add(tag);
  }
  return tags;
}

export function getAllowedSvgTags(catalog) {
  return new Set(catalog?.svgTags || [
    "svg", "title", "desc", "g", "defs", "use",
    "rect", "circle", "ellipse", "path", "line", "polygon", "polyline",
    "text", "tspan", "marker", "linearGradient", "radialGradient", "stop", "clipPath",
  ]);
}

export function getAllowedPropsForTag(catalog, tag) {
  const groups = catalog?.components || {};
  for (const group of Object.values(groups)) {
    if (Object.hasOwn(group, tag)) return new Set(group[tag].props || []);
  }
  return null;
}

// Synchronous default tag sets for zero-latency protocol splitting before async fetch settles.
export const DEFAULT_DIL_TAGS = new Set([
  "box", "row", "col", "grid", "grid-item", "card", "carousel", "divider", "spacer", "scope",
  "title", "text", "caption", "badge", "icon", "metric", "progress", "steps", "step",
  "segmented-control", "radio-group", "slider", "checkbox", "switch", "button", "input", "select", "tabs", "tab",
  "accordion", "accordion-item",
  "svg", "AsyncImage", "AsyncImageGroup", "Chart", "WebApp",
]);

export const SVG_SHORTHANDS = {
  tone: ["g", "rect", "circle", "ellipse", "polygon", "path"],
  soft: ["g", "rect", "circle", "ellipse", "polygon", "path"],
  focus: ["g", "rect", "circle", "ellipse", "polygon", "path"],
  arrow: ["path", "line", "polyline"],
  center: ["g", "text", "tspan"],
  size: ["g", "text", "tspan"],
  muted: ["text", "tspan"],
  heading: ["text", "tspan"],
};

export const DEFAULT_SVG_TAGS = new Set([
  "svg", "title", "desc", "g", "defs", "use",
  "rect", "circle", "ellipse", "path", "line", "polygon", "polyline",
  "text", "tspan", "marker", "linearGradient", "radialGradient", "stop", "clipPath",
]);

export const DEFAULT_SECURITY_LIMITS = Object.freeze({
  maxBytes: 262144,
  maxNodes: 2500,
  maxDepth: 28,
  maxStepsPerEval: 50000,
  maxCallDepth: 16,
  maxArrayItems: 1000,
  maxStringLength: 65536,
  maxResourcesPerMessage: 16,
  maxConcurrentResources: 4,
  maxPrefetchPerTurn: 8,
});
