import { html } from "../render/catalog.js";

// Parse a bounded arithmetic grammar. Identifiers resolve only to local controls.
function calculate(source, values) {
  const tokens = source.match(/[A-Za-z][A-Za-z0-9_]*|\d+(?:\.\d+)?|[^\s]/g) || [];
  let i = 0;
  function expect(token) {
    if (tokens[i++] !== token) throw Error();
  }
  function atom() {
    const token = tokens[i++];
    if (token === "-") return -atom();
    if (token === "(" || token === "round") {
      if (token === "round") expect("(");
      const result = sum();
      expect(")");
      return token === "round" ? Math.round(result) : result;
    }
    if (values.has(token)) return values.get(token);
    if (!/^\d/.test(token)) throw Error();
    return Number(token);
  }
  function product() {
    let n = atom();
    while (["*","/"].includes(tokens[i])) n = tokens[i++] === "*" ? n * atom() : n / atom();
    return n;
  }
  function sum() {
    let n = product();
    while (["+","-"].includes(tokens[i])) n = tokens[i++] === "+" ? n + product() : n - product();
    return n;
  }
  const result = sum();
  if (i !== tokens.length || !Number.isFinite(result)) throw Error();
  return Number(result.toFixed(6));
}

export function controls(root, resize) {
  const fields = root.querySelectorAll("[data-control]");
  const outputs = root.querySelectorAll("[data-calc]");
  const panels = root.querySelectorAll("[data-show]");
  if (!fields.length && !outputs.length) return;
  const values = new Map(), resets = [];
  let invalid = false;
  function refresh() {
    for (const panel of panels) {
      const [key,expected] = panel.dataset.show.split("=");
      if (!values.has(key)) { invalid = true; continue; }
      panel.hidden = values.get(key) !== Number(expected);
    }
    for (const out of outputs) {
      try { out.textContent = calculate(out.dataset.calc, values); }
      catch { out.textContent = "—"; }
    }
    resize();
  }
  function button(label, click) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = click;
    return b;
  }
  for (const field of fields) {
    const {control, key, options="", value="0", min=html.range.min, max=html.range.max, step=html.range.step} = field.dataset;
    const label = field.textContent.trim() || key;
    if (control === "reset") {
      field.replaceChildren(button(label || "恢复默认值", () => { resets.forEach(fn=>fn()); refresh(); }));
      continue;
    }
    const items = options.split("|").map(s=>s.trim());
    const choice = html.controls[control] === "options";
    const numeric = html.controls[control] === "range";
    if (!key || values.has(key) || !Number.isFinite(+value) ||
        (choice ? items.length > 20 || items.some(s=>!s) || !Number.isInteger(+value) || !items[+value] :
         numeric ? ![+min,+max,+step].every(Number.isFinite) || +step <= 0 || +min >= +max || +value < +min || +value > +max :
         control !== "checkbox" || ![0,1].includes(+value))) {
      invalid = true;
      field.append("（控件参数无效）");
      continue;
    }
    field.textContent = label;
    const input = document.createElement(choice ? "select" : "input");
    input.setAttribute("aria-label",label);
    if (choice) items.forEach((s,i)=>input.add(new Option(s,String(i))));
    else if (numeric) Object.assign(input,{type:control === "slider" ? "range" : "number",min,max,step});
    else input.type = "checkbox";
    const display = document.createElement("output");
    const buttons = [];
    function sync() {
      const n = control === "checkbox" ? Number(input.checked) : input.validity.valid && input.value !== "" ? +input.value : NaN;
      values.set(key,n);
      display.textContent = Number.isFinite(n) ? n : "—";
      buttons.forEach((b,i)=>b.setAttribute("aria-pressed",String(i === n)));
    }
    input.oninput = () => { sync(); refresh(); };
    if (control === "segmented") {
      items.forEach((s,i)=>buttons.push(button(s,()=>{input.selectedIndex=i; input.oninput();})));
      field.append(...buttons);
    } else if (control === "stepper") {
      field.append(button("−",()=>{input.stepDown(); input.oninput();}),input,
        button("+",()=>{input.stepUp(); input.oninput();}));
    } else if (control === "slider") {
      const head = document.createElement("div");
      head.className = "control-head";
      const caption = document.createElement("span");
      caption.textContent = label;
      head.append(caption, display);
      field.replaceChildren(head, input);
    } else field.append(input);
    const reset = () => {
      if (control === "checkbox") input.checked = +value === 1;
      else input.value = String(+value);
      sync();
    };
    resets.push(reset);
    reset();
  }
  refresh();
  if (invalid || [...outputs].some(o=>o.textContent === "—")) {
    root.host.dispatchEvent(new CustomEvent("render-failure",{bubbles:true,detail:"请检查控件范围、唯一变量名和计算式"}));
  }
}
