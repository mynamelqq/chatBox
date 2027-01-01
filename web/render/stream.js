// Decoupled streaming animation engine:
// - Separates SSE data reception from rAF visual reveal pacing
// - Patches prose DOM incrementally so existing text is never re-animated
// - Animates only newly revealed tokens, rich blocks, and trailing cursor
// - Respects prefers-reduced-motion and active user text selection

const TOKEN_TTL_MS = 320;
const BLOCK_ANIMATION_CLASSES = ["stream-block-enter", "stream-row-enter", "stream-component-enter"];

export function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function selectionWithin(element) {
  const selection = window.getSelection?.();
  return Boolean(selection && !selection.isCollapsed &&
    (element.contains(selection.anchorNode) || element.contains(selection.focusNode)));
}

function unwrapToken(span) {
  if (!span.isConnected || selectionWithin(span)) return false;
  span.replaceWith(document.createTextNode(span.textContent || ""));
  return true;
}

export function createTokenSpan(text) {
  if (!text) return document.createTextNode("");
  if (prefersReducedMotion() || /^\s+$/.test(text)) {
    return document.createTextNode(text);
  }
  const span = document.createElement("span");
  span.className = "stream-token";
  span.textContent = text;
  span._bornAt = performance.now();
  span.addEventListener("animationend", () => { unwrapToken(span); }, { once: true });
  return span;
}

export function unwrapTokens(root, force = false) {
  if (!root) return;
  const now = performance.now();
  for (const span of root.querySelectorAll(".stream-token")) {
    if (force || now - (span._bornAt || 0) >= TOKEN_TTL_MS) {
      unwrapToken(span);
    }
  }
}

export function animateComponentEnter(element) {
  if (!element || prefersReducedMotion()) return;
  element.classList.add("stream-component-enter");
  const clear = () => element.classList.remove("stream-component-enter");
  element.addEventListener("animationend", clear, { once: true });
  window.setTimeout(clear, 420);
}

function isTokenNode(node) {
  return node.nodeType === Node.TEXT_NODE ||
    (node.nodeType === Node.ELEMENT_NODE && node.classList.contains("stream-token"));
}

function isRichBlock(el) {
  return el.classList.contains("table-scroll") ||
    el.classList.contains("katex-display") ||
    el.tagName === "BLOCKQUOTE" ||
    el.tagName === "PRE" ||
    el.tagName === "HR";
}

function isAtomicElement(el) {
  return el.classList.contains("katex") ||
    el.classList.contains("katex-display") ||
    el.tagName === "INPUT" ||
    el.tagName === "HR" ||
    el.tagName === "BR" ||
    el.tagName === "IMG";
}

function normalizedOuterHtml(el) {
  if (!BLOCK_ANIMATION_CLASSES.some((cls) => el.classList.contains(cls)) &&
      !el.classList.contains("stream-token")) {
    return el.outerHTML;
  }
  const clone = el.cloneNode(true);
  clone.classList.remove(...BLOCK_ANIMATION_CLASSES, "stream-token");
  if (!clone.getAttribute("class")) clone.removeAttribute("class");
  return clone.outerHTML;
}

function markClassAnimated(el, className, fallbackMs = 380) {
  el.classList.add(className);
  const clear = () => el.classList.remove(className);
  el.addEventListener("animationend", clear, { once: true });
  window.setTimeout(clear, fallbackMs);
}

function wrapLeafTextNodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let current;
  while ((current = walker.nextNode())) {
    if (!current.data || /^\s+$/.test(current.data)) continue;
    const parent = current.parentElement;
    if (parent?.closest(".katex, .katex-display, .table-scroll, blockquote, pre")) continue;
    textNodes.push(current);
  }
  for (const textNode of textNodes) {
    textNode.replaceWith(createTokenSpan(textNode.data));
  }
}

function prepareNewNode(node, animate) {
  if (!animate || prefersReducedMotion()) return node;
  if (node.nodeType === Node.TEXT_NODE) {
    return createTokenSpan(node.data);
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return node;
  if (isRichBlock(node)) {
    markClassAnimated(node, "stream-block-enter", 400);
    return node;
  }
  if (node.tagName === "TR") {
    markClassAnimated(node, "stream-row-enter", 320);
    return node;
  }
  if (node.classList.contains("katex")) {
    markClassAnimated(node, "stream-token", 320);
    return node;
  }
  // Animate nested rich blocks independently and wrap fresh text tokens.
  for (const child of node.querySelectorAll(".table-scroll, .katex-display, blockquote, pre")) {
    markClassAnimated(child, "stream-block-enter", 400);
  }
  wrapLeafTextNodes(node);
  return node;
}

function groupLiveSlots(parent) {
  const slots = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && child.classList.contains("stream-cursor")) {
      continue;
    }
    if (isTokenNode(child)) {
      const last = slots.at(-1);
      if (last?.kind === "text") {
        last.nodes.push(child);
        last.text += child.textContent || "";
      } else {
        slots.push({ kind: "text", nodes: [child], text: child.textContent || "" });
      }
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      slots.push({ kind: "el", node: child });
    }
  }
  return slots;
}

function syncAttributes(liveEl, nextEl) {
  const preserved = BLOCK_ANIMATION_CLASSES.filter((cls) => liveEl.classList.contains(cls));
  for (const attr of Array.from(liveEl.attributes)) {
    if (!nextEl.hasAttribute(attr.name) && attr.name !== "class") {
      liveEl.removeAttribute(attr.name);
    }
  }
  for (const attr of Array.from(nextEl.attributes)) {
    if (attr.name === "class") {
      const nextClasses = nextEl.getAttribute("class") || "";
      const merged = [nextClasses, ...preserved].filter(Boolean).join(" ").trim();
      if (liveEl.getAttribute("class") !== merged) {
        if (merged) liveEl.setAttribute("class", merged);
        else liveEl.removeAttribute("class");
      }
    } else if (liveEl.getAttribute(attr.name) !== attr.value) {
      liveEl.setAttribute(attr.name, attr.value);
    }
  }
  if (!nextEl.hasAttribute("class")) {
    if (preserved.length) liveEl.setAttribute("class", preserved.join(" "));
    else liveEl.removeAttribute("class");
  }
}

function patchTextSlot(parent, slot, nextText, animate) {
  const liveText = slot.text;
  if (nextText === liveText) {
    const now = performance.now();
    for (const node of slot.nodes) {
      if (node.nodeType === Node.ELEMENT_NODE && now - (node._bornAt || 0) >= TOKEN_TTL_MS) {
        unwrapToken(node);
      }
    }
    return;
  }
  if (nextText.startsWith(liveText)) {
    const added = nextText.slice(liveText.length);
    const tail = slot.nodes.at(-1);
    const addition = animate ? createTokenSpan(added) : document.createTextNode(added);
    tail.after(addition);
    return;
  }
  // Preserve unchanged prefix so inline markdown promotions (e.g. **foo -> <strong>foo</strong>)
  // never re-animate preceding text.
  let prefixLen = 0;
  const limit = Math.min(liveText.length, nextText.length);
  while (prefixLen < limit && liveText.charCodeAt(prefixLen) === nextText.charCodeAt(prefixLen)) {
    prefixLen++;
  }
  let consumed = 0;
  let anchor = null;
  let trimming = false;
  for (const node of slot.nodes) {
    const text = node.textContent || "";
    if (!trimming && consumed + text.length <= prefixLen) {
      consumed += text.length;
      anchor = node;
      continue;
    }
    if (!trimming) {
      const keep = prefixLen - consumed;
      trimming = true;
      if (keep > 0) {
        if (node.nodeType === Node.TEXT_NODE) node.data = text.slice(0, keep);
        else node.textContent = text.slice(0, keep);
        anchor = node;
        continue;
      }
    }
    const prev = node.previousSibling;
    node.remove();
    if (!anchor && prev && prev.parentNode === parent) anchor = prev;
  }
  const suffix = nextText.slice(prefixLen);
  if (suffix) {
    const addition = animate ? createTokenSpan(suffix) : document.createTextNode(suffix);
    if (anchor) anchor.after(addition);
    else parent.prepend(addition);
  }
}

function removeSlot(slot) {
  if (slot.kind === "text") {
    for (const node of slot.nodes) node.remove();
  } else {
    slot.node.remove();
  }
}

function firstNodeOfSlot(slot) {
  return slot.kind === "text" ? slot.nodes[0] : slot.node;
}

function patchChildren(liveParent, nextParent, animate) {
  const liveSlots = groupLiveSlots(liveParent);
  const nextNodes = Array.from(nextParent.childNodes).filter(
    (node) => node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE,
  );
  const shared = Math.min(liveSlots.length, nextNodes.length);

  for (let i = 0; i < shared; i++) {
    const liveSlot = liveSlots[i];
    const nextNode = nextNodes[i];

    if (nextNode.nodeType === Node.TEXT_NODE && liveSlot.kind === "text") {
      patchTextSlot(liveParent, liveSlot, nextNode.data, animate);
      continue;
    }

    if (nextNode.nodeType === Node.ELEMENT_NODE && liveSlot.kind === "el" &&
        liveSlot.node.tagName === nextNode.tagName) {
      if (isAtomicElement(liveSlot.node) || isAtomicElement(nextNode)) {
        if (normalizedOuterHtml(liveSlot.node) !== nextNode.outerHTML) {
          liveSlot.node.replaceWith(prepareNewNode(nextNode, animate));
        }
        continue;
      }
      syncAttributes(liveSlot.node, nextNode);
      patchChildren(liveSlot.node, nextNode, animate);
      continue;
    }

    const anchor = firstNodeOfSlot(liveSlot);
    const replacement = prepareNewNode(nextNode, animate);
    liveParent.insertBefore(replacement, anchor);
    removeSlot(liveSlot);
  }

  for (let i = shared; i < liveSlots.length; i++) {
    removeSlot(liveSlots[i]);
  }

  for (let i = shared; i < nextNodes.length; i++) {
    liveParent.append(prepareNewNode(nextNodes[i], animate));
  }
}

export function patchProseDom(liveRoot, nextRoot, animate = true) {
  // Detach any cursor inside liveRoot while patching; caller re-places it after render.
  for (const cursor of liveRoot.querySelectorAll(".stream-cursor")) {
    cursor.remove();
  }
  patchChildren(liveRoot, nextRoot, animate && !prefersReducedMotion());
}

// Find the deepest trailing text-bearing element where an inline caret belongs.
function findCursorTarget(blockEl) {
  let node = blockEl;
  while (node) {
    const children = Array.from(node.children).filter(
      (el) => !el.classList.contains("stream-cursor") && !el.classList.contains("stream-token") &&
        !el.classList.contains("table-actions"),
    );
    const lastEl = children.at(-1);
    if (!lastEl) return node;
    if (lastEl.tagName === "TABLE") {
      const cells = lastEl.querySelectorAll("tbody td, thead th");
      if (cells.length) return cells[cells.length - 1];
      return node;
    }
    if (lastEl.classList.contains("table-scroll")) {
      const cells = lastEl.querySelectorAll("tbody td, thead th");
      if (cells.length) return cells[cells.length - 1];
      return node;
    }
    if (lastEl.tagName === "HR" || lastEl.classList.contains("web-cite") || lastEl.classList.contains("katex-display") ||
        lastEl.classList.contains("katex") || lastEl.tagName === "BR" ||
        lastEl.tagName === "INPUT" || lastEl.tagName === "IMG") {
      return node;
    }
    // If trailing text sits after lastEl (e.g. `<p><strong>hi</strong> there</p>`), stop here.
    let sibling = lastEl.nextSibling;
    while (sibling) {
      if (sibling.nodeType === Node.TEXT_NODE && sibling.data.trim()) return node;
      if (sibling.nodeType === Node.ELEMENT_NODE && sibling.classList.contains("stream-token")) return node;
      sibling = sibling.nextSibling;
    }
    node = lastEl;
  }
  return blockEl;
}

export function syncStreamCursor(content, streaming) {
  if (!content) return;
  let cursor = content.querySelector(".stream-cursor");
  if (!streaming) {
    if (cursor) fadeOutStreamCursor(content);
    return;
  }

  const lastBlock = content.lastElementChild;
  if (!lastBlock) {
    cursor?.remove();
    return;
  }

  // Visual components with active busy state manage their own indicator.
  if (lastBlock.querySelector(".component-status.is-busy")) {
    cursor?.remove();
    return;
  }

  let target = null;
  if (lastBlock.blockKind === "prose") {
    target = findCursorTarget(lastBlock);
  } else if (lastBlock.blockKind === "code") {
    target = lastBlock.querySelector(".code-block.is-drawing pre > code");
  }

  if (!target) {
    cursor?.remove();
    return;
  }

  if (!cursor) {
    cursor = document.createElement("span");
    cursor.className = "stream-cursor";
    cursor.setAttribute("aria-hidden", "true");
  } else {
    cursor.classList.remove("is-fading-out");
  }

  if (cursor.parentElement !== target || cursor !== target.lastElementChild) {
    target.append(cursor);
  }
}

export function fadeOutStreamCursor(content) {
  if (!content) return;
  const cursors = content.querySelectorAll(".stream-cursor");
  for (const cursor of cursors) {
    if (prefersReducedMotion()) {
      cursor.remove();
      continue;
    }
    if (cursor.classList.contains("is-fading-out")) continue;
    cursor.classList.add("is-fading-out");
    const cleanup = () => cursor.remove();
    cursor.addEventListener("animationend", cleanup, { once: true });
    window.setTimeout(cleanup, 260);
  }
}

function avoidSurrogateSplit(text, index) {
  if (index <= 0 || index >= text.length) return index;
  const code = text.charCodeAt(index - 1);
  if (code >= 0xd800 && code <= 0xdbff) return Math.min(text.length, index + 1);
  return index;
}

export function createStreamPacer(article, { onRender, onScroll }) {
  let targetText = article.dataset.renderedContent || "";
  let displayedLength = targetText.length;
  let rafId = null;
  let lastTick = 0;

  function step(now) {
    rafId = null;
    if (!article.isConnected || !article.classList.contains("is-streaming")) return;
    const backlog = targetText.length - displayedLength;
    if (backlog <= 0) return;

    const dt = lastTick ? Math.min(48, Math.max(8, now - lastTick)) : 16;
    lastTick = now;

    if (prefersReducedMotion() || document.hidden) {
      displayedLength = targetText.length;
    } else if (backlog <= 6) {
      // Normal single-token stream: reveal immediately with zero artificial delay.
      displayedLength = targetText.length;
    } else {
      // Smoothly pace larger network bursts into small token batches (~110ms catch-up).
      const batch = Math.max(4, Math.ceil(backlog * Math.min(1, dt / 110)));
      displayedLength = avoidSurrogateSplit(targetText, Math.min(targetText.length, displayedLength + batch));
    }

    onRender(targetText.slice(0, displayedLength));
    onScroll();

    if (displayedLength < targetText.length) {
      rafId = requestAnimationFrame(step);
    } else {
      lastTick = 0;
    }
  }

  return {
    push(fullText) {
      targetText = fullText;
      if (rafId == null && displayedLength < targetText.length) {
        lastTick = 0;
        rafId = requestAnimationFrame(step);
      }
    },
    getDisplayedText() {
      return targetText.slice(0, displayedLength);
    },
    hasPending() {
      return displayedLength < targetText.length;
    },
    flush() {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTick = 0;
      displayedLength = targetText.length;
      return targetText;
    },
    destroy() {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTick = 0;
    },
  };
}
