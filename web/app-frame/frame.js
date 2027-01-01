import { AppFormatError, validateApp } from "./validate.js?v=kit-15";
import { bootstrap, connect } from "./bridge.js?v=kit-3";
import { installKit } from "./kit.js?v=kit-5";
import { dependency } from "./dependencies.js";
import { app } from "../render/catalog.js";
import { createLoadingState } from "../render/loading.js";

// Keep defaults below app styles and utility classes in both preview and final frames.
const theme = Object.entries(app?.theme ?? {}).map(([key, value]) => key + ":" + value).join(";");
const baseStyles = `
  html,body { background:#ffffff!important }
  /* The conversation owns vertical scrolling. Never change the available
     width while a new preview is waiting for its measured height. */
  html { color-scheme:light; overflow-y:hidden!important; overflow-anchor:none }
  @layer app-defaults {
    :where(main,section,article,div,form,fieldset,label,input,select,textarea) { min-width:0 }
    input[type=range] { margin-inline:0 }
    [_echarts_instance_] { contain:inline-size }
    :root {
      ${theme}; color:var(--foreground);
      --surface:#ffffff; --surface-subtle:#f8f9fa; --track:#f1f3f5;
      --edge-subtle:#f0f1f4; --ink-body:#1f2937;
    }
    body {
      box-sizing:border-box; margin:0; padding:0; display:flow-root;
      font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
      overflow-wrap:anywhere; color:var(--foreground);
    }
    h1,h2,h3,p { margin:0 }
    h1 { font-size:17px; font-weight:650; color:var(--foreground) }
    h2 { font-size:15.5px; font-weight:600; color:var(--foreground) }
    h3 { font-size:14.5px; font-weight:600; color:var(--foreground) }
    small { font-size:12px; color:var(--muted-foreground) }
    table { border-collapse:collapse; width:100%; font-size:13.5px }
    th,td { padding:10px 14px 10px 0; text-align:start; border-bottom:1px solid var(--edge-subtle); vertical-align:top; color:var(--ink-body) }
    th:last-child,td:last-child { padding-right:0 }
    th { font-size:13px; font-weight:500; color:var(--foreground); border-bottom:1px solid var(--border) }
    tbody tr:last-child td { border-bottom:0 }
    .ui-stack,.ui-grid,.ui-field { display:grid; grid-template-columns:minmax(0,1fr) }
    .ui-stack,.ui-grid,.ui-row { gap:var(--spacing) }
    .ui-row { display:flex; flex-wrap:wrap; align-items:center }
    .ui-grid { grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)) }
    .ui-field { gap:6px; min-width:0 }
    .ui-title { font-size:15.5px; font-weight:600; line-height:1.4; color:var(--foreground) }
    .ui-caption { font-size:12.5px; color:var(--muted-foreground) }
    .ui-status { display:block; min-height:1.5em; font-variant-numeric:tabular-nums }
    .ui-header,.ui-actions { display:flex; gap:8px 12px; align-items:center; flex-wrap:wrap }
    .ui-panel .ui-actions { gap:8px; align-items:stretch }
    .ui-steps:not(:empty) {
      display:grid; grid-template-columns:1fr auto 1fr; align-items:center;
      gap:10px; font-size:13px; font-variant-numeric:tabular-nums;
    }
    .ui-steps > output {
      display:grid; justify-items:center; gap:6px; color:var(--muted-foreground);
      font-size:12.5px; font-variant-numeric:tabular-nums;
    }
    .ui-steps > output::after {
      content:""; width:clamp(84px,22vw,164px); height:6px; border-radius:999px;
      background:linear-gradient(to right,#171717 var(--step-progress),var(--track) var(--step-progress));
    }
    .ui-steps > button { justify-self:start; border-radius:999px; padding:6px 14px; background:var(--surface-subtle) }
    .ui-steps > button:last-child { justify-self:end }
    @media(max-width:320px) {
      .ui-steps:not(:empty) { grid-template-columns:1fr 1fr }
      .ui-steps > output { grid-column:1/-1; grid-row:1 }
      .ui-steps > button { justify-self:stretch }
      .ui-steps > button:last-child { justify-self:stretch }
    }
    .ui-panel .ui-actions > button {
      flex:1 1 124px; min-width:0; border-radius:10px; line-height:1.4;
      white-space:normal; overflow-wrap:anywhere;
    }
    button.ui-reset {
      justify-self:center; align-self:center; margin-inline:auto; width:fit-content;
      background:transparent; border-color:transparent; box-shadow:none; font-weight:400; color:var(--muted-foreground);
    }
    :is(.ui-row,.ui-actions,.kit-action-row) > button.ui-reset { margin-inline:0 }
    button.ui-reset:enabled:hover { color:var(--foreground); background:var(--surface-subtle); border-color:transparent }
    .ui-header { justify-content:space-between; padding-bottom:4px }
    .ui-header > :is(b,strong):first-child { font-size:15.5px; line-height:1.4; color:var(--foreground) }
    .ui-header > :is(output,span:last-child:not(:only-child)):not(.ui-caption):not(:empty) {
      font-size:12px; line-height:1.5; font-weight:500; padding:2px 10px;
      border:1px solid #d1fae5; background:#ecfdf5; color:#0f7b3e;
      border-radius:999px; max-width:100%;
    }
    .ui-header > :is(output,span:last-child:not(:only-child)):not(.ui-caption)[data-state=off] {
      border-color:var(--border); background:var(--muted); color:#4b5563;
    }
    .ui-header > :is(output,span:last-child:not(:only-child)):not(.ui-caption)[data-state=warn] {
      border-color:#fecaca; background:#fef2f2; color:#b91c1c;
    }
    .ui-panel > .ui-status:not(:empty) {
      margin:0; padding:10px 12px; border-radius:10px;
      background:var(--surface-subtle);
      font-size:13.5px; line-height:1.65; text-wrap:pretty;
    }
    .ui-panel.ui-stack { gap:14px }
    .ui-panel > label:has(> input:is([type=checkbox],[type=radio])) {
      display:block; line-height:28px; cursor:pointer;
    }
    .ui-panel label > input:is([type=checkbox],[type=radio]) {
      width:16px; height:16px; margin:0 6px 0 0; vertical-align:middle; flex:none;
    }
    @media (pointer:coarse) {
      .ui-panel > label:has(> input:is([type=checkbox],[type=radio])) { line-height:36px }
    }
    .ui-panel,.ui-result { padding:14px; border-radius:12px }
    .ui-panel { background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-card);
      box-shadow:none; padding:clamp(16px,2.8vw,22px) }
    .ui-result { background:var(--surface-subtle); text-align:center;
      border:1px solid var(--border); color:var(--muted-foreground) }
    .ui-value { display:block; font-size:clamp(22px,4vw,28px); line-height:1.2;
      letter-spacing:-.025em; font-weight:700; font-variant-numeric:tabular-nums }
    .ui-result > .ui-value { margin:4px 0; color:var(--foreground) }
    .ui-legend { display:flex; flex-wrap:wrap; align-items:center; gap:8px 18px; font-size:12.5px; color:var(--muted-foreground) }
    .ui-legend > * { display:inline-flex; align-items:center; gap:6px }
    .ui-legend > *::before { content:""; width:10px; height:10px; border-radius:3px; flex:none; background:var(--accent,var(--primary)) }
    .ui-legend > [data-shape=ring]::before { background:transparent; border:2px solid var(--accent,#d97706) }
    .ui-legend > [data-shape=line]::before { width:12px; height:3px; border-radius:999px; background:var(--accent,var(--primary)) }
    .ui-kpi { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,84px),1fr)); gap:10px 12px; text-align:center }
    .ui-kpi > * { display:flex; flex-direction:column; align-items:center; gap:2px }
    .ui-kpi > * > strong { font-size:22px; font-weight:700; line-height:1.25; letter-spacing:-.02em; font-variant-numeric:tabular-nums; color:var(--accent,var(--foreground)) }
    .ui-kpi > * > :is(span,small) { font-size:12px; color:var(--muted-foreground) }
    [data-tone=neutral] { --accent:#64748b }
    [data-tone=blue] { --accent:#2563eb }
    [data-tone=green] { --accent:#16a34a }
    [data-tone=orange] { --accent:#d97706 }
    [data-tone=cyan] { --accent:#0891b2 }
    [data-tone=purple] { --accent:#7c3aed }
    [data-tone=danger],[data-color=danger] { --accent:#dc2626 }
    [data-color=success] { --accent:#16a34a }
    [data-color=warning] { --accent:#d97706 }
    [data-color=info] { --accent:#2563eb }
    .ui-field :is(input:not([type=checkbox],[type=radio]),select,textarea) { width:100%; min-width:0 }
    hr { border:0; border-top:1px solid var(--border); margin:var(--spacing) 0 }
    input,button,select,textarea {
      box-sizing:border-box; font:inherit; color:inherit; max-width:100%;
      accent-color:var(--primary);
    }
    button,select,textarea,input:not([type=range],[type=checkbox],[type=radio],[type=color]) {
      min-height:36px; padding:6px 14px; background:#ffffff;
      border:1px solid var(--border); border-radius:var(--radius);
    }
    input[type=range] {
      appearance:none; -webkit-appearance:none; width:100%; height:22px;
      margin:0; padding:0; border:0; background:transparent; cursor:pointer;
    }
    input[type=range]::-webkit-slider-runnable-track {
      height:12px; border-radius:999px; background:var(--track); border:1px solid var(--border);
    }
    input[type=range]::-webkit-slider-thumb {
      -webkit-appearance:none; width:20px; height:20px; margin-top:-5px; border-radius:50%;
      background:#ffffff; border:1px solid #d1d5db; box-shadow:0 1px 3px rgba(15,23,42,.15);
      transition:transform 120ms ease,border-color 120ms ease,box-shadow 120ms ease;
    }
    input[type=range]:hover::-webkit-slider-thumb { border-color:#9ca3af; box-shadow:0 2px 5px rgba(15,23,42,.18) }
    input[type=range]:active::-webkit-slider-thumb { transform:scale(1.06) }
    input[type=range]::-moz-range-track {
      height:12px; border-radius:999px; background:var(--track); border:1px solid var(--border);
    }
    input[type=range]::-moz-range-thumb {
      width:20px; height:20px; border-radius:50%; background:#ffffff; border:1px solid #d1d5db;
      box-shadow:0 1px 3px rgba(15,23,42,.15);
    }
    button,select { cursor:pointer }
    button { font-weight:500; color:var(--ink-body); box-shadow:none; transition:background 120ms ease,border-color 120ms ease,color 120ms ease }
    :is(input,select,textarea):focus-visible { outline-offset:-2px }
    @media(max-width:480px) {
      input,select,textarea { font-size:16px }
      button { min-height:40px }
    }
    button:enabled:hover { background:var(--surface-subtle); border-color:#d1d5db }
    button[aria-pressed=true] { background:#171717; color:#ffffff; border-color:#171717 }
    button[type=submit],button.ui-primary { background:#171717; color:#ffffff; border-color:#171717 }
    button[type=submit]:enabled:hover,button.ui-primary:enabled:hover { background:#2f2f35; border-color:#2f2f35 }
    button.ui-accent,button.ui-primary[data-tone] { background:var(--accent,var(--primary)); color:#ffffff; border-color:var(--accent,var(--primary)) }
    button.ui-accent:enabled:hover,button.ui-primary[data-tone]:enabled:hover { filter:brightness(.94); background:var(--accent,var(--primary)); border-color:var(--accent,var(--primary)) }
    :focus-visible { outline:2px solid var(--primary); outline-offset:2px }
    :disabled { opacity:.5; cursor:not-allowed }
    .kit-controls {
      display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));
      gap:14px 18px; align-items:end; background:var(--surface);
    }
    .kit-action-row { grid-column:1/-1; display:flex; flex-wrap:wrap; align-items:center; gap:8px }
    .kit-action-row > button.ui-reset { margin-inline:0 }
    .kit-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; font-size:13px; color:var(--muted-foreground) }
    .kit-head > output { font-weight:600; color:var(--foreground); font-variant-numeric:tabular-nums }
    .kit-slider > input[type=range] { width:100%; cursor:pointer }
    .kit-label { font-size:13px; color:var(--muted-foreground) }
    .kit-seg-group { display:flex; flex-wrap:wrap; gap:6px }
    .kit-seg-group > button { flex:1 1 auto; min-height:32px; padding:5px 12px; font-size:13px; border-radius:999px; background:var(--surface-subtle) }
    .kit-check { display:inline-flex; align-items:center; gap:6px; min-height:34px; cursor:pointer; font-size:13.5px }
    .kit-check > input { width:16px; height:16px; margin:0 }
    .kit-action { justify-self:start; align-self:end }
    .kit-loop-bar { justify-content:flex-start }
    .kit-loop-bar > button { border-radius:999px; padding-inline:14px }
    .kit-player { display:grid; gap:10px; padding-top:12px; border-top:1px solid var(--border) }
    .kit-player-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; font-size:12.5px; color:var(--muted-foreground); font-variant-numeric:tabular-nums }
    .kit-player-counter { color:var(--foreground); font-weight:500; white-space:nowrap }
    .kit-player-desc { font-size:14px; line-height:1.55; color:var(--foreground); min-height:1.55em }
    .kit-player-track { width:100%; height:6px; border-radius:999px; background:var(--track); overflow:hidden }
    .kit-player-fill { height:100%; width:0%; border-radius:inherit; background:#171717; transition:width 180ms ease }
    .kit-player-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; padding-top:2px }
    .kit-player-controls { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
    .kit-player-controls > button { border-radius:999px; padding:6px 15px; background:var(--surface-subtle) }
    .kit-player-controls > button.ui-primary { background:#171717; border-color:#171717; color:#ffffff }
    .kit-player-controls > button.ui-primary:enabled:hover { background:#2f2f35; border-color:#2f2f35 }
    .kit-player-speed { display:inline-flex; align-items:center; gap:8px; font-size:13px; color:var(--muted-foreground) }
    .kit-player-speed > select { min-height:34px; padding:4px 12px; border-radius:999px; background:var(--surface-subtle); font-size:13px; color:var(--foreground) }
    svg[data-diagram="true"] { display:block; width:100%; height:auto; max-width:640px; margin-inline:auto; color:#111827 }
    svg [data-id], svg [data-kind="link"] { transition:opacity 180ms ease, filter 180ms ease }
    svg [data-state="dim"] { opacity:.22 }
    svg [data-state="active"] > rect, svg [data-state="active"] > circle { stroke:#2563eb; stroke-width:2.2; fill:#dbeafe }
    svg [data-state="active"] > path, svg [data-state="active"] > line { stroke:#2563eb; stroke-width:2.3 }
    svg [data-state="compare"] > rect, svg [data-state="compare"] > circle { stroke:#ea580c; stroke-width:2.2; fill:#fff7ed }
    svg [data-state="compare"] > path, svg [data-state="compare"] > line { stroke:#ea580c; stroke-width:2.2 }
    svg [data-state="changed"] > rect, svg [data-state="changed"] > circle { stroke:#16a34a; stroke-width:2.2; fill:#dcfce7 }
    svg [data-state="changed"] > path, svg [data-state="changed"] > line { stroke:#16a34a; stroke-width:2.2 }
    svg [data-state="path"] > rect, svg [data-state="path"] > circle { stroke:#2563eb; stroke-width:1.8; fill:#eff6ff }
    svg [data-state="path"] > path, svg [data-state="path"] > line { stroke:#2563eb; stroke-width:2.2 }
    svg [data-state="warn"] > rect, svg [data-state="warn"] > path, svg [data-state="warn"] > circle { stroke:#dc2626; stroke-width:2.3 }
  }
`;

// Limit standalone diagrams with controls, leaving chart layers and icons alone.
const diagramStyles = `
  svg [hidden] { display:none!important }
  svg[viewBox] { max-width:100% }
  body:has(> main > :is(canvas[width][height],svg[viewBox])):has(input,button) {
    font-size:14px; line-height:1.5;
  }
  body > main:has(> :is(canvas[width][height],svg[viewBox])):has(input,button) {
    padding:clamp(12px,2.5vw,18px); border-radius:14px;
    & > header :is(h1,h2,.ui-title,b:first-child) { font-size:15px; line-height:1.4 }
    & > :is(canvas[width][height],svg[viewBox]) {
      display:block; max-width:min(100%,560px); margin:10px auto;
    }
    & > label { margin-block:2px; font-size:13px }
    & > p + button:not(.ui-reset) { margin-top:8px }
    & > button { font-size:13px; padding-block:6px; border-radius:7px }
  }
`;

async function hash(code) {
  const bytes = new TextEncoder().encode(code);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(digest))) + "'";
}

async function assemble(doc, nonce, preview) {
  const libraries = Object.fromEntries(await Promise.all(doc.libs.map(async k => [k, await dependency(k)])));
  const boot = "(" + bootstrap.toString() + ")(" + JSON.stringify(nonce) + "," +
    JSON.stringify(libraries.lucide || null).replaceAll("<", "\\u003c") + "," + preview + ")";
  const kitScript = !preview && doc.kit ? "(" + installKit.toString() + ")()" : null;
  const scripts = [boot, libraries.echarts, libraries.three, kitScript, ...doc.scripts].filter(Boolean)
    .map(code => code.replace(/\r\n?/g, "\n"));
  const hashes = await Promise.all(scripts.map(hash));
  const policy = "default-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; " +
    "base-uri 'none'; form-action 'none'; worker-src 'none'; img-src data:; " +
    "style-src 'unsafe-inline'; script-src " + hashes.join(" ");
  const css = baseStyles + (libraries.tailwind || "");
  const tags = scripts.map(code => "<script>" + code + "</script>");
  return '<!doctype html><html' + doc.htmlAttrs + '><head><meta http-equiv="Content-Security-Policy" content="' +
    policy + '"><meta name="referrer" content="no-referrer">' + tags.shift() +
    "<style>" + css + "</style><style data-preview-styles>" + doc.styles.join("\n") + "</style>" +
    // Keep standalone graphics within their container, leaving chart layers to ECharts.
    "<style>body{margin:0!important;padding:12px 0!important}@media(min-width:680px){body{padding-block:4px!important}}" +
    ":is(canvas,svg,img):only-child:not([_echarts_instance_] *){min-width:0!important;max-width:100%}" +
    (doc.libs.some(lib => lib === "three" || lib === "echarts") ? "" : diagramStyles) + "</style>" +
    "</head><body" + doc.bodyAttrs + ">" + doc.markup + tags.join("") + "</body></html>";
}

export function createAppFrame(resize) {
  const element = document.createElement("section");
  element.className = "app-card";
  const status = createLoadingState(element);
  element.append(status.element);
  let latest, frame, retained, bridge, timer, snapshot, scene, generation = 0;
  function supported() {
    return crypto.subtle && crypto.randomUUID && "sandbox" in HTMLIFrameElement.prototype &&
      window.MessageChannel && "srcdoc" in HTMLIFrameElement.prototype && window.SecurityPolicyViolationEvent;
  }
  function clearFrame(message = "") {
    generation++;
    clearTimeout(timer);
    timer = snapshot = null;
    bridge?.close();
    bridge = null;
    frame?.remove();
    retained?.remove();
    retained = null;
    frame = null;
    if (message) status.begin(message);
    else status.end();
    resize();
  }
  function showFallback(message) {
    clearFrame();
    status.end(message);
    resize();
    element.classList.add("failed");
    element.dispatchEvent(new CustomEvent("render-failure", {bubbles:true, detail:message}));
  }
  async function run(doc, preview = false, retry = true) {
    const id = ++generation;
    function fail(message = "应用初始化失败") {
      if (generation !== id) return;
      if (preview) {
        clearFrame("正在等待完整应用");
        return;
      }
      if (retry && message.endsWith("超时")) {
        clearFrame();
        void run(doc, false, false);
        return;
      }
      showFallback(message);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "app-reload";
      button.textContent = "重新加载";
      button.title = "在本地重新运行原组件，不调用模型";
      button.onclick = () => {
        element.closest(".render-shell")?.querySelector(".repair-action")?.remove();
        element.classList.remove("failed");
        button.remove();
        void run(doc, false, false);
      };
      element.append(button);
    }
    const isStatic = !preview && !doc.scripts.length;
    if (!preview && !scene?.partial) status.begin(isStatic ? "正在显示页面" :
      doc.libs.includes("three") ? "正在加载三维场景" : "正在启动应用");
    try {
      const nonce = crypto.randomUUID();
      const srcdoc = await assemble(doc, nonce, preview);
      if (generation !== id || !element.isConnected) return;
      const previousHeight = frame?.style.height;
      bridge?.close();
      // Keep the inert preview painted until the final document has measured
      // its own content, even when both documents have the same height.
      if (!preview && frame?.dataset.preview) retained = frame;
      else frame?.remove();
      frame = document.createElement("iframe");
      if (previousHeight) frame.style.height = previousHeight;
      if (retained) {
        frame.dataset.staging = "true";
        frame.inert = true;
      }
      if (preview) {
        frame.inert = true;
        frame.dataset.preview = "true";
      }
      frame.title = isStatic ? "静态页面" : "交互应用";
      frame.setAttribute("aria-label", isStatic ? "静态页面" : "交互应用，操作不保存");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.referrerPolicy = "no-referrer";
      frame.allow = ["camera", "microphone", "geolocation", "clipboard-read", "clipboard-write",
        "payment", "fullscreen", "display-capture", "usb", "serial", "hid", "autoplay"]
        .map(key => key + " 'none'").join("; ");
      bridge = connect(frame, nonce, fail, () => {
        if (retained) {
          retained.remove();
          retained = null;
          delete frame.dataset.staging;
          frame.inert = false;
        }
        if (!preview && generation === id && !scene?.partial) status.end();
        resize(element);
      });
      if (scene) bridge.scene(scene.data);
      if (preview && (snapshot.markup !== doc.markup || snapshot.css !== doc.styles.join("\n"))) bridge.preview(snapshot);
      frame.srcdoc = srcdoc;
      element.append(frame);
      if (preview) status.begin("正在绘制页面 · 暂不可操作");
      resize();
    } catch { if (generation === id) fail(); }
  }
  async function draw() {
    timer = null;
    const current = latest;
    if (!supported()) {
      status.end("预览需要支持安全沙箱的浏览器和 localhost 或 HTTPS");
      return;
    }
    const source = current.source;
    const title = /<title\s*>([^<]{1,100})<\/title>/i.exec(source)?.[1]
      || /<app\b[^>]*\btitle\s*=\s*["']([^"']{1,100})["']/i.exec(source)?.[1];
    const phase = /<script[\s>]/i.test(source) ? "正在生成交互逻辑" :
      /<(?:body|app|controls|canvas|diagram|svg)[\s>]/i.test(source) ? "正在绘制页面" :
      /<style[\s>]/i.test(source) ? "正在生成样式" : "正在准备页面";
    status.begin(frame ? phase + " · 暂不可操作" : (title ? title + " · " : "") + phase);
    try {
      const doc = await validateApp(current.source, true);
      // A closed but empty layout shell is not a useful first preview.
      if (!snapshot && !doc.markup.replace(/<[^>]*>/g, "").trim() &&
          !/<(?:input|button|select|textarea|progress|hr|svg)\b|data-lucide=/i.test(doc.markup)) return;
      const css = doc.styles.join("\n");
      if (latest !== current || (doc.markup === snapshot?.markup && css === snapshot.css)) return;
      const first = !snapshot;
      snapshot = { markup:doc.markup, css };
      if (first) await run(doc, true);
      else bridge?.preview(snapshot);
    } catch (error) {
      // Keep the last complete frame while a tag or style is still open.
      if (!frame && error instanceof AppFormatError) status.begin("正在补全页面");
    }
  }
  async function update(block) {
    if (latest?.source === block.source && latest.phase === block.phase) return;
    element.querySelector(".app-reload")?.remove();
    element.classList.remove("failed");
    const drawing = latest?.phase === "drawing";
    latest = block;
    if (block.phase === "drawing") {
      if (!drawing) clearFrame("正在准备页面");
      timer ??= setTimeout(draw, snapshot ? 80 : 32);
      return;
    }
    clearTimeout(timer);
    timer = null;
    generation++;
    if (!drawing) clearFrame("正在加载应用");
    else status.begin("正在检查应用");
    try {
      if (block.phase !== "final") throw new AppFormatError("应用代码块未闭合");
      if (!supported()) {
        throw new AppFormatError("缺少沙箱或加密能力，请用新版浏览器通过 localhost 或 HTTPS 打开");
      }
      const parsed = await validateApp(block.source);
      if (latest !== block) return;
      if (block.allowApp === false) throw new AppFormatError("回答未正常结束，应用未启动");
      await run(parsed);
    } catch (error) {
      if (latest !== block) return;
      showFallback(error instanceof AppFormatError ? error.message :
        error instanceof SyntaxError ? "应用脚本存在语法错误" : "应用文档不完整或格式不受支持");
    }
  }
  function destroy() {
    scene = null;
    latest = null;
    clearFrame();
  }
  return { element, status, update, destroy, setScene(data,partial) {
    scene = {data,partial};
    bridge?.scene(data);
    if (partial) {
      status.begin("正在构建三维场景");
    }
    else if (frame?.style.height) status.end();
  }, prepareMove() {
    if (!frame) return;
    const block = latest;
    destroy();
    return () => update(block);
  } };
}
