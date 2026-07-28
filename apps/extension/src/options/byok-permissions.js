export const SITE_ORIGINS = {
  weibo: ["https://weibo.com/*"],
  x: ["https://x.com/*"],
  medium: ["https://medium.com/*"],
  generic: ["https://*/*", "http://*/*"]
};

export function providerOriginPattern(value) {
  const url = new URL(String(value || "").trim());
  return `${url.origin}/*`;
}

export function getRequiredOrigins({
  baseUrl,
  needsModel = true,
  needsSearch = false,
  enabledSites = {}
} = {}) {
  const origins = [];
  if (needsModel) {
    origins.push(providerOriginPattern(baseUrl));
  }
  if (needsSearch) {
    origins.push("https://api.search.brave.com/*");
  }
  for (const [site, patterns] of Object.entries(SITE_ORIGINS)) {
    if (enabledSites[site]) {
      origins.push(...patterns);
    }
  }
  return [...new Set(origins)];
}

export function getObsoleteOrigins(previousOrigins = [], nextOrigins = []) {
  const next = new Set(nextOrigins);
  return [...new Set(previousOrigins)].filter((origin) => !next.has(origin));
}
