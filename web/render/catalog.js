async function loadCatalog() {
  try {
    if (typeof window === "undefined" && typeof process !== "undefined" && process.versions?.node) {
      const { readFile } = await import("node:fs/promises");
      return JSON.parse(await readFile(new URL("./catalog.json", import.meta.url), "utf8"));
    }
    const response = await fetch(new URL("./catalog.json", import.meta.url));
    if (!response.ok) throw Error("能力清单缺失");
    const value = await response.json();
    if (value.version !== 1 || !value.fences || typeof value.html?.css !== "string" ||
        !value.html.attributes || !value.app?.libs) throw Error("能力清单版本不匹配");
    return value;
  } catch (error) {
    console.warn("已关闭扩展渲染", error);
    return { fences: { svg: "svg-render" } };
  }
}

export const catalog = await loadCatalog();
export const { html, app } = catalog;
export const seriesColors = Object.entries(app?.theme ?? {})
  .filter(([key]) => key.startsWith("--viz-series-")).map(([,color]) => color);
