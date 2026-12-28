// Serialized into the frame before any model script. The port stays in
// this closure. No chat data or request capabilities are passed through.
export function bootstrap(nonce, icons, preview) {
  const {port1, port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage({ type: "ready", nonce }, "*", [port2]);
  let observer, mutations, timer, firstPaint, stopped = false;
  // Only the trusted preview shell receives prevalidated, script-free markup.
  function reconcile(parent, incoming) {
    const children = [...incoming.childNodes];
    children.forEach((child, index) => {
      const old = parent.childNodes[index];
      if (!old) parent.append(child);
      else if (old.isEqualNode(child)) return;
      else if (old.nodeType === 1 && old.cloneNode().isEqualNode(child.cloneNode())) {
        reconcile(old, child);
      } else old.replaceWith(child);
    });
    while (parent.childNodes.length > children.length) parent.lastChild.remove();
  }
  let pending;
  function paint() {
    if (!pending || document.readyState === "loading") return;
    const template = document.createElement("template");
    template.innerHTML = pending.markup;
    const styles = document.head.querySelector("style[data-preview-styles]");
    if (styles && styles.textContent !== pending.css) styles.textContent = pending.css;
    pending = null;
    reconcile(document.body, template.content);
    window.lucide?.createIcons();
  }
  port1.onmessage = ({data}) => {
    if (data?.type === "scene") {
      const deliver = () => window.dispatchEvent(new CustomEvent("scene", {detail:data.scene}));
      if (document.readyState === "loading") addEventListener("DOMContentLoaded", deliver, {once:true});
      else deliver();
    }
    if (preview && data?.type === "preview" && typeof data.markup === "string" && typeof data.css === "string") {
      pending = data;
      paint();
    }
    if (data?.type === "theme" && ["dark", "light"].includes(data.value)) {
      document.documentElement.style.colorScheme = data.value;
    }
    if (data?.type === "stop") {
      stopped = true;
      observer?.disconnect();
      mutations?.disconnect();
      removeEventListener("resize", schedule);
      cancelAnimationFrame(firstPaint);
      clearTimeout(timer);
      port1.close();
    }
  };
  // sandbox without allow-forms suppresses even the local submit event.
  // Dispatch only the DOM event. No native submission or network permission.
  if (!preview) {
    // The app owns the drawing. Navigation only supplies the current 1-based step.
    window.uiSteps = (count, draw, host = document.querySelector(".ui-steps")) => {
      if (!Number.isSafeInteger(count) || count < 1 || typeof draw !== "function")
        throw new TypeError("uiSteps 需要正整数步数和绘制函数");
      if (!host) {
        host = document.createElement("div");
        (document.querySelector("main") || document.body).append(host);
      }
      host.classList.add("ui-steps");
      let step = 1;
      const progress = document.createElement("output");
      progress.setAttribute("aria-live", "polite");
      function button(label, move) {
        const control = document.createElement("button");
        control.type = "button";
        control.textContent = label;
        control.onclick = move;
        return control;
      }
      const previous = button("上一步", () => show(step - 1));
      const next = button("下一步", () => show(step === count ? 1 : step + 1));
      function show(value) {
        step = Math.max(1, Math.min(count, value));
        previous.disabled = step === 1;
        progress.textContent = "第 " + step + " / " + count + " 步";
        progress.style.setProperty("--step-progress", (100 * step / count) + "%");
        next.textContent = step === count ? "重新演示" : "下一步";
        draw(step);
      }
      host.replaceChildren(previous, progress, next);
      show(1);
    };
    document.addEventListener("click", event => {
      const button = event.target.closest?.("button,input");
      if (event.defaultPrevented || button?.type !== "submit" || !button.form) return;
      event.preventDefault();
      if (button.form.reportValidity()) {
        button.form.dispatchEvent(new SubmitEvent("submit", {
          bubbles: true, cancelable: true, submitter: button
        }));
      }
    });
  }
  let failed = false;
  function fail(event) {
    if (!failed) {
      const detail = String(event?.message || event?.reason?.message || event?.reason || "").trim().slice(0, 160);
      send(detail ? { type: "error", detail } : { type: "error" });
    }
    failed = true;
  }
  addEventListener("error", fail);
  addEventListener("unhandledrejection", fail);
  if (icons) {
    window.lucide = { createIcons() {
      for (const node of document.querySelectorAll("[data-lucide]")) {
        const key = node.getAttribute("data-lucide");
        if (!Object.hasOwn(icons, key)) continue;
        const icon = new DOMParser().parseFromString(icons[key], "image/svg+xml").documentElement;
        node.replaceChildren(document.importNode(icon, true));
      }
    }};
  }
  let last, previousGrowth = 0;
  function measure() {
    clearTimeout(timer);
    cancelAnimationFrame(firstPaint);
    timer = null;
    const body = document.body;
    if (stopped || !body || !innerWidth) return;
    const style = getComputedStyle(body);
    const zoom = parseFloat(style.zoom) || 1;
    const rect = body.getBoundingClientRect();
    const matchesViewport = value => Math.abs(value - innerHeight) <= 1;
    let viewportSized = matchesViewport(rect.height) || matchesViewport(parseFloat(style.minHeight));
    let bottom = rect.bottom;
    // Include overflowing content in constrained wrappers, but not floating UI.
    for (const child of body.children) {
      if (child.matches("script,style,[role=tooltip],[hidden]")) continue;
      const css = getComputedStyle(child);
      if (css.position === "fixed" || css.display === "none") continue;
      const bounds = child.getBoundingClientRect();
      viewportSized ||= matchesViewport(bounds.height) || matchesViewport(parseFloat(css.minHeight));
      bottom = Math.max(bottom, bounds.bottom);
      if (css.overflowY === "visible") {
        bottom = Math.max(bottom, bounds.top + child.scrollHeight * zoom);
      }
    }
    // A real horizontal scrollbar consumes vertical space in classic-scrollbar browsers.
    const root = document.documentElement;
    // Ignore subpixel rounding at fractional zoom. Keep wide tables scrollable.
    const overflowX = root.scrollWidth - root.clientWidth;
    const policy = overflowX <= 1 ? "hidden" : "auto";
    if (root.style.overflowX !== policy) root.style.overflowX = policy;
    const gutter = Math.max(0, innerHeight - root.clientHeight);
    const height = Math.ceil(bottom + scrollY + (parseFloat(style.marginBottom) || 0) * zoom) + gutter;
    if (last?.width === innerWidth) {
      if (last.height === height) {
        last.viewport = innerHeight;
        previousGrowth = 0;
        return;
      }
      // A viewport-sized child plus padding can make every host resize
      // request another equally large increase without any new content.
      const delta = innerHeight - last.viewport;
      const tracking = delta > 0 && matchesViewport(last.height) &&
        Math.abs(height - last.height - delta) <= 1;
      // Nested viewport units may be hidden behind an auto-sized wrapper.
      if (tracking && ((viewportSized && last.viewportSized) ||
          (previousGrowth && Math.abs(previousGrowth - delta) <= 1))) return;
      previousGrowth = tracking ? delta : 0;
    } else previousGrowth = 0;
    last = { width:innerWidth, viewport:innerHeight, height, viewportSized };
    send({ type:"resize", height, width:innerWidth });
  }
  function schedule() {
    if (!stopped) timer ??= setTimeout(measure, 48);
  }
  addEventListener("DOMContentLoaded", () => {
    if (stopped) return;
    window.lucide?.createIcons();
    paint();
    observer = new ResizeObserver(schedule);
    const watch = node => {
      if (node.nodeType === 1 && !node.matches("script,style,[role=tooltip]"))
        observer.observe(node, {box:"border-box"});
    };
    watch(document.body);
    for (const child of document.body.children) watch(child);
    mutations = new MutationObserver(records => {
      previousGrowth = 0;
      for (const record of records) {
        if (record.target !== document.body || record.type !== "childList") continue;
        for (const child of record.removedNodes) if (child.nodeType === 1) observer.unobserve(child);
        record.addedNodes.forEach(watch);
      }
      schedule();
    });
    mutations.observe(document.body, {childList:true, subtree:true, characterData:true,
      attributeFilter:["style","class","hidden","open"]});
    addEventListener("resize", schedule);
    // Let first-frame app callbacks draw before handing over the preview.
    // Offscreen frames may have animation frames paused.
    firstPaint = requestAnimationFrame(measure);
    schedule();
  });
}

export function connect(frame, nonce, fail, resize) {
  const theme = matchMedia("(prefers-color-scheme: dark)");
  let port, pending, pendingScene, lastWidth, loads = 0;
  function scene(value) {
    if (!port) pendingScene = value;
    else port.postMessage({type:"scene",scene:value});
  }
  function preview(snapshot) {
    if (!port) pending = snapshot;
    else port.postMessage({type:"preview", markup:snapshot.markup, css:snapshot.css});
  }
  const timer = setTimeout(() => fail(port ? "应用布局测量超时" : "应用启动超时"), 10000);
  const sync = () => port?.postMessage({type:"theme", value:theme.matches ? "dark" : "light"});
  function handshake(event) {
    const data = event.data;
    if (port || event.source !== frame.contentWindow || event.origin !== "null" ||
        data?.type !== "ready" || data.nonce !== nonce || event.ports.length !== 1 ||
        Object.keys(data).length !== 2) return;
    port = event.ports[0];
    port.onmessage = ({data}) => {
      if (!port || !data || typeof data !== "object") return;
      if (data.type === "error" && (Object.keys(data).length === 1 ||
          (Object.keys(data).length === 2 && typeof data.detail === "string"))) {
        const detail = typeof data.detail === "string" ? data.detail.trim().slice(0, 160) : "";
        return fail(detail ? "应用脚本运行异常：" + detail : "应用脚本运行异常");
      }
      if (data.type !== "resize" || !Number.isSafeInteger(data.height) || data.height < 0 ||
          data.height > 1000000 || !Number.isSafeInteger(data.width) || data.width <= 0 ||
          Object.keys(data).length !== 3) return;
      const width = frame.clientWidth;
      if (!width) return;
      clearTimeout(timer);
      // Sandboxed frames can use a different CSS pixel scale from the host.
      // Measure the ratio instead of multiplying all frames by the display DPR.
      // Snap common ratios to avoid amplifying rounded widths on tall pages.
      const measured = width / data.width;
      const scale = [1, window.devicePixelRatio].find(n => Math.abs(width - data.width * n) <= Math.max(1,n)) ?? measured;
      const height = Math.min(1000000, Math.max(160, Math.ceil(data.height * scale)));
      const previous = parseFloat(frame.style.height);
      const sameWidth = lastWidth === width;
      lastWidth = width;
      // Small collapses clamp scrollTop at the end of the chat. Reserve a few
      // lines during interaction, while still allowing large sections to close.
      if (sameWidth && (height === previous || (height < previous &&
          (frame.hasAttribute("data-preview") || (document.activeElement === frame && previous - height <= 96))))) return;
      frame.style.height = height + "px";
      resize();
    };
    if (pending) { preview(pending); pending = null; }
    if (pendingScene) { scene(pendingScene); pendingScene = null; }
    sync();
    theme.addEventListener("change", sync);
  }
  window.addEventListener("message", handshake);
  frame.onload = () => { if (++loads > 1) fail("应用发生意外重新加载"); };
  function close() {
    clearTimeout(timer);
    frame.onload = null;
    window.removeEventListener("message", handshake);
    theme.removeEventListener("change", sync);
    port?.postMessage({type:"stop"});
    port?.close();
    port = null;
  }
  return { close, preview, scene };
}
