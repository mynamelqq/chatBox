import { app } from "../render/catalog.js";

const cache = new Map();
export async function dependency(name) {
  if (!Object.hasOwn(app.libs, name)) throw Error("未启用该依赖");
  if (!cache.has(name)) {
    const url = new URL("../vendor/" + app.libs[name][1], import.meta.url);
    cache.set(name, fetch(url).then(response => {
      if (!response.ok) throw Error("本地依赖不可用");
      return name === "lucide" ? response.json() : response.text();
    }).catch(error => { cache.delete(name); throw error; }));
  }
  return cache.get(name);
}
