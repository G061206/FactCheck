import { runFactCheckDirect } from "./factcheck-core.js";
import { DEFAULT_SETTINGS, FACTCHECK_MESSAGE } from "../shared/contracts.js";

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get("factcheckSettings");
  if (!existing.factcheckSettings) {
    await chrome.storage.local.set({ factcheckSettings: DEFAULT_SETTINGS });
  }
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
  if (message?.type !== FACTCHECK_MESSAGE.CHECK) {
    return false;
  }

  handleCheck(message.payload, sender)
    .then((result) => sendResponse({ ok: true, ...result }))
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
  if (!payload?.text || payload.text.trim().length < 8) {
    const error = new Error("请选择一段更完整的文字后重试。");
    error.code = "NO_TEXT_SELECTED";
    throw error;
  }

  const settings = await getSettings();
  const provider = sanitizeProvider(settings.aiProvider);
  if (!provider.apiKey) {
    const error = new Error("请先在扩展设置页填写 LLM Provider API Key。");
    error.code = "CONFIG_REQUIRED";
    throw error;
  }
  const textHash = await sha256(`${provider.type}:${provider.model || ""}:${provider.baseUrl || ""}\n${payload.pageUrl || sender?.tab?.url || ""}\n${payload.text}`);
  const cacheKey = `factcheckCache:${textHash}`;

  if (settings.saveHistory) {
    const cached = await chrome.storage.local.get(cacheKey);
    const cachedValue = cached[cacheKey];
    if (cachedValue && Date.now() - cachedValue.savedAt < 6 * 60 * 60 * 1000) {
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
  }

  const body = await runFactCheckDirect({
    pageTitle: payload.pageTitle || "",
    pageUrl: payload.pageUrl || sender?.tab?.url || "",
    site: payload.site || "generic",
    text: payload.text,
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

  if (settings.saveHistory) {
    await saveCache(cacheKey, body.report);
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
    apiKey: String(providerSettings.openaiApiKey || "").trim(),
    baseUrl: String(providerSettings.openaiBaseUrl || DEFAULT_SETTINGS.aiProvider.openaiBaseUrl).trim(),
    model: String(providerSettings.openaiModel || DEFAULT_SETTINGS.aiProvider.openaiModel).trim(),
    braveSearchApiKey: String(providerSettings.braveSearchApiKey || "").trim()
  };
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
