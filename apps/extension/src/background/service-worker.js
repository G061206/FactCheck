import { runFactCheckDirect } from "./factcheck-core.js";
import { DEFAULT_SETTINGS, FACTCHECK_MESSAGE } from "../shared/contracts.js";

const CACHE_PREFIX = "factcheckCache:";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;
const MAX_TEXT_CHARS = 100_000;

void restrictStorageAccess();

chrome.runtime.onInstalled.addListener(async () => {
  await restrictStorageAccess();
  const existing = await chrome.storage.local.get("factcheckSettings");
  if (!existing.factcheckSettings) {
    await chrome.storage.local.set({ factcheckSettings: DEFAULT_SETTINGS });
  }
  await pruneCacheEntries();
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !tab.url || tab.url.startsWith("chrome://")) {
    return;
  }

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
    } catch (error) {
      console.warn("Unable to inject factcheck content script.", error);
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedSender(sender)) {
    return false;
  }

  let operation = null;
  if (message?.type === FACTCHECK_MESSAGE.GET_PUBLIC_SETTINGS) {
    operation = getPublicSettings().then((settings) => ({ ok: true, settings }));
  } else if (message?.type === FACTCHECK_MESSAGE.UPDATE_BALL_POSITION) {
    operation = updateBallPosition(message.payload).then(() => ({ ok: true }));
  } else if (message?.type === FACTCHECK_MESSAGE.CHECK) {
    operation = handleCheck(message.payload, sender).then((result) => ({ ok: true, ...result }));
  } else {
    return false;
  }

  operation
    .then((result) => sendResponse(result))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: {
          code: error.code || "NETWORK_ERROR",
          message: error.message || "核验服务暂时不可用"
        }
      });
    });

  return true;
});

async function handleCheck(payload, sender) {
  const text = String(payload?.text || "").trim();
  if (text.length < 8) {
    const error = new Error("请选择一段更完整的文字后重试。");
    error.code = "NO_TEXT_SELECTED";
    throw error;
  }
  if (text.length > MAX_TEXT_CHARS) {
    const error = new Error("待核验文本过长。");
    error.code = "TEXT_TOO_LONG";
    throw error;
  }

  const senderPageUrl = normalizeSenderPageUrl(sender?.tab?.url);
  if (!senderPageUrl) {
    const error = new Error("无法确认消息来源页面。");
    error.code = "UNTRUSTED_SENDER";
    throw error;
  }

  const settings = await getSettings();
  const provider = sanitizeProvider(settings.aiProvider);
  if (!provider.apiKey) {
    const error = new Error("请先在扩展设置页填写 LLM Provider API Key。");
    error.code = "CONFIG_REQUIRED";
    throw error;
  }
  const textHash = await sha256(
    `${provider.type}:${provider.model || ""}:${provider.baseUrl || ""}\n` +
    `${provider.apiKey}\n${provider.braveSearchApiKey}\n${senderPageUrl}\n${text}`
  );
  const cacheKey = `factcheckCache:${textHash}`;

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
        status: "active",
        detail: "正在读取缓存报告。"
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
    site: payload.site || "generic",
    text,
    locale: payload.locale || "zh-CN",
    mode: payload.mode || "balanced",
    provider
  }, {
    onProgress: (progress) => sendProgress(sender, payload.requestId, progress)
  });

  if (!body?.report) {
    const error = new Error("核验流程未返回报告。");
    error.code = "MODEL_ERROR";
    throw error;
  }

  const latestSettings = await getSettings();
  if (latestSettings.saveHistory) {
    await saveCache(cacheKey, body.report);
  } else {
    await clearCacheEntries();
  }

  return { report: body.report, fromCache: false };
}

async function getSettings() {
  const result = await chrome.storage.local.get({ factcheckSettings: DEFAULT_SETTINGS });
  return {
    ...DEFAULT_SETTINGS,
    ...result.factcheckSettings,
    aiProvider: {
      ...DEFAULT_SETTINGS.aiProvider,
      ...(result.factcheckSettings?.aiProvider || {})
    }
  };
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
    baseUrl: validateProviderBaseUrl(
      providerSettings.openaiBaseUrl || DEFAULT_SETTINGS.aiProvider.openaiBaseUrl
    ),
    model: String(providerSettings.openaiModel || DEFAULT_SETTINGS.aiProvider.openaiModel).trim().slice(0, 200),
    braveSearchApiKey: sanitizeHeaderValue(providerSettings.braveSearchApiKey)
  };
}

async function getPublicSettings() {
  const settings = await getSettings();
  return {
    enabledSites: settings.enabledSites,
    ballPosition: settings.ballPosition
  };
}

async function updateBallPosition(payload = {}) {
  const left = Number(payload.left);
  const top = Number(payload.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    const error = new Error("悬浮球位置无效。");
    error.code = "BAD_POSITION";
    throw error;
  }

  const settings = await getSettings();
  await chrome.storage.local.set({
    factcheckSettings: {
      ...settings,
      ballPosition: {
        left: Math.round(Math.min(Math.max(left, 0), 100_000)),
        top: Math.round(Math.min(Math.max(top, 0), 100_000))
      }
    }
  });
}

async function restrictStorageAccess() {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    // Chrome 101 and earlier do not support setAccessLevel.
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

function isTrustedSender(sender) {
  return sender?.id === chrome.runtime.id;
}

function normalizeSenderPageUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

function validateProviderBaseUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    const isLoopbackHttp = url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !isLoopbackHttp) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error("unsafe provider URL");
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    const error = new Error("模型 Base URL 必须使用 HTTPS；仅本机开发地址可使用 HTTP。");
    error.code = "INVALID_PROVIDER_URL";
    throw error;
  }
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
