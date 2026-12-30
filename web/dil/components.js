// DIL 2.0 Native Web Component Adapter & Browser Shadow DOM Block Renderer.
// Implements L1 declarative layout/display/media/SVG/Chart components, L2 reactive controls,
// and L3 ActionRegistry dispatch inside a shared-stylesheet Shadow DOM.

import { app as legacyAppCatalog } from "../render/catalog.js";
import { buildChart, loadCharts } from "../render/chart.js";
import { loadMath, renderBlockMarkdown, renderInlineMarkdown } from "../render/markdown.js";
import { createLoadingState } from "../render/loading.js";
import { isSafeSvgAttr, isSafeSvgElement } from "../svg/validate.js";
import { darkSurface, displayWidth } from "../svg/theme.js";
import { dependency } from "../app-frame/dependencies.js";
import { createAppFrame } from "../app-frame/frame.js?v=19";
import { DEFAULT_DIL_TAGS, DEFAULT_SVG_TAGS } from "./catalog.js";
import { BUILTIN_SVG_MARKERS, createTransactionalDilController, SVG_NS } from "./renderer.js";
import { createDilRuntime } from "./runtime.js";
import { MAX_MOTION_BINDINGS, transitionBinding } from "./animation.js";
import { createResourceScheduler } from "./resources.js";
import { createActionRegistry } from "./actions.js";
import { fitFigureLabels, fitNodeLabels } from "./labels.js?v=dil-10";

// ---- Shared CSSStyleSheet Cache (Zero-copy across all DIL blocks) ----
let themeSheetPromise = null;
let iconDataPromise = null;
let iconDataMap = null;
let iconSheet = null;
const injectedIcons = new Set();

const ICON_SVG_HEAD = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
const ICON_ALIASES = {
  "check-circle": "circle-check",
  "alert-circle": "circle-alert",
  "alert-triangle": "triangle-alert",
  "help-circle": "circle-help",
  "x-circle": "circle-x",
  "plus-circle": "circle-plus",
  "minus-circle": "circle-minus",
  "play-circle": "circle-play",
  "pause-circle": "circle-pause",
  "bar-chart": "chart-column",
  "bar-chart-2": "chart-no-axes-column",
  "bar-chart-3": "chart-column",
  "line-chart": "chart-line",
  "pie-chart": "chart-pie",
  "edit": "square-pen",
  "edit-2": "pen",
  "edit-3": "pen-line",
  "trash": "trash-2",
  "home": "house",
  "sliders": "sliders-horizontal",
  "more-horizontal": "ellipsis",
  "more-vertical": "ellipsis-vertical",
};

function loadThemeSheet() {
  return (themeSheetPromise ??= fetch(new URL("./theme.css?v=dil-37", import.meta.url))
    .then(res => {
      if (!res.ok) throw new Error("无法加载 DIL 样式表");
      return res.text();
    })
    .then(css => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return sheet;
    })
    .catch(err => {
      themeSheetPromise = null;
      throw err;
    }));
}

function loadIconData() {
  return (iconDataPromise ??= fetch(new URL("../vendor/lucide-icons.json", import.meta.url))
    .then(res => (res.ok ? res.json() : null))
    .catch(() => null)
    .then(full => full || (legacyAppCatalog?.libs?.lucide ? dependency("lucide").catch(() => ({})) : {}))
    .then(map => (iconDataMap = map || {})));
}

function ensureIconRule(rawName) {
  if (!rawName || !iconDataMap || !iconSheet) return;
  const key = String(rawName).trim();
  if (!key || injectedIcons.has(key) || !/^[a-z0-9-]+$/i.test(key)) return;
  const norm = key.toLowerCase();
  const resolved = Object.hasOwn(iconDataMap, norm) ? norm : ICON_ALIASES[norm];
  const entry = resolved ? iconDataMap[resolved] : null;
  if (!entry) return;
  const svg = entry.trimStart().startsWith("<svg") || entry.trimStart().startsWith("<!--")
    ? entry
    : `${ICON_SVG_HEAD}${entry}</svg>`;
  iconSheet.insertRule(`.dil-icon[data-name="${key}"]{--icon:url("data:image/svg+xml,${encodeURIComponent(svg)}")}`);
  injectedIcons.add(key);
}

async function loadIconSheet() {
  await loadIconData();
  if (!iconSheet) iconSheet = new CSSStyleSheet();
  return iconSheet;
}

// ---- Safe Design Token Helpers ----
const RADIUS_MAP = { none: "0px", sm: "6px", md: "8px", lg: "12px", xl: "16px", "2xl": "20px", full: "9999px" };
const ALIGN_MAP = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch", baseline: "baseline" };
const JUSTIFY_MAP = { start: "flex-start", center: "center", end: "flex-end", between: "space-between", around: "space-around", evenly: "space-evenly" };
const COLOR_TOKEN_MAP = {
  primary: "var(--dil-ink)",
  secondary: "var(--dil-secondary)",
  muted: "var(--dil-muted)",
  neutral: "var(--dil-neutral-ink)",
  info: "var(--dil-info-ink)",
  blue: "var(--dil-info-ink)",
  success: "var(--dil-success-ink)",
  green: "var(--dil-success-ink)",
  warning: "var(--dil-warning-ink)",
  amber: "var(--dil-warning-ink)",
  danger: "var(--dil-danger-ink)",
  rose: "var(--dil-danger-ink)",
  purple: "var(--dil-purple-ink)",
  teal: "var(--dil-teal-ink)",
};
const BG_TOKEN_MAP = {
  white: "var(--dil-white)",
  surface: "var(--dil-surface)",
  "surface-secondary": "var(--dil-surface-secondary)",
  subtle: "var(--dil-surface-subtle)",
  neutral: "var(--dil-neutral-soft)",
  info: "var(--dil-info-soft)",
  blue: "var(--dil-info-soft)",
  success: "var(--dil-success-soft)",
  green: "var(--dil-success-soft)",
  warning: "var(--dil-warning-soft)",
  amber: "var(--dil-warning-soft)",
  danger: "var(--dil-danger-soft)",
  rose: "var(--dil-danger-soft)",
  purple: "var(--dil-purple-soft)",
  teal: "var(--dil-teal-soft)",
};
const TONE_ALIASES = {
  white: "white",
  neutral: "neutral",
  subtle: "neutral",
  info: "info",
  blue: "info",
  success: "success",
  green: "success",
  warning: "warning",
  amber: "warning",
  danger: "danger",
  rose: "danger",
  purple: "purple",
  teal: "teal",
};
const SAFE_COLOR_RE = /^(?:transparent|currentColor|#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\))$/i;
const SAFE_LEN_RE = /^\d+(?:\.\d+)?(?:px|%|rem|em)$/;

function safeColor(value, tokenMap = COLOR_TOKEN_MAP) {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (Object.hasOwn(tokenMap, v)) return tokenMap[v];
  return SAFE_COLOR_RE.test(v) ? v : "";
}

function safeRadius(val) {
  if (val === true) return RADIUS_MAP.lg;
  if (val === false) return "0px";
  if (typeof val === "string") {
    const v = val.trim();
    if (Object.hasOwn(RADIUS_MAP, v)) return RADIUS_MAP[v];
    const px = /^(\d+(?:\.\d+)?)px$/.exec(v);
    if (px) return `${Math.min(48, Math.round(Number(px[1])))}px`;
  }
  const n = Number(val);
  if (Number.isFinite(n) && n >= 0 && n <= 48) return `${Math.round(n)}px`;
  return "";
}

const spacing = { xs: 4, sm: 6, md: 10, lg: 14, xl: 18 };
const cardPadding = { xs: 4, sm: 6, md: 8, lg: 10, xl: 14 };
function spacePx(val) {
  if (typeof val === "string") {
    if (Object.hasOwn(spacing, val)) return `${spacing[val]}px`;
    const px = /^(\d+(?:\.\d+)?)px$/.exec(val.trim());
    if (px) return `${Math.min(32, Math.round(Number(px[1])))}px`;
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || n > 36) return "";
  // Small integers (0..6) follow the 4px spacing scale (e.g. padding={3} -> 12px);
  // larger numbers (7..36) are treated as direct px values (e.g. padding={12} -> 12px).
  return `${Math.min(32, Math.round(n <= 6 ? n * 4 : n))}px`;
}

function safeLength(val) {
  if (typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 1600) return `${val}px`;
  if (typeof val === "string" && SAFE_LEN_RE.test(val.trim())) return val.trim();
  return "";
}

function openLightbox(imageEl, originalUrl, altText) {
  const dialog = document.createElement("dialog");
  dialog.className = "diagram-viewer";
  dialog.setAttribute("aria-label", altText || "图片预览");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭";
  close.onclick = () => dialog.close();
  const viewport = document.createElement("div");
  viewport.tabIndex = 0;
  const full = imageEl.cloneNode(true);
  if (originalUrl && full.tagName === "IMG" && originalUrl !== full.src) {
    const fallback = full.src;
    full.onerror = () => { full.onerror = null; full.src = fallback; };
    full.src = originalUrl;
  }
  viewport.append(full);
  dialog.append(close, viewport);
  document.body.append(dialog);
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  viewport.focus();
}

let svgSequence = 0;
// Presentation attributes survive cloning for measurement and zoom. Author attributes win.
const svgDefaults = {
  fill: "currentColor",
  "font-size": "15",
  "stroke-width": "1.4",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
};
const SVG_SHAPE_TAGS = new Set(["rect", "circle", "ellipse", "polygon"]);
const SVG_LINK_TAGS = new Set(["line", "path", "polyline"]);
const SVG_ACCENT_STROKE_RE = /^var\(--svg-(?:blue|teal|green|amber|orange|purple|rose)-accent\)$/;
const SVG_ACCENT_ARROW_RE = /^url\(#.*dil-arrow-(?:blue|teal|green|amber|orange|purple|rose|solid)\)$/;
// Normalize presentation syntax before checking the existing SVG allowlist.
const svgAliases = new Map([
  ["viewbox", "viewBox"], ["xlinkHref", "href"], ["xlink:href", "href"],
  ...("fill-opacity stroke-opacity stroke-width stroke-linecap stroke-linejoin " +
     "stroke-dasharray stroke-dashoffset fill-rule font-family font-size font-weight " +
     "font-style text-anchor dominant-baseline letter-spacing marker-start marker-mid " +
     "marker-end stop-color stop-opacity").split(" ").map(name =>
       [name.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()), name]),
]);

// Measure after layout. Only changes that affect label scale need another fit.
function observeFigure(viewport, svg, resize) {
  let frame = 0, width = 0;
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!viewport.isConnected || !viewport.clientWidth) return;
      const changed = width !== viewport.clientWidth;
      width = viewport.clientWidth;
      if (svg.__complete) fitFigureLabels(svg, viewport.parentElement);
      if (changed) resize?.();
      if (svg.__complete) {
        const issues = fitNodeLabels(svg) ?? [];
        const summary = issues.join("；");
        if (summary !== (svg.dataset.layoutWarning || "")) {
          if (summary) svg.dataset.layoutWarning = summary;
          else delete svg.dataset.layoutWarning;
          svg.dispatchEvent(new CustomEvent("svg-layout-diagnostic", {
            bubbles: true, composed: true, detail: { issues },
          }));
        }
        // Ignore our own temporary text measurements and generated line breaks.
        mutations.takeRecords();
      }
    });
  }
  const observer = new ResizeObserver(() => {
    if (viewport.clientWidth !== width) schedule();
  });
  observer.observe(viewport);
  document.fonts?.addEventListener("loadingdone", schedule);
  const mutations = new MutationObserver(records => {
    if (records.some(r => {
      // Keyframed geometry uses a stable viewBox. Re-fitting labels here would
      // force a synchronous layout on every sampled frame.
      if (r.target.__motionAttrs?.has(r.attributeName)) return false;
      return r.type !== "childList" || [...r.addedNodes, ...r.removedNodes].some(n =>
        n.localName === "text" || n.localName === "tspan" || n.querySelector?.("text,tspan"));
    })) schedule();
  });
  mutations.observe(svg, { childList: true, characterData: true, subtree: true,
    attributeFilter: ["viewBox", "transform", "font-size", "font-family", "font-weight", "letter-spacing",
      "text-anchor", "dominant-baseline", "x", "y", "d", "width", "height", "fill", "opacity"] });
  svg.__fit = schedule;
  return () => {
    observer.disconnect();
    document.fonts?.removeEventListener("loadingdone", schedule);
    mutations.disconnect();
    cancelAnimationFrame(frame);
  };
}
const SVG_THEMES = new Set(["clean", "editorial", "ocean", "forest", "warm", "mono"]);
const SVG_THEME_VARS = [
  "--surface", "--surface-subtle", "--surface-secondary", "--edge", "--edge-strong",
  "--ink", "--soft", "--muted", "--accent", "--accent-soft", "--accent-ink",
  "--svg-bg", "--svg-border", "--svg-line",
  "--svg-arrow", "--svg-arrow-blue", "--svg-arrow-green", "--svg-arrow-amber",
  ...["neutral", "blue", "teal", "green", "amber", "orange", "purple", "rose"].flatMap(tone =>
    ["soft", "fill", "stroke", "accent", "ink"].map(role => `--svg-${tone}-${role}`)),
];

// Standard crisp open-chevron & solid markers injected per inline SVG so diagrams
// share consistent neutral arrowheads without duplicating <defs> or breaking cross-SVG refs.

function buildBuiltinSvgDefs(prefix) {
  const defs = document.createElementNS(SVG_NS, "defs");
  defs.dataset.dilBuiltins = "1";
  for (const spec of BUILTIN_SVG_MARKERS) {
    const marker = document.createElementNS(SVG_NS, "marker");
    marker.setAttribute("id", prefix + spec.id);
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("markerWidth", spec.kind === "solid" ? "8" : "8");
    marker.setAttribute("markerHeight", spec.kind === "solid" ? "8" : "8");
    marker.setAttribute("refX", "8.4");
    marker.setAttribute("refY", "5");
    marker.setAttribute("orient", "auto-start-reverse");
    marker.setAttribute("markerUnits", "userSpaceOnUse");
    const path = document.createElementNS(SVG_NS, "path");
    if (spec.kind === "solid") {
      path.setAttribute("d", "M1.2,2.0 L8.8,5 L1.2,8.0 L2.8,5 Z");
      path.setAttribute("fill", spec.stroke);
      path.setAttribute("stroke", "none");
    } else {
      path.setAttribute("d", "M2.2,2.0 L8.4,5 L2.2,8.0");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", spec.stroke);
      path.setAttribute("stroke-width", "1.55");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
    }
    marker.append(path);
    defs.append(marker);
  }
  return defs;
}

function healMissingSvgMarkers(svg, prefix) {
  const fallback = `url(#${prefix}dil-arrow)`;
  for (const node of svg.querySelectorAll("[marker-end], [marker-start], [marker-mid]")) {
    for (const attr of ["marker-end", "marker-start", "marker-mid"]) {
      const val = node.getAttribute(attr);
      const m = val && /^url\(#([a-zA-Z_][\w.-]{0,96})\)$/.exec(val.trim());
      if (!m) continue;
      if (!svg.querySelector(`[id="${CSS.escape(m[1])}"]`)) {
        node.setAttribute(attr, fallback);
      }
    }
  }
}

// Match labels in paint order, comparing only coordinates in the same SVG space.
function tintRectLabels(svg) {
  const boxes = [];
  const space = el => el.parentElement.closest("svg,[transform]");
  for (const el of svg.querySelectorAll("rect,text")) {
    if (el.closest("defs,marker")) continue;
    if (el.__autoInk) {
      el.style.removeProperty("fill");
      el.__autoInk = false;
    }
    if (el.hasAttribute("transform") && !el.dataset.dilNudge) continue;
    const x = Number(el.getAttribute("x")), y = Number(el.getAttribute("y"));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const fill = el.closest("[fill]")?.getAttribute("fill");
    if (el.localName === "rect") {
      const w = Number(el.getAttribute("width")), h = Number(el.getAttribute("height"));
      if (w > 0 && h > 0 && fill !== "none" && fill !== "transparent") {
        const tone = /^var\(--svg-(blue|green|teal|amber|orange|purple|rose|neutral)-(?:fill|soft)\)$/.exec(fill)?.[1];
        boxes.push({x, y, w, h, tone, space:space(el)});
      }
      continue;
    }
    const muted = fill === "var(--muted)";
    if ((!muted && (el.hasAttribute("fill") || fill !== "currentColor")) || !el.hasAttribute("x") || !el.hasAttribute("y")) continue;
    const frame = space(el);
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (b.space !== frame || x < b.x || x > b.x+b.w || y < b.y || y > b.y+b.h) continue;
      if (b.tone && (!muted || b.tone === "neutral")) {
        el.style.fill = `var(--svg-${b.tone}-ink)`;
        el.__autoInk = true;
      }
      break;
    }
  }
}

// Re-center text stacks inside small node <rect> boxes when a label clips or grazes
// the top/bottom border even though the box is tall enough to hold the stack cleanly.
function balanceClippedRectLabels(svg) {
  const vb = svg.getAttribute("viewBox")?.trim().split(/[,\s]+/).map(Number);
  if (!vb || vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return;
  const [, , vbW, vbH] = vb;
  const rects = [];
  for (const r of svg.querySelectorAll("rect")) {
    if (r.closest("defs,marker") || r.hasAttribute("transform")) continue;
    const x = Number(r.getAttribute("x") ?? 0);
    const y = Number(r.getAttribute("y") ?? 0);
    const w = Number(r.getAttribute("width"));
    const h = Number(r.getAttribute("height"));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(w > 24) || !(h > 24)) continue;
    if (w > vbW * 0.88 && h > vbH * 0.85) continue;
    const dash = r.getAttribute("stroke-dasharray");
    if (dash && dash !== "none") continue;
    rects.push({ el: r, x, y, w, h, area: w * h });
  }
  if (!rects.length) return;
  rects.sort((a, b) => a.area - b.area);

  const byRect = new Map();
  for (const t of svg.querySelectorAll("text")) {
    if (t.closest("defs,marker")) continue;
    if (t.dataset.dilNudge === "1") {
      t.removeAttribute("transform");
      delete t.dataset.dilNudge;
    }
    if (t.hasAttribute("transform")) continue;
    const tx = Number(t.getAttribute("x"));
    const ty = Number(t.getAttribute("y"));
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
    const fs = parseFloat(t.closest("[font-size]")?.getAttribute("font-size")) || Number(svgDefaults["font-size"]);
    const base = t.getAttribute("dominant-baseline") || t.closest("[dominant-baseline]")?.getAttribute("dominant-baseline") || "auto";
    const top = base === "central" || base === "middle" ? ty - fs * 0.55 : base === "hanging" ? ty : ty - fs * 0.85;
    const bottom = base === "central" || base === "middle" ? ty + fs * 0.58 : base === "hanging" ? ty + fs * 1.05 : ty + fs * 0.25;
    const midY = (top + bottom) / 2;
    const host = rects.find(r => tx >= r.x + 2 && tx <= r.x + r.w - 2 &&
      ty >= r.y && ty <= r.y+r.h && midY >= r.y - 4 && midY <= r.y + r.h + 4);
    if (!host) continue;
    let group = byRect.get(host);
    if (!group) byRect.set(host, (group = []));
    group.push({ el: t, top, bottom });
  }

  for (const [r, items] of byRect.entries()) {
    const minTop = Math.min(...items.map(i => i.top));
    const maxBottom = Math.max(...items.map(i => i.bottom));
    const stackH = maxBottom - minTop;
    const padTop = minTop - r.y;
    const padBottom = (r.y + r.h) - maxBottom;
    if (Math.min(padTop, padBottom) >= 6 || stackH > r.h - 6) continue;
    const dy = (r.y + r.h / 2) - (minTop + maxBottom) / 2;
    if (Math.abs(dy) < 1.5 || Math.abs(dy) > r.h * 0.4) continue;
    const shift = Math.round(dy * 10) / 10;
    for (const item of items) {
      item.el.setAttribute("transform", `translate(0 ${shift})`);
      item.el.dataset.dilNudge = "1";
    }
  }
}

// Promote faint borderless `--svg-*-fill` bars overlaid on neutral tracks (e.g. horizontal
// progress/bar charts without overlaid labels) to their matching accent.
const OVERLAY_TRACK_FILLS = new Set([
  "var(--surface-subtle)",
  "var(--surface)",
  "var(--surface-secondary)",
  "var(--svg-neutral-fill)",
]);

function clarifyOverlayBars(svg) {
  const rectList = [];
  for (const r of svg.querySelectorAll("rect")) {
    if (r.closest("defs,marker") || r.hasAttribute("transform")) continue;
    if (r.dataset.dilBarTone === "1") {
      r.style.removeProperty("fill");
      delete r.dataset.dilBarTone;
    }
    const x = Number(r.getAttribute("x") ?? 0);
    const y = Number(r.getAttribute("y") ?? 0);
    const w = Number(r.getAttribute("width"));
    const h = Number(r.getAttribute("height"));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(w > 0) || !(h > 0)) continue;
    const fill = (r.getAttribute("fill") || r.closest("[fill]")?.getAttribute("fill") || "").trim();
    const strokeAttr = (r.getAttribute("stroke") || r.closest("[stroke]")?.getAttribute("stroke") || "").trim();
    const hasStroke = Boolean(strokeAttr && strokeAttr !== "none" && strokeAttr !== "transparent");
    rectList.push({ el: r, x, y, w, h, fill, hasStroke });
  }
  if (rectList.length < 2) return;

  const textPoints = [];
  for (const t of svg.querySelectorAll("text")) {
    if (t.closest("defs,marker")) continue;
    const tx = Number(t.getAttribute("x"));
    const ty = Number(t.getAttribute("y"));
    if (Number.isFinite(tx) && Number.isFinite(ty)) textPoints.push([tx, ty]);
  }

  for (let i = 1; i < rectList.length; i++) {
    const bar = rectList[i];
    if (bar.hasStroke) continue;
    const m = /^var\(--svg-(blue|teal|green|amber|orange|purple|rose|neutral)-fill\)$/.exec(bar.fill);
    if (!m) continue;
    // Never darken boxes that carry interior text labels.
    const hasInteriorText = textPoints.some(([tx, ty]) =>
      tx > bar.x + 2 && tx < bar.x + bar.w - 2 && ty > bar.y + 2 && ty < bar.y + bar.h - 2
    );
    if (hasInteriorText) continue;
    const sitsOnTrack = rectList.slice(0, i).some(tr => {
      if (!OVERLAY_TRACK_FILLS.has(tr.fill)) return false;
      const horiz = Math.abs(bar.y - tr.y) <= 3 && Math.abs(bar.h - tr.h) <= 4 &&
        bar.x >= tr.x - 1 && bar.x + bar.w <= tr.x + tr.w + 2 && bar.w <= tr.w;
      const vert = Math.abs(bar.x - tr.x) <= 3 && Math.abs(bar.w - tr.w) <= 4 &&
        bar.y >= tr.y - 1 && bar.y + bar.h <= tr.y + tr.h + 2 && bar.h <= tr.h;
      return horiz || vert;
    });
    if (!sitsOnTrack) continue;
    bar.el.style.fill = `var(--svg-${m[1]}-accent)`;
    bar.el.dataset.dilBarTone = "1";
  }
}

function openSvgLightbox(wrapEl, svgEl) {
  const clone = svgEl.cloneNode(true);
  clone.style.maxWidth = "none";
  const fit = Math.min(innerWidth * .9, 1100);
  const readable = svgEl.hasAttribute("viewBox") ? displayWidth(svgEl, fit, false, true) : fit;
  clone.style.width = Math.min(2400, Math.max(fit, readable, svgEl.clientWidth * 1.6)) + "px";
  clone.style.display = "block";
  clone.style.padding = "20px";
  clone.style.borderRadius = "14px";
  const sourceStyle = getComputedStyle(svgEl);
  for (const prop of ["fontFamily", "fontWeight", "strokeLinecap", "strokeLinejoin", "textRendering"]) {
    clone.style[prop] = sourceStyle[prop];
  }
  clone.style.height = "auto";
  // Propagate resolved Shadow DOM SVG theme tokens onto the Light DOM lightbox clone.
  const cs = getComputedStyle(wrapEl);
  for (const token of SVG_THEME_VARS) {
    const val = cs.getPropertyValue(token).trim();
    if (val) clone.style.setProperty(token, val);
  }
  clone.style.background = cs.getPropertyValue("--svg-bg").trim() || "#ffffff";
  clone.style.color = sourceStyle.color;
  openLightbox(clone, null, svgEl.querySelector("title")?.textContent || "矢量图预览");
}

// ---- Component Adapter Factory ----

export function createDomAdapter({ runtime, resize }) {
  function applyBoxStyles(el, props) {
    el.style.cssText = "";
    const bordered = props.border === true || (props.border && typeof props.border === "object");
    el.classList.toggle("is-bordered", Boolean(bordered));
    if (props.border && typeof props.border === "object") {
      const sz = Math.max(0, Math.min(8, Number(props.border.size ?? 1)));
      const col = safeColor(props.border.color, COLOR_TOKEN_MAP) || "var(--dil-edge)";
      el.style.border = `${sz}px solid ${col}`;
    }
    if (props.radius !== undefined) {
      const r = safeRadius(props.radius);
      if (r) el.style.borderRadius = r;
    }
    if (props.padding !== undefined) {
      const p = el.classList.contains("dil-card") && Object.hasOwn(cardPadding, props.padding)
        ? `${cardPadding[props.padding]}px` : spacePx(props.padding);
      if (p) {
        const plainLayout = (el.classList.contains("dil-col") || el.classList.contains("dil-row")) && !bordered && !props.background;
        if (plainLayout) {
          const px = parseInt(p, 10) || 0;
          el.style.padding = `${Math.round(px * 0.35)}px ${Math.min(12, px)}px`;
        } else {
          el.style.padding = p;
        }
      }
    }
    if (props.gap !== undefined) {
      const g = spacePx(props.gap);
      if (g) el.style.gap = g;
    }
    if (props.background) {
      const bg = safeColor(props.background, BG_TOKEN_MAP) ||
        (typeof props.background === "string" && /^var\(--(?:svg-(?:blue|green|teal|amber|orange|purple|rose|neutral)-(?:accent|ink|fill|stroke)|surface-subtle)\)$/.test(props.background)
          ? props.background : "");
      if (bg) el.style.background = bg;
    }
    if (props.direction === "row") el.style.flexDirection = "row";
    if (props.align && Object.hasOwn(ALIGN_MAP, props.align)) {
      el.style.alignItems = ALIGN_MAP[props.align];
      if (props.align === "center") el.style.textAlign = "center";
    }
    if (props.justify && Object.hasOwn(JUSTIFY_MAP, props.justify)) {
      el.style.justifyContent = JUSTIFY_MAP[props.justify];
      if (["between", "around", "evenly", "end"].includes(props.justify) && props.width === undefined) {
        el.style.width = "100%";
      }
    }
    const w = safeLength(props.width);
    if (w) el.style.width = w;
    const mw = safeLength(props.maxWidth);
    if (mw) el.style.maxWidth = mw;
    const minW = safeLength(props.minWidth);
    if (minW) el.style.minWidth = minW;
    if (props.flex !== undefined && /^(?:\d+|1\s+1\s+0%?|auto|none)$/.test(String(props.flex).trim())) {
      el.style.flex = String(props.flex).trim();
    }
  }

  function applyTextStyles(el, props) {
    el.style.color = "";
    el.style.fontWeight = "";
    el.style.textAlign = "";
    if (props.size) el.dataset.size = String(props.size);
    else delete el.dataset.size;
    if (props.color) {
      const c = safeColor(props.color, COLOR_TOKEN_MAP);
      if (c) el.style.color = c;
    }
    const weightMap = { normal: "400", medium: "500", semibold: "600", bold: "700" };
    if (props.weight && Object.hasOwn(weightMap, props.weight)) {
      el.style.fontWeight = weightMap[props.weight];
    }
    if (["left", "center", "right"].includes(props.align)) {
      el.style.textAlign = props.align;
    }
  }

  // ---- Stateful Complex Widget Controllers ----

  function syncAsyncImage(el, vnode) {
    const props = vnode.props;
    const caps = runtime.capabilities?.images || {};
    const requestedType = props.type === "stock" ? "stock" : "web";
    const resolvedType = caps[requestedType] ? requestedType : (caps.web ? "web" : (caps.stock ? "stock" : null));
    const query = typeof props.query === "string" ? props.query.trim() : "";
    const count = Math.max(1, Math.min(10, Number(props.count) || 5));

    const aspectMap = { "16/9": "16 / 9", "4/3": "4 / 3", "3/2": "3 / 2", "1/1": "1 / 1", auto: "auto" };
    el.__frame.style.setProperty("--dil-aspect", aspectMap[props.aspect] || "4 / 3");
    if (props.radius !== undefined) {
      const r = safeRadius(props.radius);
      if (r) el.__frame.style.setProperty("--dil-img-radius", r);
    }
    if (props.fit === "contain" || props.fit === "cover") {
      el.__frame.style.setProperty("--dil-img-fit", props.fit);
    }

    // Update optional metadata lines below the image
    el.__meta.replaceChildren();
    if (props.title) {
      const strong = document.createElement("strong");
      strong.textContent = String(props.title);
      el.__meta.append(strong);
    }
    if (props.subtitle || props.caption) {
      const sub = document.createElement("span");
      sub.textContent = String(props.subtitle || props.caption);
      el.__meta.append(sub);
    }
    el.__meta.hidden = !el.__meta.childElementCount;

    const reqKey = JSON.stringify([resolvedType, query, count]);
    if (el.__reqKey === reqKey) return;
    el.__reqKey = reqKey;
    el.__gen++;
    el.__cancelImage?.();
    el.__cancel?.();

    if (!query) {
      el.__frame.classList.remove("is-loading");
      el.__frame.textContent = "等待图片查询词…";
      return;
    }
    if (!resolvedType) {
      el.__frame.classList.remove("is-loading");
      el.__frame.textContent = `未配置图片检索服务（${query}）`;
      return;
    }

    function loadImage(bypassCache = false) {
      el.__cancel?.();
      const myGen = ++el.__gen;
      el.__frame.classList.add("is-loading");
      el.__frame.replaceChildren();
      const scheduler = runtime.resourceScheduler;
      if (!scheduler) {
        el.__frame.classList.remove("is-loading");
        el.__frame.textContent = "资源调度器未初始化";
        return;
      }

      const handle = scheduler.request("image", { query, type: resolvedType, count }, {
        priority: "high",
        bypassCache,
      });
      el.__cancel = handle.cancel;

      handle.promise.then(entry => {
        if (el.__disposed || el.__gen !== myGen) return;
        if (entry.status !== "success" || !entry.data?.images?.length) {
          showError(entry.error || "未找到匹配图片");
          return;
        }
        const candidates = entry.data.images;
        let idx = 0;

        function tryNext() {
          if (el.__disposed || el.__gen !== myGen) return;
          const cand = candidates[idx++];
          if (!cand) {
            showError("图片加载失败");
            return;
          }
          const img = new Image();
          img.alt = String(props.title || props.caption || query);
          img.referrerPolicy = "no-referrer";
          const timeoutId = setTimeout(() => {
            img.onload = img.onerror = null;
            tryNext();
          }, 6000);
          el.__cancelImage = () => {
            clearTimeout(timeoutId);
            img.onload = img.onerror = null;
            img.removeAttribute("src");
            el.__cancelImage = null;
          };
          img.onload = () => {
            clearTimeout(timeoutId);
            el.__cancelImage = null;
            if (el.__disposed || el.__gen !== myGen) return;
            el.__frame.classList.remove("is-loading");
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "dil-image-btn";
            btn.setAttribute("aria-label", `放大查看 ${img.alt}`);
            btn.onclick = () => openLightbox(img, cand.original, img.alt);
            btn.append(img);

            const nodes = [btn];
            if (cand.source && cand.credit) {
              const link = document.createElement("a");
              link.className = "dil-image-credit";
              link.href = cand.source;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              link.textContent = cand.credit;
              nodes.push(link);
            }
            el.__frame.replaceChildren(...nodes);
            resize?.();
          };
          img.onerror = () => {
            clearTimeout(timeoutId);
            img.onload = img.onerror = null;
            tryNext();
          };
          img.src = cand.thumbnail;
        }
        tryNext();
      });
    }

    function showError(msg) {
      el.__frame.classList.remove("is-loading");
      const box = document.createElement("div");
      box.className = "dil-image-error";
      const span = document.createElement("span");
      span.textContent = msg;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "dil-image-retry";
      retry.textContent = "重试";
      retry.onclick = () => loadImage(true);
      box.append(span, retry);
      el.__frame.replaceChildren(box);
      resize?.();
    }

    loadImage(false);
  }

  function clearChart(el, message) {
    el.__gen++;
    el.__chartSig = null;
    el.__ro?.disconnect();
    el.__chart?.dispose();
    el.__chart = null;
    el.__stage.textContent = message;
  }

  function syncWebApp(el, vnode) {
    const props = vnode.props || {};
    const titleText = props.title ? String(props.title).trim() : "";
    if (el.__title.textContent !== titleText) el.__title.textContent = titleText;
    el.__title.hidden = !titleText;
    const h = Number(props.height);
    if (Number.isFinite(h) && h >= 160 && h <= 900) {
      el.style.setProperty("--dil-webapp-min-height", `${Math.round(h)}px`);
    } else {
      el.style.removeProperty("--dil-webapp-min-height");
    }
    const rawHtml = (vnode.children || []).map(c => c.text ?? "").join("").trim();
    el.__app.update({
      source: rawHtml,
      phase: vnode.implicitClose ? "drawing" : "final",
      allowApp: true,
    });
  }

  function syncChart(el, vnode) {
    const props = vnode.props;
    if (!runtime.capabilities?.charts) {
      el.__stage.textContent = "当前环境未启用图表渲染";
      return;
    }
    const height = Math.max(160, Math.min(600, Number(props.height) || 260));
    el.__stage.style.setProperty("--dil-chart-height", `${height}px`);
    el.__title.textContent = props.title ? String(props.title) : "";
    el.__title.hidden = !el.__title.textContent;

    const raw = {
      type: props.type,
      title: props.title || "",
      labels: props.labels,
      series: props.series,
      unit: props.unit || "",
      xTitle: props.xTitle || "",
      yTitle: props.yTitle || "",
      stacked: Boolean(props.stacked),
    };
    let parsed;
    try {
      parsed = buildChart(raw, false);
    } catch {
      clearChart(el, "图表数据不完整或格式错误");
      return;
    }
    const sig = JSON.stringify(parsed.option);
    if (el.__chartSig === sig) return;
    const typeChanged = el.__chartType !== props.type;
    el.__chartSig = sig;
    el.__chartType = props.type;

    const myGen = ++el.__gen;
    loadCharts().then(ec => {
      if (el.__disposed || el.__gen !== myGen) return;
      if (!el.__chart) {
        el.__stage.textContent = "";
        el.__chart = ec.init(el.__stage);
        el.__ro = new ResizeObserver(() => {
          if (el.__stage.clientWidth) el.__chart?.resize();
        });
        el.__ro.observe(el.__stage);
      }
      // Fine-grained option update without tearing down the canvas instance!
      el.__chart.setOption(parsed.option, { notMerge: typeChanged, replaceMerge: ["series"] });
      resize?.();
    }).catch(() => {
      if (!el.__disposed && el.__gen === myGen) clearChart(el, "图表加载或绘制失败");
    });
  }

  // References resolve within a ShadowRoot, so sibling diagrams need distinct IDs.
  let svgPrefix = "";
  let inheritedFill = false;
  let inheritedStroke = false;
  let inheritedStrokeWidth = false;
  function syncSvgElement(el, vnode, patchChildren) {
    const prevAttrs = el.__svgAttrs || new Set();
    const nextAttrs = new Set();
    const transitions = vnode.transitions ? new Map() : null;
    for (let [name, val] of Object.entries(vnode.props)) {
      if (name === "key" || name === "caption" || name === "theme") continue;
      name = svgAliases.get(name) ?? name;
      if (isSafeSvgAttr(vnode.tag, name, val)) {
        let strVal = String(val).trim();
        // An unresolved paint inherits the foreground, hiding labels on filled shapes.
        const token = /^var\((--svg-[a-z0-9-]+)\)$/.exec(strVal)?.[1];
        if (token && !SVG_THEME_VARS.includes(token)) {
          const ink = ["text", "tspan"].includes(vnode.tag) || token.endsWith("-ink");
          const fallback = name === "stroke" ? "var(--svg-neutral-stroke)" :
            name === "fill" && !ink ? "var(--svg-neutral-fill)" : "currentColor";
          strVal = `var(${token}, ${fallback})`;
        }
        if (name === "id") strVal = svgPrefix + strVal;
        else if (name === "href" || strVal.startsWith("url(#")) strVal = strVal.replace("#", "#" + svgPrefix);
        if (name === "viewBox" && vnode.tag === "svg" && el.parentNode?.namespaceURI !== SVG_NS) {
          el.__dilOrigViewBox = strVal;
          el.__dilExpandedViewBox = null;
          el.__dilBalancedViewBox = null;
        }
        const from = el.getAttribute(name);
        const tween = transitions && vnode.transitions.length < MAX_MOTION_BINDINGS && !vnode.motion.some(b=>b.name===name)
          ? transitionBinding(name,from,strVal,vnode.props.transition,el.__transitions?.get(name)) : null;
        if (tween) {
          transitions.set(name,tween);
          vnode.transitions.push(tween);
          vnode.motion.push(tween);
        } else if (from !== strVal) el.setAttribute(name, strVal);
        nextAttrs.add(name);
      }
    }
    el.__transitions = transitions;
    const hasFill = inheritedFill || nextAttrs.has("fill");
    const hasStroke = inheritedStroke || nextAttrs.has("stroke");
    const explicitStrokeWidth = nextAttrs.has("stroke-width");
    const hasStrokeWidth = inheritedStrokeWidth || explicitStrokeWidth;
    function preset(name, value) {
      if (nextAttrs.has(name)) return;
      if (el.getAttribute(name) !== value) el.setAttribute(name, value);
      nextAttrs.add(name);
    }
    const rootSvg = vnode.tag === "svg" && el.parentNode?.namespaceURI !== SVG_NS;
    if (rootSvg) {
      for (const [name, value] of Object.entries(svgDefaults)) preset(name, value);
    } else if (SVG_LINK_TAGS.has(vnode.tag)) {
      const hasMarker = nextAttrs.has("marker-end") || nextAttrs.has("marker-start");
      if (hasMarker) {
        if (!hasStroke) {
          const ref = vnode.props["marker-end"] ?? vnode.props.markerEnd ??
            vnode.props["marker-start"] ?? vnode.props.markerStart;
          const marker = BUILTIN_SVG_MARKERS.find(m => ref === `url(#${m.id})`);
          preset("stroke", marker?.stroke ?? "var(--svg-arrow)");
        }
        if (!hasFill) preset("fill", "none");
      }
      if (!hasStrokeWidth && (hasStroke || hasMarker)) {
        const endRef = el.getAttribute("marker-end") || el.getAttribute("marker-start") || "";
        const strokeVal = el.getAttribute("stroke") || "";
        const isAccent = SVG_ACCENT_ARROW_RE.test(endRef) || SVG_ACCENT_STROKE_RE.test(strokeVal);
        preset("stroke-width", isAccent ? "1.75" : "1.5");
      }
    } else if (SVG_SHAPE_TAGS.has(vnode.tag) && !hasStrokeWidth && hasStroke) {
      const strokeVal = el.getAttribute("stroke") || "";
      preset("stroke-width", SVG_ACCENT_STROKE_RE.test(strokeVal) ? "1.8" : "1.45");
    }
    for (const oldAttr of prevAttrs) {
      if (!nextAttrs.has(oldAttr)) el.removeAttribute(oldAttr);
    }
    el.__svgAttrs = nextAttrs;
    if (rootSvg) {
      if (!nextAttrs.has("viewBox")) {
        const size = ["width", "height"].map(attr => Number(el.getAttribute(attr)?.replace(/px$/, "")));
        if (size.every(n => n > 0)) {
          const box = "0 0 " + size.join(" ");
          if (el.getAttribute("viewBox") !== box) el.setAttribute("viewBox", box);
        }
        else el.removeAttribute("viewBox");
      }
      // Bound magnification before the first paint, even while labels are still
      // streaming. Use the authored box so label fitting cannot feed back into sizing.
      const { width, height } = el.viewBox.baseVal;
      const limit = Math.min(Math.max(160, width * 1.25), height > width ? 520 : Infinity);
      const maxWidth = width > 0 ? limit + "px" : "";
      if (el.style.maxWidth !== maxWidth) el.style.maxWidth = maxWidth;
    }
    // New children are detached during patching, so DOM ancestry is not available yet.
    const parentFill = inheritedFill, parentStroke = inheritedStroke, parentStrokeWidth = inheritedStrokeWidth;
    inheritedFill = hasFill;
    inheritedStroke = hasStroke;
    inheritedStrokeWidth = hasStrokeWidth;
    try { patchChildren(el, vnode.children || []); }
    finally {
      inheritedFill = parentFill;
      inheritedStroke = parentStroke;
      inheritedStrokeWidth = parentStrokeWidth;
    }
  }

  // Preserve free-standing footer prose outside the drawing. Never extract
  // animated, structured, centered or individually positioned inline labels.
  function syncFigureNotes(wrap, vnode) {
    const svg = wrap.__svg, notes = wrap.__notes;
    const lines = [];
    for (const label of svg.querySelectorAll("[data-dil-note]")) {
      label.style.removeProperty("display");
      delete label.dataset.dilNote;
    }
    const [left,top,width,height] = (svg.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number);
    if (!vnode.implicitClose && width > 0 && height > 0 && svg.querySelector("rect,path,line,circle")) {
      for (let t = svg.lastElementChild; t?.localName === "text"; t = t.previousElementSibling) {
        const x = Number(t.getAttribute("x")), y = Number(t.getAttribute("y"));
        const line = t.textContent.trim();
        if (!t.hasAttribute("x") || x > left + width * .12 || y < top + height * .6 ||
            t.hasAttribute("transform") || t.hasAttribute("text-anchor") || t.children.length ||
            t.__motionAttrs || t.firstChild?.__motionAttrs || t.hasAttribute("id") ||
            line.length < 16 || !/[，。；：,;:]/.test(line)) break;
        if (t.__autoInk && t.getAttribute("fill") !== "var(--muted)") break;
        lines.unshift(line);
        t.style.display = "none";
        t.dataset.dilNote = "1";
      }
    }
    notes.hidden = !lines.length;
    notes.lastElementChild.textContent = lines.join("\n");
  }

  function syncSvgWrapper(wrap, vnode, patchChildren) {
    const theme = SVG_THEMES.has(vnode.props?.theme) ? vnode.props.theme : "clean";
    wrap.dataset.theme = theme;
    wrap.classList.toggle("is-dark", darkSurface());
    // Detach builtin <defs> before keyed child patching so patchVNodeList never evicts it.
    if (wrap.__builtins?.parentNode === wrap.__svg) wrap.__builtins.remove();
    svgPrefix = wrap.__prefix;
    try { syncSvgElement(wrap.__svg, vnode, patchChildren); }
    finally { svgPrefix = ""; }
    if (!wrap.__builtins) wrap.__builtins = buildBuiltinSvgDefs(wrap.__prefix);
    // Yield to any author-defined marker sharing the same id so custom markers always win.
    for (const marker of wrap.__builtins.children) {
      const origId = marker.dataset.origId || (marker.dataset.origId = marker.getAttribute("id"));
      const shadowed = Boolean(origId && wrap.__svg.querySelector(`[id="${CSS.escape(origId)}"]`));
      if (shadowed) marker.removeAttribute("id");
      else if (marker.getAttribute("id") !== origId) marker.setAttribute("id", origId);
    }
    wrap.__svg.prepend(wrap.__builtins);
    healMissingSvgMarkers(wrap.__svg, wrap.__prefix);
    clarifyOverlayBars(wrap.__svg);
    balanceClippedRectLabels(wrap.__svg);
    tintRectLabels(wrap.__svg);
    syncFigureNotes(wrap, vnode);
    if (wrap.__svg.__complete !== !vnode.implicitClose) {
      wrap.__svg.__complete = !vnode.implicitClose;
      wrap.__svg.__fit();
    }
    let cap = vnode.props?.caption ? String(vnode.props.caption).trim() : "";
    const labels = vnode.fixedDrawing ? wrap.__svg.textContent : null;
    if (labels === null) wrap.__changedLabels = false;
    else if (wrap.__priorLabels != null && wrap.__priorLabels !== labels) wrap.__changedLabels = true;
    wrap.__priorLabels = labels;
    if (wrap.__changedLabels) cap = [cap, "标注已更新，图形比例固定。"].filter(Boolean).join(" · ");
    wrap.__caption.textContent = cap;
    wrap.__caption.hidden = !cap;
  }

  function syncSegmented(el, vnode) {
    const props = vnode.props;
    el.classList.toggle("is-block", Boolean(props.block));
    if (props.size) el.dataset.size = String(props.size);
    else delete el.dataset.size;

    const opts = Array.isArray(props.options)
      ? props.options.map(o => (typeof o === "object" && o !== null
        ? { label: String(o.label ?? o.value ?? ""), value: o.value }
        : { label: String(o), value: o }))
      : vnode.children.filter(child => child.tag === "button").map((child, i) => {
          const label = child.props.label ?? child.children.map(n => n.text ?? "").join("").trim();
          return { label: String(label || child.props.value || i + 1),
            value: child.props.value ?? label, disabled: child.props.disabled, onClick: child.props.onClick };
        });

    // Reuse existing buttons in place for smooth transitions & focus stability!
    while (el.children.length > opts.length) el.lastChild.remove();
    opts.forEach((opt, idx) => {
      let btn = el.children[idx];
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dil-segmented-btn";
        el.append(btn);
      }
      if (btn.textContent !== opt.label) btn.textContent = opt.label;
      btn.setAttribute("aria-pressed", String(opt.value === props.value));
      btn.disabled = Boolean(props.disabled || opt.disabled);
      btn.onclick = () => {
        props.onChange?.(opt.value);
        opt.onClick?.();
      };
    });
  }

  let radioGroupSeq = 0;
  function syncRadioGroup(el, vnode) {
    const props = vnode.props || {};
    el.dataset.direction = props.direction === "horizontal" ? "horizontal" : "vertical";
    el.classList.toggle("is-disabled", Boolean(props.disabled));
    const groupLabel = props.label ? String(props.label) : "";
    if (el.__label.textContent !== groupLabel) el.__label.textContent = groupLabel;
    el.__label.hidden = !groupLabel;

    const opts = Array.isArray(props.options)
      ? props.options.map(o => (typeof o === "object" && o !== null
        ? {
            label: String(o.label ?? o.value ?? ""),
            value: o.value,
            description: o.description != null ? String(o.description) : "",
            disabled: Boolean(o.disabled),
          }
        : { label: String(o), value: o, description: "", disabled: false }))
      : [];

    const list = el.__list;
    while (list.children.length > opts.length) list.lastChild.remove();
    opts.forEach((opt, idx) => {
      let item = list.children[idx];
      if (!item) {
        item = document.createElement("label");
        item.className = "dil-radio-item";
        const input = document.createElement("input");
        input.type = "radio";
        input.className = "dil-radio-input";
        input.name = el.__radioName;
        const textWrap = document.createElement("span");
        textWrap.className = "dil-radio-text";
        const label = document.createElement("span");
        label.className = "dil-radio-label";
        const desc = document.createElement("span");
        desc.className = "dil-radio-desc";
        desc.hidden = true;
        textWrap.append(label, desc);
        item.append(input, textWrap);
        item.__input = input;
        item.__label = label;
        item.__desc = desc;
        list.append(item);
      }
      const checked = opt.value === props.value;
      const disabled = Boolean(props.disabled || opt.disabled);
      item.__input.checked = checked;
      item.__input.disabled = disabled;
      item.classList.toggle("is-checked", checked);
      item.classList.toggle("is-disabled", disabled);
      if (item.__label.textContent !== opt.label) item.__label.textContent = opt.label;
      if (item.__desc.textContent !== opt.description) item.__desc.textContent = opt.description;
      item.__desc.hidden = !opt.description;
      item.__input.onchange = () => {
        if (item.__input.checked) props.onChange?.(opt.value);
      };
    });
  }

  function syncSlider(el, vnode) {
    const props = vnode.props;
    const min = Number.isFinite(Number(props.min)) ? Number(props.min) : 0;
    const max = Number.isFinite(Number(props.max)) ? Number(props.max) : 100;
    const step = Number.isFinite(Number(props.step)) && Number(props.step) > 0 ? Number(props.step) : 1;
    const val = Number.isFinite(Number(props.value)) ? Number(props.value) : min;

    const showHead = Boolean(props.label || props.showValue);
    el.__head.hidden = !showHead;
    if (showHead) {
      el.__label.textContent = props.label ? String(props.label) : "";
    }

    const input = el.__input;
    const setFill = current => {
      const pct = max > min ? Math.max(0, Math.min(100, ((current - min) / (max - min)) * 100)) : 0;
      input.style.setProperty("--dil-slider-pct", `${pct}%`);
    };
    if (input.min !== String(min)) input.min = String(min);
    if (input.max !== String(max)) input.max = String(max);
    if (input.step !== String(step)) input.step = String(step);
    input.disabled = Boolean(props.disabled);
    if (input.value !== String(val)) input.value = String(val);
    setFill(Number(input.value));
    if (showHead) el.__out.textContent = input.value + (props.unit || "");
    input.setAttribute("aria-label", props.label ? String(props.label) : "滑块");
    input.oninput = () => {
      const next = Number(input.value);
      setFill(next);
      if (showHead) el.__out.textContent = `${next}${props.unit || ""}`;
      props.onChange?.(next);
    };
  }

  function syncTabs(el, vnode, patchChildren) {
    const props = vnode.props;
    const tabVNodes = (vnode.children || []).filter(c => c.vtype === "element" && c.tag === "tab");
    const firstVal = tabVNodes[0]?.props?.value ?? tabVNodes[0]?.props?.label ?? "0";
    const isControlled = props.value !== undefined;
    const localRef = runtime.useWidgetState(vnode.scopeId, vnode.nodeId, props.defaultValue ?? firstVal);
    const requested = isControlled ? props.value : localRef.value;
    const activeValue = tabVNodes.some((t, idx) =>
      (t.props.value ?? t.props.label ?? String(idx)) === requested) ? requested : firstVal;

    // Render tab header buttons
    while (el.__list.children.length > tabVNodes.length) el.__list.lastChild.remove();
    tabVNodes.forEach((tab, idx) => {
      const val = tab.props.value ?? tab.props.label ?? String(idx);
      const label = String(tab.props.label ?? tab.props.value ?? `标签 ${idx + 1}`);
      let btn = el.__list.children[idx];
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dil-tab-btn";
        btn.setAttribute("role", "tab");
        el.__list.append(btn);
      }
      if (btn.textContent !== label) btn.textContent = label;
      btn.setAttribute("aria-selected", String(val === activeValue));
      btn.onclick = () => {
        if (!isControlled) localRef.value = val;
        props.onChange?.(val);
      };
    });

    const activeTab = tabVNodes.find((t, idx) => (t.props.value ?? t.props.label ?? String(idx)) === activeValue) || tabVNodes[0];
    patchChildren(el.__panel, activeTab ? activeTab.children : []);
  }

  const STEP_STATUS_ALIASES = {
    done: "done", completed: "done", complete: "done", finished: "done", success: "done",
    active: "active", current: "active", process: "active", processing: "active", running: "active",
    pending: "pending", wait: "pending", waiting: "pending", todo: "pending", upcoming: "pending",
    error: "error", danger: "error", failed: "error", fail: "error",
  };

  function createStepGlyph(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", kind === "error" ? "M4.5 4.5l7 7M11.5 4.5l-7 7" : "M3.5 8.5l3 3 6-6.5");
    svg.append(path);
    return svg;
  }

  function createStepElement() {
    const li = document.createElement("li");
    li.className = "dil-step";
    const rail = document.createElement("div");
    rail.className = "dil-step-rail";
    const dot = document.createElement("span");
    dot.className = "dil-step-dot";
    const line = document.createElement("span");
    line.className = "dil-step-line";
    line.setAttribute("aria-hidden", "true");
    rail.append(dot, line);

    const content = document.createElement("div");
    content.className = "dil-step-content";
    const head = document.createElement("div");
    head.className = "dil-step-head";
    const title = document.createElement("span");
    title.className = "dil-step-title";
    const meta = document.createElement("span");
    meta.className = "dil-step-meta";
    meta.hidden = true;
    head.append(title, meta);
    const desc = document.createElement("div");
    desc.className = "dil-step-desc";
    desc.hidden = true;
    const body = document.createElement("div");
    body.className = "dil-step-body";
    body.hidden = true;
    content.append(head, desc, body);

    li.append(rail, content);
    li.__dot = dot;
    li.__line = line;
    li.__head = head;
    li.__title = title;
    li.__meta = meta;
    li.__desc = desc;
    li.__body = body;
    return li;
  }

  function syncStepItem(item, stepVNode, idx, total, { hasCurrent, currentIdx, onChange }, patchChildren) {
    const sp = stepVNode.props || {};
    const explicit = sp.status ? STEP_STATUS_ALIASES[String(sp.status).trim().toLowerCase()] : "";
    const status = explicit || (hasCurrent ? (idx < currentIdx ? "done" : idx === currentIdx ? "active" : "pending") : "default");
    item.dataset.status = status;
    item.classList.toggle("is-last", idx === total - 1);
    item.__line.hidden = idx === total - 1;

    const interactive = typeof onChange === "function";
    if (interactive) {
      item.__dot.setAttribute("role", "button");
      item.__dot.tabIndex = 0;
      item.__dot.setAttribute("aria-label", sp.title ? `步骤 ${idx + 1}：${sp.title}` : `步骤 ${idx + 1}`);
      if (status === "active") item.__dot.setAttribute("aria-current", "step");
      else item.__dot.removeAttribute("aria-current");
      const activate = () => onChange(idx);
      item.__dot.onclick = activate;
      item.__head.onclick = activate;
      item.__dot.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate();
        }
      };
    } else {
      item.__dot.removeAttribute("role");
      item.__dot.removeAttribute("tabindex");
      item.__dot.removeAttribute("aria-label");
      if (status === "active") item.__dot.setAttribute("aria-current", "step");
      else item.__dot.removeAttribute("aria-current");
      item.__dot.onclick = null;
      item.__head.onclick = null;
      item.__dot.onkeydown = null;
    }

    const iconName = sp.icon ? String(sp.icon).trim() : "";
    if (iconName) ensureIconRule(iconName);
    const hasCustomIcon = Boolean(iconName && injectedIcons.has(iconName));
    const dotSig = hasCustomIcon ? `icon:${iconName}` : (status === "done" || status === "error" ? `glyph:${status}` : `num:${idx + 1}`);
    if (item.__dotSig !== dotSig) {
      item.__dotSig = dotSig;
      if (hasCustomIcon) {
        const iconEl = document.createElement("span");
        iconEl.className = "dil-icon";
        iconEl.dataset.name = iconName;
        iconEl.dataset.size = "xs";
        iconEl.setAttribute("aria-hidden", "true");
        item.__dot.replaceChildren(iconEl);
      } else if (status === "done" || status === "error") {
        item.__dot.replaceChildren(createStepGlyph(status));
      } else {
        item.__dot.textContent = String(idx + 1);
      }
    }

    const titleText = sp.title !== undefined && sp.title !== null ? String(sp.title) : "";
    if (item.__title.textContent !== titleText) item.__title.textContent = titleText;
    const metaText = sp.meta !== undefined && sp.meta !== null ? String(sp.meta) : "";
    if (item.__meta.textContent !== metaText) item.__meta.textContent = metaText;
    item.__meta.hidden = !metaText;
    item.__head.hidden = !titleText && !metaText;

    const descText = sp.description !== undefined && sp.description !== null ? String(sp.description) : "";
    if (item.__desc.textContent !== descText) item.__desc.textContent = descText;
    item.__desc.hidden = !descText;

    const children = stepVNode.children || [];
    patchChildren(item.__body, children);
    item.__body.hidden = children.length === 0;
  }

  function syncSteps(el, vnode, patchChildren) {
    const props = vnode.props || {};
    el.dataset.direction = props.direction === "horizontal" ? "horizontal" : "vertical";
    const color = props.color ? TONE_ALIASES[String(props.color).trim()] || String(props.color).trim() : "";
    if (color) el.dataset.color = color;
    else delete el.dataset.color;

    const interactive = typeof props.onChange === "function";
    el.classList.toggle("is-interactive", interactive);

    const hasCurrent = props.current !== undefined && props.current !== null && props.current !== "" && Number.isFinite(Number(props.current));
    const currentIdx = hasCurrent ? Math.floor(Number(props.current)) : -1;
    const stepVNodes = (vnode.children || []).filter(c => c.vtype === "element" && c.tag === "step");

    while (el.children.length > stepVNodes.length) {
      const removed = el.lastChild;
      if (removed.__body) patchChildren(removed.__body, []);
      removed.remove();
    }
    const ctx = { hasCurrent, currentIdx, onChange: props.onChange };
    stepVNodes.forEach((stepVNode, idx) => {
      let item = el.children[idx];
      if (!item) {
        item = createStepElement();
        el.append(item);
      }
      syncStepItem(item, stepVNode, idx, stepVNodes.length, ctx, patchChildren);
    });
  }

  function renderMarkdownInto(el, text) {
    if (el.__lastMd === text) return;
    el.__lastMd = text;
    // Remove container indentation before Markdown interprets it as code.
    const lines = text.replace(/^\s*\n(?=\s*\S)/, "").split("\n");
    const indents = lines.filter(line => line.trim()).map(line => line.match(/^ */)[0].length);
    const indent = indents.reduce((min, n) => Math.min(min, n), indents[0] || 0);
    const trimmed = lines.map(line => line.slice(indent)).join("\n").trim();
    if (/\$[^$]+\$|\\[[(]/.test(trimmed)) {
      // The adapter creates detached nodes. Attach the stylesheet to their actual
      // ShadowRoot after the keyed patch, without blocking other controls.
      queueMicrotask(() => {
        const root = el.getRootNode();
        if (!(root instanceof ShadowRoot) || root.querySelector("link[data-dil-math]")) return;
        const link = document.createElement("link");
        link.dataset.dilMath = "";
        link.rel = "stylesheet";
        link.href = new URL("../vendor/katex.min.css", import.meta.url).href;
        link.onload = () => resize?.();
        link.onerror = () => link.remove();
        root.append(link);
      });
      if (!window.katex && !el.__loadingMath) {
        el.__loadingMath = true;
        loadMath().then(() => {
          el.__loadingMath = false;
          if (!el.isConnected || !window.katex) return;
          const latest = el.__lastMd;
          el.__lastMd = null;
          renderMarkdownInto(el, latest);
          resize?.();
        });
      }
    }
    const isBlock = /\n\s*\n|^#{1,6}\s|^[-*+]\s|^\d+\.\s|^>\s|^(`{3,}|~{3,})/m.test(trimmed);
    const html = isBlock ? renderBlockMarkdown(trimmed) : renderInlineMarkdown(trimmed);
    if (html !== null) el.innerHTML = html;
    else el.textContent = trimmed;
  }

  function create(vnode, patchChildren) {
    if (vnode.vtype === "markdown") {
      const el = document.createElement("div");
      el.className = "dil-md";
      renderMarkdownInto(el, vnode.text);
      return el;
    }
    if (vnode.vtype === "text") {
      return document.createTextNode(vnode.text);
    }

    // Inline SVG elements (root `<svg>` gets a zoomable wrapper; inner tags are direct SVG nodes)
    if (vnode.isSvg) {
      if (vnode.tag === "svg" && !svgPrefix) {
        const wrap = document.createElement("div");
        wrap.__prefix = `dil-${++svgSequence}-`;
        wrap.className = "dil-svg-wrap";
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.style.width = "100%";
        const zoom = document.createElement("button");
        zoom.type = "button";
        zoom.className = "dil-svg-zoom";
        zoom.textContent = "放大";
        zoom.onclick = () => openSvgLightbox(wrap, svg);
        const caption = document.createElement("div");
        caption.className = "dil-svg-caption";
        caption.hidden = true;
        const viewport = document.createElement("div");
        viewport.className = "dil-svg-viewport";
        viewport.append(svg);
        const notes = document.createElement("details");
        notes.className = "dil-svg-explanation";
        const summary = document.createElement("summary");
        summary.textContent = "图示说明";
        notes.append(summary, document.createElement("div"));
        wrap.__notes = notes;
        wrap.append(viewport, zoom, caption, notes);
        wrap.__dilDispose = observeFigure(viewport, svg, resize);
        wrap.__svg = svg;
        wrap.__caption = caption;
        syncSvgWrapper(wrap, vnode, patchChildren);
        return wrap;
      }
      if (isSafeSvgElement(vnode.tag)) {
        const svgNode = document.createElementNS(SVG_NS, vnode.tag);
        syncSvgElement(svgNode, vnode, patchChildren);
        return svgNode;
      }
      return document.createComment("blocked-svg-tag");
    }

    const props = vnode.props || {};
    switch (vnode.tag) {
      case "box": {
        const el = document.createElement("div");
        el.className = "dil-box";
        applyBoxStyles(el, props);
        patchChildren(el, vnode.children);
        return el;
      }
      case "card": {
        const el = document.createElement("section");
        el.className = "dil-card";
        return update(el, vnode, patchChildren);
      }
      case "row":
      case "col": {
        const el = document.createElement("div");
        el.className = vnode.tag === "row" ? "dil-row" : "dil-col";
        applyBoxStyles(el, props);
        if (vnode.tag === "row") el.style.flexDirection = "row";
        if (props.wrap === false) el.style.flexWrap = "nowrap";
        patchChildren(el, vnode.children);
        return el;
      }
      case "grid": {
        const el = document.createElement("div");
        el.className = "dil-grid";
        return update(el, vnode, patchChildren);
      }
      case "grid-item": {
        const el = document.createElement("div");
        el.className = "dil-grid-item";
        return update(el, vnode, patchChildren);
      }
      case "carousel": {
        const wrap = document.createElement("div");
        wrap.className = "dil-carousel-wrap";
        const track = document.createElement("div");
        track.className = "dil-carousel";
        const prev = document.createElement("button");
        prev.type = "button";
        prev.className = "dil-carousel-btn prev";
        prev.textContent = "‹";
        prev.setAttribute("aria-label", "向左滚动");
        prev.onclick = () => track.scrollBy({ left: -260, behavior: "smooth" });
        const next = document.createElement("button");
        next.type = "button";
        next.className = "dil-carousel-btn next";
        next.textContent = "›";
        next.setAttribute("aria-label", "向右滚动");
        next.onclick = () => track.scrollBy({ left: 260, behavior: "smooth" });
        wrap.append(prev, track, next);
        wrap.__track = track;
        return update(wrap, vnode, patchChildren);
      }
      case "divider": {
        const el = document.createElement("hr");
        el.className = "dil-divider";
        return update(el, vnode, patchChildren);
      }
      case "spacer": {
        const el = document.createElement("div");
        el.className = "dil-spacer";
        return update(el, vnode, patchChildren);
      }
      case "scope": {
        const el = document.createElement("div");
        el.className = "dil-scope";
        patchChildren(el, vnode.children);
        return el;
      }
      case "title": {
        const el = document.createElement("h3");
        el.className = "dil-title";
        return update(el, vnode, patchChildren);
      }
      case "text": {
        const el = document.createElement("p");
        el.className = "dil-text";
        return update(el, vnode, patchChildren);
      }
      case "caption": {
        const el = document.createElement("p");
        el.className = "dil-caption";
        return update(el, vnode, patchChildren);
      }
      case "badge": {
        const el = document.createElement("span");
        el.className = "dil-badge";
        return update(el, vnode, patchChildren);
      }
      case "icon": {
        const el = document.createElement("span");
        el.className = "dil-icon";
        el.setAttribute("aria-hidden", "true");
        return update(el, vnode, patchChildren);
      }
      case "metric": {
        const el = document.createElement("div");
        el.className = "dil-metric";
        const label = document.createElement("span");
        label.className = "dil-metric-label";
        const value = document.createElement("strong");
        value.className = "dil-metric-value";
        const delta = document.createElement("span");
        delta.className = "dil-metric-delta";
        el.append(label, value, delta);
        el.__label = label;
        el.__value = value;
        el.__delta = delta;
        return update(el, vnode, patchChildren);
      }
      case "progress": {
        const el = document.createElement("div");
        el.className = "dil-progress";
        const head = document.createElement("div");
        head.className = "dil-slider-head";
        const track = document.createElement("div");
        track.className = "dil-progress-track";
        const bar = document.createElement("div");
        bar.className = "dil-progress-bar";
        track.append(bar);
        el.append(head, track);
        el.__head = head;
        el.__bar = bar;
        return update(el, vnode, patchChildren);
      }
      case "steps": {
        const el = document.createElement("ol");
        el.className = "dil-steps";
        return update(el, vnode, patchChildren);
      }
      case "step": {
        const item = createStepElement();
        syncStepItem(item, vnode, 0, 1, { hasCurrent: false, currentIdx: -1, onChange: null }, patchChildren);
        return item;
      }
      case "segmented-control": {
        const el = document.createElement("div");
        el.className = "dil-segmented";
        el.setAttribute("role", "group");
        return update(el, vnode, patchChildren);
      }
      case "radio-group": {
        const el = document.createElement("div");
        el.className = "dil-radio-group";
        el.setAttribute("role", "radiogroup");
        const label = document.createElement("div");
        label.className = "dil-radio-group-label";
        label.hidden = true;
        const list = document.createElement("div");
        list.className = "dil-radio-list";
        el.append(label, list);
        el.__label = label;
        el.__list = list;
        el.__radioName = `dil-rg-${++radioGroupSeq}`;
        return update(el, vnode, patchChildren);
      }
      case "slider": {
        const el = document.createElement("div");
        el.className = "dil-slider-wrap";
        const head = document.createElement("div");
        head.className = "dil-slider-head";
        const label = document.createElement("span");
        const out = document.createElement("output");
        head.append(label, out);
        const input = document.createElement("input");
        input.type = "range";
        input.className = "dil-slider";
        el.append(head, input);
        el.__head = head;
        el.__label = label;
        el.__out = out;
        el.__input = input;
        return update(el, vnode, patchChildren);
      }
      case "checkbox": {
        const el = document.createElement("label");
        el.className = "dil-checkbox";
        const input = document.createElement("input");
        input.type = "checkbox";
        const span = document.createElement("span");
        span.className = "dil-checkbox-label";
        el.append(input, span);
        el.__input = input;
        el.__label = span;
        return update(el, vnode, patchChildren);
      }
      case "switch": {
        const el = document.createElement("label");
        el.className = "dil-switch";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.setAttribute("role", "switch");
        input.className = "dil-switch-input";
        const track = document.createElement("span");
        track.className = "dil-switch-track";
        const thumb = document.createElement("span");
        thumb.className = "dil-switch-thumb";
        track.append(thumb);
        const textWrap = document.createElement("span");
        textWrap.className = "dil-switch-text";
        const label = document.createElement("span");
        label.className = "dil-switch-label";
        const desc = document.createElement("span");
        desc.className = "dil-switch-desc";
        desc.hidden = true;
        textWrap.append(label, desc);
        el.append(input, track, textWrap);
        el.__input = input;
        el.__label = label;
        el.__desc = desc;
        el.__textWrap = textWrap;
        return update(el, vnode, patchChildren);
      }
      case "button": {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "dil-button";
        return update(el, vnode, patchChildren);
      }
      case "input": {
        const el = document.createElement("div");
        el.className = "dil-field";
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.className = "dil-input";
        el.append(label, input);
        el.__label = label;
        el.__input = input;
        return update(el, vnode, patchChildren);
      }
      case "select": {
        const el = document.createElement("div");
        el.className = "dil-field";
        const label = document.createElement("label");
        const sel = document.createElement("select");
        sel.className = "dil-select";
        el.append(label, sel);
        el.__label = label;
        el.__select = sel;
        return update(el, vnode, patchChildren);
      }
      case "tabs": {
        const el = document.createElement("div");
        el.className = "dil-tabs";
        const list = document.createElement("div");
        list.className = "dil-tablist";
        list.setAttribute("role", "tablist");
        const panel = document.createElement("div");
        panel.className = "dil-tabpanel";
        panel.setAttribute("role", "tabpanel");
        el.append(list, panel);
        el.__list = list;
        el.__panel = panel;
        syncTabs(el, vnode, patchChildren);
        return el;
      }
      case "accordion": {
        const el = document.createElement("div");
        el.className = "dil-accordion";
        patchChildren(el, vnode.children);
        return el;
      }
      case "accordion-item": {
        const el = document.createElement("details");
        el.className = "dil-accordion-item";
        if (props.defaultOpen) el.open = true;
        const summary = document.createElement("summary");
        const body = document.createElement("div");
        body.className = "dil-accordion-body";
        el.append(summary, body);
        el.__summary = summary;
        el.__body = body;
        return update(el, vnode, patchChildren);
      }
      case "AsyncImage": {
        const el = document.createElement("figure");
        el.className = "dil-async-image";
        el.style.margin = "0";
        const frame = document.createElement("div");
        frame.className = "dil-image-frame is-loading";
        const meta = document.createElement("figcaption");
        meta.className = "dil-image-meta";
        el.append(frame, meta);
        el.__frame = frame;
        el.__meta = meta;
        el.__gen = 0;
        el.__disposed = false;
        el.__dilDispose = () => {
          el.__disposed = true;
          el.__cancelImage?.();
          el.__cancel?.();
        };
        syncAsyncImage(el, vnode);
        return el;
      }
      case "AsyncImageGroup": {
        const el = document.createElement("div");
        el.className = props.layout === "carousel" ? "dil-carousel" : "dil-grid";
        return update(el, vnode, patchChildren);
      }
      case "Chart": {
        const el = document.createElement("div");
        el.className = "dil-chart";
        const title = document.createElement("div");
        title.className = "dil-chart-title";
        const stage = document.createElement("div");
        stage.className = "dil-chart-stage";
        el.append(title, stage);
        el.__title = title;
        el.__stage = stage;
        el.__gen = 0;
        el.__disposed = false;
        el.__dilDispose = () => {
          el.__disposed = true;
          el.__ro?.disconnect();
          el.__chart?.dispose();
          el.__chart = null;
        };
        syncChart(el, vnode);
        return el;
      }
      case "WebApp": {
        const el = document.createElement("div");
        el.className = "dil-webapp";
        const title = document.createElement("div");
        title.className = "dil-webapp-title";
        title.hidden = true;
        const app = createAppFrame(resize);
        el.append(title, app.element);
        el.__title = title;
        el.__app = app;
        el.__dilDispose = () => app.destroy();
        syncWebApp(el, vnode);
        return el;
      }
      default: {
        const el = document.createElement("div");
        patchChildren(el, vnode.children);
        return el;
      }
    }
  }

  function withLocalControl(vnode) {
    const props = vnode.props;
    const field = vnode.tag === "checkbox" || vnode.tag === "switch" ? "checked" : "value";
    if (props[field] !== undefined) return vnode;
    const local = runtime.useWidgetState(vnode.scopeId, vnode.nodeId, undefined);
    return { ...vnode, props: { ...props, [field]: local.value, onChange(value) {
      local.value = value;
      props.onChange?.(value);
    } } };
  }

  function update(el, vnode, patchChildren) {
    if (vnode.vtype === "markdown") {
      renderMarkdownInto(el, vnode.text);
      return el;
    }
    if (vnode.vtype === "text") {
      if (el.data !== vnode.text) el.data = vnode.text;
      return el;
    }
    if (vnode.isSvg) {
      if (vnode.tag === "svg" && el.__svg) {
        syncSvgWrapper(el, vnode, patchChildren);
        return el;
      }
      if (isSafeSvgElement(vnode.tag)) {
        syncSvgElement(el, vnode, patchChildren);
      }
      return el;
    }

    if (["slider", "checkbox", "switch", "input", "select", "segmented-control", "radio-group"].includes(vnode.tag)) {
      vnode = withLocalControl(vnode);
    }
    const props = vnode.props || {};
    switch (vnode.tag) {
      case "box":
        applyBoxStyles(el, props);
        patchChildren(el, vnode.children);
        return el;
      case "card": {
        const tone = props.tone ? TONE_ALIASES[String(props.tone).trim()] : "";
        if (tone) el.dataset.tone = tone;
        else delete el.dataset.tone;
        const explicitBorder = props.border === true || (props.border && typeof props.border === "object");
        el.classList.toggle("is-flat", props.variant === "flat");
        el.classList.toggle("is-borderless", props.border === false || (!explicitBorder && props.variant === "soft"));
        el.classList.toggle("is-default", props.border == null && !tone && !props.background && !props.variant);
        el.classList.toggle("is-soft", props.variant === "soft" && !tone);
        applyBoxStyles(el, { ...props, border: typeof props.border === "object" ? props.border : false });
        patchChildren(el, vnode.children);
        return el;
      }
      case "row":
      case "col":
        applyBoxStyles(el, props);
        if (vnode.tag === "row") el.style.flexDirection = "row";
        if (props.wrap === false) el.style.flexWrap = "nowrap";
        patchChildren(el, vnode.children);
        return el;
      case "grid":
      case "AsyncImageGroup": {
        const cols = Math.max(1, Math.min(6, Number(props.columns) || 2));
        if (props.minWidth && Number.isFinite(Number(props.minWidth))) {
          const mw = Math.max(64, Math.min(640, Number(props.minWidth)));
          el.style.gridTemplateColumns = `repeat(auto-fit, minmax(min(100%, ${mw}px), 1fr))`;
          delete el.dataset.collapse;
        } else if (vnode.tag !== "AsyncImageGroup" || props.layout !== "carousel") {
          el.style.gridTemplateColumns = "";
          el.style.setProperty("--dil-cols", String(cols));
          el.dataset.collapse = cols >= 3 ? "true" : "false";
        }
        el.style.gap = spacePx(props.gap);
        if (["start", "center", "end", "stretch", "baseline"].includes(props.align)) {
          el.style.alignItems = props.align;
        } else el.style.alignItems = "";
        patchChildren(el, vnode.children);
        return el;
      }
      case "grid-item": {
        const cs = Number(props.colSpan);
        const rs = Number(props.rowSpan);
        el.style.gridColumn = Number.isInteger(cs) && cs > 1 && cs <= 6 ? `span ${cs}` : "";
        el.style.gridRow = Number.isInteger(rs) && rs > 1 && rs <= 6 ? `span ${rs}` : "";
        patchChildren(el, vnode.children);
        return el;
      }
      case "carousel": {
        const w = safeLength(props.itemWidth);
        if (w) el.__track.style.setProperty("--dil-carousel-item", w);
        el.__track.style.gap = spacePx(props.gap);
        patchChildren(el.__track, vnode.children);
        return el;
      }
      case "divider":
        el.dataset.color = props.color || "default";
        return el;
      case "spacer": {
        const s = spacePx(props.size);
        el.style.minWidth = el.style.minHeight = s || "";
        if (s) { el.style.flex = "0 0 auto"; el.style.width = s; el.style.height = s; }
        return el;
      }
      case "scope":
        patchChildren(el, vnode.children);
        return el;
      case "title":
      case "text":
      case "caption":
        applyTextStyles(el, props);
        patchChildren(el, vnode.children);
        return el;
      case "badge":
        el.dataset.color = props.color || "neutral";
        el.dataset.variant = props.variant || "soft";
        patchChildren(el, vnode.children);
        return el;
      case "icon":
        el.dataset.name = props.name ? String(props.name) : "";
        ensureIconRule(el.dataset.name);
        el.dataset.size = props.size ? String(props.size) : "sm";
        el.style.color = safeColor(props.color, COLOR_TOKEN_MAP) || "";
        return el;
      case "metric":
        if (props.color) el.dataset.color = TONE_ALIASES[String(props.color).trim()] || String(props.color);
        else delete el.dataset.color;
        if (props.variant) el.dataset.variant = String(props.variant);
        else delete el.dataset.variant;
        el.__label.textContent = props.label ? String(props.label) : "";
        el.__value.textContent = props.value !== undefined ? String(props.value) : "—";
        el.__value.style.color = safeColor(props.color, COLOR_TOKEN_MAP) || "";
        el.__delta.textContent = props.delta ? String(props.delta) : "";
        el.__delta.hidden = !el.__delta.textContent;
        return el;
      case "progress": {
        const max = Math.max(0.0001, Number(props.max) || 100);
        const val = Math.max(0, Math.min(max, Number(props.value) || 0));
        const pct = Math.round((val / max) * 100);
        el.__bar.style.transition = vnode.motion?.length ? "none" : "";
        el.dataset.color = props.color || "info";
        el.__head.textContent = props.label ? `${props.label} · ${pct}%` : "";
        el.__head.hidden = !props.label;
        el.__bar.style.width = `${pct}%`;
        return el;
      }
      case "steps":
        syncSteps(el, vnode, patchChildren);
        return el;
      case "step":
        syncStepItem(el, vnode, 0, 1, { hasCurrent: false, currentIdx: -1, onChange: null }, patchChildren);
        return el;
      case "segmented-control":
        syncSegmented(el, vnode);
        return el;
      case "radio-group":
        syncRadioGroup(el, vnode);
        return el;
      case "slider":
        syncSlider(el, vnode);
        return el;
      case "checkbox": {
        const checked = Boolean(props.checked);
        el.__input.checked = checked;
        el.__input.disabled = Boolean(props.disabled);
        el.classList.toggle("is-checked", checked);
        el.classList.toggle("is-linethrough", props.lineThrough !== false);
        el.__input.onchange = () => props.onChange?.(Boolean(el.__input.checked));
        const children = vnode.children.length || props.label == null ? vnode.children :
          [{ vtype: "text", key: vnode.nodeId + "/label", text: String(props.label) }];
        patchChildren(el.__label, children);
        return el;
      }
      case "switch": {
        const checked = Boolean(props.checked);
        el.__input.checked = checked;
        el.__input.disabled = Boolean(props.disabled);
        el.__input.setAttribute("aria-checked", String(checked));
        el.classList.toggle("is-checked", checked);
        el.classList.toggle("is-disabled", Boolean(props.disabled));
        if (props.size) el.dataset.size = String(props.size);
        else delete el.dataset.size;
        if (props.color) el.dataset.color = TONE_ALIASES[String(props.color).trim()] || String(props.color);
        else delete el.dataset.color;
        el.__input.onchange = () => props.onChange?.(Boolean(el.__input.checked));
        const children = vnode.children.length || props.label == null ? vnode.children :
          [{ vtype: "text", key: vnode.nodeId + "/label", text: String(props.label) }];
        patchChildren(el.__label, children);
        const descText = props.description ? String(props.description) : "";
        el.__desc.textContent = descText;
        el.__desc.hidden = !descText;
        el.__textWrap.hidden = !children.length && !descText;
        return el;
      }
      case "button": {
        el.classList.toggle("is-block", Boolean(props.block));
        el.dataset.color = props.color || "primary";
        el.dataset.variant = props.variant || "solid";
        if (props.size) el.dataset.size = String(props.size);
        else delete el.dataset.size;
        el.disabled = Boolean(props.disabled);
        el.onclick = () => {
          if (props.action && runtime.actionRegistry) {
            void runtime.actionRegistry.dispatch(String(props.action), props.actionParams ?? null, {
              runtime,
              scopeId: vnode.scopeId,
              capabilities: runtime.capabilities,
            });
          }
          props.onClick?.();
        };
        patchChildren(el, vnode.children);
        return el;
      }
      case "input": {
        const allowedTypes = new Set(["text", "number", "search"]);
        const type = allowedTypes.has(props.type) ? props.type : "text";
        el.__label.textContent = props.label ? String(props.label) : "";
        el.__label.hidden = !el.__label.textContent;
        if (el.__input.type !== type) el.__input.type = type;
        for (const attr of ["min", "max", "step"]) {
          const value = props[attr];
          if (type === "number" && value != null && (Number.isFinite(Number(value)) || (attr === "step" && value === "any"))) {
            el.__input[attr] = String(value);
          } else el.__input.removeAttribute(attr);
        }
        el.__input.placeholder = props.placeholder ? String(props.placeholder) : "";
        el.__input.disabled = Boolean(props.disabled);
        const nextVal = props.value === undefined || props.value === null ? "" : String(props.value);
        const focused = el.__input.getRootNode().activeElement === el.__input;
        if (!el.__composing && el.__input.value !== nextVal &&
            !(focused && type === "number" && Number(el.__input.value) === props.value)) {
          el.__input.value = nextVal;
        }
        el.__input.oncompositionstart = () => { el.__composing = true; };
        el.__input.oncompositionend = () => { el.__composing = false; };
        el.__input.oninput = () => {
          props.onChange?.(type === "number" ? Number(el.__input.value) : el.__input.value);
        };
        return el;
      }
      case "select": {
        el.__label.textContent = props.label ? String(props.label) : "";
        el.__label.hidden = !el.__label.textContent;
        const opts = Array.isArray(props.options)
          ? props.options.map(o => (typeof o === "object" && o !== null
            ? { label: String(o.label ?? o.value ?? ""), value: o.value ?? "" }
            : { label: String(o), value: o }))
          : [];
        const sig = JSON.stringify(opts);
        if (el.__optSig !== sig) {
          el.__optSig = sig;
          el.__select.replaceChildren(...opts.map(o => new Option(o.label, o.value)));
        }
        const selected = opts.findIndex(o => o.value === props.value);
        if (selected >= 0) el.__select.selectedIndex = selected;
        else if (props.value === undefined) el.__select.selectedIndex = opts.length ? 0 : -1;
        else el.__select.value = String(props.value);
        el.__select.disabled = Boolean(props.disabled);
        el.__select.onchange = () => props.onChange?.(opts[el.__select.selectedIndex]?.value);
        return el;
      }
      case "tabs":
        syncTabs(el, vnode, patchChildren);
        return el;
      case "accordion":
        patchChildren(el, vnode.children);
        return el;
      case "accordion-item": {
        const open = runtime.useWidgetState(vnode.scopeId, vnode.nodeId, Boolean(props.defaultOpen));
        if (el.open !== open.value) el.open = open.value;
        el.ontoggle = () => { if (el.isConnected) open.value = el.open; };
        el.__summary.textContent = props.title ? String(props.title) : "展开详情";
        patchChildren(el.__body, vnode.children);
        return el;
      }
      case "AsyncImage":
        syncAsyncImage(el, vnode);
        return el;
      case "Chart":
        syncChart(el, vnode);
        return el;
      case "WebApp":
        syncWebApp(el, vnode);
        return el;
      default:
        patchChildren(el, vnode.children);
        return el;
    }
  }

  // Only presentation properties, never arbitrary CSS or resource URLs.
  function paintStyle(el, style, preset) {
    const s = style && typeof style === "object" ? style : {};
    const size = v => typeof v === "string" && /^(?:\d{1,3}(?:\.\d+)?)(?:px|%)$/.test(v) ? v : "";
    const transform = typeof s.transform === "string" && /^translate[XY]\(-?\d{1,3}(?:\.\d+)?px\)$/.test(s.transform)
      ? s.transform : "";
    const gradient = typeof s.background === "string" && s.background.length < 256 &&
      /^linear-gradient\(\d{1,3}deg(?:,\s*var\(--(?:surface|svg)-[a-z-]+\)\s+\d{1,3}%){2,5}\)$/.test(s.background)
      ? s.background : "";
    const ms = ({fast:120,smooth:250,slow:450})[preset];
    el.style.transition = typeof ms === "number" && !matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "opacity " + ms + "ms, transform " + ms + "ms" : "";
    el.style.opacity = Number.isFinite(s.opacity) ? String(Math.max(0, Math.min(1, s.opacity))) : "";
    el.style.transform = transform;
    el.style.width = size(s.width) || el.__baseWidth;
    el.style.height = size(s.height) || el.__baseHeight;
    el.style.backgroundImage = gradient;
    el.__dilStyled = Boolean(style);
  }

  function bindMotion(dom,vnode) {
    if (!vnode.isSvg) {
      const props = vnode.props;
      const styled = ["text","caption","title","box","row","col","card"].includes(vnode.tag);
      if (styled) {
        dom.__baseWidth = dom.style.width;
        dom.__baseHeight = dom.style.height;
        paintStyle(dom, props.style, props.transition);
      }
      for (const binding of vnode.motion || []) {
        if (vnode.vtype === "markdown") {
          binding.write = value => renderMarkdownInto(dom, value);
        } else if (styled) {
          binding.write = value => paintStyle(dom, value, props.transition);
        } else if (vnode.tag === "progress" || vnode.tag === "metric") {
          binding.write = value => {
            if (Object.is(props[binding.name], value)) return;
            props[binding.name] = value;
            update(dom, vnode);
          };
        }
      }
      return;
    }
    const el=dom.__svg || dom;
    el.__motionAttrs=null;
    if (!vnode.motion?.length) return;
    const prefix=dom.__prefix || svgPrefix;
    el.__motionAttrs=new Set(vnode.motion.map(b=>b.name));
    for (const binding of vnode.motion) {
      const name=binding.name;
      binding.write=value=>{
        if (!name) {
          if (el.nodeValue!==value) el.nodeValue=value;
          return;
        }
        if (!isSafeSvgAttr(vnode.tag,name,value)) return;
        let text=String(value).trim();
        if (text.startsWith("url(#")) text=text.replace("#","#"+prefix);
        if (el.getAttribute(name)!==text) el.setAttribute(name,text);
      };
    }
  }
  return { create, update, bindMotion };
}

// ---- Registry-Compatible DIL Block Renderer ----

export function createDilBlock(resize = () => {}) {
  const element = document.createElement("div");
  element.className = "dil-card-host";
  const root = element.attachShadow({ mode: "open" });
  const mount = document.createElement("div");
  mount.className = "dil-mount";
  const diagBox = document.createElement("div");
  diagBox.className = "dil-diagnostic";
  diagBox.hidden = true;
  root.append(mount, diagBox);

  const status = createLoadingState(element);

  let ownedRuntime = null;
  let controller = null;
  let activeRuntime = null;
  let latestBlock = null;
  let timer = null;
  let sheetsReady = false;
  let iconsLoaded = false;
  let destroyed = false;

  async function ensureStyles(source) {
    const needIcons = source.includes("<icon") || (source.includes("<step") && /\sicon\s*=/.test(source));
    if (sheetsReady && (!needIcons || iconsLoaded)) return;
    const base = await loadThemeSheet();
    const sheets = [base];
    if (needIcons) {
      const icons = await loadIconSheet();
      if (icons) {
        sheets.push(icons);
        iconsLoaded = true;
      }
    }
    if (!destroyed) {
      root.adoptedStyleSheets = sheets;
      sheetsReady = true;
    }
  }

  function ensureController(block) {
    const rt = block.dilRuntime || (ownedRuntime ??= createDilRuntime({
      resourceScheduler: createResourceScheduler(),
      actionRegistry: createActionRegistry(),
    }));
    if (controller && activeRuntime === rt) return controller;
    controller?.destroy();
    activeRuntime = rt;
    const adapter = createDomAdapter({ runtime: rt, resize });
    controller = createTransactionalDilController({
      blockId: `dil-${block.start ?? 0}`,
      mountContainer: mount,
      runtime: rt,
      adapter,
      allowedTags: DEFAULT_DIL_TAGS,
      svgTags: DEFAULT_SVG_TAGS,
      onDiagnostic(diag) {
        if (!diag) {
          if (!diagBox.hidden) element.dispatchEvent(new CustomEvent("render-recovered", { bubbles: true }));
          diagBox.hidden = true;
          diagBox.textContent = "";
          return;
        }
        const phaseLabel = { parse: "解析", compile: "校验", runtime: "运行" }[diag.phase] || "组件";
        const msg = `${phaseLabel}错误：${diag.message}`;
        diagBox.textContent = msg;
        diagBox.hidden = false;
        element.dispatchEvent(new CustomEvent("render-failure", { bubbles: true, detail: msg }));
      },
      onCommit(_patch, committed) {
        if (committed || mount.hasChildNodes()) status.end();
        resize();
      },
    });
    return controller;
  }

  async function flush() {
    timer = null;
    const block = latestBlock;
    if (!block || destroyed) return;
    try {
      await ensureStyles(block.source);
      if (destroyed || latestBlock !== block) return;
      const ctrl = ensureController(block);
      const result = ctrl.update(block.source, {
        phase: block.phase,
        streaming: Boolean(block.streaming || block.phase === "drawing"),
      });
      if (!block.streaming && block.phase !== "drawing") {
        for (const diag of result.diagnostics ?? []) {
          if (diag.severity === "warning") console.warn("[DIL]", diag.code, diag.message, block.start, diag.start, diag.end);
        }
        status.end();
      }
    } catch (err) {
      if (destroyed || latestBlock !== block) return;
      const reason = err?.message || "界面组件渲染失败";
      diagBox.textContent = reason;
      diagBox.hidden = false;
      status.end();
      element.dispatchEvent(new CustomEvent("render-failure", { bubbles: true, detail: reason }));
    }
    resize();
  }

  return {
    element,
    indicator: status.element,
    update(block) {
      if (latestBlock?.source === block.source &&
          latestBlock?.phase === block.phase &&
          latestBlock?.streaming === block.streaming) {
        return;
      }
      latestBlock = block;
      if (block.phase === "drawing" || block.streaming) {
        if (!mount.hasChildNodes()) status.begin("正在构建界面");
        timer ??= setTimeout(flush, mount.hasChildNodes() ? 48 : 24);
      } else {
        clearTimeout(timer);
        flush();
      }
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      controller?.destroy();
      ownedRuntime?.destroy();
      status.end();
    },
  };
}
