import { DEFAULT_SETTINGS, PROVIDER_PRESETS } from "../shared/contracts.js";

export const SETTINGS_KEY = "factcheckSettings";
export const CREDENTIALS_KEY = "factcheckCredentials";

const SITE_KEYS = ["zhihu", "weixin", "weibo", "x", "medium", "generic"];

export async function initializeByokStorage(storage = chrome.storage) {
  const local = await storage.local.get({
    [SETTINGS_KEY]: DEFAULT_SETTINGS,
    [CREDENTIALS_KEY]: null
  });
  const rawSettings = local[SETTINGS_KEY] || {};
  const localCredentials = sanitizeCredentials(local[CREDENTIALS_KEY]);
  const legacyCredentials = sanitizeCredentials(rawSettings.aiProvider);
  const hasLegacyCredentials = hasAnyCredential(legacyCredentials);
  const hasStoredCredentials = hasAnyCredential(localCredentials);
  const hadPersistenceSetting = rawSettings.credentialPersistence === "local" ||
    rawSettings.credentialPersistence === "session";
  const settings = normalizeStoredSettings({
    ...rawSettings,
    credentialPersistence: hadPersistenceSetting
      ? rawSettings.credentialPersistence
      : (hasLegacyCredentials || hasStoredCredentials ? "local" : "session")
  });

  await storage.local.set({ [SETTINGS_KEY]: settings });
  if (hasLegacyCredentials && !hasStoredCredentials) {
    await storage.local.set({ [CREDENTIALS_KEY]: legacyCredentials });
  }
  return settings;
}

export async function getRuntimeSettings(storage = chrome.storage) {
  const settings = await initializeByokStorage(storage);
  const credentials = await readCredentials(storage);
  return {
    ...settings,
    aiProvider: {
      ...settings.aiProvider,
      openaiApiKey: credentials.openaiApiKey,
      braveSearchApiKey: credentials.braveSearchApiKey
    }
  };
}

export async function getByokSettingsView(storage = chrome.storage) {
  const settings = await initializeByokStorage(storage);
  const credentials = await readCredentials(storage);
  return {
    settings,
    credentialStatus: {
      persistence: settings.credentialPersistence,
      hasOpenaiApiKey: Boolean(credentials.openaiApiKey),
      hasBraveSearchApiKey: Boolean(credentials.braveSearchApiKey)
    }
  };
}

export async function saveByokSettings(payload = {}, storage = chrome.storage) {
  const currentSettings = await initializeByokStorage(storage);
  const currentCredentials = await readCredentials(storage);
  const settings = normalizeStoredSettings({
    ...currentSettings,
    ...(payload.settings || {}),
    aiProvider: {
      ...currentSettings.aiProvider,
      ...(payload.settings?.aiProvider || {})
    },
    enabledSites: {
      ...currentSettings.enabledSites,
      ...(payload.settings?.enabledSites || {})
    }
  });
  const credentials = mergeCredentialChanges(currentCredentials, payload.credentials);
  const destination = settings.credentialPersistence === "local"
    ? storage.local
    : storage.session;
  const other = settings.credentialPersistence === "local"
    ? storage.session
    : storage.local;

  await storage.local.set({ [SETTINGS_KEY]: settings });
  if (hasAnyCredential(credentials)) {
    await destination.set({ [CREDENTIALS_KEY]: credentials });
  } else {
    await destination.remove(CREDENTIALS_KEY);
  }
  await other.remove(CREDENTIALS_KEY);

  return getByokSettingsView(storage);
}

export async function readCredentials(storage = chrome.storage) {
  const [local, session] = await Promise.all([
    storage.local.get({ [CREDENTIALS_KEY]: null }),
    storage.session.get({ [CREDENTIALS_KEY]: null })
  ]);
  return {
    ...sanitizeCredentials(local[CREDENTIALS_KEY]),
    ...removeEmptyCredentials(sanitizeCredentials(session[CREDENTIALS_KEY]))
  };
}

export function normalizeStoredSettings(raw = {}) {
  const preset = PROVIDER_PRESETS[raw.aiProvider?.providerPreset]
    ? raw.aiProvider.providerPreset
    : "custom";
  const presetDefaults = PROVIDER_PRESETS[preset] || DEFAULT_SETTINGS.aiProvider;
  const enabledSites = {};
  for (const site of SITE_KEYS) {
    enabledSites[site] = Boolean(
      raw.enabledSites?.[site] ?? DEFAULT_SETTINGS.enabledSites[site]
    );
  }

  return {
    saveHistory: Boolean(raw.saveHistory),
    credentialPersistence: raw.credentialPersistence === "local" ? "local" : "session",
    aiProvider: {
      type: "openaiApiKey",
      providerPreset: preset,
      openaiBaseUrl: validateProviderBaseUrl(
        raw.aiProvider?.openaiBaseUrl ||
        presetDefaults.baseUrl ||
        DEFAULT_SETTINGS.aiProvider.openaiBaseUrl
      ),
      openaiModel: String(
        raw.aiProvider?.openaiModel ||
        presetDefaults.model ||
        DEFAULT_SETTINGS.aiProvider.openaiModel
      ).trim().slice(0, 200)
    },
    enabledSites,
    ballPosition: normalizeBallPosition(raw.ballPosition)
  };
}

export function mergeCredentialChanges(current = {}, changes = {}) {
  const merged = sanitizeCredentials(current);
  if (changes?.clearOpenaiApiKey) {
    merged.openaiApiKey = "";
  } else if (typeof changes?.openaiApiKey === "string" && changes.openaiApiKey.trim()) {
    merged.openaiApiKey = sanitizeSecret(changes.openaiApiKey);
  }
  if (changes?.clearBraveSearchApiKey) {
    merged.braveSearchApiKey = "";
  } else if (typeof changes?.braveSearchApiKey === "string" && changes.braveSearchApiKey.trim()) {
    merged.braveSearchApiKey = sanitizeSecret(changes.braveSearchApiKey);
  }
  return merged;
}

export function validateProviderBaseUrl(value) {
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
    const error = new Error("Base URL 必须使用 HTTPS；仅本机开发地址可使用 HTTP。");
    error.code = "INVALID_PROVIDER_URL";
    throw error;
  }
}

function sanitizeCredentials(value = {}) {
  return {
    openaiApiKey: sanitizeSecret(value?.openaiApiKey),
    braveSearchApiKey: sanitizeSecret(value?.braveSearchApiKey)
  };
}

function sanitizeSecret(value) {
  return String(value || "").replace(/[\r\n]/g, "").trim().slice(0, 4096);
}

function removeEmptyCredentials(value) {
  return Object.fromEntries(Object.entries(value).filter(([, secret]) => Boolean(secret)));
}

function hasAnyCredential(value) {
  return Boolean(value?.openaiApiKey || value?.braveSearchApiKey);
}

function normalizeBallPosition(value) {
  const left = Number(value?.left);
  const top = Number(value?.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) {
    return null;
  }
  return {
    left: Math.round(Math.min(Math.max(left, 0), 100_000)),
    top: Math.round(Math.min(Math.max(top, 0), 100_000))
  };
}
