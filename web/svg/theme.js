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
  "#324560":"#d6e2f6", "#35475f":"#d6e2f6",
}));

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
  canvas.setAttribute("font-family", 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif');
  canvas.setAttribute("color", isDark ? "#f7f5eb" : "#0d0d0d");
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
