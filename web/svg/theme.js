// Preserve accent colors. Adapt only legacy neutrals on dark surfaces.
export const scheme = matchMedia("(prefers-color-scheme: dark)");
// The chat paper can remain light even when the operating system uses dark mode.
export function darkSurface() {
  const rgb = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g)?.map(Number);
  if (!rgb || rgb[3] === 0) return false;
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2] < 128;
}
const dark = new Map(Object.entries({
  "#17150f": "#f7f5eb", "#000000": "#f7f5eb", "#000": "#f7f5eb", black: "#f7f5eb",
  "#54514a": "#d2cec2", "#f3f1e9": "#32322f", "#e3e0d2": "#68675f",
  "#254797":"#bbd1ff", "#05665c":"#85eadc", "#914609":"#ffd599",
  "#5b21b6":"#ddd6fe", "#166534":"#bbf7d0", "#155e75":"#a5f3fc",
  "#324560":"#d6e2f6", "#35475f":"#d6e2f6",
}));

// Inline diagrams fit the column. Only the explicit zoom view can exceed it.
export function displayWidth(svg, available, diagram=false, zoom=false) {
  const [,,w,h]=svg.getAttribute("viewBox").split(/[,\s]+/).map(Number);
  const fit=Math.min(available,diagram ? Math.round(w*1.18) : Infinity,h>w?520:Infinity);
  if (!zoom || !svg.querySelector("text")) return fit;
  const host=document.createElement("div"), copy=svg.cloneNode(true);
  host.style.cssText="position:fixed;visibility:hidden;pointer-events:none;contain:strict";
  copy.style.cssText="display:block;height:auto;width:"+fit+"px";
  host.attachShadow({mode:"closed"}).append(copy);
  document.body.append(host);
  try {
    const sizes=[];
    for (const el of copy.querySelectorAll("text,tspan")) {
      if (el.closest("defs,marker") || ![...el.childNodes].some(n=>n.nodeType===3 && n.data.trim())) continue;
      const m=el.getScreenCTM();
      if (m) sizes.push(parseFloat(getComputedStyle(el).fontSize)*Math.hypot(m.c,m.d));
    }
    sizes.sort((a,b)=>a-b);
    if (!sizes.length) return fit;
    const median=(sizes[(sizes.length-1)>>1]+sizes[sizes.length>>1])/2;
    // Scale geometry and labels together. Preserve the author's type hierarchy
    // and allow panning rather than compressing a wide drawing on a phone.
    if (!(median>0)) return fit;
    const small=sizes.find(size=>size>0);
    const required=Math.max(15.5/median,Math.min(13/small,18/median));
    return Math.ceil(Math.max(fit,Math.min(available*3,fit*required)));
  } finally { host.remove(); }
}

export function imageUrl(svg, isDark) {
  const canvas = svg.cloneNode(true);
  // Remove only a leading, untransformed paper layer covering the exact viewBox.
  // Keep interior labels, colored panels, gradients and transformed geometry.
  const paper = canvas.querySelector(":scope > :not(title,desc,defs)");
  if (paper?.localName === "rect" && !paper.hasAttribute("transform") && !paper.hasAttribute("id") &&
      /^(?:white|#fff|#ffffff|none|transparent)$/i.test(paper.getAttribute("fill") || "")) {
    const [x,y,w,h] = canvas.getAttribute("viewBox").split(/[,\s]+/).map(Number);
    const size = (name,full) => {
      const value = paper.getAttribute(name);
      return value === "100%" || Number(value?.replace(/px$/, "")) === full;
    };
    if (Number(paper.getAttribute("x")) === x && Number(paper.getAttribute("y")) === y &&
        size("width",w) && size("height",h)) paper.remove();
  }
  canvas.setAttribute("font-family", 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif');
  canvas.setAttribute("text-rendering", "geometricPrecision");
  if (!canvas.hasAttribute("stroke-linejoin")) canvas.setAttribute("stroke-linejoin","round");
  if (!canvas.hasAttribute("stroke-linecap")) canvas.setAttribute("stroke-linecap","round");
  canvas.setAttribute("color", isDark ? "#f7f5eb" : "#111827");
  if (!canvas.hasAttribute("font-weight")) canvas.setAttribute("font-weight", "400");
  if (!canvas.hasAttribute("fill")) canvas.setAttribute("fill", "currentColor");
  if (isDark) {
    for (const node of [canvas, ...canvas.querySelectorAll("*")]) {
      for (const name of ["color", "fill", "stroke", "stop-color"]) {
        const mapped = dark.get(node.getAttribute(name)?.toLowerCase());
        if (mapped) node.setAttribute(name, mapped);
      }
    }
  }
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(canvas));
}
