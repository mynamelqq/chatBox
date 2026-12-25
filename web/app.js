import { messageText, splitMarkdown } from "./render/protocol.js";
import { createRenderer, prepareGallery } from "./render/registry.js?v=visual-26";
import { readData } from "./render/normalize.js";
import { renderProse } from "./render/markdown.js?v=4";

let sessions = [];
let currentSessionId = null;
let messages = [];
let isLoading = false;
let isNavigating = false;
let navigationQueue = Promise.resolve();
let errorMessage = "";
let thinkingStartedAt = 0;
let thinkingTimer = null;

const messageList = document.querySelector("#messages");
const conversation = document.querySelector("#conversation");
const form = document.querySelector("#chat-form");
const input = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const imageInput = document.querySelector("#image-input");
const uploadImageButton = document.querySelector("#upload-image-button");
const imagePreviews = document.querySelector("#image-previews");
const resetButton = document.querySelector("#reset-button");
const sessionList = document.querySelector("#session-list");
const sessionCount = document.querySelector("#session-count");
const currentTitle = document.querySelector("#current-title");
const emptyState = document.querySelector("#empty-state");
const providerFormat = document.querySelector("#provider-format");
const baseUrl = document.querySelector("#base-url");
const modelName = document.querySelector("#model-name");
const apiKey = document.querySelector("#api-key");
const profileSelect = document.querySelector("#profile-select");
const manageProfilesButton = document.querySelector("#manage-profiles");
const profilesDialog = document.querySelector("#profiles-dialog");
const closeProfilesButton = document.querySelector("#close-profiles");
const profileForm = document.querySelector("#profile-form");
const profileName = document.querySelector("#profile-name");
const profileModel = document.querySelector("#profile-model");
const profileBaseUrl = document.querySelector("#profile-base-url");
const profileProviderFormat = document.querySelector("#profile-provider-format");
const profileKey = document.querySelector("#profile-key");
const profileStatus = document.querySelector("#profile-status");
const importProfilesButton = document.querySelector("#import-profiles");
const importPastedProfilesButton = document.querySelector("#import-pasted-profiles");
const profileJson = document.querySelector("#profile-json");
const deleteProfileButton = document.querySelector("#delete-profile");
const profileFile = document.querySelector("#profile-file");
const thinkingLevel = document.querySelector("#thinking-level");
const thinkingValue = document.querySelector("#thinking-value");
const saveSettings = document.querySelector("#save-settings");
const settingsStatus = document.querySelector("#settings-status");
const localEnabled = document.querySelector("#local-enabled");
const localModelPath = document.querySelector("#local-model-path");
const jumpList = document.querySelector("#jump-list");
const jumpCount = document.querySelector("#jump-count");
let activeUserMessageIndex = -1;
let pendingImages = [];
let creatingSession = null;
let draftTimer = null;
let draftSaving = Promise.resolve();
let draftVersion = 0;
let savedDraftVersion = 0;
let pendingImageReads = Promise.resolve();
let scrollConversationToTop = false;
let followConversationBottom = true;
let resumeFollowOnUserScroll = false;
let lastAutoScrollTop = null;
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGES = 4;

const shell = document.querySelector(".app-shell");
const settingsDrawer = document.querySelector("#settings");
const navDrawer = document.querySelector("#navigation");
const quickModel = document.querySelector("#quick-model");
const quickThinking = document.querySelector("#quick-thinking");
const quickStatus = document.querySelector("#quick-status");
const settingsButton = document.querySelector("#open-settings");
// Some mobile browsers shrink only the visual viewport for the on-screen keyboard.
function fitKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale !== 1) return;
  shell.style.height = `${viewport.height}px`;
  shell.classList.toggle("short-view", viewport.height < 490);
}
window.visualViewport?.addEventListener("resize", fitKeyboard);
fitKeyboard();

let appliedSettings;
let switching = false;

// Move the same navigation elements into a modal on narrow screens.
for (const id of ["history", "outline"]) {
  const panel = document.getElementById(id);
  const anchor = document.createComment(id);
  panel.before(anchor);
  document.getElementById(`open-${id}`).onclick = () => {
    navDrawer.classList.toggle("from-left", id === "history");
    navDrawer.setAttribute("aria-label", panel.getAttribute("aria-label"));
    navDrawer.append(panel);
    navDrawer.showModal();
    navDrawer.addEventListener("close", () => anchor.after(panel), { once: true });
  };
}
for (const drawer of [navDrawer, settingsDrawer]) {
  drawer.querySelector(".drawer-close").onclick = () => drawer.close();
  drawer.addEventListener("click", (event) => {
    if (event.target !== drawer) return;
    const rect = drawer.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right) drawer.close();
  });
}
for (const width of [900, 1200]) {
  matchMedia(`(max-width: ${width}px)`).addEventListener("change", () => navDrawer.close());
}
settingsButton.onclick = () => {
  settingsStatus.textContent = "";
  settingsDrawer.showModal();
};
settingsDrawer.addEventListener("close", () => {
  if (appliedSettings) applySettings(appliedSettings);
});

function syncToolbar() {
  const settings = appliedSettings;
  quickModel.value = settings.local_enabled ? "local" : settings.active_profile_id;
  quickModel.title = quickModel.selectedOptions[0]?.textContent || "切换模型";
  quickThinking.value = settings.thinking_level;
  quickModel.disabled = quickThinking.disabled = switching || isLoading;
  settingsButton.disabled = switching || isLoading;
  const unconfigured = !settings.local_enabled && settings.api_key_masked === "未设置" &&
    !allowsEmptyKey(settings.base_url, settings.provider_format);
  settingsButton.textContent = unconfigured ? "配置接口" : "设置";
  emptyState.querySelector("p").textContent = unconfigured
    ? "先在「配置接口」中填写密钥，或切换到本地模型。"
    : "输入问题，或粘贴图片开始对话。";
}

async function switchPreference(url, options) {
  if (switching || isLoading) return;
  switching = true;
  quickStatus.textContent = "正在切换…";
  quickModel.disabled = quickThinking.disabled = settingsButton.disabled = true;
  resizeInput();
  try {
    const settings = await request(url, options);
    applySettings(settings);
    profileSelect.value = settings.active_profile_id;
    deleteProfileButton.disabled = profileSelect.value === "default";
    quickStatus.textContent = "";
  } catch (error) {
    quickStatus.textContent = error.message;
  } finally {
    switching = false;
    syncToolbar();
    resizeInput();
  }
}

function patchPreference(change) {
  return switchPreference("/api/settings", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
  });
}
quickThinking.onchange = () => patchPreference({ thinking_level: quickThinking.value });
quickModel.onchange = () => {
  const id = quickModel.value;
  if (id === "settings") {
    syncToolbar();
    settingsButton.click();
  } else if (id === "local") {
    void patchPreference({ local_enabled: true });
  } else {
    void switchPreference(`/api/profiles/${encodeURIComponent(id)}/activate?cloud=true`, { method: "PUT" });
  }
};

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || "请求失败，请稍后重试。");
  return data;
}

async function loadSettings() {
  const settings = await request("/api/settings");
  applySettings(settings);
  await loadProfiles(settings.active_profile_id);
}

function applySettings(settings) {
  appliedSettings = settings;
  if (quickModel.options.length) syncToolbar();
  providerFormat.value = settings.provider_format;
  localEnabled.checked = settings.local_enabled;
  localModelPath.value = settings.local_model_path;
  updateLocalMode();
  baseUrl.value = settings.base_url;
  modelName.value = settings.model;
  selectThinkingLevel(settings.thinking_level);
  document.querySelector("#visual-mode").value = settings.visual_mode || "compact";
  apiKey.value = "";
  apiKey.placeholder = `当前 Key：${settings.api_key_masked}；留空则保持`;
}

async function loadProfiles(selectedId) {
  const profiles = await request("/api/profiles");
  profileSelect.replaceChildren();
  quickModel.replaceChildren();
  for (const profile of profiles) {
    quickModel.add(new Option(`云端 · ${profile.model} · ${profile.name}`, profile.id));
  }
  quickModel.add(new Option(`本地 · ${appliedSettings.local_model_name}`, "local"));
  quickModel.add(new Option("管理模型和分组…", "settings"));
  syncToolbar();
  for (const profile of profiles) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = `${profile.name} · ${profile.model} · ${profile.api_key_masked}`;
    profileSelect.append(option);
  }
  profileSelect.value = selectedId || profiles.find((profile) => profile.active)?.id || "default";
  deleteProfileButton.disabled = profileSelect.value === "default";
}

async function activateProfile(id) {
  const settings = await request(`/api/profiles/${encodeURIComponent(id)}/activate?cloud=true`, { method: "PUT" });
  applySettings(settings);
  await loadProfiles(id);
  settingsStatus.textContent = "已切换调用分组";
}

function profileUrl(value) {
  const url = value.trim();
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url) ? "http://" + url : url;
}

function allowsEmptyKey(url, format = "openai") {
  return format === "openai" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);
}

profileBaseUrl.addEventListener("input", () => {
  if (allowsEmptyKey(profileUrl(profileBaseUrl.value))) profileProviderFormat.value = "openai";
});

async function addProfile() {
  const name = profileName.value.trim();
  const key = profileKey.value.trim();
  const model = profileModel.value.trim();
  const url = profileUrl(profileBaseUrl.value);
  if (!name || !model || !/^https?:\/\//i.test(url)) throw new Error("请填写分组名称、模型和有效的接口地址。");
  if (!key && !allowsEmptyKey(url, profileProviderFormat.value)) throw new Error("请填写该服务的 API Key。");
  const profile = await request("/api/profiles", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name, api_key: key, model,
      base_url: url,
      provider_format: profileProviderFormat.value,
    }),
  });
  await activateProfile(profile.id);
  profileForm.reset();
  profilesDialog.close();
}

async function importProfiles(jsonText) {
  const parsed = JSON.parse(jsonText);
  const items = Array.isArray(parsed) ? parsed : parsed.profiles;
  const formats = ["anthropic", "openai", "gemini"];
  if (!Array.isArray(items) || !items.length || items.some((item) =>
    !item || typeof item.name !== "string" || typeof item.model !== "string" ||
    !item.name.trim() || !item.model.trim() || typeof (item.api_key ?? "") !== "string" ||
    typeof item.base_url !== "string" || !/^https?:\/\//i.test(profileUrl(item.base_url)) ||
    (!item.api_key?.trim() && !allowsEmptyKey(profileUrl(item.base_url), item.provider_format ?? "openai")) ||
    (item.provider_format !== undefined && item.provider_format !== null && !formats.includes(item.provider_format)))) {
    throw new Error("JSON 应为包含 name、api_key、model、base_url 的非空数组，可选 provider_format。");
  }
  const origins = [...new Set(items.map((item) => new URL(profileUrl(item.base_url)).origin))];
  if (!window.confirm(`使用这些分组时，密钥将发送到以下服务。确认导入吗？\n${origins.join("\n")}`)) return;
  for (const item of items) {
    await request("/api/profiles", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: item.name, api_key: item.api_key ?? "", model: item.model,
        base_url: profileUrl(item.base_url), provider_format: item.provider_format || null,
      }),
    });
  }
  await loadProfiles(profileSelect.value);
  profileStatus.textContent = `已导入 ${items.length} 个分组`;
  profileJson.value = "";
}

async function saveRuntimeSettings() {
  saveSettings.disabled = true;
  settingsStatus.textContent = "保存中…";
  try {
    const settings = await request("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_format: providerFormat.value,
        local_enabled: localEnabled.checked,
        local_model_path: localModelPath.value.trim(),
        base_url: baseUrl.value.trim(),
        model: modelName.value.trim(),
        api_key: apiKey.value,
        thinking_level: thinkingValue.value,
        visual_mode: document.querySelector("#visual-mode").value,
      }),
    });
    applySettings(settings);
    await loadProfiles(settings.active_profile_id);
    settingsStatus.textContent = `已保存 · ${settings.api_key_masked}`;
    setTimeout(() => { settingsStatus.textContent = ""; }, 3500);
  } catch (error) {
    settingsStatus.textContent = error instanceof Error ? error.message : "保存失败";
  } finally {
    saveSettings.disabled = false;
  }
}

function updateLocalMode() {
  document.querySelectorAll(".local-only").forEach((element) => {
    element.hidden = !localEnabled.checked;
  });
  providerFormat.disabled = localEnabled.checked;
  baseUrl.disabled = localEnabled.checked;
  modelName.disabled = localEnabled.checked;
  apiKey.disabled = localEnabled.checked;
}

const messageIcons = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 1-2.3-5.7"/><path d="M20 4v6h-6"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>',
};

function messageInfoValue(value, fallback = "未记录") {
  return value || fallback;
}

function updateMessageInfo(article, message) {
  if (!article.messageInfo) return;
  const version = article.querySelector(".answer-version");
  version.hidden = !message.version_count;
  version.textContent = message.version_count
    ? `回答 ${message.version}/${message.version_count}${message.version === message.version_count ? " · 当前" : ""}`
    : "";
  const time = message.created_at ? new Date(message.created_at).toLocaleString("zh-CN") : "生成中";
  const provider = { anthropic: "Anthropic Messages", openai: "OpenAI Chat Completions", gemini: "Google Gemini", local: "本地模型" };
  article.messageInfo.time.textContent = time;
  article.messageInfo.model.textContent = messageInfoValue(message.model, "旧消息未记录");
  article.messageInfo.provider.textContent = provider[message.provider_format] || messageInfoValue(message.provider_format, "旧消息未记录");
  article.messageInfo.thinking.textContent = messageInfoValue(message.thinking_level);
}

function createMessage(message, streaming = false) {
  const article = document.createElement("article");
  article.className = `message message-${message.role}${streaming ? " is-streaming" : ""}`;
  article.messageData = message;
  article.dataset.rawContent = message.content;
  const role = document.createElement("p");
  role.className = "message-role";
  role.textContent = message.role === "user" ? "你" : "AI";
  const content = document.createElement("div");
  content.className = "message-content";
  if (message.role === "assistant") {
    renderMarkdown(content, message.content, streaming);
    article.dataset.renderedContent = message.content;
  }
  else content.textContent = message.content;
  if (message.images?.length) {
    const images = document.createElement("div");
    images.className = "message-images";
    message.images.forEach((image) => {
      const picture = document.createElement("img");
      picture.src = `data:${image.media_type};base64,${image.data}`;
      picture.alt = image.name || "上传的图片";
      picture.loading = "lazy";
      images.append(picture);
    });
    content.append(images);
  }
  article.append(role, content);
  const actions = document.createElement("div");
  actions.className = "message-actions";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.innerHTML = messageIcons.copy;
  copy.title = "复制消息";
  copy.setAttribute("aria-label", "复制消息");
  copy.onclick = () => { void copyMessage(article.messageData, copy); };
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "message-retry";
  retry.innerHTML = messageIcons.retry;
  retry.title = "重试此提问";
  retry.setAttribute("aria-label", "重试此提问");
  retry.disabled = !message.id || isLoading;
  retry.onclick = () => { void retryMessage(article.messageData.id); };
  actions.append(copy, retry);
  if (message.role === "assistant") {
    const moreWrap = document.createElement("div");
    moreWrap.className = "message-more-wrap";
    const more = document.createElement("button");
    more.type = "button";
    more.className = "message-more";
    more.textContent = "更多";
    more.setAttribute("aria-label", "显示消息时间和模型信息");
    const info = document.createElement("div");
    info.className = "message-info";
    info.setAttribute("role", "tooltip");
    const rows = [
      ["时间", "time"], ["模型", "model"], ["接口", "provider"], ["思考强度", "thinking"],
    ];
    article.messageInfo = {};
    for (const [label, key] of rows) {
      const row = document.createElement("div");
      row.className = "message-info-row";
      const name = document.createElement("span");
      name.textContent = label;
      const value = document.createElement("strong");
      row.append(name, value);
      info.append(row);
      article.messageInfo[key] = value;
    }
    moreWrap.append(more, info);
    actions.append(moreWrap);
    const version = document.createElement("small");
    version.className = "answer-version";
    actions.append(version);
  }
  article.append(actions);
  updateMessageInfo(article, message);
  return article;
}

async function copyMessage(message, button) {
  try {
    if (message.content) {
      await navigator.clipboard.writeText(message.role === "assistant" ? messageText(message.content) : message.content);
    } else if (message.images?.length && navigator.clipboard.write && window.ClipboardItem) {
      const image = message.images[0];
      const raw = atob(image.data);
      const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ [image.media_type]: new Blob([bytes], { type: image.media_type }) })]);
    } else {
      throw new Error("没有可复制的文本");
    }
    button.innerHTML = messageIcons.check;
    button.title = "已复制";
    button.setAttribute("aria-label", "已复制");
  } catch {
    button.title = "复制失败";
    button.setAttribute("aria-label", "复制失败");
  }
  window.setTimeout(() => {
    button.innerHTML = messageIcons.copy;
    button.title = "复制消息";
    button.setAttribute("aria-label", "复制消息");
  }, 1800);
}

function onDiagramResize(app) {
  // A click inside the sandbox can resize its result area. Keep the controls in view.
  if (document.activeElement?.matches(".app-card iframe")) return;
  if (lastAutoScrollTop !== null && conversation.scrollTop < lastAutoScrollTop - 4 &&
      conversation.scrollTop + conversation.clientHeight < conversation.scrollHeight - 4) {
    followConversationBottom = false;
  }
  if (followConversationBottom) {
    // Once a live preview fills the reading area, keep its first controls
    // visible instead of chasing late styles, chart canvases and table rows.
    if (app?.querySelector("iframe[data-preview]") && app.clientHeight >= conversation.clientHeight) {
      const shellTop = app.parentElement.getBoundingClientRect().top;
      const offset = shellTop - conversation.getBoundingClientRect().top;
      conversation.scrollTop += Math.max(0, offset);
      followConversationBottom = false;
      resumeFollowOnUserScroll = false;
      return;
    }
    conversation.scrollTop = conversation.scrollHeight;
    lastAutoScrollTop = conversation.scrollTop;
  }
}

function registerVisual(visuals, block, ordinal, node) {
  visuals.set(block.kind+"-"+ordinal, node);
  if (block.phase !== "final") return;
  if (block.visualId === undefined) {
    block.visualId = null;
    try {
      let id;
      if (block.kind === "svg") {
        const tag = /^\s*<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(block.source)?.[0];
        id = tag?.match(/\sid\s*=\s*["']([A-Za-z_][\w.-]{0,63})["']/)?.[1];
      } else if (block.source.length <= 131072) {
        id = (block.gallery?.data ?? readData(block.source))?.id;
      }
      if (typeof id === "string" && /^[A-Za-z_][\w.-]{0,63}$/.test(id) &&
          !/^(image|chart|svg)-\d+$/.test(id)) block.visualId = id;
    } catch { /* Invalid source is diagnosed by the original renderer. */ }
  }
  if (block.visualId && !visuals.has(block.visualId)) visuals.set(block.visualId,node);
}

function renderMarkdown(content, markdown, streaming, allowApp = true) {
  // A closed fence followed by a newline cannot change as tokens arrive.
  // Revisit the last SVG until its optional caption can be resolved.
  const cached = content.parsedPrefix;
  const offset = cached && markdown.startsWith(cached.text) ? cached.text.length : 0;
  const tail = splitMarkdown(markdown.slice(offset), streaming);
  for (const block of tail) if (block.start != null) block.start += offset;
  const blocks = offset ? cached.blocks.concat(tail) : tail;
  if (streaming) {
    const stable = blocks.findLastIndex(b => b.phase === "final" && b.kind !== "svg" && b.end != null);
    if (stable >= (offset ? cached.blocks.length : 0)) {
      const end = blocks[stable].end + offset;
      content.parsedPrefix = {text:markdown.slice(0,end), blocks:blocks.slice(0,stable+1)};
    }
  } else content.parsedPrefix = null;
  // Keep completed cards mounted while the trailing Markdown keeps changing.
  const imageQueries = new Map();
  const visuals = new Map(), counts = new Map();
  blocks.forEach((block, index) => {
    const previous = content.children[index];
    const visual = ["svg","image","chart"].includes(block.kind);
    const ordinal = (counts.get(block.kind) || 0) + 1;
    if (visual) counts.set(block.kind, ordinal);
    if (block.kind === "image" && block.phase === "final") {
      block.gallery = prepareGallery(block.source, imageQueries, block.gallery);
    }
    if (offset && index < cached.blocks.length && streaming) {
      if (visual) registerVisual(visuals,block,ordinal,previous);
      return;
    }
    let node = content.children[index];
    if (node?.blockKind !== block.kind || node.blockStart !== block.start) {
      const renderer = createRenderer(block.kind, onDiagramResize);
      const next = renderer?.element || document.createElement("div");
      next.renderer = renderer;
      next.blockStart = block.start;
      next.blockKind = block.kind;
      if (node) {
        node.renderer?.destroy();
        node.replaceWith(next);
      } else content.append(next);
      node = next;
    }
    if (visual) registerVisual(visuals,block,ordinal,node);
    if (node.renderer) node.renderer.update({ ...block, allowApp, streaming,
      visuals:block.kind === "html" ? new Map(visuals) : undefined });
    else if (node.blockSource !== block.source) {
      if (block.kind === "prose") renderProse(node, block.source, onDiagramResize);
      else node.textContent = "组件暂时不可用";
      node.blockSource = block.source;
    }
  });
  while (content.children.length > blocks.length) {
    content.lastElementChild.renderer?.destroy();
    content.lastElementChild.remove();
  }
}


class ConnectionLost extends Error {}

async function streamChat(content, images, onText, retryOfMessageId = null, repair = null) {
  const session_id = currentSessionId;
  // getRandomValues also works for a LAN deployment served over plain HTTP.
  const request_id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const liveMessage = repair ? {} : messages.at(-1);
  liveMessage.requestId = request_id;
  let received = 0;
  for (let attempt = 0; ; attempt++) {
    const payload = attempt ? { session_id, request_id, resume_from: received } :
      { session_id, request_id, content, images, retry_of_message_id: retryOfMessageId, ...(repair && {repair}) };
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => { throw new ConnectionLost(); });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.detail || "请求失败，请稍后重试。");
      }
      const { warning, notice } = await readChatStream(response, text => {
        onText(text);
        received++;
      });
      liveMessage.completed = !warning;
      return [notice, warning].filter(Boolean).join("");
    } catch (error) {
      if (!(error instanceof ConnectionLost)) throw error;
      if (attempt >= 3) throw new Error("流式连接中断，无法续传，请查看历史或重试。");
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

async function readChatStream(response, onText) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read().catch(() => { throw new ConnectionLost(); });
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const events = buffer.split("\n\n");
    buffer = events.pop() || "";
    for (const event of events) {
      const dataLine = event.split("\n").find((line) => line.startsWith("data:"));
      if (!dataLine) continue;
      const data = JSON.parse(dataLine.slice(5).trim() || "{}");
      if (event.startsWith("event: error")) throw new Error(data.detail || "流式请求失败");
      if (event.startsWith("event: done")) return data;
      if (data.text) onText(data.text);
    }
    if (done) break;
  }
  throw new ConnectionLost();
}

function createThinking() {
  const article = document.createElement("article");
  article.className = "message message-assistant message-thinking";
  const elapsed = thinkingStartedAt ? Math.max(0, Math.round((Date.now() - thinkingStartedAt) / 1000)) : 0;
  article.innerHTML = `
    <p class="message-role">AI</p>
    <details class="thinking-details" open>
      <summary><span class="thinking"><span></span><span></span><span></span></span><span class="thinking-elapsed">正在思考 · ${elapsed}s</span></summary>
      <p class="thinking-note">模型正在生成回答，中间推理不会直接展示。</p>
    </details>
  `;
  return article;
}

function appendError(text) {
  const box = document.createElement("div");
  box.className = "error";
  box.setAttribute("role", "alert");
  const message = document.createElement("span");
  message.textContent = typeof text === "string" ? text : text.detail;
  if (text.partial) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "查看未保存的部分回答";
    const partial = document.createElement("div");
    partial.style.whiteSpace = "pre-wrap";
    partial.textContent = messageText(text.partial);
    details.append(summary, partial);
    message.style.minWidth = "0";
    message.style.overflowWrap = "anywhere";
    message.append(details);
  }
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭";
  close.onclick = () => { errorMessage = ""; render(true); };
  box.append(message, close);
  messageList.append(box);
}

function render(preserveExisting = false) {
  const previousScrollTop = conversation.scrollTop;
  if (isLoading && followConversationBottom && lastAutoScrollTop !== null &&
      previousScrollTop < lastAutoScrollTop - 4) {
    followConversationBottom = false;
    resumeFollowOnUserScroll = false;
  }
  const previousArticles = [...messageList.children];
  const existing = preserveExisting ? previousArticles : [];
  const byId = new Map(existing.filter(node => node.messageData?.id).map(node => [node.messageData.id, node]));
  const live = existing.find(node => node.classList.contains("is-streaming"));
  // Associate only the new reply of this turn, never another version with identical text.
  const candidates = live ? messages.filter(message => message.role === "assistant" &&
    !byId.has(message.id) && message.content === live.dataset.rawContent &&
    (message === live.messageData || message.id)) : [];
  const newest = candidates.length === 1 ? candidates[0] : null;
  const elements = messages.map((message, index) => {
    const previous = byId.get(message.id) || (message === newest ? live : existing[index]);
    const reusable = previous && previous.classList.contains(`message-${message.role}`) &&
      (!previous.messageData?.id || previous.messageData.id === message.id) &&
      (previous !== live || message === newest) &&
      (!previous.classList.contains("is-streaming") || !isLoading || message.id) &&
      !previous.classList.contains("message-thinking") &&
      previous.dataset.rawContent === message.content;
    const element = reusable ? previous :
      isLoading && index === messages.length - 1 && message.role === "assistant" && !message.content
        ? createThinking() : createMessage(message);
    if (reusable) {
      if (element === live) element.streamCompleted = live.messageData.completed === true;
      element.messageData = message;
      updateMessageInfo(element, message);
      if ((!isLoading || message.id) && element.classList.contains("is-streaming")) {
        element.classList.remove("is-streaming");
        updateStreamMarkdown(element);
      }
      const retry = element.querySelector(".message-retry");
      if (retry) retry.disabled = !message.id || isLoading;
    }
    element.dataset.messageIndex = index;
    if (message.role === "user") element.id = `user-message-${index}`;
    return element;
  });
  const retained = new Set(elements);
  for (const article of previousArticles) {
    if (!retained.has(article)) {
      article.querySelectorAll(".message-content > *").forEach(card => card.renderer?.destroy());
      article.remove();
    }
  }
  if (preserveExisting) {
    elements.forEach((element, index) => {
      const anchor = messageList.children[index] || null;
      if (anchor === element) return;
      if (element.isConnected && messageList.moveBefore) messageList.moveBefore(element, anchor);
      else {
        // Legacy DOM moves reload frames. Reconnect them with a fresh bridge.
        const restore = element.isConnected ? [...element.querySelectorAll(".app-card")]
          .map(card => card.renderer.prepareMove()) : [];
        messageList.insertBefore(element, anchor);
        restore.forEach(mount => mount?.());
      }
    });
    while (messageList.children.length > elements.length) messageList.lastElementChild.remove();
  } else {
    messageList.replaceChildren(...elements);
  }
  emptyState.hidden = messages.length > 0 || Boolean(errorMessage) || isLoading;
  shell.classList.toggle("home", !emptyState.hidden);
  shell.classList.toggle("no-outline", !messages.some((message) => message.role === "user"));
  if (appliedSettings && quickModel.options.length) syncToolbar();
  if (isLoading && !messages.length) messageList.append(createThinking());
  if (errorMessage) appendError(errorMessage);
  renderJumpList();
  if (scrollConversationToTop) {
    conversation.scrollTop = 0;
    lastAutoScrollTop = null;
  } else if (followConversationBottom) {
    conversation.scrollTop = conversation.scrollHeight;
    lastAutoScrollTop = conversation.scrollTop;
  } else {
    conversation.scrollTop = previousScrollTop;
  }
  scrollConversationToTop = false;
}

function selectionWithin(element) {
  const selection = window.getSelection?.();
  return Boolean(selection && !selection.isCollapsed &&
    (element.contains(selection.anchorNode) || element.contains(selection.focusNode)));
}

function updateStreamMarkdown(article) {
  const content = article.querySelector(".message-content");
  const markdown = article.messageData?.content;
  const streaming = article.classList.contains("is-streaming");
  if (!content || (streaming && markdown === article.dataset.renderedContent)) return;
  if (selectionWithin(content)) {
    article.dataset.pendingMarkdown = "true";
    return;
  }
  renderMarkdown(content, markdown, streaming, streaming || article.streamCompleted === true);
  article.dataset.renderedContent = markdown;
  delete article.dataset.pendingMarkdown;
}

document.addEventListener("selectionchange", () => {
  messageList.querySelectorAll('[data-pending-markdown="true"]').forEach(updateStreamMarkdown);
});

function appendStreamText(message, text) {
  if (followConversationBottom && lastAutoScrollTop !== null && conversation.scrollTop < lastAutoScrollTop - 4) {
    followConversationBottom = false;
    resumeFollowOnUserScroll = false;
  }
  const index = messages.length - 1;
  let article = messageList.querySelector(`[data-message-index="${index}"]`);
  if (!article || article.classList.contains("message-thinking")) {
    const replacement = createMessage(message, true);
    replacement.dataset.messageIndex = index;
    replacement.dataset.requestId = message.requestId;
    if (article) article.replaceWith(replacement);
    else messageList.append(replacement);
    article = replacement;
  }
  message.content += text;
  article.dataset.rawContent = message.content;
  // Several SSE frames can arrive in one read. Parse and measure once per
  // paint. Completion still flushes synchronously, even in background tabs.
  if (article.streamFrame != null) return;
  article.streamFrame = requestAnimationFrame(() => {
    article.streamFrame = null;
    if (!article.isConnected || !article.classList.contains("is-streaming")) return;
    updateStreamMarkdown(article);
    if (followConversationBottom) {
      conversation.scrollTop = conversation.scrollHeight;
      lastAutoScrollTop = conversation.scrollTop;
    }
  });
}

function renderJumpList() {
  const userMessages = messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === "user");
  if (activeUserMessageIndex < 0 && userMessages.length) activeUserMessageIndex = userMessages.at(-1).index;
  jumpCount.textContent = String(userMessages.length);
  jumpList.replaceChildren(...userMessages.map(({ message, index }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `jump-item${index === activeUserMessageIndex ? " active" : ""}`;
    const label = message.content.replace(/\s+/g, " ").trim() || `图片${message.images?.length ? ` · ${message.images.length} 张` : ""}`;
    button.textContent = label;
    button.title = label;
    if (index === activeUserMessageIndex) button.setAttribute("aria-current", "location");
    button.onclick = () => {
      navDrawer.close();
      activeUserMessageIndex = index;
      followConversationBottom = false;
      document.querySelector(`#user-message-${index}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
      renderJumpList();
    };
    return button;
  }));
}

conversation.addEventListener("scroll", () => {
  if (resumeFollowOnUserScroll && conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop <= 2) {
    followConversationBottom = true;
    resumeFollowOnUserScroll = false;
  }
  const userElements = [...messageList.querySelectorAll(".message-user")];
  if (!userElements.length) return;
  if (conversation.scrollHeight <= conversation.clientHeight) return;
  const midpoint = conversation.getBoundingClientRect().top + conversation.clientHeight * 0.35;
  const closest = userElements.reduce((best, current) => {
    const distance = Math.abs(current.getBoundingClientRect().top - midpoint);
    return distance < best.distance ? { element: current, distance } : best;
  }, { element: userElements[0], distance: Infinity });
  const nextIndex = Number(closest.element.dataset.messageIndex);
  if (nextIndex !== activeUserMessageIndex) {
    activeUserMessageIndex = nextIndex;
    const buttons = jumpList.children;
    const active = buttons[userElements.indexOf(closest.element)];
    jumpList.querySelector(".active")?.classList.remove("active");
    jumpList.querySelector("[aria-current]")?.removeAttribute("aria-current");
    if (active) {
      active.classList.add("active");
      active.setAttribute("aria-current", "location");
      const bounds = jumpList.getBoundingClientRect();
      const row = active.getBoundingClientRect();
      if (row.top < bounds.top) jumpList.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) jumpList.scrollTop += row.bottom - bounds.bottom;
    }
  }
});

conversation.addEventListener("wheel", (event) => {
  if (event.deltaY < 0) {
    followConversationBottom = false;
    resumeFollowOnUserScroll = false;
  } else if (event.deltaY > 0 && !followConversationBottom) {
    resumeFollowOnUserScroll = true;
    if (conversation.scrollHeight - conversation.clientHeight - conversation.scrollTop <= 2) {
      followConversationBottom = true;
      resumeFollowOnUserScroll = false;
    }
  }
}, { passive: true });

function startThinkingTimer() {
  thinkingStartedAt = Date.now();
  window.clearInterval(thinkingTimer);
  thinkingTimer = window.setInterval(() => {
    if (!isLoading) {
      window.clearInterval(thinkingTimer);
      return;
    }
    const elapsed = messageList.querySelector(".message-thinking .thinking-elapsed");
    if (elapsed) elapsed.textContent = `正在思考 · ${Math.max(0, Math.round((Date.now() - thinkingStartedAt) / 1000))}s`;
  }, 1000);
}

function renderSessions() {
  sessionCount.textContent = String(sessions.length);
  if (!sessions.length) {
    const empty = document.createElement("p");
    empty.className = "session-empty";
    empty.textContent = "还没有历史对话";
    sessionList.replaceChildren(empty);
    return;
  }
  sessionList.replaceChildren(...sessions.map((session) => {
    const item = document.createElement("div");
    item.className = `session-item${session.id === currentSessionId ? " active" : ""}`;
    const button = document.createElement("button");
    button.className = "session-open";
    button.type = "button";
    const title = document.createElement("span");
    title.className = "session-title";
    title.textContent = session.title;
    const meta = document.createElement("small");
    meta.className = "session-meta";
    meta.textContent = `${session.message_count || 0} 条消息 · ${formatDate(session.updated_at)}`;
    button.append(title, meta);
    button.onclick = () => { navDrawer.close(); void openSession(session.id); };
    const edit = document.createElement("button");
    edit.className = "session-action session-edit";
    edit.type = "button";
    edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L9 17l-4 1 1-4Z"/></svg>';
    edit.title = "编辑标题";
    edit.setAttribute("aria-label", `编辑${session.title}的标题`);
    edit.onclick = () => startSessionRename(item, session);
    const remove = document.createElement("button");
    remove.className = "session-action session-delete";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `删除${session.title}`);
    remove.onclick = (event) => { event.stopPropagation(); deleteSession(session.id); };
    item.append(button, edit, remove);
    return item;
  }));
}

function startSessionRename(item, session) {
  const field = document.createElement("input");
  field.className = "session-rename";
  field.type = "text";
  field.maxLength = 80;
  field.value = session.title;
  field.setAttribute("aria-label", "会话标题");
  let finished = false;
  const save = async () => {
    if (finished) return;
    finished = true;
    const title = field.value.trim();
    if (!title || title === session.title) { renderSessions(); return; }
    try {
      const updated = await request(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      session.title = updated.title;
      if (session.id === currentSessionId) currentTitle.textContent = updated.title;
      renderSessions();
    } catch (error) {
      finished = false;
      field.setCustomValidity(error instanceof Error ? error.message : "保存标题失败");
      field.reportValidity();
      field.focus();
    }
  };
  field.oninput = () => field.setCustomValidity("");
  field.onkeydown = (event) => {
    if (event.key === "Enter") { event.preventDefault(); field.blur(); }
    if (event.key === "Escape") { finished = true; renderSessions(); }
  };
  field.onblur = () => { void save(); };
  item.replaceChildren(field);
  field.focus();
  field.select();
}

async function loadSessions() {
  sessions = await request("/api/sessions");
  if (sessions.length) await openSession(sessions[0].id);
  else await resetToHome();
  renderSessions();
}

async function createSession() {
  const session = await request("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "新对话" }) });
  sessions = [session, ...sessions.filter((item) => item.id !== session.id)];
  currentSessionId = session.id;
  currentTitle.textContent = session.title;
  messages = [];
  activeUserMessageIndex = -1;
  errorMessage = "";
  followConversationBottom = true;
  lastAutoScrollTop = null;
  renderSessions();
  render();
}

function ensureSession() {
  if (currentSessionId) return Promise.resolve(currentSessionId);
  if (!creatingSession) {
    creatingSession = createSession().then(() => currentSessionId).finally(() => { creatingSession = null; });
  }
  return creatingSession;
}

function saveDraft() {
  if (draftVersion === savedDraftVersion) return draftSaving;
  const content = input.value;
  const images = [...pendingImages];
  const version = draftVersion;
  if (!currentSessionId && !creatingSession && !content && !images.length) return draftSaving;
  const targetSession = currentSessionId ? Promise.resolve(currentSessionId) : ensureSession();
  draftSaving = draftSaving.catch(() => {}).then(async () => {
    const sessionId = await targetSession;
    await request(`/api/sessions/${sessionId}/draft`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, images }),
    });
    savedDraftVersion = Math.max(savedDraftVersion, version);
    try {
      sessions = await request("/api/sessions");
      if (currentSessionId === sessionId) {
        currentTitle.textContent = sessions.find((session) => session.id === sessionId)?.title || currentTitle.textContent;
      }
      renderSessions();
    } catch {
      // The draft is saved; the history list can refresh on the next successful request.
    }
  });
  return draftSaving;
}

function scheduleDraftSave() {
  if (!currentSessionId && !creatingSession && !input.value && !pendingImages.length) return;
  draftVersion++;
  void ensureSession().catch((error) => { errorMessage = error.message; render(); });
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    void saveDraft().catch((error) => { errorMessage = error.message; render(); });
  }, 350);
}

async function flushDraft() {
  await pendingImageReads;
  window.clearTimeout(draftTimer);
  if (draftVersion !== savedDraftVersion) await saveDraft();
  else await draftSaving;
}

async function openSession(sessionId) {
  const session = sessions.find((item) => item.id === sessionId);
  if (!session || isLoading) return;
  const navigation = navigationQueue.catch(() => {}).then(async () => {
    isNavigating = true;
    input.disabled = true;
    try {
      await flushDraft();
      currentSessionId = sessionId;
      currentTitle.textContent = session.title;
      const [stored, draft] = await Promise.all([
        request(`/api/sessions/${sessionId}/messages`),
        request(`/api/sessions/${sessionId}/draft`),
      ]);
      messages = stored;
      input.value = draft.content;
      pendingImages = draft.images;
      draftVersion = 0;
      savedDraftVersion = 0;
      renderImagePreviews();
      resizeInput();
      activeUserMessageIndex = messages.findLastIndex((message) => message.role === "user");
      errorMessage = "";
      followConversationBottom = true;
      lastAutoScrollTop = null;
      renderSessions();
      render();
    } finally {
      isNavigating = false;
      input.disabled = false;
      resizeInput();
    }
  });
  navigationQueue = navigation;
  return navigation;
}

async function deleteSession(sessionId) {
  if (isLoading || isNavigating) return;
  const session = sessions.find((item) => item.id === sessionId);
  if (session && !window.confirm(`确定删除“${session.title}”吗？其中的消息也会被删除。`)) return;
  const wasCurrent = sessionId === currentSessionId;
  if (wasCurrent) await flushDraft();
  await request(`/api/sessions/${sessionId}`, { method: "DELETE" });
  sessions = sessions.filter((session) => session.id !== sessionId);
  if (wasCurrent) {
    currentSessionId = null;
    input.value = "";
    pendingImages = [];
    renderImagePreviews();
    resizeInput();
  }
  if (!sessions.length) await resetToHome();
  else if (wasCurrent) await openSession(sessions[0].id);
  renderSessions();
}

function resizeInput() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  sendButton.disabled = (!input.value.trim() && !pendingImages.length) || isLoading || switching;
}

function renderImagePreviews() {
  imagePreviews.replaceChildren(...pendingImages.map((image, index) => {
    const item = document.createElement("div");
    item.className = "image-preview";
    const preview = document.createElement("img");
    preview.src = `data:${image.media_type};base64,${image.data}`;
    preview.alt = image.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `移除 ${image.name}`);
    remove.onclick = () => {
      pendingImages.splice(index, 1);
      renderImagePreviews();
      resizeInput();
      scheduleDraftSave();
    };
    item.append(preview, remove);
    return item;
  }));
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve({ media_type: file.type, data: result.slice(result.indexOf(",") + 1), name: file.name || "图片" });
    };
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function addImages(files) {
  const selected = [...files];
  if (!selected.length) return;
  const available = MAX_IMAGES - pendingImages.length;
  if (available <= 0) {
    errorMessage = `每条消息最多上传 ${MAX_IMAGES} 张图片。`;
    render();
    return;
  }
  const accepted = selected.slice(0, available);
  const invalid = accepted.find((file) => !["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.type) || file.size > MAX_IMAGE_SIZE);
  if (invalid) {
    errorMessage = "仅支持 JPEG、PNG、GIF、WebP 格式，且单张图片不能超过 5MB。";
    render();
    return;
  }
  try {
    const readTask = Promise.all(accepted.map(readImage));
    pendingImageReads = Promise.allSettled([pendingImageReads, readTask]).then(() => {});
    pendingImages.push(...await readTask);
    errorMessage = selected.length > available ? `最多只能上传 ${MAX_IMAGES} 张图片。` : "";
    renderImagePreviews();
    resizeInput();
    scheduleDraftSave();
    if (errorMessage) render();
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : "图片读取失败。";
    render();
  }
}

function generationError(error) {
  const last = messages.at(-1);
  const detail = error instanceof Error ? error.message : "暂时无法连接服务。";
  return last?.role === "assistant" && !last.id && last.content
    ? { detail, partial: last.content }
    : detail;
}

async function sendMessage(event) {
  event?.preventDefault();
  const content = input.value.trim();
  const images = pendingImages;
  if ((!content && !images.length) || isLoading || switching || isNavigating) return;
  isLoading = true;
  input.disabled = true;
  sendButton.disabled = true;
  try {
    await flushDraft();
  } catch (error) {
    isLoading = false;
    input.disabled = false;
    resizeInput();
    errorMessage = error instanceof Error ? error.message : "草稿保存失败。";
    render();
    return;
  }
  activeUserMessageIndex = messages.length;
  messages.push({ role: "user", content, images });
  followConversationBottom = true;
  lastAutoScrollTop = null;
  input.value = "";
  pendingImages = [];
  renderImagePreviews();
  errorMessage = "";
  startThinkingTimer();
  input.disabled = true;
  resetButton.disabled = true;
  resizeInput();
  render(true);
  try {
    messages.push({ role: "assistant", content: "" });
    render(true);
    errorMessage = await streamChat(content, images, (text) => {
      appendStreamText(messages[messages.length - 1], text);
    });
    messages = await request(`/api/sessions/${currentSessionId}/messages`);
    const updated = await request("/api/sessions");
    sessions = updated;
    currentTitle.textContent = sessions.find((session) => session.id === currentSessionId)?.title || currentTitle.textContent;
  } catch (error) {
    errorMessage = generationError(error);
    try {
      const [stored, draft, updated] = await Promise.all([
        request(`/api/sessions/${currentSessionId}/messages`),
        request(`/api/sessions/${currentSessionId}/draft`),
        request("/api/sessions"),
      ]);
      messages = stored;
      sessions = updated;
      input.value = draft.content;
      pendingImages = draft.images;
      renderImagePreviews();
    } catch {
      // Keep the current view if the local service is temporarily unavailable.
    }
  } finally {
    isLoading = false;
    window.clearInterval(thinkingTimer);
    input.disabled = false;
    resetButton.disabled = false;
    resizeInput();
    renderSessions();
    render(true);
    input.focus({ preventScroll: true });
  }
}

messageList.addEventListener("render-failure", event => {
  const node = event.target.closest(".render-shell, .svg-card");
  if (!node || node.querySelector(".repair-action")) return;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "repair-action";
  action.textContent = "修复组件";
  action.title = "调用当前模型，仅重新生成此组件，保留原回答";
  const reason = String(event.detail).slice(0,256);
  action.onclick = async () => {
    const message = node.closest(".message").messageData;
    if (!message.id || isLoading || switching || isNavigating) {
      action.textContent = "请稍后重试";
      return;
    }
    const original = node.visualAnchor || node;
    const blockIndex = Array.from(original.parentElement.children).indexOf(original);
    const repair = {kind:node.blockKind, reason,
      start:Array.from(message.content.slice(0,node.blockStart)).length};
    action.disabled = true;
    action.textContent = "正在修复…";
    isLoading = true;
    input.disabled = resetButton.disabled = true;
    resizeInput();
    try {
      errorMessage = "";
      const session = currentSessionId;
      const known = new Set(messages.map(m=>m.id));
      await streamChat("", [], () => {}, message.id, repair);
      if (currentSessionId !== session) return;
      messages = await request(`/api/sessions/${session}/messages`);
      const index = messages.findLastIndex(m=>!known.has(m.id) && m.reply_to === message.reply_to);
      followConversationBottom = false;
      render(true);
      const answer = messageList.children[index];
      (answer?.querySelector(".message-content")?.children[blockIndex] ||
        answer)?.scrollIntoView({block:"center"});
    } catch (error) {
      errorMessage = error.message;
    } finally {
      action.disabled = false;
      action.textContent = "修复组件";
      isLoading = input.disabled = resetButton.disabled = false;
      resizeInput();
      render(true);
    }
  };
  node.prepend(action);
});

async function retryMessage(messageId) {
  if (!messageId || isLoading || switching || isNavigating) return;
  isLoading = true;
  input.disabled = true;
  resetButton.disabled = true;
  try {
    await flushDraft();
    errorMessage = "";
    messages.push({ role: "assistant", content: "" });
    startThinkingTimer();
    resizeInput();
    render(true);
    errorMessage = await streamChat("", [], (text) => {
      appendStreamText(messages[messages.length - 1], text);
    }, messageId);
    messages = await request(`/api/sessions/${currentSessionId}/messages`);
    const target = messages.find((message) => message.id === messageId);
    const questionId = target?.reply_to ?? messageId;
    const index = messages.findLastIndex((message) => message.reply_to === questionId);
    if (index >= 0) {
      followConversationBottom = false;
      render(true);
      messageList.children[index]?.scrollIntoView({ block: "center" });
    }
    sessions = await request("/api/sessions");
  } catch (error) {
    errorMessage = generationError(error);
    if (messages.at(-1)?.role === "assistant" && !messages.at(-1)?.id) messages.pop();
    try {
      messages = await request(`/api/sessions/${currentSessionId}/messages`);
    } catch {
      // Preserve the previous versions if history is also unavailable.
    }
  } finally {
    isLoading = false;
    window.clearInterval(thinkingTimer);
    input.disabled = false;
    resetButton.disabled = false;
    resizeInput();
    renderSessions();
    render(true);
  }
}

form.addEventListener("submit", sendMessage);
input.addEventListener("input", () => { resizeInput(); scheduleDraftSave(); });
input.addEventListener("paste", (event) => { void pasteImages(event); });
input.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); void sendMessage(); } });
uploadImageButton.onclick = () => imageInput.click();
imageInput.onchange = () => { void addImages(imageInput.files); imageInput.value = ""; };
async function pasteImages(event) {
  const clipboard = event.clipboardData;
  const itemImages = [...(clipboard?.items || [])]
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file) => file?.type.startsWith("image/"));
  const fileImages = [...(clipboard?.files || [])].filter((file) => file.type.startsWith("image/"));
  const images = itemImages.length ? itemImages : fileImages;
  if (images.length) {
    event.preventDefault();
    await addImages(images);
    return;
  }

  const types = [...(clipboard?.types || [])];
  if (types.includes("text/plain") && !types.includes("Files")) return;
  if (!navigator.clipboard?.read) return;
  try {
    const entries = await navigator.clipboard.read();
    const clipboardImages = [];
    for (const entry of entries) {
      for (const type of entry.types.filter((value) => value.startsWith("image/"))) {
        const blob = await entry.getType(type);
        clipboardImages.push(new File([blob], `粘贴图片.${type.split("/")[1]}`, { type }));
      }
    }
    if (clipboardImages.length) await addImages(clipboardImages);
  } catch {
    // The browser may deny Clipboard API reads; the regular paste remains available.
  }
}
async function resetToHome() {
  const navigation = navigationQueue.catch(() => {}).then(async () => {
  isNavigating = true;
  input.disabled = true;
  try {
    await flushDraft();
    currentSessionId = null;
    currentTitle.textContent = "新对话";
    messages = [];
    input.value = "";
    pendingImages = [];
    draftVersion = 0;
    savedDraftVersion = 0;
    scrollConversationToTop = true;
    followConversationBottom = false;
    renderImagePreviews();
    activeUserMessageIndex = -1;
    errorMessage = "";
    renderSessions();
    render();
  } finally {
    isNavigating = false;
    input.disabled = false;
    resizeInput();
    if (matchMedia("(pointer: fine)").matches && !settingsDrawer.open) input.focus();
  }
  });
  navigationQueue = navigation;
  return navigation;
}

resetButton.onclick = () => { navDrawer.close(); if (!isLoading) void resetToHome().catch((error) => { errorMessage = error.message; render(); }); };
function selectThinkingLevel(level) {
  const value = ["low", "medium", "high"].includes(level) ? level : "medium";
  thinkingValue.value = value;
  thinkingLevel.querySelectorAll("button").forEach((button) => {
    button.classList.toggle("selected", button.dataset.level === value);
    button.setAttribute("aria-pressed", String(button.dataset.level === value));
  });
}

thinkingLevel.querySelectorAll("button").forEach((button) => {
  button.onclick = () => selectThinkingLevel(button.dataset.level);
});
saveSettings.onclick = () => { void saveRuntimeSettings(); };
async function profileAction(action) {
  try { await action(); }
  catch (error) {
    const status = profilesDialog.open ? profileStatus : settingsStatus;
    status.textContent = error instanceof Error ? error.message : "分组操作失败";
    const settings = await request("/api/settings");
    await loadProfiles(settings.active_profile_id);
  }
}
profileSelect.onchange = () => { void profileAction(() => activateProfile(profileSelect.value)); };
manageProfilesButton.onclick = () => {
  profileStatus.textContent = "";
  profileModel.value = modelName.value;
  profileBaseUrl.value = "";
  profileProviderFormat.value = providerFormat.value;
  profileKey.value = "";
  profilesDialog.showModal();
  profileName.focus();
};
closeProfilesButton.onclick = () => profilesDialog.close();
profilesDialog.addEventListener("cancel", (event) => {
  // Keep editing and IME shortcuts from dismissing the native dialog.
  event.preventDefault();
});
profileForm.onsubmit = (event) => { event.preventDefault(); void profileAction(addProfile); };
importPastedProfilesButton.onclick = () => { void profileAction(() => importProfiles(profileJson.value)); };
importProfilesButton.onclick = () => profileFile.click();
profileFile.onchange = () => {
  const file = profileFile.files?.[0];
  if (file) void profileAction(async () => importProfiles(await file.text()));
  profileFile.value = "";
};
deleteProfileButton.onclick = () => { void profileAction(async () => {
  if (!window.confirm("确定删除当前调用分组并切换到默认分组吗？")) return;
  await request(`/api/profiles/${encodeURIComponent(profileSelect.value)}`, { method: "DELETE" });
  await loadSettings();
  profileStatus.textContent = "已删除分组，已切换到默认分组";
}); };
localEnabled.onchange = updateLocalMode;

function formatDate(value) {
  if (!value) return "刚刚";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "刚刚";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

void Promise.all([loadSettings(), loadSessions()]).catch((error) => { errorMessage = error.message; render(); });
