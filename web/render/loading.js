// A preview can remain unchanged across many tokens. Keep its activity indicator
// independent of snapshot updates, and announce only phase changes to screen readers.
export function createLoadingState(host) {
  const element = document.createElement("div");
  element.className = "component-status";
  element.hidden = true;
  element.setAttribute("role", "status");
  const label = document.createElement("span");
  const elapsed = document.createElement("span");
  elapsed.setAttribute("aria-hidden", "true");
  const count = document.createElement("span");
  count.className = "preview-count";
  count.setAttribute("aria-hidden","true");
  element.append(label, count, elapsed);
  let timer;

  function begin(message) {
    if (label.textContent !== message) label.textContent = message;
    if (timer != null) return;
    const started = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - started) / 1000);
      elapsed.textContent = seconds ? seconds + " 秒" : "";
    };
    tick();
    timer = setInterval(tick, 1000);
    host.setAttribute("aria-busy", "true");
    element.classList.add("is-busy");
    element.hidden = false;
  }

  function end(message = "") {
    clearInterval(timer);
    timer = null;
    host.removeAttribute("aria-busy");
    element.classList.remove("is-busy");
    element.hidden = !message;
    label.textContent = message;
    count.textContent = "";
    elapsed.textContent = "";
  }

  return {element, begin, end, detail(value) {
    if (count.textContent !== value) count.textContent = value;
  }};
}
