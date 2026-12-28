import { createDiagram } from "../svg/render.js?v=svg-37";
import { createLayout } from "../html/render.js?v=14";
import { createAppFrame } from "../app-frame/frame.js?v=19";

import { createCode } from "./markdown.js";
import { createChart } from "./chart.js?v=2";
import { createThree } from "./three.js?v=2";
import { createImageCard, prepareGallery } from "./image.js?v=gallery-6";
import { createDilBlock } from "../dil/components.js?v=dil-17";
export { prepareGallery };

const factories = new Map([["html", createLayout], ["app", createAppFrame],
  ["code", createCode], ["chart", createChart], ["three", createThree],
  ["image", createImageCard], ["dil", createDilBlock]]);

export function createRenderer(kind, resize) {
  if (kind === "svg") return createDiagram(resize);
  const factory = factories.get(kind);
  if (!factory) return;
  const renderer = factory(resize);
  const element = document.createElement("section");
  element.className = "render-shell render-" + kind;
  renderer.element.renderer = renderer;
  if (renderer.indicator) element.append(renderer.indicator);
  element.append(renderer.element);
  const view = {...renderer, element};
  if (!["app","three","chart","image"].includes(kind) || !window.IntersectionObserver) return view;
  // Only postpone initial activation. Never unmount an interactive frame on scroll.
  let pending, active = false;
  const observer = new IntersectionObserver(entries => {
    if (pending && entries.some(entry => entry.isIntersecting)) activate(pending);
  }, {rootMargin:"800px 0px"});
  function activate(block) {
    observer.disconnect();
    pending = null;
    active = true;
    view.element.classList.remove("deferred");
    view.update(block);
  }
  return {element:view.element, update(block) {
    if (active) return view.update(block);
    if (block.streaming || block.phase !== "final") return activate(block);
    pending = block;
    view.element.classList.add("deferred");
    observer.observe(view.element);
  }, destroy() { pending = null; observer.disconnect(); view.destroy(); }};
}
