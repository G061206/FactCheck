export function normalizeSenderPageUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      return "";
    }
    url.search = "";
    url.hash = "";
    return `${url.origin}${url.pathname}`;
  } catch {
    return "";
  }
}

export function detectSite(value) {
  try {
    const hostname = new URL(String(value || "")).hostname.toLowerCase();
    if (isDomainOrSubdomain(hostname, "zhihu.com")) return "zhihu";
    if (hostname === "mp.weixin.qq.com") return "weixin";
    if (isDomainOrSubdomain(hostname, "weibo.com")) return "weibo";
    if (isDomainOrSubdomain(hostname, "x.com")) return "x";
    if (isDomainOrSubdomain(hostname, "medium.com")) return "medium";
    return "generic";
  } catch {
    return "";
  }
}

export function isDomainOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function isSiteEnabled(site, settings = {}) {
  return Boolean(settings.enabledSites?.[site] || settings.enabledSites?.generic);
}
