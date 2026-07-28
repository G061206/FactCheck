import { runFactCheckDirect } from "./factcheck-core.js";
import {
  getByokSettingsView,
  getRuntimeSettings,
  initializeByokStorage,
  readCredentials,
  saveByokSettings
} from "./byok-storage.js";
import { detectSite, isSiteEnabled, normalizeSenderPageUrl } from "./runtime-policy.js";
import { DEFAULT_SETTINGS, FACTCHECK_MESSAGE } from "../shared/contracts.js";
import { testOpenAIConnection } from "../shared/providers/openai.js";
import { testBraveSearchConnection } from "../shared/providers/search.js";

const CACHE_PREFIX = "factcheckCache:";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_ALARM = "factcheck-prune-cache";
const AUTHORIZED_TABS_KEY = "factcheckAuthorizedTabs";
const TAB_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
const CHECK_COOLDOWN_MS = 1500;
const MAX_CACHE_ENTRIES = 50;
const MAX_TEXT_CHARS = 100_000;
const MAX_CONCURRENT_CHECKS = 3;
const OPTIONAL_SCRIPT_IDS = [
  "factcheck-weibo",
  "factcheck-x",
  "factcheck-medium",
  "factcheck-generic"
];
const activeChecks = new Map();
const recentChecks = new Map();

void bootstrap();

chrome.runtime.onInstalled.addListener(bootstrap);
chrome.runtime.onStartup.addListener(bootstrap);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CACHE_ALARM) {
    void pruneCacheEntries();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  abortTabCheck(tabId);
  void removeAuthorizedTab(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" || changeInfo.url) {
    abortTabCheck(tabId);
    void removeAuthorizedTab(tabId);
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !normalizeSenderPageUrl(tab.url)) {
    return;
  }

  await authorizeTab(tab.id, tab.url);
  try {
    await chrome.tabs.sendMessage(tab.id, { type: FACTCHECK_MESSAGE.TOGGLE });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [
          "src/content/zhihu-extractor.js",
          "src/content/content.js"
        ]
      });
      await chrome.tabs.sendMessage(tab.id, { type: FACTCHECK_MESSAGE.TOGGLE });
    } catch {
      // Restricted browser pages cannot be scripted.
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  let operation = null;
  if (
    message?.type === FACTCHECK_MESSAGE.GET_PUBLIC_SETTINGS &&
    isTrustedContentSender(sender)
  ) {
    operation = getPublicSettings().then((settings) => ({ ok: true, settings }));
  } else if (
    message?.type === FACTCHECK_MESSAGE.UPDATE_BALL_POSITION &&
    isTrustedContentSender(sender)
  ) {
    operation = updateBallPosition(message.payload).then(() => ({ ok: true }));
  } else if (
    message?.type === FACTCHECK_MESSAGE.CHECK &&
    isTrustedContentSender(sender)
  ) {
    operation = handleCheck(message.payload, sender).then((result) => ({ ok: true, ...result }));
  } else if (
    message?.type === FACTCHECK_MESSAGE.GET_BYOK_SETTINGS &&
    isTrustedExtensionPageSender(sender)
  ) {
    operation = getByokSettingsView().then((view) => ({ ok: true, ...view }));
  } else if (
    message?.type === FACTCHECK_MESSAGE.SAVE_BYOK_SETTINGS &&
    isTrustedExtensionPageSender(sender)
  ) {
    operation = handleSaveByokSettings(message.payload).then((view) => ({ ok: true, ...view }));
  } else if (
    message?.type === FACTCHECK_MESSAGE.TEST_BYOK_CONNECTIONS &&
    isTrustedExtensionPageSender(sender)
  ) {
    operation = handleTestByokConnections(message.payload).then((results) => ({ ok: true, results }));
  } else {
    return false;
  }

  operation
    .then((result) => sendResponse(result))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: toPublicError(error)
      });
    });

  return true;
});

async function bootstrap() {
  await restrictStorageAccess();
  await initializeByokStorage();
  await pruneCacheEntries();
  await chrome.alarms.create(CACHE_ALARM, { periodInMinutes: 60 });
  await syncOptionalContentScripts();
}

async function handleCheck(payload, sender) {
  const tabId = Number(sender?.tab?.id);
  const text = String(payload?.text || "").trim();
  if (text.length < 8) {
    throw codedError("NO_TEXT_SELECTED", "请选择一段更完整的文字后重试。");
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw codedError("TEXT_TOO_LONG", "待核验文本过长。");
  }

  const senderPageUrl = normalizeSenderPageUrl(sender?.tab?.url);
  const site = detectSite(sender?.tab?.url);
  if (!senderPageUrl || !site || !Number.isInteger(tabId)) {
    throw codedError("UNTRUSTED_SENDER", "无法确认消息来源页面。");
  }

  const settings = await getRuntimeSettings();
  if (!isSiteEnabled(site, settings) && !(await isTabAuthorized(tabId, sender.tab.url))) {
    throw codedError("SITE_NOT_ENABLED", "当前站点未启用。请从工具栏主动打开，或在设置页授权该站点。");
  }
  if (activeChecks.has(tabId)) {
    throw codedError("CHECK_IN_PROGRESS", "当前页面已有核验任务正在运行。");
  }
  if (activeChecks.size >= MAX_CONCURRENT_CHECKS) {
    throw codedError("TOO_MANY_REQUESTS", "同时运行的核验任务过多，请稍后重试。");
  }
  if (Date.now() - Number(recentChecks.get(tabId) || 0) < CHECK_COOLDOWN_MS) {
    throw codedError("TOO_MANY_REQUESTS", "请求过于频繁，请稍后重试。");
  }

  const provider = sanitizeProvider(settings.aiProvider);
  if (!provider.apiKey) {
    throw codedError("CONFIG_REQUIRED", "请先在扩展设置页填写模型 API Key。");
  }

  const controller = new AbortController();
  activeChecks.set(tabId, controller);
  recentChecks.set(tabId, Date.now());
  try {
    return await executeCheck({
      payload,
      sender,
      senderPageUrl,
      site,
      text,
      provider,
      settings,
      signal: controller.signal
    });
  } finally {
    if (activeChecks.get(tabId) === controller) {
      activeChecks.delete(tabId);
    }
  }
}

async function executeCheck({ payload, sender, senderPageUrl, site, text, provider, settings, signal }) {
  const textHash = await sha256(
    `${provider.type}:${provider.model || ""}:${provider.baseUrl || ""}\n` +
    `${provider.apiKey}\n${provider.braveSearchApiKey}\n${senderPageUrl}\n${text}`
  );
  const cacheKey = `${CACHE_PREFIX}${textHash}`;

  if (settings.saveHistory) {
    await pruneCacheEntries();
    const cached = await chrome.storage.local.get(cacheKey);
    const cachedValue = cached[cacheKey];
    if (cachedValue && Date.now() - cachedValue.savedAt < CACHE_TTL_MS) {
      await sendProgress(sender, payload.requestId, {
        stage: "prepare",
        status: "completed",
        detail: "已命中本地缓存。"
      });
      await sendProgress(sender, payload.requestId, {
        stage: "report",
        status: "completed",
        detail: "缓存报告已就绪。"
      });
      return { report: cachedValue.report, fromCache: true };
    }
  } else {
    await clearCacheEntries();
  }

  const body = await runFactCheckDirect({
    pageTitle: payload.pageTitle || "",
    pageUrl: senderPageUrl,
    site,
    text,
    locale: payload.locale || "zh-CN",
    mode: payload.mode || "balanced",
    provider
  }, {
    signal,
    onProgress: (progress) => sendProgress(sender, payload.requestId, progress)
  });

  if (signal.aborted) {
    throw codedError("REQUEST_ABORTED", "页面已关闭或跳转，核验任务已取消。");
  }
  if (!body?.report) {
    throw codedError("MODEL_ERROR", "核验流程未返回报告。");
  }

  const latestSettings = await getRuntimeSettings();
  if (latestSettings.saveHistory) {
    await saveCache(cacheKey, body.report);
  } else {
    await clearCacheEntries();
  }
  return { report: body.report, fromCache: false };
}

async function handleSaveByokSettings(payload) {
  const view = await saveByokSettings(payload);
  if (!view.settings.saveHistory) {
    await clearCacheEntries();
  }
  await syncOptionalContentScripts(view.settings);
  return view;
}

async function handleTestByokConnections(payload = {}) {
  const stored = await readCredentials();
  const providerInput = payload.provider || {};
  const targets = new Set(Array.isArray(payload.targets) ? payload.targets : ["model", "search"]);
  const provider = sanitizeProvider({
    openaiApiKey: providerInput.clearOpenaiApiKey
      ? ""
      : (providerInput.openaiApiKey || stored.openaiApiKey),
    openaiBaseUrl: providerInput.openaiBaseUrl,
    openaiModel: providerInput.openaiModel,
    braveSearchApiKey: providerInput.clearBraveSearchApiKey
      ? ""
      : (providerInput.braveSearchApiKey || stored.braveSearchApiKey)
  });
  const [model, search] = await Promise.all([
    targets.has("model")
      ? settleConnectionTest(() => testOpenAIConnection(provider))
      : Promise.resolve({ status: "skipped", message: "本次未测试模型。" }),
    targets.has("search") && provider.braveSearchApiKey
      ? settleConnectionTest(() => testBraveSearchConnection(provider.braveSearchApiKey))
      : Promise.resolve({
          status: "skipped",
          message: targets.has("search") ? "未配置 Brave Search Key。" : "本次未测试搜索。"
        })
  ]);
  return { model, search };
}

async function settleConnectionTest(run) {
  const startedAt = performance.now();
  try {
    const detail = await run();
    return {
      status: "success",
      detail,
      durationMs: Math.round(performance.now() - startedAt),
      checkedAt: new Date().toISOString()
    };
  } catch (error) {
    const publicError = toPublicError(error);
    return {
      status: "error",
      ...publicError,
      durationMs: Math.round(performance.now() - startedAt),
      checkedAt: new Date().toISOString()
    };
  }
}

async function getPublicSettings() {
  const { settings } = await getByokSettingsView();
  return {
    enabledSites: settings.enabledSites,
    ballPosition: settings.ballPosition
  };
}

async function updateBallPosition(payload = {}) {
  const left = Number(payload.left);
  const top = Number(payload.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    throw codedError("BAD_POSITION", "悬浮球位置无效。");
  }
  const view = await getByokSettingsView();
  await saveByokSettings({
    settings: {
      ...view.settings,
      ballPosition: {
        left: Math.round(Math.min(Math.max(left, 0), 100_000)),
        top: Math.round(Math.min(Math.max(top, 0), 100_000))
      }
    }
  });
}

async function syncOptionalContentScripts(preloadedSettings) {
  const settings = preloadedSettings || (await getByokSettingsView()).settings;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: OPTIONAL_SCRIPT_IDS
    });
    const existingIds = existing.map((script) => script.id);
    if (existingIds.length) {
      await chrome.scripting.unregisterContentScripts({ ids: existingIds });
    }
  } catch {
    // Dynamic registration is best-effort on older Chromium versions.
  }

  const registrations = [];
  if (settings.enabledSites.generic && await hasOrigins(["https://*/*", "http://*/*"])) {
    registrations.push(buildContentScriptRegistration("factcheck-generic", ["https://*/*", "http://*/*"]));
  } else {
    const sitePatterns = [
      ["weibo", "factcheck-weibo", ["https://weibo.com/*"]],
      ["x", "factcheck-x", ["https://x.com/*"]],
      ["medium", "factcheck-medium", ["https://medium.com/*"]]
    ];
    for (const [site, id, matches] of sitePatterns) {
      if (settings.enabledSites[site] && await hasOrigins(matches)) {
        registrations.push(buildContentScriptRegistration(id, matches));
      }
    }
  }
  if (registrations.length) {
    await chrome.scripting.registerContentScripts(registrations);
  }
}

function buildContentScriptRegistration(id, matches) {
  return {
    id,
    matches,
    js: ["src/content/zhihu-extractor.js", "src/content/content.js"],
    runAt: "document_idle",
    allFrames: false,
    persistAcrossSessions: true
  };
}

async function hasOrigins(origins) {
  return chrome.permissions.contains({ origins });
}

async function authorizeTab(tabId, url) {
  const normalizedUrl = normalizeSenderPageUrl(url);
  if (!normalizedUrl) return;
  const stored = await chrome.storage.session.get({ [AUTHORIZED_TABS_KEY]: {} });
  const now = Date.now();
  const authorizations = pruneAuthorizations(stored[AUTHORIZED_TABS_KEY], now);
  authorizations[String(tabId)] = {
    url: normalizedUrl,
    expiresAt: now + TAB_AUTHORIZATION_TTL_MS
  };
  await chrome.storage.session.set({ [AUTHORIZED_TABS_KEY]: authorizations });
}

async function isTabAuthorized(tabId, url) {
  const stored = await chrome.storage.session.get({ [AUTHORIZED_TABS_KEY]: {} });
  const now = Date.now();
  const authorizations = pruneAuthorizations(stored[AUTHORIZED_TABS_KEY], now);
  await chrome.storage.session.set({ [AUTHORIZED_TABS_KEY]: authorizations });
  const authorization = authorizations[String(tabId)];
  return authorization?.url === normalizeSenderPageUrl(url);
}

async function removeAuthorizedTab(tabId) {
  const stored = await chrome.storage.session.get({ [AUTHORIZED_TABS_KEY]: {} });
  const authorizations = { ...(stored[AUTHORIZED_TABS_KEY] || {}) };
  delete authorizations[String(tabId)];
  await chrome.storage.session.set({ [AUTHORIZED_TABS_KEY]: authorizations });
}

function pruneAuthorizations(value, now) {
  return Object.fromEntries(
    Object.entries(value || {}).filter(([, item]) =>
      item?.url && Number(item.expiresAt) > now
    )
  );
}

function abortTabCheck(tabId) {
  activeChecks.get(tabId)?.abort();
  activeChecks.delete(tabId);
  recentChecks.delete(tabId);
}

async function saveCache(cacheKey, report) {
  await chrome.storage.local.set({
    [cacheKey]: {
      savedAt: Date.now(),
      report
    }
  });
  await pruneCacheEntries();
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((item) => item.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeProvider(providerSettings = {}) {
  return {
    type: "openaiApiKey",
    apiKey: sanitizeHeaderValue(providerSettings.openaiApiKey),
    baseUrl: String(
      providerSettings.openaiBaseUrl ||
      DEFAULT_SETTINGS.aiProvider.openaiBaseUrl
    ).trim(),
    model: String(
      providerSettings.openaiModel ||
      DEFAULT_SETTINGS.aiProvider.openaiModel
    ).trim().slice(0, 200),
    braveSearchApiKey: sanitizeHeaderValue(providerSettings.braveSearchApiKey)
  };
}

async function restrictStorageAccess() {
  for (const area of [chrome.storage.local, chrome.storage.session]) {
    try {
      await area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    } catch {
      // Older Chromium versions may not support setAccessLevel.
    }
  }
}

async function pruneCacheEntries() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const entries = Object.entries(all)
    .filter(([key]) => key.startsWith(CACHE_PREFIX))
    .map(([key, value]) => ({
      key,
      savedAt: Number(value?.savedAt || 0)
    }))
    .sort((a, b) => b.savedAt - a.savedAt);
  const keysToRemove = entries
    .filter((entry, index) => now - entry.savedAt >= CACHE_TTL_MS || index >= MAX_CACHE_ENTRIES)
    .map((entry) => entry.key);
  if (keysToRemove.length) {
    await chrome.storage.local.remove(keysToRemove);
  }
}

async function clearCacheEntries() {
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((key) => key.startsWith(CACHE_PREFIX));
  if (cacheKeys.length) {
    await chrome.storage.local.remove(cacheKeys);
  }
}

function isTrustedContentSender(sender) {
  return sender?.id === chrome.runtime.id &&
    sender?.frameId === 0 &&
    Number.isInteger(sender?.tab?.id) &&
    Boolean(normalizeSenderPageUrl(sender?.tab?.url));
}

function isTrustedExtensionPageSender(sender) {
  const prefix = `chrome-extension://${chrome.runtime.id}/`;
  return sender?.id === chrome.runtime.id &&
    !sender?.tab &&
    String(sender?.url || "").startsWith(prefix);
}

function sanitizeHeaderValue(value) {
  return String(value || "").replace(/[\r\n]/g, "").trim().slice(0, 4096);
}

async function sendProgress(sender, requestId, progress) {
  if (!sender?.tab?.id || !requestId) {
    return;
  }
  try {
    await chrome.tabs.sendMessage(sender.tab.id, {
      type: FACTCHECK_MESSAGE.PROGRESS,
      payload: {
        requestId,
        ...progress
      }
    });
  } catch {
    // Content scripts can disappear during navigation; progress is best-effort.
  }
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function toPublicError(error) {
  const code = String(error?.code || "NETWORK_ERROR");
  const messages = {
    NO_TEXT_SELECTED: "请选择一段更完整的文字后重试。",
    TEXT_TOO_LONG: "待核验文本过长。",
    UNTRUSTED_SENDER: "无法确认请求来源。",
    SITE_NOT_ENABLED: "当前站点未启用。请从工具栏主动打开，或在设置页授权该站点。",
    CHECK_IN_PROGRESS: "当前页面已有核验任务正在运行。",
    TOO_MANY_REQUESTS: "请求过于频繁，请稍后重试。",
    CONFIG_REQUIRED: "请先配置模型 API Key。",
    INVALID_PROVIDER_URL: "模型 Base URL 无效。",
    PROVIDER_AUTH_FAILED: "模型鉴权失败，请检查 API Key。",
    PROVIDER_NOT_FOUND: "模型或接口地址不存在。",
    PROVIDER_QUOTA_EXCEEDED: "模型额度不足或请求频率受限。",
    PROVIDER_TIMEOUT: "模型响应超时。",
    PROVIDER_RESPONSE_INVALID: "模型返回格式不符合要求。",
    PROVIDER_ERROR: "模型服务拒绝了请求，请检查配置、额度和网络。",
    SEARCH_AUTH_FAILED: "Brave Search 鉴权失败，请检查 API Key。",
    SEARCH_QUOTA_EXCEEDED: "Brave Search 额度不足或请求频率受限。",
    SEARCH_TIMEOUT: "Brave Search 响应超时。",
    SEARCH_ERROR: "Brave Search 服务拒绝了请求，请检查配置、额度和网络。",
    REQUEST_ABORTED: "页面已关闭或跳转，核验任务已取消。",
    BAD_POSITION: "悬浮球位置无效。"
  };
  return {
    code,
    message: messages[code] || "服务暂时不可用，请检查配置和网络后重试。"
  };
}
