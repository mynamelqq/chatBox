import { html } from "../render/catalog.js";
import { safeCustomProperty } from "./styles.js?v=interactive-4";

const CSS_UNIT = /^(?:px|%|em|rem|deg|rad|turn|s|ms|fr|ch|vw|vh|cqi|cqw)$/;
const CONDITION = /^([a-zA-Z][a-zA-Z0-9_]{0,31})(=|!=|>=|<=|>|<)(.+)$/;

const MATH_FUNCS = {
  round: args => { if (args.length !== 1) throw Error(); return Math.round(args[0]); },
  floor: args => { if (args.length !== 1) throw Error(); return Math.floor(args[0]); },
  ceil: args => { if (args.length !== 1) throw Error(); return Math.ceil(args[0]); },
  abs: args => { if (args.length !== 1) throw Error(); return Math.abs(args[0]); },
  sqrt: args => { if (args.length !== 1 || args[0] < 0) throw Error(); return Math.sqrt(args[0]); },
  min: args => { if (!args.length) throw Error(); return Math.min(...args); },
  max: args => { if (!args.length) throw Error(); return Math.max(...args); },
  pow: args => { if (args.length !== 2) throw Error(); return Math.pow(args[0], args[1]); },
  clamp: args => { if (args.length !== 3) throw Error(); return Math.min(args[2], Math.max(args[1], args[0])); },
};

// Parse a bounded arithmetic grammar. Identifiers resolve only to local controls/state.
function calculate(source, values) {
  const tokens = source.match(/[A-Za-z][A-Za-z0-9_]*|\d+(?:\.\d+)?|[^\s]/g) || [];
  let i = 0;
  function expect(token) {
    if (tokens[i++] !== token) throw Error();
  }
  function atom() {
    const token = tokens[i++];
    if (token === "-") return -atom();
    if (token === "+") return atom();
    if (token === "(") {
      const result = sum();
      expect(")");
      return result;
    }
    if (Object.hasOwn(MATH_FUNCS, token) && tokens[i] === "(") {
      expect("(");
      const args = [sum()];
      while (tokens[i] === ",") {
        i++;
        args.push(sum());
      }
      expect(")");
      return MATH_FUNCS[token](args);
    }
    if (values.has(token)) {
      const value = Number(values.get(token));
      if (!Number.isFinite(value)) throw Error();
      return value;
    }
    if (!/^\d/.test(token)) throw Error();
    return Number(token);
  }
  function product() {
    let n = atom();
    while (["*", "/"].includes(tokens[i])) n = tokens[i++] === "*" ? n * atom() : n / atom();
    return n;
  }
  function sum() {
    let n = product();
    while (["+", "-"].includes(tokens[i])) n = tokens[i++] === "+" ? n + product() : n - product();
    return n;
  }
  const result = sum();
  if (i !== tokens.length || !Number.isFinite(result)) throw Error();
  return Number(result.toFixed(6));
}

function matchesCondition(expr, values) {
  const m = CONDITION.exec(String(expr || "").trim());
  if (!m) return null;
  const [, key, op, rhs] = m;
  if (!values.has(key)) return null;
  const raw = values.get(key);
  const actual = typeof raw === "boolean" ? Number(raw) : Number(raw);
  if (!Number.isFinite(actual)) return false;
  if (op === "=" || op === "!=") {
    const targets = rhs.split("|").map(Number);
    if (targets.some(v => !Number.isFinite(v))) return false;
    const hit = targets.some(v => actual === v);
    return op === "=" ? hit : !hit;
  }
  const target = Number(rhs);
  if (!Number.isFinite(target)) return false;
  if (op === ">") return actual > target;
  if (op === "<") return actual < target;
  if (op === ">=") return actual >= target;
  if (op === "<=") return actual <= target;
  return false;
}

function formatNumber(n, fixed) {
  if (!Number.isFinite(n)) return "—";
  if (fixed != null && fixed !== "") {
    const digits = Number(fixed);
    if (Number.isInteger(digits) && digits >= 0 && digits <= 6) return n.toFixed(digits);
  }
  return String(Number(n.toFixed(6)));
}

export function controls(root, resize, { hasScripts = false } = {}) {
  const fields = root.querySelectorAll("[data-control]");
  const values = new Map();
  const labels = new Map();
  const cssValues = new Map();
  const units = new Map();
  const writers = new Map();
  const resets = [];
  const subscribers = new Set();
  const timers = new Set();
  const hostVars = new Set();
  let invalid = false;
  let disposed = false;

  function setHostVar(name, value) {
    if (!root.host || !safeCustomProperty(name, value)) return;
    root.host.style.setProperty(name, value);
    hostVars.add(name);
  }

  function syncCssVar(key, rawValue) {
    const unit = units.get(key) || "";
    const num = typeof rawValue === "boolean" ? Number(rawValue) : Number(rawValue);
    if (Number.isFinite(num)) {
      if (unit && CSS_UNIT.test(unit)) {
        setHostVar("--" + key, num + unit);
        setHostVar("--" + key + "-num", String(num));
      } else {
        setHostVar("--" + key, String(num));
      }
    } else if (typeof rawValue === "string") {
      setHostVar("--" + key, rawValue);
    }
    const cssVal = cssValues.get(key);
    if (cssVal !== undefined) {
      setHostVar("--" + key + "-value", String(cssVal));
    }
  }

  function refresh() {
    if (disposed) return;
    for (const [key, val] of values) syncCssVar(key, val);
    const panels = root.querySelectorAll("[data-show]");
    for (const panel of panels) {
      const matched = matchesCondition(panel.dataset.show, values);
      if (matched === null) {
        if (!hasScripts) invalid = true;
        continue;
      }
      panel.hidden = !matched;
    }
    const actives = root.querySelectorAll("[data-active]");
    for (const el of actives) {
      const expr = el.dataset.active;
      if (expr === "true" || expr === "false") continue;
      const matched = matchesCondition(expr, values);
      if (matched === null) {
        if (!hasScripts) invalid = true;
        continue;
      }
      el.dataset.lit = matched ? "true" : "false";
      el.setAttribute("aria-current", matched ? "true" : "false");
    }
    const bindings = root.querySelectorAll("[data-bind]");
    for (const el of bindings) {
      const spec = el.dataset.bind || "";
      const [key, prop] = spec.split(".");
      if (!values.has(key)) continue;
      if (prop === "label") {
        el.textContent = labels.has(key) ? String(labels.get(key)) : String(values.get(key));
      } else if (prop === "value") {
        el.textContent = cssValues.has(key) ? String(cssValues.get(key)) : String(values.get(key));
      } else {
        const val = values.get(key);
        const unit = el.dataset.unit ?? "";
        const text = typeof val === "number" ? formatNumber(val, el.dataset.fixed) : String(val);
        el.textContent = unit ? text + unit : text;
      }
    }
    const outputs = root.querySelectorAll("[data-calc]");
    for (const out of outputs) {
      try {
        const n = calculate(out.dataset.calc, values);
        const unit = out.dataset.unit ?? "";
        const text = formatNumber(n, out.dataset.fixed);
        out.textContent = unit ? text + unit : text;
      } catch {
        out.textContent = "—";
      }
    }
    resize();
  }

  function notify(key) {
    for (const fn of subscribers) {
      try { fn(key, values.get(key)); } catch { /* subscriber handles own errors */ }
    }
  }

  function button(label, click) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = click;
    return b;
  }

  const motionLabels = { replay: "重新播放", pause: "暂停", resume: "继续" };
  const legacyMotion = new Set(["replay", "pause", "resume"]);

  for (const field of fields) {
    const {
      control, key, options = "", values: valueMap = "",
      unit = "", autoplay = "",
    } = field.dataset;
    const isStep = control === "step";
    const hasOptions = Boolean(options.trim());
    const minDefault = isStep ? (hasOptions ? 0 : 1) : html.range.min;
    const maxDefault = isStep ? (hasOptions ? Math.max(0, options.split("|").length - 1) : 4) : html.range.max;
    const min = field.dataset.min ?? String(minDefault);
    const max = field.dataset.max ?? String(maxDefault);
    const step = field.dataset.step ?? String(html.range.step);
    const value = field.dataset.value ?? String(isStep ? minDefault : 0);
    const label = field.textContent.trim() || key;

    if (html.controls[control] === "motion" || legacyMotion.has(control)) {
      const scope = field.closest('[data-motion="group"]') || root.host;
      field.replaceChildren(button(label || motionLabels[control], () => {
        if (control === "replay") {
          scope.dataset.playback = "restart";
          void scope.offsetWidth;
        }
        scope.dataset.playback = control === "pause" ? "paused" : "running";
      }));
      continue;
    }
    if (control === "reset") {
      field.replaceChildren(button(label || "恢复默认值", () => {
        resets.forEach(fn => fn());
        refresh();
        notify(null);
      }));
      continue;
    }

    const items = options.split("|").map(s => s.trim());
    const mappedValues = valueMap ? valueMap.split("|").map(s => s.trim()) : [];
    const choice = html.controls[control] === "options";
    const numeric = html.controls[control] === "range";

    if (isStep) {
      const lo = hasOptions ? 0 : Number(min);
      const hi = hasOptions ? items.length - 1 : Number(max);
      const init = Number(value);
      if (!key || values.has(key) ||
          (hasOptions ? items.length < 2 || items.length > 20 || items.some(s => !s) : !Number.isInteger(lo) || !Number.isInteger(hi) || lo >= hi) ||
          !Number.isInteger(init) || init < lo || init > hi) {
        invalid = true;
        field.append("（控件参数无效）");
        continue;
      }
      if (unit) units.set(key, unit);
      let current = init;
      let playTimer = null;
      const total = hi - lo + 1;
      const progress = document.createElement("output");
      progress.setAttribute("aria-live", "polite");

      function stopPlay() {
        if (playTimer != null) {
          window.clearInterval(playTimer);
          timers.delete(playTimer);
          playTimer = null;
          if (playBtn) {
            playBtn.textContent = "自动播放";
            playBtn.setAttribute("aria-pressed", "false");
          }
        }
      }

      const prevBtn = button("上一步", () => { stopPlay(); apply(current - 1, true); });
      const nextBtn = button("下一步", () => { stopPlay(); apply(current === hi ? lo : current + 1, true); });
      let playBtn = null;

      function apply(nextVal, emit = false) {
        const clamped = Math.max(lo, Math.min(hi, Math.round(Number(nextVal))));
        current = clamped;
        const stepIndex = current - lo + 1;
        values.set(key, current);
        if (hasOptions) {
          labels.set(key, items[current]);
          cssValues.set(key, mappedValues[current] ?? items[current]);
        }
        prevBtn.disabled = current === lo;
        const caption = hasOptions ? " · " + items[current] : "";
        progress.textContent = "第 " + stepIndex + " / " + total + " 步" + caption;
        progress.style.setProperty("--step-progress", (100 * stepIndex / total) + "%");
        nextBtn.textContent = current === hi ? "重新演示" : "下一步";
        if (emit) {
          refresh();
          notify(key);
        }
      }

      const bar = document.createElement("div");
      bar.className = "ui-steps";
      bar.append(prevBtn, progress, nextBtn);

      if (autoplay) {
        const ms = Math.max(400, Math.min(10000, autoplay === "true" ? 1400 : Number(autoplay) || 1400));
        playBtn = button("自动播放", () => {
          if (playTimer != null) {
            stopPlay();
            return;
          }
          playBtn.textContent = "暂停";
          playBtn.setAttribute("aria-pressed", "true");
          playTimer = window.setInterval(() => {
            if (disposed) { stopPlay(); return; }
            apply(current === hi ? lo : current + 1, true);
          }, ms);
          timers.add(playTimer);
        });
        playBtn.className = "step-play";
        bar.append(playBtn);
      }

      field.replaceChildren(bar);
      writers.set(key, v => apply(v, false));
      const reset = () => { stopPlay(); apply(init, false); };
      resets.push(reset);
      reset();
      continue;
    }

    if (!key || values.has(key) || !Number.isFinite(+value) ||
        (choice ? items.length > 20 || items.some(s => !s) || !Number.isInteger(+value) || !items[+value] :
         numeric ? ![+min, +max, +step].every(Number.isFinite) || +step <= 0 || +min >= +max || +value < +min || +value > +max :
         control !== "checkbox" || ![0, 1].includes(+value))) {
      invalid = true;
      field.append("（控件参数无效）");
      continue;
    }
    if (unit) units.set(key, unit);
    field.textContent = label;
    const input = document.createElement(choice ? "select" : "input");
    input.setAttribute("aria-label", label);
    if (choice) items.forEach((s, i) => input.add(new Option(s, String(i))));
    else if (numeric) Object.assign(input, { type: control === "slider" ? "range" : "number", min, max, step });
    else input.type = "checkbox";
    const display = document.createElement("output");
    const buttons = [];

    function sync() {
      const n = control === "checkbox"
        ? Number(input.checked)
        : input.validity.valid && input.value !== "" ? +input.value : NaN;
      values.set(key, n);
      if (choice && Number.isInteger(n) && items[n] !== undefined) {
        labels.set(key, items[n]);
        cssValues.set(key, mappedValues[n] ?? items[n]);
      }
      display.textContent = Number.isFinite(n) ? (unit ? n + unit : String(n)) : "—";
      buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === n)));
    }

    input.oninput = () => {
      sync();
      refresh();
      notify(key);
    };

    if (control === "segmented") {
      items.forEach((s, i) => buttons.push(button(s, () => { input.selectedIndex = i; input.oninput(); })));
      field.append(...buttons);
    } else if (control === "stepper") {
      field.append(
        button("−", () => { input.stepDown(); input.oninput(); }),
        input,
        button("+", () => { input.stepUp(); input.oninput(); }),
      );
    } else if (control === "slider") {
      const head = document.createElement("div");
      head.className = "control-head";
      const caption = document.createElement("span");
      caption.textContent = label;
      head.append(caption, display);
      field.replaceChildren(head, input);
    } else {
      field.append(input);
    }

    writers.set(key, nextVal => {
      if (control === "checkbox") input.checked = Boolean(Number(nextVal));
      else if (choice) {
        const idx = Number(nextVal);
        if (Number.isInteger(idx) && items[idx] !== undefined) input.value = String(idx);
      } else {
        input.value = String(nextVal);
      }
      sync();
    });

    const reset = () => {
      if (control === "checkbox") input.checked = +value === 1;
      else input.value = String(+value);
      sync();
    };
    resets.push(reset);
    reset();
  }

  const hasBindings = Boolean(
    fields.length ||
    root.querySelector("[data-calc],[data-show],[data-active],[data-bind]")
  );
  if (hasBindings) refresh();
  if (!hasScripts && (invalid || [...root.querySelectorAll("[data-calc]")].some(o => o.textContent === "—"))) {
    root.host.dispatchEvent(new CustomEvent("render-failure", {
      bubbles: true,
      detail: "请检查控件范围、唯一变量名和计算式",
    }));
  }

  return {
    keys() { return [...values.keys()]; },
    has(key) { return values.has(key); },
    get(key) { return values.get(key); },
    label(key) { return labels.get(key); },
    cssValue(key) { return cssValues.get(key); },
    define(key, initialValue) {
      if (!values.has(key)) {
        values.set(key, initialValue);
      }
    },
    set(key, value) {
      if (disposed) return;
      if (writers.has(key)) {
        writers.get(key)(value);
      } else {
        values.set(key, value);
      }
      refresh();
      notify(key);
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    refresh,
    dispose() {
      disposed = true;
      for (const id of timers) window.clearInterval(id);
      timers.clear();
      subscribers.clear();
      if (root.host) {
        for (const name of hostVars) root.host.style.removeProperty(name);
      }
      hostVars.clear();
    },
  };
}
