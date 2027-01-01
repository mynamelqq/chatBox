// Only the server's source list can supply URLs. Never derive a destination from model markup.
function destination(source) {
  try {
    const url = new URL(source.url);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

const missingIcons = new Set();

function siteLink(source, className) {
  const url = destination(source);
  if (!url) return null;
  const link = document.createElement("a");
  link.className = className;
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer nofollow";
  const host = url.hostname.replace(/^www\./, "");
  const icon = document.createElement("span");
  icon.className = "web-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.dataset.initial = host[0].toUpperCase();
  if (!missingIcons.has(url.hostname)) {
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.width = image.height = 16;
    image.addEventListener("error", () => {
      missingIcons.add(url.hostname);
      image.remove();
    }, { once: true });
    image.src = "https://" + url.hostname + "/favicon.ico";
    icon.append(image);
  }
  const name = document.createElement("span");
  name.className = "web-site";
  name.textContent = host;
  link.append(icon, name);
  return link;
}

export function syncSearchPanel(article, web) {
  const content = article.querySelector(".message-content");
  if (content) content.webSources = web.sources;
  if (!web.search) return;
  let panel = article.querySelector(".web-results");
  if (!panel) {
    panel = document.createElement("details");
    panel.className = "web-results";
    const summary = document.createElement("summary");
    const grid = document.createElement("div");
    grid.className = "web-grid";
    panel.append(summary, grid);
    article.querySelector(".message-role").after(panel);
  }
  const grid = panel.lastElementChild;
  // A later search may add pages while the user has a card focused.
  for (const source of web.sources) {
    if (!source.searched || grid.querySelector('[data-id="' + Number(source.id) + '"]')) continue;
    const card = siteLink(source, "web-card");
    if (!card) continue;
    card.dataset.id = source.id;
    const title = document.createElement("span");
    title.className = "web-title";
    title.textContent = source.title;
    card.append(title);
    grid.append(card);
  }
  const count = grid.childElementCount;
  panel.firstElementChild.textContent = count ? "已搜索 " + count + " 个网页" :
    web.search === "failed" ? "网页搜索失败" : "未找到相关网页";
  panel.firstElementChild.inert = !count;
  panel.classList.toggle("is-empty", !count);
}

// Use Markdown's inline tokenizer so code, math, escaped examples and ordinary links stay intact.
export function installCitations(md) {
  md.inline.ruler.before("link", "web_source", (state, silent) => {
    if (!state.env.webSources || state.linkLevel || state.src[state.pos] !== "[") return false;
    const match = /^\[\[web:(\d{1,3})\]\]/.exec(state.src.slice(state.pos, state.pos + 12));
    if (!match) return false;
    if (!silent) state.push("web_source", "", 0).content = match[1];
    state.pos += match[0].length;
    return true;
  });
  md.renderer.rules.web_source = (tokens, i) => '<span data-web-id="' + tokens[i].content + '"></span>';
}

export function decorateCitations(root, sources) {
  if (!sources) return;
  for (const marker of root.querySelectorAll("[data-web-id]")) {
    const source = sources.find(item => item.id === Number(marker.dataset.webId));
    const link = source && siteLink(source, "web-cite");
    if (!link || marker.closest("a,code,pre")) {
      marker.remove();
      continue;
    }
    link.setAttribute("aria-label", source.title + "（" + source.site + "）");
    link.dataset.title = source.title;
    link.dataset.description = source.description || "";
    marker.replaceWith(link);
  }
}

let active, preview;
function dismiss() {
  preview?.remove();
  active = preview = null;
}

function showPreview(event) {
  const link = event.target.closest?.(".web-cite");
  if (!link || link === active) return;
  dismiss();
  active = link;
  preview = document.createElement("div");
  preview.className = "web-preview";
  preview.setAttribute("role", "tooltip");
  const title = document.createElement("strong");
  title.textContent = link.dataset.title;
  const excerpt = document.createElement("span");
  excerpt.textContent = link.dataset.description;
  preview.append(title, excerpt);
  document.body.append(preview);
  const rect = link.getBoundingClientRect();
  const left = Math.min(rect.left, innerWidth - preview.offsetWidth - 12);
  const above = rect.top - preview.offsetHeight - 8;
  preview.style.left = Math.max(12, left) + "px";
  preview.style.top = Math.max(8, above > 8 ? above : Math.min(rect.bottom + 8,
    innerHeight - preview.offsetHeight - 8)) + "px";
}

export function enableSourcePreviews(container) {
  for (const type of ["pointerover", "focusin"]) container.addEventListener(type, showPreview);
  for (const type of ["pointerout", "focusout"]) container.addEventListener(type, event => {
    if (active && !active.contains(event.relatedTarget)) dismiss();
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") dismiss(); });
  document.addEventListener("scroll", dismiss, true);
  window.addEventListener("resize", dismiss);
}
