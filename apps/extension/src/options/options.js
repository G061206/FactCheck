import { DEFAULT_SETTINGS, FACTCHECK_MESSAGE, PROVIDER_PRESETS } from "../shared/contracts.js";
import {
  getObsoleteOrigins,
  getRequiredOrigins,
  providerOriginPattern,
  SITE_ORIGINS
} from "./byok-permissions.js";

const saveHistory = document.querySelector("#saveHistory");
const status = document.querySelector("#status");
const saveButton = document.querySelector("#save");
const testModelButton = document.querySelector("#testModel");
const testSearchButton = document.querySelector("#testSearch");
const modelTestStatus = document.querySelector("#modelTestStatus");
const searchTestStatus = document.querySelector("#searchTestStatus");
const settingsPage = document.querySelector("#settingsPage");
const baseUrlError = document.querySelector("#baseUrlError");
const providerPreset = document.querySelector("#providerPreset");
const openaiApiKey = document.querySelector("#openaiApiKey");
const openaiBaseUrl = document.querySelector("#openaiBaseUrl");
const openaiModel = document.querySelector("#openaiModel");
const braveSearchApiKey = document.querySelector("#braveSearchApiKey");
const credentialPersistence = document.querySelector("#credentialPersistence");
const persistenceHelp = document.querySelector("#persistenceHelp");
const modelKeyStatus = document.querySelector("#modelKeyStatus");
const searchKeyStatus = document.querySelector("#searchKeyStatus");
const permissionStatus = document.querySelector("#permissionStatus");
const clearOpenaiButton = document.querySelector("#clearOpenaiApiKey");
const clearBraveButton = document.querySelector("#clearBraveSearchApiKey");
const siteInputs = [...document.querySelectorAll("[data-site]")];

let credentialState = {
  persistence: "session",
  hasOpenaiApiKey: false,
  hasBraveSearchApiKey: false
};
let loadedSettings = null;
let clearOpenaiApiKey = false;
let clearBraveSearchApiKey = false;
let isApplyingProviderPreset = false;

void load();

saveButton.addEventListener("click", save);
testModelButton.addEventListener("click", () => testConnections("model"));
testSearchButton.addEventListener("click", () => testConnections("search"));
providerPreset.addEventListener("change", applySelectedProviderPreset);
openaiBaseUrl.addEventListener("input", updateProviderPresetFromFields);
openaiModel.addEventListener("input", updateProviderPresetFromFields);
openaiApiKey.addEventListener("input", () => {
  if (openaiApiKey.value.trim()) clearOpenaiApiKey = false;
  renderCredentialStatus();
  markTestsStale();
});
braveSearchApiKey.addEventListener("input", () => {
  if (braveSearchApiKey.value.trim()) clearBraveSearchApiKey = false;
  renderCredentialStatus();
  markTestsStale();
});
credentialPersistence.addEventListener("change", renderPersistenceHelp);
clearOpenaiButton.addEventListener("click", () => {
  openaiApiKey.value = "";
  clearOpenaiApiKey = !clearOpenaiApiKey;
  clearOpenaiButton.textContent = clearOpenaiApiKey ? "撤销" : "移除";
  renderCredentialStatus();
  markTestsStale();
  openaiApiKey.focus();
});
clearBraveButton.addEventListener("click", () => {
  braveSearchApiKey.value = "";
  clearBraveSearchApiKey = !clearBraveSearchApiKey;
  clearBraveButton.textContent = clearBraveSearchApiKey ? "撤销" : "移除";
  renderCredentialStatus();
  markTestsStale();
  braveSearchApiKey.focus();
});
for (const input of [providerPreset, openaiBaseUrl, openaiModel]) {
  input.addEventListener("input", markTestsStale);
  input.addEventListener("change", markTestsStale);
}

async function load() {
  setBusy(true);
  try {
    const response = await chrome.runtime.sendMessage({
      type: FACTCHECK_MESSAGE.GET_BYOK_SETTINGS
    });
    if (!response?.ok) {
      throw response?.error || new Error("无法读取设置。");
    }
    applyLoadedView(response);
    status.textContent = "";
  } catch {
    status.textContent = "无法读取设置，请重新加载扩展后重试。";
  } finally {
    setBusy(false);
  }
}

function applyLoadedView(view) {
  const settings = {
    ...DEFAULT_SETTINGS,
    ...(view.settings || {}),
    aiProvider: {
      ...DEFAULT_SETTINGS.aiProvider,
      ...(view.settings?.aiProvider || {})
    },
    enabledSites: {
      ...DEFAULT_SETTINGS.enabledSites,
      ...(view.settings?.enabledSites || {})
    }
  };
  loadedSettings = settings;
  credentialState = {
    ...credentialState,
    ...(view.credentialStatus || {})
  };
  saveHistory.checked = settings.saveHistory;
  providerPreset.value = resolveProviderPreset(settings.aiProvider);
  openaiBaseUrl.value = settings.aiProvider.openaiBaseUrl;
  openaiModel.value = settings.aiProvider.openaiModel;
  credentialPersistence.value = settings.credentialPersistence || credentialState.persistence || "session";
  openaiApiKey.value = "";
  braveSearchApiKey.value = "";
  clearOpenaiApiKey = false;
  clearBraveSearchApiKey = false;
  clearOpenaiButton.textContent = "移除";
  clearBraveButton.textContent = "移除";
  for (const input of siteInputs) {
    input.checked = Boolean(settings.enabledSites[input.dataset.site]);
  }
  renderCredentialStatus();
  renderPersistenceHelp();
  void updatePermissionStatus();
}

async function save() {
  const settings = collectSettings();
  if (!settings) return;
  const nextCredentialState = predictCredentialState();
  const previousOrigins = loadedSettings
    ? getRequiredOrigins({
        baseUrl: loadedSettings.aiProvider.openaiBaseUrl,
        needsModel: credentialState.hasOpenaiApiKey,
        needsSearch: credentialState.hasBraveSearchApiKey,
        enabledSites: loadedSettings.enabledSites
      })
    : [];

  setBusy(true);
  status.textContent = "正在申请当前配置所需权限…";
  try {
    const permissionWarnings = await requestSavePermissions(settings, nextCredentialState);
    const grantedNextOrigins = getRequiredOrigins({
      baseUrl: settings.aiProvider.openaiBaseUrl,
      needsModel: nextCredentialState.hasOpenaiApiKey,
      needsSearch: nextCredentialState.hasBraveSearchApiKey,
      enabledSites: settings.enabledSites
    });
    status.textContent = "权限已处理，正在保存设置…";
    const response = await chrome.runtime.sendMessage({
      type: FACTCHECK_MESSAGE.SAVE_BYOK_SETTINGS,
      payload: {
        settings,
        credentials: {
          openaiApiKey: openaiApiKey.value.trim(),
          braveSearchApiKey: braveSearchApiKey.value.trim(),
          clearOpenaiApiKey,
          clearBraveSearchApiKey
        }
      }
    });
    if (!response?.ok) {
      throw response?.error || new Error("保存失败。");
    }
    applyLoadedView(response);
    const obsoleteOrigins = getObsoleteOrigins(previousOrigins, grantedNextOrigins);
    if (obsoleteOrigins.length) {
      try {
        await chrome.permissions.remove({ origins: obsoleteOrigins });
        if (obsoleteOrigins.some((origin) => origin === "https://*/*" || origin === "http://*/*")) {
          const preciseRestored = await requestOrigins(grantedNextOrigins);
          if (!preciseRestored) {
            permissionWarnings.push("通用网站权限已撤销；请再次保存以补齐精确 API 权限。");
          }
        }
      } catch {
        permissionWarnings.push("设置已生效，但部分旧权限未能自动撤销，可在浏览器扩展权限页处理。");
      }
    }
    status.textContent = permissionWarnings.length
      ? `设置已保存。${permissionWarnings.join(" ")}`
      : "设置已保存，当前配置可继续测试或使用。";
  } catch (error) {
    status.textContent = formatError(error, "保存失败，请检查权限和配置。");
  } finally {
    setBusy(false);
  }
}

async function testConnections(target) {
  const settings = collectSettings();
  if (!settings) return;
  const nextCredentialState = predictCredentialState();
  if (target === "model" && !nextCredentialState.hasOpenaiApiKey) {
    status.textContent = "请先输入模型 API Key，或保存一个已有 Key。";
    openaiApiKey.focus();
    return;
  }
  if (target === "search" && !nextCredentialState.hasBraveSearchApiKey) {
    status.textContent = "请先输入 Brave Search API Key，或保存一个已有 Key。";
    braveSearchApiKey.focus();
    return;
  }
  const origins = getRequiredOrigins({
    baseUrl: settings.aiProvider.openaiBaseUrl,
    needsModel: target === "model",
    needsSearch: target === "search"
  });

  setBusy(true);
  const targetStatus = target === "model" ? modelTestStatus : searchTestStatus;
  targetStatus.className = "connection-status";
  targetStatus.textContent = target === "model" ? "正在测试当前模型配置…" : "正在测试当前搜索 Key…";
  status.textContent = "空 Key 输入框会使用已保存的 Key；URL 和模型使用当前表单值。";
  try {
    if (!(await requestOrigins(origins))) {
      throw new Error(`未授予${target === "model" ? "模型 API" : "Brave Search"}域名权限。`);
    }
    const response = await chrome.runtime.sendMessage({
      type: FACTCHECK_MESSAGE.TEST_BYOK_CONNECTIONS,
      payload: {
        targets: [target],
        provider: {
          openaiApiKey: clearOpenaiApiKey ? "" : openaiApiKey.value.trim(),
          clearOpenaiApiKey,
          openaiBaseUrl: settings.aiProvider.openaiBaseUrl,
          openaiModel: settings.aiProvider.openaiModel,
          braveSearchApiKey: clearBraveSearchApiKey ? "" : braveSearchApiKey.value.trim(),
          clearBraveSearchApiKey
        }
      }
    });
    if (!response?.ok) {
      throw response?.error || new Error("连接测试失败。");
    }
    const result = response.results[target];
    renderTestResult(targetStatus, target === "model" ? "模型" : "搜索", result);
    status.textContent = result.status === "success"
      ? "连接测试完成。当前表单若有修改，仍需保存后才会用于核验。"
      : "连接测试未通过，请按状态提示检查配置。";
  } catch (error) {
    targetStatus.className = "connection-status is-error";
    targetStatus.textContent = formatError(error, "连接测试失败。");
    status.textContent = formatError(error, "连接测试失败。");
  } finally {
    setBusy(false);
  }
}

function collectSettings() {
  let normalizedBaseUrl = "";
  try {
    normalizedBaseUrl = validateProviderBaseUrl(
      openaiBaseUrl.value.trim() ||
      PROVIDER_PRESETS[providerPreset.value]?.baseUrl ||
      DEFAULT_SETTINGS.aiProvider.openaiBaseUrl
    );
  } catch (error) {
    openaiBaseUrl.setAttribute("aria-invalid", "true");
    baseUrlError.textContent = error.message;
    status.textContent = error.message;
    openaiBaseUrl.focus();
    return null;
  }
  openaiBaseUrl.removeAttribute("aria-invalid");
  baseUrlError.textContent = "";
  const enabledSites = {};
  for (const input of siteInputs) {
    enabledSites[input.dataset.site] = input.checked;
  }
  const selectedPreset = PROVIDER_PRESETS[providerPreset.value];
  return {
    saveHistory: saveHistory.checked,
    credentialPersistence: credentialPersistence.value === "local" ? "local" : "session",
    aiProvider: {
      type: "openaiApiKey",
      providerPreset: providerPreset.value,
      openaiBaseUrl: normalizedBaseUrl || selectedPreset?.baseUrl || DEFAULT_SETTINGS.aiProvider.openaiBaseUrl,
      openaiModel: openaiModel.value.trim() || selectedPreset?.model || DEFAULT_SETTINGS.aiProvider.openaiModel
    },
    enabledSites,
    ballPosition: loadedSettings?.ballPosition || null
  };
}

function predictCredentialState() {
  return {
    hasOpenaiApiKey: clearOpenaiApiKey
      ? Boolean(openaiApiKey.value.trim())
      : Boolean(openaiApiKey.value.trim() || credentialState.hasOpenaiApiKey),
    hasBraveSearchApiKey: clearBraveSearchApiKey
      ? Boolean(braveSearchApiKey.value.trim())
      : Boolean(braveSearchApiKey.value.trim() || credentialState.hasBraveSearchApiKey)
  };
}

async function requestSavePermissions(settings, credentials) {
  const warnings = [];
  if (credentials.hasOpenaiApiKey) {
    const modelOrigin = providerOriginPattern(settings.aiProvider.openaiBaseUrl);
    if (!(await requestOrigins([modelOrigin]))) {
      throw new Error(`未授予模型 API 域名权限：${modelOrigin}`);
    }
  }
  if (credentials.hasBraveSearchApiKey) {
    if (!(await requestOrigins(["https://api.search.brave.com/*"]))) {
      warnings.push("Brave Search 权限未授予，搜索功能暂不可用。");
    }
  }
  for (const [site, origins] of Object.entries(SITE_ORIGINS)) {
    if (!settings.enabledSites[site]) continue;
    if (
      site === "generic" &&
      !loadedSettings?.enabledSites?.generic &&
      !window.confirm("启用通用网页会申请读取所有 HTTP/HTTPS 网站的权限。仅在你触发核验时读取页面文本。是否继续？")
    ) {
      settings.enabledSites.generic = false;
      document.querySelector('[data-site="generic"]').checked = false;
      warnings.push("未启用通用网页权限。");
      continue;
    }
    if (!(await requestOrigins(origins))) {
      settings.enabledSites[site] = false;
      document.querySelector(`[data-site="${site}"]`).checked = false;
      warnings.push(`${siteLabel(site)}权限未授予，已保持关闭。`);
    }
  }
  return warnings;
}

async function requestOrigins(origins) {
  if (!origins.length) return true;
  try {
    return Boolean(await chrome.permissions.request({ origins }));
  } catch {
    return false;
  }
}

async function updatePermissionStatus() {
  if (!loadedSettings) return;
  const origins = getRequiredOrigins({
    baseUrl: loadedSettings.aiProvider.openaiBaseUrl,
    needsModel: credentialState.hasOpenaiApiKey,
    needsSearch: credentialState.hasBraveSearchApiKey,
    enabledSites: loadedSettings.enabledSites
  });
  try {
    const missing = [];
    for (const origin of origins) {
      if (!(await chrome.permissions.contains({ origins: [origin] }))) {
        missing.push(origin);
      }
    }
    permissionStatus.textContent = missing.length
      ? `尚未授权：${missing.join("、")}。保存或测试时会分别请求。`
      : "当前配置所需权限已授予。";
  } catch {
    permissionStatus.textContent = "暂时无法读取权限状态；可保存或测试重试。";
  }
}

function renderCredentialStatus() {
  const predicted = predictCredentialState();
  if (clearOpenaiApiKey && !openaiApiKey.value.trim()) {
    modelKeyStatus.textContent = "将清除";
    modelKeyStatus.className = "status-pill is-clearing";
  } else if (predicted.hasOpenaiApiKey) {
    modelKeyStatus.textContent = openaiApiKey.value.trim() ? "待保存新 Key" : "已配置";
    modelKeyStatus.className = "status-pill is-ready";
  } else {
    modelKeyStatus.textContent = "未配置";
    modelKeyStatus.className = "status-pill is-missing";
  }

  if (clearBraveSearchApiKey && !braveSearchApiKey.value.trim()) {
    searchKeyStatus.textContent = "保存后将清除 Brave Search Key。";
  } else if (predicted.hasBraveSearchApiKey) {
    searchKeyStatus.textContent = braveSearchApiKey.value.trim()
      ? "将替换已保存的 Brave Search Key。"
      : "Brave Search Key 已配置且不会回显。";
  } else {
    searchKeyStatus.textContent = "未配置时只执行模型分析和本地计算。";
  }
}

function renderPersistenceHelp() {
  persistenceHelp.textContent = credentialPersistence.value === "local"
    ? "密钥将明文保存在浏览器扩展的本地存储中；仅在你信任的设备上使用。"
    : "关闭浏览器后自动清除密钥。";
}

function setBusy(isBusy) {
  saveButton.disabled = isBusy;
  testModelButton.disabled = isBusy;
  testSearchButton.disabled = isBusy;
  settingsPage.setAttribute("aria-busy", String(isBusy));
}

function applySelectedProviderPreset() {
  const preset = PROVIDER_PRESETS[providerPreset.value];
  if (!preset) return;
  isApplyingProviderPreset = true;
  openaiBaseUrl.value = preset.baseUrl;
  openaiModel.value = preset.model;
  isApplyingProviderPreset = false;
}

function updateProviderPresetFromFields() {
  if (!isApplyingProviderPreset) {
    providerPreset.value = inferProviderPreset(openaiBaseUrl.value, openaiModel.value);
  }
}

function resolveProviderPreset(provider = {}) {
  if (provider.providerPreset === "custom") return "custom";
  if (
    provider.providerPreset &&
    PROVIDER_PRESETS[provider.providerPreset] &&
    providerMatchesPreset(provider, PROVIDER_PRESETS[provider.providerPreset])
  ) {
    return provider.providerPreset;
  }
  return inferProviderPreset(provider.openaiBaseUrl, provider.openaiModel);
}

function inferProviderPreset(baseUrl, model) {
  const matched = Object.entries(PROVIDER_PRESETS).find(([, preset]) =>
    normalizeUrl(baseUrl) === normalizeUrl(preset.baseUrl) &&
    String(model || "").trim() === preset.model
  );
  return matched?.[0] || "custom";
}

function providerMatchesPreset(provider, preset) {
  return normalizeUrl(provider.openaiBaseUrl) === normalizeUrl(preset.baseUrl) &&
    String(provider.openaiModel || "").trim() === preset.model;
}

function normalizeUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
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
    throw new Error("Base URL 必须使用 HTTPS；仅本机开发地址可使用 HTTP。");
  }
}

function renderTestResult(element, label, result = {}) {
  const suffix = result.durationMs ? `（${result.durationMs} ms）` : "";
  if (result.status === "success") {
    element.className = "connection-status is-success";
    element.textContent = `${label}连接成功${suffix}，${formatCheckedAt(result.checkedAt)}`;
    return;
  }
  if (result.status === "skipped") {
    element.className = "connection-status";
    element.textContent = `${label}未测试：${result.message || "未配置"}`;
    return;
  }
  element.className = "connection-status is-error";
  element.textContent = `${label}失败：${result.message || "请检查 Key、地址、模型名、额度和网络"}${suffix}`;
}

function formatError(error, fallback) {
  return error?.message || fallback;
}

function markTestsStale() {
  modelTestStatus.className = "connection-status";
  modelTestStatus.textContent = "配置已修改，需要重新测试";
  searchTestStatus.className = "connection-status";
  searchTestStatus.textContent = "配置已修改，需要重新测试";
}

function formatCheckedAt(value) {
  try {
    return `测试于 ${new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  } catch {
    return "刚刚测试";
  }
}

function siteLabel(site) {
  return {
    weibo: "微博",
    x: "X",
    medium: "Medium",
    generic: "通用网页"
  }[site] || site;
}
