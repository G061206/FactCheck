import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  getByokSettingsView,
  getRuntimeSettings,
  initializeByokStorage,
  saveByokSettings
} from "../src/background/byok-storage.js";
import {
  detectSite,
  isDomainOrSubdomain,
  isSiteEnabled,
  normalizeSenderPageUrl
} from "../src/background/runtime-policy.js";
import {
  getObsoleteOrigins,
  getRequiredOrigins,
  providerOriginPattern
} from "../src/options/byok-permissions.js";
import { searchEvidenceForClaims } from "../src/shared/providers/search.js";

const storage = createStorageMock({
  local: {
    factcheckSettings: {
      saveHistory: false,
      aiProvider: {
        providerPreset: "openai",
        openaiApiKey: "sk-legacy",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiModel: "gpt-test",
        braveSearchApiKey: "brave-legacy"
      },
      enabledSites: {
        zhihu: true,
        weixin: true
      }
    }
  }
});

const migrated = await initializeByokStorage(storage);
assert.equal(migrated.credentialPersistence, "local");
assert.equal("openaiApiKey" in migrated.aiProvider, false);
assert.equal(storage.data.local.factcheckCredentials.openaiApiKey, "sk-legacy");

await saveByokSettings({
  settings: {
    ...migrated,
    credentialPersistence: "session"
  },
  credentials: {
    openaiApiKey: "sk-replaced"
  }
}, storage);

assert.equal(storage.data.local.factcheckCredentials, undefined);
assert.equal(storage.data.session.factcheckCredentials.openaiApiKey, "sk-replaced");
assert.equal(
  JSON.stringify(storage.data.local.factcheckSettings).includes("sk-replaced"),
  false,
  "non-secret settings must never contain a credential"
);

const view = await getByokSettingsView(storage);
assert.equal(view.credentialStatus.hasOpenaiApiKey, true);
assert.equal(view.credentialStatus.hasBraveSearchApiKey, true);
assert.equal("openaiApiKey" in view.settings.aiProvider, false);

const runtime = await getRuntimeSettings(storage);
assert.equal(runtime.aiProvider.openaiApiKey, "sk-replaced");
assert.equal(runtime.aiProvider.braveSearchApiKey, "brave-legacy");

assert.equal(
  normalizeSenderPageUrl("https://example.com/article?id=SECRET#access_token=TOKEN"),
  "https://example.com/article"
);
assert.equal(normalizeSenderPageUrl("https://user:pass@example.com/private"), "");
assert.equal(detectSite("https://www.zhihu.com/question/1"), "zhihu");
assert.equal(detectSite("https://evilzhihu.com/question/1"), "generic");
assert.equal(detectSite("https://sub.medium.com/story"), "medium");
assert.equal(isDomainOrSubdomain("notweibo.com", "weibo.com"), false);
assert.equal(isSiteEnabled("weibo", { enabledSites: { weibo: false, generic: false } }), false);
assert.equal(isSiteEnabled("weibo", { enabledSites: { weibo: false, generic: true } }), true);

assert.equal(
  providerOriginPattern("https://custom.example.com/v1"),
  "https://custom.example.com/*"
);
const requiredOrigins = getRequiredOrigins({
  baseUrl: "https://custom.example.com/v1",
  needsModel: true,
  needsSearch: true,
  enabledSites: { x: true }
});
assert.deepEqual(requiredOrigins, [
  "https://custom.example.com/*",
  "https://api.search.brave.com/*",
  "https://x.com/*"
]);
assert.deepEqual(
  getObsoleteOrigins(["https://old.example/*", "https://x.com/*"], ["https://x.com/*"]),
  ["https://old.example/*"]
);

const optionsHtml = await readFile(
  new URL("../src/options/options.html", import.meta.url),
  "utf8"
);
assert.match(optionsHtml, /<label for="openaiApiKey">API Key<\/label>/);
assert.match(optionsHtml, /<label for="braveSearchApiKey">API Key<\/label>/);
assert.match(optionsHtml, /id="modelTestStatus"[^>]*aria-live="polite"/);
assert.match(optionsHtml, /id="searchTestStatus"[^>]*aria-live="polite"/);
assert.match(optionsHtml, /id="baseUrlError"[^>]*role="alert"/);
const optionsSource = await readFile(
  new URL("../src/options/options.js", import.meta.url),
  "utf8"
);
const saveFunction = optionsSource.slice(
  optionsSource.indexOf("async function save()"),
  optionsSource.indexOf("async function testConnections")
);
assert.ok(
  saveFunction.indexOf("FACTCHECK_MESSAGE.SAVE_BYOK_SETTINGS") <
    saveFunction.indexOf("chrome.permissions.remove"),
  "old permissions must only be revoked after the new settings are saved"
);

const manifest = JSON.parse(await readFile(
  new URL("../manifest.json", import.meta.url),
  "utf8"
));
assert.ok(manifest.permissions.includes("alarms"));
assert.equal(
  manifest.host_permissions.some((origin) =>
    /api\.openai|dashscope|deepseek|search\.brave/.test(origin)
  ),
  false,
  "third-party API hosts must not be required permissions"
);

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({
  web: {
    results: [
      {
        title: "普通来源",
        url: "https://example.com/fact",
        description: "测试事实",
        profile: { name: "Example" }
      },
      {
        title: "官方来源",
        url: "https://www.gov.cn/fact?utm_source=test",
        description: "测试事实",
        profile: { name: "Government" }
      }
    ]
  }
});
try {
  const evidence = await searchEvidenceForClaims([
    {
      id: "claim-ranking",
      normalizedClaim: "2026 年测试事实"
    }
  ], {
    braveApiKey: "brave-test",
    locale: "zh-CN"
  });
  assert.equal(evidence.sources[0].publisher, "Government");
  assert.equal(evidence.sources[0].reliabilityHint, "official");
  assert.doesNotMatch(evidence.sources[0].url, /utm_source/);
} finally {
  globalThis.fetch = originalFetch;
}

console.log("BYOK storage, URL, domain, and permission tests passed.");

function createStorageMock(seed = {}) {
  const data = {
    local: structuredClone(seed.local || {}),
    session: structuredClone(seed.session || {})
  };
  return {
    data,
    local: createArea(data.local),
    session: createArea(data.session)
  };
}

function createArea(area) {
  return {
    async get(keys) {
      if (keys === null) return structuredClone(area);
      if (typeof keys === "string") {
        return { [keys]: structuredClone(area[keys]) };
      }
      if (Array.isArray(keys)) {
        return Object.fromEntries(keys.map((key) => [key, structuredClone(area[key])]));
      }
      const result = {};
      for (const [key, fallback] of Object.entries(keys || {})) {
        result[key] = structuredClone(area[key] === undefined ? fallback : area[key]);
      }
      return result;
    },
    async set(values) {
      Object.assign(area, structuredClone(values));
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete area[key];
      }
    }
  };
}
