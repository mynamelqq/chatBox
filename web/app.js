import { messageText, splitMessageBlocks } from "./render/protocol.js";
import { createRenderer, prepareGallery } from "./render/registry.js?v=visual-76";
import { readData } from "./render/normalize.js";
import { renderProse } from "./render/markdown.js";
import { enableSourcePreviews, syncSearchPanel } from "./render/sources.js";
// Use the same module URLs as the DIL renderer, especially its capability store.
import { createDilRuntime } from "./dil/runtime.js";
import { createDilTelemetry } from "./dil/telemetry.js";
import { createResourceScheduler } from "./dil/resources.js";
import { createActionRegistry } from "./dil/actions.js";
import { setRuntimeCapabilities, getRuntimeCapabilities } from "./dil/catalog.js";
import { utf16ToCodePoint } from "./dil/parser.js";
import {
  animateComponentEnter,
  createStreamPacer,
  fadeOutStreamCursor,
  prefersReducedMotion,
  selectionWithin,
  syncStreamCursor,
  unwrapTokens,
} from "./render/stream.js?v=1";

let sessions = [];
const historyPageSize = 20;
let sessionTotal = 0;
let currentSessionId = null;
let messages = [];
const generations = new Map();
const sessionNotices = new Map();
let preparing = false;
function isLoading() {
  return preparing || generations.has(currentSessionId);
}
let isNavigating = false;
let navigationQueue = Promise.resolve();
let errorMessage = "";
let thinkingTimer = null;

const messageList = document.querySelector("#messages");
enableSourcePreviews(messageList);
const conversation = document.querySelector("#conversation");
const form = document.querySelector("#chat-form");
const input = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const imageInput = document.querySelector("#image-input");
const uploadImageButton = document.querySelector("#upload-image-button");
const imagePreviews = document.querySelector("#image-previews");
const resetButton = document.querySelector("#reset-button");
const sessionList = document.querySelector("#session-list");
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
const profileList = document.querySelector("#profile-list");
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
const quickWeb = document.querySelector("#quick-web");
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
  quickWeb.hidden = !settings.web_available;
  quickWeb.disabled = switching || quickWeb.hidden;
  quickWeb.setAttribute("aria-pressed", String(Boolean(settings.web_enabled)));
  quickWeb.title = settings.web_enabled ? "联网搜索已开启，点击关闭" : "联网搜索已关闭，点击开启";
  quickModel.disabled = quickThinking.disabled = switching;
  settingsButton.disabled = switching;
  const unconfigured = !settings.local_enabled && settings.api_key_masked === "未设置" &&
    !allowsEmptyKey(settings.base_url, settings.provider_format);
  settingsButton.textContent = unconfigured ? "配置接口" : "设置";
  emptyState.querySelector("p").textContent = unconfigured
    ? "先在「配置接口」中填写密钥，或切换到本地模型。"
    : "输入问题，或粘贴图片开始对话。";
}

async function switchPreference(url, options) {
  if (switching) return;
  switching = true;
  quickStatus.textContent = "正在切换…";
  quickWeb.disabled = quickModel.disabled = quickThinking.disabled = settingsButton.disabled = true;
  resizeInput();
  try {
    const settings = await request(url, options);
    applySettings(settings);
    profileSelect.value = settings.active_profile_id;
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
quickWeb.onclick = () => patchPreference({ web_enabled: !appliedSettings.web_enabled });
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
  const [settings, caps] = await Promise.all([
    request("/api/settings"),
    fetch("/api/capabilities").then(r => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (caps?.capabilities) setRuntimeCapabilities(caps.capabilities);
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
  renderProfileList();
}

function renderProfileList() {
  profileList.replaceChildren();
  for (const option of profileSelect.options) {
    const id = option.value;
    const active = id === appliedSettings.active_profile_id;
    const row = document.createElement("div");
    const label = document.createElement("span");
    label.textContent = option.textContent;
    const note = document.createElement("small");
    note.textContent = [active && "当前分组", id === "default" && "默认分组不可删除"].filter(Boolean).join(" · ");
    if (note.textContent) label.append(note);
    row.append(label);
    if (id !== "default") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "dialog-delete";
      button.textContent = "删除";
      button.setAttribute("aria-label", "删除分组 " + option.textContent);
      button.onclick = () => void profileAction(async () => {
        const effect = active ? "删除后将切换到默认分组。" : "";
        if (!window.confirm(`确定删除「${option.textContent}」？\n${effect}此操作无法撤销。`)) return;
        for (const item of profileList.querySelectorAll("button")) item.disabled = true;
        try {
          await request(`/api/profiles/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (active) await loadSettings();
          else await loadProfiles(appliedSettings.active_profile_id);
          profileStatus.textContent = active ? "已删除分组，已切换到默认分组" : "已删除分组";
        } finally {
          for (const item of profileList.querySelectorAll("button")) item.disabled = false;
        }
      });
      row.append(button);
    }
    profileList.append(row);
  }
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
  return (format === "openai" || format === "openai-response") && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);
}

profileBaseUrl.addEventListener("input", () => {
  if (allowsEmptyKey(profileUrl(profileBaseUrl.value)) && !["openai", "openai-response"].includes(profileProviderFormat.value)) {
    profileProviderFormat.value = "openai";
  }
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
  const formats = ["anthropic", "openai", "openai-response", "gemini"];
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
  const provider = { anthropic: "Anthropic Messages", openai: "OpenAI Chat Completions", "openai-response": "OpenAI Responses", gemini: "Google Gemini", local: "本地模型" };
  article.messageInfo.time.textContent = time;
  article.messageInfo.model.textContent = messageInfoValue(message.model, "旧消息未记录");
  article.messageInfo.provider.textContent = provider[message.provider_format] || messageInfoValue(message.provider_format, "旧消息未记录");
  article.messageInfo.thinking.textContent = messageInfoValue(message.thinking_level);
}

function previewMessageImage(picture) {
  const dialog = document.createElement("dialog");
  dialog.className = "diagram-viewer message-image-viewer";
  dialog.setAttribute("aria-label", picture.alt);
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭";
  const full = picture.cloneNode();
  full.loading = "eager";
  dialog.append(close, full);
  dialog.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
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
    content.webSources = message.web?.sources;
    renderMarkdown(content, message.content, streaming);
    article.dataset.renderedContent = message.content;
  }
  else content.textContent = message.content;
  article.append(role);
  if (message.web?.search) syncSearchPanel(article, message.web);
  if (message.images?.length) {
    const images = document.createElement("div");
    images.className = "message-images";
    message.images.forEach((image) => {
      const picture = document.createElement("img");
      picture.src = `data:${image.media_type};base64,${image.data}`;
      picture.alt = image.name || "上传的图片";
      picture.loading = "lazy";
      const zoom = document.createElement("button");
      zoom.type = "button";
      zoom.setAttribute("aria-label", "放大查看 " + picture.alt);
      zoom.onclick = () => previewMessageImage(picture);
      zoom.append(picture);
      images.append(zoom);
    });
    if (message.role === "user") article.append(images);
    else content.append(images);
  }
  article.append(content);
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
  const editable = message.role === "user";
  if (editable) retry.className = "message-edit";
  retry.innerHTML = editable
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m4 16 12-12a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4"/></svg>'
    : messageIcons.retry;
  retry.title = editable ? "编辑消息" : "重新生成";
  retry.setAttribute("aria-label", retry.title);
  retry.disabled = !message.id || isLoading();
  retry.onclick = () => editable ? editMessage(article) : void retryMessage(article.messageData.id);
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
      const content = button.closest(".message")?.querySelector(".message-content");
      await navigator.clipboard.writeText(message.role === "assistant" ? messageText(message.content, content) : message.content);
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

// A partial marker can turn into a paragraph or a Setext heading for one frame.
// Keep the preceding layout until the line has content or the stream finishes.
function previewProse(source) {
  const start = source.lastIndexOf("\n") + 1;
  if (start && /^[ \t]*(?:[-+*]|\d{1,9}[.)]?)[ \t]*\r?$/.test(source.slice(start))) {
    return source.slice(0, start);
  }
  return source;
}

function renderMarkdown(content, markdown, streaming, allowApp = true, animateProse = streaming) {
  const { blocks, reused, cache } = splitMessageBlocks(markdown, streaming, content.parsedPrefix);
  content.parsedPrefix = cache;
  const hasDil = blocks.some(b => b.kind === "dil");
  if (hasDil && !content.dilRuntime) {
    const caps = getRuntimeCapabilities();
    const telemetry = createDilTelemetry();
    content.dilRuntime = createDilRuntime({
      capabilities: caps,
      telemetry,
      resourceScheduler: createResourceScheduler({
        telemetry,
        configVersion: JSON.stringify(caps.images || {}),
      }),
      actionRegistry: createActionRegistry(),
    });
  }
  // Keep completed cards mounted while the trailing Markdown keeps changing.
  const imageQueries = new Map();
  const visuals = new Map(), counts = new Map();
  const diagramViews = new Map();
  function rememberDiagram(node) {
    const shared = node?.renderer?.sharedView?.();
    if (shared) {
      diagramViews.set(shared.name,shared.xml);
      diagramViews.set("$previous",shared.xml);
    }
  }
  blocks.forEach((block, index) => {
    const previous = content.children[index];
    const visual = ["svg","image","chart"].includes(block.kind);
    const ordinal = (counts.get(block.kind) || 0) + 1;
    if (visual) counts.set(block.kind, ordinal);
    if (block.kind === "image" && block.phase === "final") {
      block.gallery = prepareGallery(block.source, imageQueries, block.gallery);
    }
    if (index < reused) {
      if (block.kind==="svg") rememberDiagram(previous);
      if (visual) registerVisual(visuals,block,ordinal,previous);
      return;
    }
    let node = content.children[index];
    if (node?.blockKind !== block.kind || node.blockStart !== block.start) {
      const renderer = createRenderer(block.kind, onDiagramResize);
      const next = renderer?.element || document.createElement("div");
      next.renderer = renderer;
      next.blockStart = block.start;
      next.blockEnd = block.end;
      next.blockKind = block.kind;
      if (node) {
        node.renderer?.destroy();
        node.replaceWith(next);
      } else content.append(next);
      if (streaming && block.kind !== "prose") {
        animateComponentEnter(next);
      }
      node = next;
    } else {
      node.blockEnd = block.end;
    }
    if (visual) registerVisual(visuals,block,ordinal,node);
    if (node.renderer) node.renderer.update({ ...block, allowApp, streaming,
      dilRuntime: block.kind === "dil" ? content.dilRuntime : undefined,
      diagramViews:block.kind==="svg" ? diagramViews : undefined,
      visuals:block.kind === "html" ? new Map(visuals) : undefined });
    else if (block.kind === "prose") {
      const tail = streaming && block.end === markdown.length;
      let source = tail ? previewProse(block.source) : block.source;
      if (tail && content.webSources) {
        // A citation may arrive in several deltas. Keep partial syntax out of the preview.
        source = source.replace(/\[\[(?:w(?:e(?:b(?::\d{0,3}\]?)?)?)?)?$/, "");
      }
      if (node.blockSource !== source) {
        renderProse(node, source, onDiagramResize, animateProse);
        node.blockSource = source;
      }
    } else if (node.blockSource !== block.source) {
      node.textContent = "组件暂时不可用";
      node.blockSource = block.source;
    }
    if (block.kind==="svg") rememberDiagram(node);
  });
  while (content.children.length > blocks.length) {
    content.lastElementChild.renderer?.destroy();
    content.lastElementChild.remove();
  }
}


class ConnectionLost extends Error {}

function beginGeneration(repair = null, live = messages.at(-1), editing = false) {
  messageList.querySelector(".message-editor")?.remove();
  // getRandomValues also works for a LAN deployment served over plain HTTP.
  const request_id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  const generation = {
    session_id: currentSessionId, request_id, ready: false, stopping: false,
    startedAt: Date.now(), messages, liveMessage: repair ? null : live, editing,
    draft: { content: input.value, images: pendingImages }, draftVersion, submittedVersion: draftVersion,
  };
  generations.set(currentSessionId, generation);
  sessionNotices.delete(currentSessionId);
  errorMessage = "";
  startThinkingTimer();
  resizeInput();
  renderSessions();
  render(true);
  return generation;
}

async function readGeneration(generation, content, images, retryOfMessageId, repair) {
  const { session_id, request_id, liveMessage } = generation;
  if (liveMessage) liveMessage.requestId = request_id;
  let received = 0;
  let leading = "", started = false;
  for (let attempt = 0; ; attempt++) {
    const payload = attempt ? { session_id, request_id, resume_from: received } :
      { session_id, request_id, content, images, retry_of_message_id: retryOfMessageId,
        ...(generation.editing && {edit_message: true}), ...(repair && {repair}) };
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
      generation.ready = true;
      if (session_id === currentSessionId) resizeInput();
      const { warning, notice, cancelled } = await readChatStream(response, data => {
        received++;
        if (data.web && liveMessage) {
          liveMessage.web = data.web;
          if (currentSessionId === session_id) {
            const index = messages.indexOf(liveMessage);
            const article = messageList.querySelector(`[data-message-index="${index}"]`);
            if (article) syncSearchPanel(article, data.web);
          }
        }
        let text = data.text;
        if (!text) return;
        // Some providers send whitespace several seconds before the first
        // visible token. Count each frame for resume, preserving exact offsets.
        if (!started) {
          leading += text;
          if (!text.trim()) return;
          started = true;
          text = leading;
          leading = "";
        }
        if (liveMessage) {
          if (currentSessionId === session_id) appendStreamText(liveMessage, text);
          else liveMessage.content += text;
        }
      });
      if (liveMessage) liveMessage.completed = !warning && !cancelled;
      return { notice: [notice, warning].filter(Boolean).join(""), cancelled };
    } catch (error) {
      if (!(error instanceof ConnectionLost)) throw error;
      if (attempt >= 3) throw new Error("流式连接中断，无法续传，请查看历史或重试。");
      await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

async function stopGeneration(generation) {
  generation.stopping = true;
  resizeInput();
  const { session_id, request_id } = generation;
  try {
    await request(`/api/chat/${encodeURIComponent(session_id)}/${request_id}/stop`, { method: "POST" });
  } catch (error) {
    generation.stopping = false;
    if (generations.get(currentSessionId) === generation) {
      resizeInput();
      quickStatus.textContent = error.message || "停止失败，请重试。";
    }
  }
}

async function readChatStream(response, onFrame) {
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
      onFrame(data);
    }
    if (done) break;
  }
  throw new ConnectionLost();
}

function createThinking() {
  const article = document.createElement("article");
  article.className = "message message-assistant message-thinking";
  const thinkingStartedAt = generations.get(currentSessionId)?.startedAt;
  const elapsed = thinkingStartedAt ? Math.max(0, Math.round((Date.now() - thinkingStartedAt) / 1000)) : 0;
  article.innerHTML = `
    <p class="message-role">AI</p>
    <div class="stream-waiting" role="status" aria-live="polite">
      <div class="waiting-row">
        <span class="waiting-breath" aria-hidden="true"><span></span></span>
        <span class="waiting-shimmer">正在思考</span>
        <span class="thinking-elapsed">· ${elapsed}s</span>
      </div>
      <p class="thinking-note">模型正在生成回答，中间推理不会直接展示。</p>
    </div>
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
  close.onclick = () => { sessionNotices.delete(currentSessionId); errorMessage = ""; render(true); };
  box.append(message, close);
  messageList.append(box);
}

function render(preserveExisting = false) {
  const loading = isLoading();
  const liveMessage = generations.get(currentSessionId)?.liveMessage;
  const previousScrollTop = conversation.scrollTop;
  if (loading && followConversationBottom && lastAutoScrollTop !== null &&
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
      (!previous.classList.contains("is-streaming") || !loading || message.id || message === liveMessage) &&
      !previous.classList.contains("message-thinking") &&
      previous.dataset.rawContent === message.content &&
      (previous.messageData?.web === message.web ||
        JSON.stringify(previous.messageData?.web) === JSON.stringify(message.web));
    const element = reusable ? previous :
      message === liveMessage && !message.content
        ? createThinking() : createMessage(message, message === liveMessage);
    if (element.classList.contains("message-thinking") && message.web?.search) {
      syncSearchPanel(element, message.web);
    }
    if (reusable) {
      if (element === live) element.streamCompleted = live.messageData.completed === true;
      element.messageData = message;
      updateMessageInfo(element, message);
      if ((!loading || message.id) && element.classList.contains("is-streaming")) {
        finishStream(element);
      }
      const retry = element.querySelector(".message-retry, .message-edit");
      if (retry) retry.disabled = !message.id || loading;
    }
    element.dataset.messageIndex = index;
    if (message.role === "user") element.id = `user-message-${index}`;
    return element;
  });
  const retained = new Set(elements);
  for (const article of previousArticles) {
    if (!retained.has(article)) {
      article.streamPacer?.destroy();
      article.querySelectorAll(".message-content > *").forEach(card => card.renderer?.destroy());
      article.querySelector(".message-content")?.dilRuntime?.destroy();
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
  emptyState.hidden = messages.length > 0 || Boolean(errorMessage) || loading;
  shell.classList.toggle("home", !emptyState.hidden);
  shell.classList.toggle("no-outline", !messages.some((message) => message.role === "user"));
  if (appliedSettings && quickModel.options.length) syncToolbar();
  if (loading && !messages.length) messageList.append(createThinking());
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

function renderStreamSnapshot(article, markdown) {
  const content = article.querySelector(".message-content");
  const streaming = article.classList.contains("is-streaming");
  if (!content || (streaming && markdown === article.dataset.renderedContent)) return;
  if (selectionWithin(content)) {
    article.dataset.pendingMarkdown = "true";
    return;
  }
  renderMarkdown(content, markdown, streaming, streaming || article.streamCompleted === true, streaming);
  syncStreamCursor(content, streaming);
  article.dataset.renderedContent = markdown;
  delete article.dataset.pendingMarkdown;
}

function updateStreamMarkdown(article) {
  const streaming = article.classList.contains("is-streaming");
  const markdown = streaming && article.streamPacer
    ? article.streamPacer.getDisplayedText()
    : article.messageData?.content;
  if (typeof markdown !== "string") return;
  renderStreamSnapshot(article, markdown);
}

function finishStream(article) {
  const content = article.querySelector(".message-content");
  const fullMarkdown = article.messageData?.content ?? "";
  const hadPending = article.streamPacer?.hasPending() ?? false;
  article.streamPacer?.flush();
  article.streamPacer?.destroy();
  article.streamPacer = null;
  article.classList.remove("is-streaming");

  if (content && !selectionWithin(content)) {
    if (hadPending && fullMarkdown !== article.dataset.renderedContent) {
      renderMarkdown(content, fullMarkdown, true, true, true);
      article.dataset.renderedContent = fullMarkdown;
    }
    renderMarkdown(content, fullMarkdown, false, article.streamCompleted === true, false);
    article.dataset.renderedContent = fullMarkdown;
    delete article.dataset.pendingMarkdown;
    fadeOutStreamCursor(content);
    window.setTimeout(() => {
      if (content.isConnected && !selectionWithin(content)) unwrapTokens(content, true);
    }, prefersReducedMotion() ? 0 : 280);
  } else if (content) {
    article.dataset.pendingMarkdown = "true";
    fadeOutStreamCursor(content);
  }

  if (!prefersReducedMotion()) {
    article.classList.add("is-stream-complete");
    window.setTimeout(() => article.classList.remove("is-stream-complete"), 420);
  }
}

function handoffThinkingIndicator(oldThinking, nextArticle) {
  const panel = oldThinking.querySelector(".web-results");
  if (panel) nextArticle.querySelector(".web-results")?.replaceWith(panel);
  nextArticle.classList.add("from-thinking");
  const waiting = oldThinking?.querySelector(".stream-waiting");
  if (!waiting || prefersReducedMotion()) return;
  waiting.classList.add("is-leaving");
  waiting.setAttribute("aria-hidden", "true");
  waiting.removeAttribute("role");
  waiting.removeAttribute("aria-live");
  nextArticle.classList.add("is-stream-handoff");
  nextArticle.append(waiting);
  const cleanup = () => {
    waiting.remove();
    nextArticle.classList.remove("is-stream-handoff");
  };
  waiting.addEventListener("animationend", (event) => {
    if (event.target === waiting) cleanup();
  });
  window.setTimeout(cleanup, 240);
}

document.addEventListener("selectionchange", () => {
  messageList.querySelectorAll('[data-pending-markdown="true"]').forEach(updateStreamMarkdown);
});

function appendStreamText(message, text) {
  if (followConversationBottom && lastAutoScrollTop !== null && conversation.scrollTop < lastAutoScrollTop - 4) {
    followConversationBottom = false;
    resumeFollowOnUserScroll = false;
  }
  const index = messages.indexOf(message);
  let article = messageList.querySelector(`[data-message-index="${index}"]`);
  if (!article || article.classList.contains("message-thinking")) {
    const previousThinking = article?.classList.contains("message-thinking") ? article : null;
    const replacement = createMessage(message, true);
    replacement.dataset.messageIndex = index;
    replacement.dataset.requestId = message.requestId;
    if (previousThinking) handoffThinkingIndicator(previousThinking, replacement);
    if (article) article.replaceWith(replacement);
    else messageList.append(replacement);
    article = replacement;
  }
  message.content += text;
  article.dataset.rawContent = message.content;
  if (!article.streamPacer) {
    article.streamPacer = createStreamPacer(article, {
      onRender(visibleMarkdown) {
        renderStreamSnapshot(article, visibleMarkdown);
      },
      onScroll() {
        if (followConversationBottom) {
          conversation.scrollTop = conversation.scrollHeight;
          lastAutoScrollTop = conversation.scrollTop;
        }
      },
    });
  }
  article.streamPacer.push(message.content);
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
  window.clearInterval(thinkingTimer);
  const thinkingStartedAt = generations.get(currentSessionId)?.startedAt;
  if (!thinkingStartedAt) return;
  thinkingTimer = window.setInterval(() => {
    const elapsed = messageList.querySelector(".message-thinking .thinking-elapsed");
    if (elapsed) elapsed.textContent = `· ${Math.max(0, Math.round((Date.now() - thinkingStartedAt) / 1000))}s`;
  }, 1000);
}

function renderSessions() {
  if (!sessions.length) {
    const empty = document.createElement("p");
    empty.className = "session-empty";
    empty.textContent = "还没有历史对话";
    sessionList.replaceChildren(empty);
    return;
  }
  sessionList.replaceChildren(...sessions.map(createSessionRow));
  requestAnimationFrame(checkHistoryScroll);
}

function createSessionRow(session) {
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
    const generating = generations.has(session.id);
    meta.textContent = generating ? "正在生成…" : `${session.message_count || 0} 条消息 · ${formatDate(session.updated_at)}`;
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
    remove.disabled = generating;
    if (generating) remove.title = "请先停止生成再删除会话";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `删除${session.title}`);
    remove.onclick = (event) => { event.stopPropagation(); deleteSession(session.id); };
    item.append(button, edit, remove);
    return item;
}

function checkHistoryScroll() {
  if (historyLoading || sessions.length >= sessionTotal || !sessionList.clientHeight) return;
  const remaining = sessionList.scrollHeight - sessionList.scrollTop - sessionList.clientHeight;
  if (remaining <= 200) void fetchHistoryPage(sessions.length);
}

sessionList.addEventListener("scroll", checkHistoryScroll, { passive: true });
new ResizeObserver(checkHistoryScroll).observe(sessionList);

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

let historyRequest = 0;
let historyLoading = false;
async function fetchHistoryPage(offset = 0) {
  const version = ++historyRequest;
  historyLoading = true;
  sessionList.querySelector(".history-retry")?.remove();
  try {
    const response = await fetch(`/api/sessions?offset=${offset}&limit=${historyPageSize}`);
    if (!response.ok) throw new Error("历史对话加载失败");
    const page = await response.json();
    if (version !== historyRequest) return;
    sessionTotal = Number(response.headers.get("X-Total-Count") ?? (offset + page.length));
    if (offset) {
      const known = new Set(sessions.map(session => session.id));
      const added = page.filter(session => !known.has(session.id));
      sessions.push(...added);
      sessionList.append(...added.map(createSessionRow));
      if (added.length) requestAnimationFrame(checkHistoryScroll);
      return;
    }
    const fresh = new Set(page.map(session => session.id));
    sessions = [...page, ...sessions.filter(session => !fresh.has(session.id))].slice(0, sessionTotal);
    const current = sessions.find(session => session.id === currentSessionId);
    if (current) currentTitle.textContent = current.title;
    renderSessions();
  } catch {
    if (version !== historyRequest) return;
    const retry = document.createElement("button");
    retry.className = "session-open history-retry";
    retry.textContent = "加载失败，点击重试";
    retry.onclick = () => void fetchHistoryPage(offset ? sessions.length : 0);
    if (!sessions.length) sessionList.replaceChildren();
    sessionList.append(retry);
  } finally {
    if (version === historyRequest) historyLoading = false;
  }
}

async function loadSessions() {
  await resetToHome();
  await fetchHistoryPage();
}

async function createSession() {
  const session = await request("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "新对话" }) });
  historyRequest++;
  historyLoading = false;
  sessionTotal++;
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
    await fetchHistoryPage();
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
  const generation = generations.get(currentSessionId);
  if (generation) {
    generation.draft = { content: input.value, images: pendingImages };
    generation.draftVersion = draftVersion;
  }
}

async function openSession(sessionId) {
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) return;
  const navigation = navigationQueue.catch(() => {}).then(async () => {
    if (sessionId === currentSessionId) return;
    isNavigating = true;
    input.disabled = true;
    try {
      await flushDraft();
      const generation = generations.get(sessionId);
      const [stored, draft] = generation ? [generation.messages, generation.draft] : await Promise.all([
        request(`/api/sessions/${sessionId}/messages`),
        request(`/api/sessions/${sessionId}/draft`),
      ]);
      currentSessionId = sessionId;
      currentTitle.textContent = sessions.find(item => item.id === sessionId)?.title || session.title;
      messages = stored;
      input.value = draft.content;
      pendingImages = draft.images;
      draftVersion = savedDraftVersion = generation?.draftVersion ?? 0;
      renderImagePreviews();
      resizeInput();
      activeUserMessageIndex = messages.findLastIndex((message) => message.role === "user");
      errorMessage = sessionNotices.get(sessionId) || "";
      startThinkingTimer();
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
  if (generations.has(sessionId) || preparing || isNavigating) return;
  const session = sessions.find((item) => item.id === sessionId);
  if (session && !window.confirm(`确定删除“${session.title}”吗？其中的消息也会被删除。`)) return;
  const wasCurrent = sessionId === currentSessionId;
  if (wasCurrent) await flushDraft();
  await request(`/api/sessions/${sessionId}`, { method: "DELETE" });
  historyRequest++;
  historyLoading = false;
  sessionTotal--;
  sessionNotices.delete(sessionId);
  sessions = sessions.filter((session) => session.id !== sessionId);
  if (wasCurrent) {
    currentSessionId = null;
    input.value = "";
    pendingImages = [];
    renderImagePreviews();
    resizeInput();
  }
  if (!sessions.length && wasCurrent) await resetToHome();
  else if (wasCurrent) await openSession(sessions[0].id);
  renderSessions();
}

function resizeInput() {
  const activeGeneration = generations.get(currentSessionId);
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  const stopping = activeGeneration?.stopping;
  const stopMode = Boolean(activeGeneration?.ready && !activeGeneration.finished);
  const label = stopMode ? (stopping ? "正在停止" : "停止生成") : "发送消息";
  sendButton.setAttribute("aria-label", label);
  sendButton.title = label;
  sendButton.classList.toggle("is-stop", stopMode);
  sendButton.disabled = stopMode ? stopping || isNavigating :
    (!input.value.trim() && !pendingImages.length) || isLoading() || switching || isNavigating;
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

async function prepareMessage() {
  preparing = true;
  input.disabled = true;
  resizeInput();
  // Navigation waits for the outgoing draft, then runs independently of the stream.
  navigationQueue = flushDraft();
  try {
    await navigationQueue;
    return true;
  } catch (error) {
    errorMessage = error.message || "草稿保存失败。";
    render();
    return false;
  } finally {
    preparing = false;
    input.disabled = false;
    resizeInput();
  }
}

async function runGeneration({ content = "", images = [], retryId = null, repair = null, blockIndex,
  live, editing = false, previous }) {
  const generation = beginGeneration(repair, live, editing);
  const { session_id, liveMessage } = generation;
  const path = `/api/sessions/${session_id}`;
  let notice = "";
  let cancelled = false;
  let stored;
  try {
    ({ notice, cancelled } = await readGeneration(generation, content, images, retryId, repair));
  } catch (error) {
    const detail = error.message || "暂时无法连接服务。";
    notice = liveMessage?.content ? { detail, partial: liveMessage.content } : detail;
  }
  generation.finished = true;
  if (currentSessionId === session_id) resizeInput();
  try {
    if (!repair || !cancelled) stored = await request(`${path}/messages`);
    if (notice && !retryId && !generation.ready) {
      const draft = await request(`${path}/draft`);
      if (currentSessionId === session_id && draftVersion === generation.submittedVersion) {
        input.value = draft.content;
        pendingImages = draft.images;
        renderImagePreviews();
      }
    }
  } catch (error) {
    notice ||= error.message || "无法同步会话记录。";
  }

  generations.delete(session_id);
  if (notice) sessionNotices.set(session_id, notice);
  if (currentSessionId === session_id) {
    errorMessage = notice;
    if (stored) messages = stored;
    else if (previous) messages = previous;
    else if (liveMessage && !liveMessage.content) messages.pop();
    startThinkingTimer();
    resizeInput();
    const target = retryId && (previous || generation.messages).find(message => message.id === retryId);
    const questionId = target?.reply_to ?? retryId;
    const index = !cancelled && stored && target
      ? stored.findLastIndex(message => previous && !editing ? message.id === retryId : message.reply_to === questionId &&
          (!repair || !generation.messages.some(previous => previous.id === message.id)))
      : -1;
    if (index >= 0) followConversationBottom = false;
    render(true);
    if (index >= 0) {
      const answer = messageList.children[index];
      const block = answer?.querySelector(".message-content")?.children[blockIndex];
      (block || answer)?.scrollIntoView({ block: "center" });
    }
  }
  renderSessions();
  await fetchHistoryPage();
}

async function sendMessage(event) {
  event?.preventDefault();
  const activeGeneration = generations.get(currentSessionId);
  if (isNavigating) return;
  if (activeGeneration?.ready && !activeGeneration.finished) {
    if (!activeGeneration.stopping) await stopGeneration(activeGeneration);
    return;
  }
  if ((!input.value.trim() && !pendingImages.length) || isLoading() || switching) return;
  if (!await prepareMessage()) return;
  const content = input.value;
  const images = pendingImages;
  activeUserMessageIndex = messages.length;
  messages.push({ role: "user", content: content.trim(), images }, { role: "assistant", content: "" });
  followConversationBottom = true;
  lastAutoScrollTop = null;
  input.value = "";
  pendingImages = [];
  renderImagePreviews();
  input.focus({ preventScroll: true });
  await runGeneration({ content, images });
}

messageList.addEventListener("render-recovered", event => {
  event.target.closest(".render-dil")?.querySelector(".repair-action")?.remove();
});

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
    if (!message.id || isLoading() || switching || isNavigating) {
      action.textContent = "请稍后重试";
      return;
    }
    const original = node.visualAnchor || node;
    const blockIndex = Array.from(original.parentElement.children).indexOf(original);
    const repair = {kind:node.blockKind, reason,
      start:utf16ToCodePoint(message.content, node.blockStart),
      ...(node.blockKind === "dil" && node.blockEnd != null
        ? { end: utf16ToCodePoint(message.content, node.blockEnd) }
        : {})};
    action.disabled = true;
    action.textContent = "正在修复…";
    try {
      await runGeneration({ retryId: message.id, repair, blockIndex });
    } finally {
      action.disabled = false;
      action.textContent = "修复组件";
    }
  };
  node.prepend(action);
});

function editMessage(article) {
  messageList.querySelector(".message-editor")?.remove();
  const message = article.messageData;
  const editor = document.createElement("div");
  editor.className = "message-editor";
  const field = document.createElement("textarea");
  field.setAttribute("aria-label", "编辑消息");
  field.value = message.content;
  const cancel = document.createElement("button");
  const send = document.createElement("button");
  cancel.type = send.type = "button";
  cancel.textContent = "取消";
  send.textContent = "发送";
  cancel.onclick = () => {
    editor.remove();
    article.querySelector(".message-edit").focus({preventScroll: true});
  };
  send.onclick = () => void retryMessage(message.id, field.value.trim());
  field.oninput = () => {
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
    send.disabled = !field.value.trim() && !message.images?.length;
  };
  field.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "Escape") cancel.click();
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send.click();
    }
  };
  editor.append(field);
  const hint = document.createElement("small");
  hint.textContent = "发送后将替换此后的对话";
  editor.append(hint, cancel, send);
  article.append(editor);
  field.oninput();
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

async function retryMessage(messageId, content) {
  if (!messageId || isLoading() || switching || isNavigating) return;
  if (!await prepareMessage()) return;
  const index = messages.findIndex(message => message.id === messageId);
  if (index < 0) return;
  const previous = messages;
  const editing = content !== undefined;
  const live = { role: "assistant", content: "" };
  followConversationBottom = false;
  if (editing) {
    activeUserMessageIndex = index;
    messages = [...previous.slice(0, index), { ...previous[index], content }, live];
  } else {
    messages = previous.slice();
    messages[index] = live;
  }
  await runGeneration({ retryId: messageId, previous, live, editing, content, images: previous[index].images || [] });
}

form.addEventListener("submit", sendMessage);
input.addEventListener("input", () => { resizeInput(); scheduleDraftSave(); });
input.addEventListener("paste", (event) => { void pasteImages(event); });
input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  if (isLoading()) return;
  event.preventDefault();
  void sendMessage();
});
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
    startThinkingTimer();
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

resetButton.onclick = () => { navDrawer.close(); void resetToHome().catch((error) => { errorMessage = error.message; render(); }); };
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
  renderProfileList();
  profilesDialog.showModal();
  profilesDialog.scrollTop = 0;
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
