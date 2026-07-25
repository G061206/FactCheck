import { DEFAULT_SETTINGS, PROVIDER_PRESETS } from "../shared/contracts.js";

const saveHistory = document.querySelector("#saveHistory");
const status = document.querySelector("#status");
const saveButton = document.querySelector("#save");
const providerPreset = document.querySelector("#providerPreset");
const openaiApiKey = document.querySelector("#openaiApiKey");
const openaiBaseUrl = document.querySelector("#openaiBaseUrl");
const openaiModel = document.querySelector("#openaiModel");
const braveSearchApiKey = document.querySelector("#braveSearchApiKey");
const siteInputs = [...document.querySelectorAll("[data-site]")];
const CACHE_PREFIX = "factcheckCache:";

load();

saveButton.addEventListener("click", save);
providerPreset.addEventListener("change", applySelectedProviderPreset);
openaiBaseUrl.addEventListener("input", updateProviderPresetFromFields);
openaiModel.addEventListener("input", updateProviderPresetFromFields);

let isApplyingProviderPreset = false;

async function load() {
  const result = await chrome.storage.local.get({ factcheckSettings: DEFAULT_SETTINGS });
  const settings = {
    ...DEFAULT_SETTINGS,
    ...result.factcheckSettings,
    aiProvider: {
      ...DEFAULT_SETTINGS.aiProvider,
      ...(result.factcheckSettings?.aiProvider || {})
    },
    enabledSites: {
      ...DEFAULT_SETTINGS.enabledSites,
      ...(result.factcheckSettings?.enabledSites || {})
    }
  };

  saveHistory.checked = settings.saveHistory;
  providerPreset.value = resolveProviderPreset(settings.aiProvider);
  openaiApiKey.value = settings.aiProvider.openaiApiKey;
  openaiBaseUrl.value = settings.aiProvider.openaiBaseUrl;
  openaiModel.value = settings.aiProvider.openaiModel;
  braveSearchApiKey.value = settings.aiProvider.braveSearchApiKey;
  for (const input of siteInputs) {
    input.checked = Boolean(settings.enabledSites[input.dataset.site]);
  }
}

async function save() {
  let normalizedBaseUrl = "";
  try {
    normalizedBaseUrl = validateProviderBaseUrl(
      openaiBaseUrl.value.trim() ||
      PROVIDER_PRESETS[providerPreset.value]?.baseUrl ||
      DEFAULT_SETTINGS.aiProvider.openaiBaseUrl
    );
  } catch (error) {
    status.textContent = error.message;
    return;
  }

  const enabledSites = {};
  for (const input of siteInputs) {
    enabledSites[input.dataset.site] = input.checked;
  }

  const existing = await chrome.storage.local.get({ factcheckSettings: DEFAULT_SETTINGS });
  const selectedPreset = PROVIDER_PRESETS[providerPreset.value];
  await chrome.storage.local.set({
    factcheckSettings: {
      ...DEFAULT_SETTINGS,
      ...existing.factcheckSettings,
      saveHistory: saveHistory.checked,
      aiProvider: {
        type: "openaiApiKey",
        providerPreset: providerPreset.value,
        openaiApiKey: openaiApiKey.value.trim(),
        openaiBaseUrl: normalizedBaseUrl || selectedPreset?.baseUrl || DEFAULT_SETTINGS.aiProvider.openaiBaseUrl,
        openaiModel: openaiModel.value.trim() || selectedPreset?.model || DEFAULT_SETTINGS.aiProvider.openaiModel,
        braveSearchApiKey: braveSearchApiKey.value.trim()
      },
      enabledSites
    }
  });
  if (!saveHistory.checked) {
    await clearCachedReports();
  }

  status.textContent = "已保存";
  setTimeout(() => {
    status.textContent = "";
  }, 1800);
}

function applySelectedProviderPreset() {
  const preset = PROVIDER_PRESETS[providerPreset.value];
  if (!preset) {
    return;
  }

  isApplyingProviderPreset = true;
  openaiBaseUrl.value = preset.baseUrl;
  openaiModel.value = preset.model;
  isApplyingProviderPreset = false;
}

function updateProviderPresetFromFields() {
  if (isApplyingProviderPreset) {
    return;
  }
  providerPreset.value = inferProviderPreset(openaiBaseUrl.value, openaiModel.value);
}

function resolveProviderPreset(provider = {}) {
  if (provider.providerPreset === "custom") {
    return "custom";
  }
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

async function clearCachedReports() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith(CACHE_PREFIX));
  if (keys.length) {
    await chrome.storage.local.remove(keys);
  }
}
