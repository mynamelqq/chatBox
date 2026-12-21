// Preserve accent colors. Adapt only legacy neutrals on dark surfaces.
export const scheme = matchMedia("(prefers-color-scheme: dark)");
const dark = new Map(Object.entries({
  "#17150f": "#f7f5eb", "#000000": "#f7f5eb", "#000": "#f7f5eb", black: "#f7f5eb",
  "#54514a": "#d2cec2", "#f3f1e9": "#32322f", "#e3e0d2": "#68675f",
}));

export function imageUrl(svg, isDark) {
  const canvas = svg.cloneNode(true);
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
