// A preview can remain unchanged across many tokens. Keep its activity indicator
// independent of snapshot updates, and announce only phase changes to screen readers.
export function createLoadingState(host) {
  const element = document.createElement("div");
  element.className = "component-status";
  element.hidden = true;
  element.setAttribute("role", "status");
  const label = document.createElement("span");
  element.append(label);

  function begin(message) {
    if (!element.classList.contains("is-busy")) {
      host.setAttribute("aria-busy", "true");
      element.classList.add("is-busy");
      element.hidden = false;
    }
    if (label.textContent !== message) label.textContent = message;
  }

  function end(message = "") {
    host.removeAttribute("aria-busy");
    element.classList.remove("is-busy");
    element.hidden = !message;
    label.textContent = message;
  }

  return {element, begin, end};
}
