// Self-contained runtime micro-kit serialized into sandboxed app-render iframes
// before model scripts execute. Must not reference outer module imports.
export function installKit() {
  const values = Object.create(null);
  const labels = Object.create(null);
  const mappedValues = Object.create(null);
  const writers = Object.create(null);
  const resets = [];
  const changeListeners = new Set();
  const actionListeners = new Map();
  let syncing = false;

  function resolveEl(target, fallbackSelector) {
    if (typeof target === "string") return document.querySelector(target);
    if (target && target.nodeType === 1) return target;
    return fallbackSelector ? document.querySelector(fallbackSelector) : null;
  }

  function emitChange(key) {
    if (syncing) return;
    for (const fn of changeListeners) fn(state, key);
  }

  const activeLoops = new WeakMap();
  const wildcardActions = new Set();

  function state(key, next) {
    if (key === undefined) return { ...values };
    const k = String(key);
    if (arguments.length >= 2) {
      if (Object.hasOwn(writers, k)) {
        syncing = true;
        try { writers[k](next); }
        finally { syncing = false; }
      } else {
        values[k] = next;
      }
      emitChange(k);
      return values[k];
    }
    return values[k];
  }
  function bindParam(el) {
    const key = el.getAttribute("data-kit-param");
    if (!key || Object.hasOwn(writers, key)) return;
    const kind = el.getAttribute("data-kit-kind") || "range";
    const unit = el.getAttribute("data-kit-unit") || "";
    const def = el.getAttribute("data-kit-default") ?? "";
    const optsRaw = el.getAttribute("data-kit-options") || "";
    const valsRaw = el.getAttribute("data-kit-values") || "";
    const opts = optsRaw ? optsRaw.split("|") : [];
    const vals = valsRaw ? valsRaw.split("|") : [];
    const readout = document.querySelector('[data-kit-readout="' + CSS.escape(key) + '"]');

    function setDisplay(val) {
      if (readout) readout.textContent = unit ? val + " " + unit : String(val);
    }

    function apply(next, fromUser) {
      if (kind === "boolean") {
        const b = Boolean(typeof next === "string" ? next === "1" || next === "true" : next);
        values[key] = b;
        el.checked = b;
      } else if (kind === "segmented") {
        const idx = Math.max(0, Math.min(opts.length - 1, Math.round(Number(next) || 0)));
        values[key] = idx;
        labels[key] = opts[idx] ?? "";
        mappedValues[key] = vals[idx] ?? labels[key];
        for (const btn of el.querySelectorAll("[data-kit-option]")) {
          btn.setAttribute("aria-pressed", String(Number(btn.getAttribute("data-kit-option")) === idx));
        }
      } else if (kind === "select") {
        const idx = Math.max(0, Math.min(opts.length - 1, Math.round(Number(next) || 0)));
        values[key] = idx;
        labels[key] = opts[idx] ?? "";
        mappedValues[key] = vals[idx] ?? labels[key];
        el.value = String(idx);
      } else {
        const n = Number(next);
        if (!Number.isFinite(n)) return;
        values[key] = n;
        if (!fromUser) el.value = String(n);
        setDisplay(n);
      }
      if (fromUser) emitChange(key);
    }

    if (kind === "segmented") {
      for (const btn of el.querySelectorAll("[data-kit-option]")) {
        btn.addEventListener("click", () => apply(Number(btn.getAttribute("data-kit-option")), true));
      }
      apply(Number(def) || 0, false);
    } else if (kind === "select") {
      el.addEventListener("change", () => apply(Number(el.value), true));
      apply(Number(def) || 0, false);
    } else if (kind === "boolean") {
      el.addEventListener("change", () => apply(el.checked, true));
      apply(def === "1" || el.checked, false);
    } else {
      el.addEventListener("input", () => apply(Number(el.value), true));
      apply(Number(el.value), false);
    }

    writers[key] = v => apply(v, false);
    resets.push(() => apply(kind === "boolean" ? def === "1" : Number(def), false));
    Object.defineProperty(state, key, {
      enumerable: true,
      get() { return values[key]; },
      set(v) {
        syncing = true;
        try { apply(v, false); }
        finally { syncing = false; }
        emitChange(key);
      },
    });
  }

  for (const el of document.querySelectorAll("[data-kit-param]")) bindParam(el);

  function triggerAction(key) {
    if (key === "reset") {
      syncing = true;
      try { for (const fn of resets) fn(); }
      finally { syncing = false; }
    }
    const list = actionListeners.get(key);
    if (list) for (const fn of list) fn(state, key);
    for (const fn of wildcardActions) fn(key, state);
    if (key === "reset") emitChange("reset");
  }

  for (const btn of document.querySelectorAll("[data-kit-action]")) {
    const key = btn.getAttribute("data-kit-action");
    btn.addEventListener("click", () => triggerAction(key));
  }

  function status(targetOrText, maybeText, mode) {
    const hasTarget = maybeText !== undefined;
    const el = hasTarget ? resolveEl(targetOrText, ".ui-status") : resolveEl(".ui-status");
    const text = hasTarget ? maybeText : targetOrText;
    if (!el) return;
    el.textContent = String(text ?? "");
    if (mode !== undefined) {
      if (mode) el.setAttribute("data-state", String(mode));
      else el.removeAttribute("data-state");
    }
  }

  function metric(targetOrVal, maybeVal) {
    const hasTarget = maybeVal !== undefined;
    const el = hasTarget ? resolveEl(targetOrVal, ".ui-value") : resolveEl(".ui-value");
    if (el) el.textContent = String((hasTarget ? maybeVal : targetOrVal) ?? "");
  }

  function canvas(target, opts = {}) {
    let el = resolveEl(target, "canvas");
    if (!el) {
      el = document.createElement("canvas");
      (document.querySelector("main") || document.body).append(el);
    }
    const height = Math.max(80, Math.min(900, Number(opts.height) || 240));
    const maxWidth = Math.max(200, Math.min(1200, Number(opts.maxWidth) || 640));
    el.style.display = "block";
    el.style.width = "100%";
    el.style.maxWidth = maxWidth + "px";
    el.style.height = height + "px";
    el.style.marginInline = "auto";
    const ctx = el.getContext("2d");
    let w = 0, h = height, dpr = 1;

    function measure() {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(160, Math.round(rect.width || el.clientWidth || Math.min(maxWidth, window.innerWidth || 560)));
      const nextDpr = Math.min(2, window.devicePixelRatio || 1);
      if (nextW === w && nextDpr === dpr && el.width === Math.round(nextW * nextDpr)) return false;
      w = nextW;
      h = height;
      dpr = nextDpr;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    }
    measure();

    const api = {
      el,
      ctx,
      get w() { return w; },
      get h() { return h; },
      get dpr() { return dpr; },
      resize: measure,
      clear(bg) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, h);
        } else {
          ctx.clearRect(0, 0, w, h);
        }
      },
      grid(step = 32, color = "rgba(100,116,139,0.14)") {
        const s = Math.max(8, Number(step) || 32);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = s; x < w; x += s) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); }
        for (let y = s; y < h; y += s) { ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); }
        ctx.stroke();
        ctx.restore();
      },
      axes(cfg = {}) {
        const ox = cfg.origin ? cfg.origin[0] : 40;
        const oy = cfg.origin ? cfg.origin[1] : h - 28;
        const color = cfg.color || "#94a3b8";
        const pad = cfg.padding ?? 14;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(pad, oy); ctx.lineTo(w - pad, oy);
        ctx.moveTo(ox, h - pad); ctx.lineTo(ox, pad);
        ctx.stroke();
        // Axis arrowheads
        ctx.beginPath();
        ctx.moveTo(w - pad, oy); ctx.lineTo(w - pad - 6, oy - 3.5); ctx.lineTo(w - pad - 6, oy + 3.5); ctx.closePath();
        ctx.moveTo(ox, pad); ctx.lineTo(ox - 3.5, pad + 6); ctx.lineTo(ox + 3.5, pad + 6); ctx.closePath();
        ctx.fill();
        if (cfg.xLabel) api.label(cfg.xLabel, w - pad - 4, oy - 12, { color: "#475569", size: 12, align: "right" });
        if (cfg.yLabel) api.label(cfg.yLabel, ox + 10, pad + 6, { color: "#475569", size: 12, align: "left" });
        ctx.restore();
      },
      arrow(x1, y1, x2, y2, cfg = {}) {
        const color = cfg.color || "#2563eb";
        const width = cfg.width || 2;
        const head = cfg.head || 8;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = "round";
        if (cfg.dashed) ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      },
      label(text, x, y, cfg = {}) {
        ctx.save();
        ctx.fillStyle = cfg.color || "#171717";
        ctx.font = (cfg.bold ? "600 " : "400 ") + (cfg.size || 12) +
          'px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
        ctx.textAlign = cfg.align || "center";
        ctx.textBaseline = cfg.baseline || "middle";
        ctx.fillText(String(text), x, y);
        ctx.restore();
      },
      point(e) {
        const rect = el.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
      },
      onDrag(handler) {
        const fn = typeof handler === "function" ? handler : null;
        el.style.touchAction = "none";
        let active = false, last = null;
        el.addEventListener("pointerdown", e => {
          active = true;
          last = api.point(e);
          el.setPointerCapture?.(e.pointerId);
          const payload = { x: last.x, y: last.y, dx: 0, dy: 0, phase: "start", event: e };
          fn ? fn(payload) : handler?.start?.(payload);
        });
        el.addEventListener("pointermove", e => {
          if (!active) return;
          const pt = api.point(e);
          const payload = { x: pt.x, y: pt.y, dx: pt.x - last.x, dy: pt.y - last.y, phase: "move", event: e };
          last = pt;
          fn ? fn(payload) : handler?.move?.(payload);
        });
        const finish = e => {
          if (!active) return;
          active = false;
          const pt = api.point(e);
          const payload = { x: pt.x, y: pt.y, dx: 0, dy: 0, phase: "end", event: e };
          fn ? fn(payload) : handler?.end?.(payload);
        };
        el.addEventListener("pointerup", finish);
        el.addEventListener("pointercancel", finish);
      },
    };

    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (measure() && typeof opts.onResize === "function") opts.onResize(api);
      }).observe(el);
    }
    return api;
  }

  function loop(draw, opts = {}) {
    if (typeof draw !== "function") throw new TypeError("kit.loop 需要回调函数");
    if (activeLoops.has(draw)) return activeLoops.get(draw);
    const interval = Math.max(0, Number(opts.interval) || 0);
    const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    let playing = false, rafId = 0, timerId = 0, lastTs = 0, t = 0, frame = 0;
    let playBtn = null;

    function syncBtn() {
      if (!playBtn) return;
      playBtn.textContent = playing ? "暂停" : "播放";
      playBtn.setAttribute("aria-pressed", String(playing));
    }
    function stopHandles() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (timerId) { clearInterval(timerId); timerId = 0; }
    }
    function stepOnce(dt) {
      t += dt;
      frame++;
      draw(dt, t, frame);
    }
    function rafTick(ts) {
      if (!playing) return;
      const dt = lastTs ? Math.min(0.05, Math.max(0, (ts - lastTs) / 1000)) : 0.016;
      lastTs = ts;
      stepOnce(dt);
      if (playing) rafId = requestAnimationFrame(rafTick);
    }
    function play() {
      if (playing) return;
      playing = true;
      syncBtn();
      if (interval > 0) {
        const ms = Math.max(16, interval);
        timerId = setInterval(() => stepOnce(ms / 1000), ms);
      } else {
        lastTs = 0;
        rafId = requestAnimationFrame(rafTick);
      }
    }
    function pause() {
      if (!playing) return;
      playing = false;
      stopHandles();
      syncBtn();
    }
    function reset() {
      t = 0; frame = 0; lastTs = 0;
      if (typeof opts.onReset === "function") opts.onReset();
      draw(0, 0, 0);
    }

    if (opts.controls) {
      let host = opts.controls === true ? null : resolveEl(opts.controls);
      if (!host) {
        host = document.createElement("div");
        host.className = "ui-actions kit-loop-bar";
        (document.querySelector("main") || document.body).append(host);
      }
      playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "ui-primary";
      playBtn.onclick = () => (playing ? pause() : play());
      const stepBtn = document.createElement("button");
      stepBtn.type = "button";
      stepBtn.textContent = "单步";
      stepBtn.onclick = () => { pause(); stepOnce(interval > 0 ? interval / 1000 : 0.016); };
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "ui-reset";
      resetBtn.textContent = "重置";
      resetBtn.onclick = () => triggerAction("reset");
      host.replaceChildren(playBtn, stepBtn, resetBtn);
      syncBtn();
    }

    const controller = {
      get playing() { return playing; },
      get t() { return t; },
      play, pause,
      toggle() { if (playing) pause(); else play(); },
      step() { pause(); stepOnce(interval > 0 ? interval / 1000 : 0.016); },
      reset,
    };
    activeLoops.set(draw, controller);
    onAction("reset", reset);
    draw(0, 0, 0);
    if (opts.autoplay !== false && !reduced) play();
    return controller;
  }

  function steps(count, draw, hostOrOpts) {
    if (!Number.isSafeInteger(count) || count < 1 || typeof draw !== "function")
      throw new TypeError("kit.steps 需要正整数步数和绘制函数");
    const isOpts = hostOrOpts && typeof hostOrOpts === "object" && hostOrOpts.nodeType !== 1;
    const opts = isOpts ? hostOrOpts : null;
    let total = count;
    let current = 1;
    let container = resolveEl(opts ? opts.host : hostOrOpts, ".ui-steps");
    if (!container) {
      container = document.createElement("div");
      (document.querySelector("main") || document.body).append(container);
    }
    function btn(label, click, cls) {
      const b = document.createElement("button");
      b.type = "button";
      if (cls) b.className = cls;
      b.textContent = label;
      b.onclick = click;
      return b;
    }

    if (!opts) {
      container.classList.add("ui-steps");
      const progress = document.createElement("output");
      progress.setAttribute("aria-live", "polite");
      const prevBtn = btn("上一步", () => show(current - 1));
      const nextBtn = btn("下一步", () => show(current === total ? 1 : current + 1));
      function show(value) {
        current = Math.max(1, Math.min(total, Math.round(Number(value) || 1)));
        prevBtn.disabled = current === 1;
        progress.textContent = "第 " + current + " / " + total + " 步";
        progress.style.setProperty("--step-progress", (100 * current / total) + "%");
        nextBtn.textContent = current === total ? "重新演示" : "下一步";
        draw(current);
      }
      container.replaceChildren(prevBtn, progress, nextBtn);
      show(1);
      return {
        get step() { return current; },
        next() { show(current === total ? 1 : current + 1); },
        prev() { show(current - 1); },
        go(n) { show(n); },
      };
    }

    // Full editorial transport console (narrative + full-width progress + autoplay + speed).
    container.classList.add("kit-player");
    const head = document.createElement("div");
    head.className = "kit-player-head";
    const metaEl = document.createElement("span");
    metaEl.className = "kit-player-meta";
    const counterEl = document.createElement("span");
    counterEl.className = "kit-player-counter";
    head.append(metaEl, counterEl);

    const descEl = document.createElement("div");
    descEl.className = "kit-player-desc";
    descEl.setAttribute("aria-live", "polite");

    const track = document.createElement("div");
    track.className = "kit-player-track";
    const fill = document.createElement("div");
    fill.className = "kit-player-fill";
    track.append(fill);

    const bar = document.createElement("div");
    bar.className = "kit-player-bar";
    const controlsWrap = document.createElement("div");
    controlsWrap.className = "kit-player-controls";

    const speeds = { slow: 1600, normal: 950, fast: 480 };
    let intervalMs = Number(opts.interval) || speeds.normal;
    let playing = false;
    let timerId = 0;

    function stopPlay() {
      if (timerId) { clearInterval(timerId); timerId = 0; }
      playing = false;
      if (playBtn) {
        playBtn.textContent = "自动播放";
        playBtn.setAttribute("aria-pressed", "false");
      }
    }
    function startPlay() {
      if (playing) return;
      if (current >= total) show(1);
      playing = true;
      if (playBtn) {
        playBtn.textContent = "暂停";
        playBtn.setAttribute("aria-pressed", "true");
      }
      timerId = setInterval(() => {
        if (current >= total) {
          stopPlay();
          return;
        }
        show(current + 1);
      }, intervalMs);
    }

    const prevBtn = btn("上一步", () => { stopPlay(); show(current - 1); });
    const playBtn = opts.autoplay !== false
      ? btn("自动播放", () => (playing ? stopPlay() : startPlay()), "ui-primary")
      : null;
    const nextBtn = btn("下一步", () => { stopPlay(); show(current === total ? 1 : current + 1); });
    controlsWrap.append(prevBtn);
    if (playBtn) controlsWrap.append(playBtn);
    controlsWrap.append(nextBtn);
    bar.append(controlsWrap);

    if (opts.speed !== false) {
      const speedWrap = document.createElement("label");
      speedWrap.className = "kit-player-speed";
      const speedLbl = document.createElement("span");
      speedLbl.textContent = "速度";
      const select = document.createElement("select");
      select.setAttribute("aria-label", "播放速度");
      for (const [k, label] of [["slow", "慢"], ["normal", "正常"], ["fast", "快"]]) {
        const o = new Option(label, k);
        if (k === "normal") o.selected = true;
        select.add(o);
      }
      select.onchange = () => {
        intervalMs = speeds[select.value] || speeds.normal;
        if (playing) { stopPlay(); startPlay(); }
      };
      speedWrap.append(speedLbl, select);
      bar.append(speedWrap);
    }

    function show(value) {
      current = Math.max(1, Math.min(total, Math.round(Number(value) || 1)));
      prevBtn.disabled = current === 1;
      counterEl.textContent = "步骤 " + current + " / " + total;
      fill.style.width = (total <= 1 ? 100 : (100 * (current - 1) / (total - 1))) + "%";
      nextBtn.textContent = current === total ? "重新演示" : "下一步";
      const info = draw(current);
      if (typeof info === "string") {
        descEl.textContent = info;
      } else if (info && typeof info === "object") {
        if (info.meta !== undefined) metaEl.textContent = String(info.meta);
        if (info.desc !== undefined) descEl.textContent = String(info.desc);
      }
    }

    const parts = [];
    if (opts.meta !== false) parts.push(head);
    if (opts.desc !== false) parts.push(descEl);
    parts.push(track, bar);
    container.replaceChildren(...parts);
    show(1);

    return {
      get step() { return current; },
      get playing() { return playing; },
      next() { stopPlay(); show(current === total ? 1 : current + 1); },
      prev() { stopPlay(); show(current - 1); },
      go(n) { stopPlay(); show(n); },
      play: startPlay,
      pause: stopPlay,
      toggle() { if (playing) stopPlay(); else startPlay(); },
      setCount(nextCount, resetTo = 1) {
        if (!Number.isSafeInteger(nextCount) || nextCount < 1) return;
        stopPlay();
        total = nextCount;
        show(resetTo);
      },
    };
  }

  function svg(target) {
    const el = resolveEl(target, "svg");
    if (!el) return null;
    function byId(id) {
      const key = String(id);
      return el.querySelector('[data-id="' + CSS.escape(key) + '"]') ||
        el.querySelector("#" + CSS.escape(key));
    }
    function links(fromId, toId) {
      const all = [...el.querySelectorAll('[data-kind="link"]')];
      return all.filter(node =>
        (fromId == null || node.getAttribute("data-from") === String(fromId)) &&
        (toId == null || node.getAttribute("data-to") === String(toId))
      );
    }
    function setState(id, st) {
      const node = byId(id);
      if (!node) return;
      if (st) node.setAttribute("data-state", String(st));
      else node.removeAttribute("data-state");
    }
    function clear() {
      for (const node of el.querySelectorAll("[data-state]")) node.removeAttribute("data-state");
    }
    function highlight(ids, cfg = {}) {
      if (ids && typeof ids === "object" && !Array.isArray(ids)) {
        const stateById = new Map();
        const litSet = new Set();
        const pathSet = new Set();
        const ordered = Object.entries(ids).sort(([a], [b]) => (a === "path" ? -1 : b === "path" ? 1 : 0));
        for (const [st, group] of ordered) {
          const items = Array.isArray(group) ? group : (group == null ? [] : [group]);
          for (const raw of items) {
            const k = String(raw);
            stateById.set(k, st);
            litSet.add(k);
            if (st === "path" || st === "active" || st === "changed") pathSet.add(k);
          }
        }
        const dim = cfg.dim !== false;
        const includeLinks = cfg.links !== false;
        clear();
        if (!litSet.size) return;
        for (const node of el.querySelectorAll("[data-id]")) {
          const id = node.getAttribute("data-id");
          const kind = node.getAttribute("data-kind");
          if (stateById.has(id)) node.setAttribute("data-state", stateById.get(id));
          else if (dim && kind !== "group") node.setAttribute("data-state", "dim");
        }
        if (includeLinks) {
          for (const link of el.querySelectorAll('[data-kind="link"]')) {
            const f = link.getAttribute("data-from");
            const t = link.getAttribute("data-to");
            if (pathSet.has(f) && pathSet.has(t)) link.setAttribute("data-state", "path");
            else if (litSet.has(f) && litSet.has(t)) link.setAttribute("data-state", "active");
            else if (dim) link.setAttribute("data-state", "dim");
          }
        }
        return;
      }
      const list = Array.isArray(ids) ? ids.map(String) : (ids == null ? [] : [String(ids)]);
      const activeSet = new Set(list);
      const stateName = cfg.state || "active";
      const dim = cfg.dim !== false;
      const includeLinks = cfg.links !== false;
      clear();
      if (!activeSet.size) return;
      for (const node of el.querySelectorAll("[data-id]")) {
        const id = node.getAttribute("data-id");
        const kind = node.getAttribute("data-kind");
        if (activeSet.has(id)) node.setAttribute("data-state", stateName);
        else if (dim && kind !== "group") node.setAttribute("data-state", "dim");
      }
      if (includeLinks) {
        for (const link of el.querySelectorAll('[data-kind="link"]')) {
          const f = link.getAttribute("data-from");
          const t = link.getAttribute("data-to");
          const lit = activeSet.size === 1
            ? (activeSet.has(f) || activeSet.has(t))
            : (activeSet.has(f) && activeSet.has(t));
          if (lit) link.setAttribute("data-state", stateName);
          else if (dim) link.setAttribute("data-state", "dim");
        }
      }
    }
    function point(e) {
      const ctm = el.getScreenCTM?.();
      if (ctm) {
        const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
        return { x: pt.x, y: pt.y };
      }
      const rect = el.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    function onClick(fn) {
      if (typeof fn !== "function") return;
      for (const node of el.querySelectorAll("[data-id],[id]")) {
        if (node !== el && node.getAttribute("data-kind") !== "group") node.style.cursor = "pointer";
      }
      el.addEventListener("click", e => {
        const node = e.target.closest?.("[data-id],[id]");
        if (!node || node === el) return;
        const id = node.getAttribute("data-id") || node.id;
        if (id) fn(id, node, e);
      });
    }
    function drag(nodeOrSelector, handler) {
      const node = typeof nodeOrSelector === "string"
        ? (byId(nodeOrSelector) || el.querySelector(nodeOrSelector))
        : nodeOrSelector;
      if (!node) return;
      const fn = typeof handler === "function" ? handler : null;
      node.style.touchAction = "none";
      node.style.cursor = "grab";
      let active = false, last = null;
      node.addEventListener("pointerdown", e => {
        active = true;
        last = point(e);
        node.style.cursor = "grabbing";
        node.setPointerCapture?.(e.pointerId);
        const payload = { x: last.x, y: last.y, dx: 0, dy: 0, phase: "start", el: node, event: e };
        fn ? fn(payload) : handler?.start?.(payload);
      });
      node.addEventListener("pointermove", e => {
        if (!active) return;
        const pt = point(e);
        const payload = { x: pt.x, y: pt.y, dx: pt.x - last.x, dy: pt.y - last.y, phase: "move", el: node, event: e };
        last = pt;
        fn ? fn(payload) : handler?.move?.(payload);
      });
      const finish = e => {
        if (!active) return;
        active = false;
        node.style.cursor = "grab";
        const pt = point(e);
        const payload = { x: pt.x, y: pt.y, dx: 0, dy: 0, phase: "end", el: node, event: e };
        fn ? fn(payload) : handler?.end?.(payload);
      };
      node.addEventListener("pointerup", finish);
      node.addEventListener("pointercancel", finish);
    }
    return { el, byId, links, setState, highlight, clear, onClick, point, drag };
  }

  function onAction(keyOrFn, fn) {
    if (typeof keyOrFn === "function") {
      wildcardActions.add(keyOrFn);
      return () => wildcardActions.delete(keyOrFn);
    }
    if (typeof fn !== "function") return () => {};
    const k = String(keyOrFn);
    if (!actionListeners.has(k)) actionListeners.set(k, new Set());
    actionListeners.get(k).add(fn);
    return () => actionListeners.get(k)?.delete(fn);
  }

  window.kit = {
    state,
    label(key) { return labels[String(key)]; },
    value(key) { return Object.hasOwn(mappedValues, key) ? mappedValues[key] : values[key]; },
    onChange(fn) {
      if (typeof fn !== "function") return () => {};
      changeListeners.add(fn);
      return () => changeListeners.delete(fn);
    },
    onAction,
    reset() { triggerAction("reset"); },
    status,
    metric,
    canvas,
    loop,
    steps,
    svg,
  };
}
