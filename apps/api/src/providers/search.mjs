import http from "node:http";
import tls from "node:tls";
import { createId } from "../utils.mjs";

const DEFAULT_BING_ENDPOINT = "https://api.bing.microsoft.com/v7.0/search";
const DEFAULT_BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export async function searchEvidenceForClaims(claims, options = {}) {
  const braveApiKey = options.braveApiKey || process.env.BRAVE_SEARCH_API_KEY;
  const braveEndpoint = options.braveEndpoint || process.env.BRAVE_SEARCH_ENDPOINT || DEFAULT_BRAVE_ENDPOINT;
  const bingApiKey = options.apiKey || process.env.BING_SEARCH_API_KEY;
  const bingEndpoint = options.endpoint || process.env.BING_SEARCH_ENDPOINT || DEFAULT_BING_ENDPOINT;

  if (!braveApiKey && !bingApiKey) {
    return {
      sources: [],
      claimEvidence: new Map(),
      provider: "none",
      webSearchCount: 0
    };
  }

  const search = braveApiKey
    ? (query) => braveSearch({ endpoint: braveEndpoint, apiKey: braveApiKey, query, locale: options.locale || "zh-CN" })
    : (query) => bingSearch({ endpoint: bingEndpoint, apiKey: bingApiKey, query, locale: options.locale || "zh-CN" });

  const sourcesByUrl = new Map();
  const claimEvidence = new Map();
  let webSearchCount = 0;

  for (const claim of claims.slice(0, 6)) {
    const query = buildSearchQuery(claim, options.contextTitle);
    const results = await search(query);
    webSearchCount += 1;
    const ids = [];

    for (const result of results) {
      const key = normalizeExternalUrl(result.url);
      if (!key) {
        continue;
      }

      let source = sourcesByUrl.get(key);
      if (!source) {
        source = {
          id: createId("src"),
          title: result.title,
          url: key,
          publisher: result.publisher,
          publishedAt: result.publishedAt,
          retrievedAt: new Date().toISOString(),
          snippet: result.snippet,
          reliabilityHint: inferReliability(key)
        };
        sourcesByUrl.set(key, source);
      }
      ids.push(source.id);
    }

    claimEvidence.set(claim.id, ids.slice(0, 3));
  }

  return {
    sources: [...sourcesByUrl.values()].slice(0, 18),
    claimEvidence,
    provider: braveApiKey ? "brave" : "bing",
    webSearchCount
  };
}

function buildSearchQuery(claim, contextTitle = "") {
  if (Array.isArray(claim?.searchQueries) && claim.searchQueries[0]) {
    return String(claim.searchQueries[0]).slice(0, 120);
  }

  const rawClaim = String(claim?.normalizedClaim || claim || "");
  const numericTerms = extractNumericTerms(rawClaim);
  const terms = [
    ...extractLatinTerms(contextTitle),
    ...extractLatinTerms(rawClaim),
    ...numericTerms.filter((term) => /^\d{4}年?$/.test(term)),
    ...extractChineseTerms(rawClaim),
    ...numericTerms.filter((term) => !/^\d{4}年?$/.test(term)),
    ...extractActionTerms(rawClaim)
  ];

  return dedupeTerms(terms)
    .slice(0, 10)
    .join(" ")
    .slice(0, 120);
}

function extractLatinTerms(value) {
  return String(value || "").match(/[A-Za-z][A-Za-z0-9.+-]{1,}/g) || [];
}

function extractNumericTerms(value) {
  return (String(value || "").match(/\d+(?:\.\d+)?\s*(?:年|月|日|小时|分钟|秒|场|亿美元|万美元|亿元|万元|美元|元|%|％)?/g) || [])
    .map((term) => term.replace(/\s+/g, "").replace(/年$/, ""));
}

function extractChineseTerms(value) {
  const normalized = String(value || "")
    .replace(/[“”"']/g, "")
    .replace(/^(更讽刺的是|更重要的是|可|但|而|并且|与此同时)[，,：:\s]*/g, "")
    .replace(/\d+(?:\.\d+)?\s*(?:年|月|日|小时|分钟|秒|场|亿美元|万美元|亿元|万元|美元|元|%|％)?/g, " ")
    .replace(/没打|没上场|未上场|停播|直播|转播|暂停|下架|终止|捐赠|重启|首秀|禁赛|涨到|突破|腰斩|撤资|DNP/gi, " ")
    .replace(/[，。！？；、]/g, " ")
    .replace(/(自那以后|与此同时|更重要的是|更讽刺的是|结果|为了|正式|整整|全程|当前|曾经|当年|现在|如今|之后|之前|因此|以及|相关|全部|任何|一个|一点|一条|一场|一秒|一分钟|一分|分钟|秒|小时|已经|依旧|仍然|仅仅|仅|只|也|都|就|为|看|他|她|它|其|这|那|了|是|的|在|将|把|被|从|到|与|和|及|或|但|可|而|并|没|没有|未)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return normalized
    .split(" ")
    .map((term) => term.replace(/^[年月日]+|[年月日]+$/g, ""))
    .filter((term) => /^[\u4e00-\u9fff]{2,8}$/.test(term));
}

function extractActionTerms(value) {
  return String(value || "")
    .match(/没打|没上场|未上场|停播|直播|转播|暂停|下架|终止|捐赠|重启|首秀|禁赛|涨到|突破|腰斩|撤资|DNP/gi) || [];
}

function dedupeTerms(terms) {
  const seen = new Set();
  return terms
    .map((term) => String(term || "").trim())
    .filter(Boolean)
    .filter((term) => {
      const key = term.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

async function bingSearch({ endpoint, apiKey, query, locale }) {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("mkt", locale === "zh-CN" ? "zh-CN" : "en-US");
  url.searchParams.set("count", "3");
  url.searchParams.set("responseFilter", "Webpages");
  url.searchParams.set("safeSearch", "Moderate");

  const response = await fetchSearchJson(url, {
    "Ocp-Apim-Subscription-Key": apiKey
  }, "Bing Search");

  return (response.webPages?.value || []).map((item) => ({
    title: item.name || item.url,
    url: item.url,
    publisher: item.displayUrl || "",
    publishedAt: item.dateLastCrawled || "",
    snippet: cleanSnippet(item.snippet)
  }));
}

async function braveSearch({ endpoint, apiKey, query, locale }) {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("count", "3");
  url.searchParams.set("safesearch", "moderate");

  if (locale === "zh-CN") {
    url.searchParams.set("country", "CN");
    url.searchParams.set("search_lang", "zh-hans");
  } else {
    url.searchParams.set("country", "US");
    url.searchParams.set("search_lang", "en");
  }

  const body = await fetchSearchJson(url, {
    accept: "application/json",
    "x-subscription-token": apiKey
  }, "Brave Search");

  return (body.web?.results || []).map((item) => ({
    title: item.title || item.url,
    url: item.url,
    publisher: item.profile?.name || item.meta_url?.hostname || "",
    publishedAt: item.age || item.page_age || "",
    snippet: cleanSnippet([item.description, ...(item.extra_snippets || [])].filter(Boolean).join(" "))
  }));
}

async function fetchSearchJson(url, headers, providerName) {
  const proxy = resolveHttpProxy(url);

  if (proxy) {
    return fetchSearchJsonViaProxy(url, headers, providerName, proxy);
  }

  try {
    const response = await fetchWithLimits(url, {
      headers: sanitizeHeaders(headers),
      redirect: "error"
    });

    if (!response.ok) {
      throw createProviderError(providerName, response.status);
    }

    return await readLimitedJson(response);
  } catch (error) {
    if (error.isProviderStatusError) {
      throw error;
    }
    throw error;
  }
}

async function fetchSearchJsonViaProxy(url, headers, providerName, proxy) {
  const response = await fetchJsonViaHttpProxy(url, headers, proxy);
  if (response.status < 200 || response.status >= 300) {
    throw createProviderError(providerName, response.status);
  }

  return JSON.parse(response.body);
}

function createProviderError(providerName, status) {
  const error = new Error(`${providerName} failed: ${status}`);
  error.isProviderStatusError = true;
  return error;
}

function resolveHttpProxy(targetUrl) {
  if (isNoProxyHost(targetUrl.hostname)) {
    return null;
  }

  const value = targetUrl.protocol === "https:"
    ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
    : process.env.HTTP_PROXY || process.env.http_proxy;

  if (!value) {
    return null;
  }

  try {
    const proxy = new URL(value);
    return proxy.protocol === "http:" ? proxy : null;
  } catch {
    return null;
  }
}

function isNoProxyHost(hostname) {
  const raw = process.env.NO_PROXY || process.env.no_proxy || "";
  return raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .some((pattern) => pattern === "*" || hostname.toLowerCase() === pattern || hostname.toLowerCase().endsWith(pattern.replace(/^\./, ".")));
}

async function fetchJsonViaHttpProxy(url, headers, proxy) {
  if (url.protocol !== "https:") {
    throw new Error("Only HTTPS search proxy requests are supported.");
  }

  const socket = await openProxyTunnel(url, proxy);
  const secureSocket = await openTlsSocket(socket, url.hostname);
  const responseBuffer = await writeHttpRequest(secureSocket, url, headers);
  const response = parseHttpResponse(responseBuffer);
  return {
    status: response.status,
    body: response.body.toString("utf8")
  };
}

function openProxyTunnel(url, proxy) {
  const target = `${url.hostname}:${url.port || 443}`;
  const headers = {
    host: target
  };

  if (proxy.username) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers["proxy-authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
  }

  return new Promise((resolve, reject) => {
    const request = http.request({
      host: proxy.hostname,
      port: Number(proxy.port || 80),
      method: "CONNECT",
      path: target,
      headers
    });

    request.setTimeout(15000, () => {
      request.destroy(new Error("Proxy tunnel timed out."));
    });

    request.once("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy tunnel failed: ${response.statusCode}`));
        return;
      }

      resolve(socket);
    });
    request.once("error", reject);
    request.end();
  });
}

function openTlsSocket(socket, servername) {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({
      socket,
      servername
    });

    secureSocket.setTimeout(15000, () => {
      secureSocket.destroy(new Error("TLS connection timed out."));
    });

    secureSocket.once("secureConnect", () => resolve(secureSocket));
    secureSocket.once("error", reject);
  });
}

function writeHttpRequest(socket, url, headers) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    socket.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        socket.destroy(new Error("Search proxy response too large."));
        return;
      }
      chunks.push(chunk);
    });
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);

    const path = `${url.pathname}${url.search}`;
    const safeHeaders = sanitizeHeaders(headers);
    const headerLines = [
      `GET ${path} HTTP/1.1`,
      `Host: ${url.host}`,
      "Connection: close",
      ...Object.entries(safeHeaders).map(([key, value]) => `${key}: ${value}`)
    ];
    socket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
  });
}

function parseHttpResponse(buffer) {
  const separator = Buffer.from("\r\n\r\n");
  const headerEnd = buffer.indexOf(separator);
  if (headerEnd < 0) {
    throw new Error("Invalid proxy response.");
  }

  const headerText = buffer.subarray(0, headerEnd).toString("latin1");
  const body = buffer.subarray(headerEnd + separator.length);
  const [statusLine, ...headerLines] = headerText.split("\r\n");
  const status = Number(statusLine.split(" ")[1]);
  const headers = new Map(
    headerLines
      .map((line) => {
        const index = line.indexOf(":");
        return index > 0 ? [line.slice(0, index).toLowerCase(), line.slice(index + 1).trim().toLowerCase()] : null;
      })
      .filter(Boolean)
  );

  return {
    status,
    body: headers.get("transfer-encoding")?.includes("chunked") ? decodeChunkedBody(body) : body
  };
}

function decodeChunkedBody(buffer) {
  const chunks = [];
  let offset = 0;

  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf("\r\n", offset, "latin1");
    if (lineEnd < 0) {
      break;
    }

    const size = Number.parseInt(buffer.subarray(offset, lineEnd).toString("latin1"), 16);
    if (!size) {
      break;
    }

    const start = lineEnd + 2;
    chunks.push(buffer.subarray(start, start + size));
    offset = start + size + 2;
  }

  return Buffer.concat(chunks);
}

function cleanSnippet(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function inferReliability(urlValue) {
  try {
    const hostname = new URL(urlValue).hostname.toLowerCase();
    if (hostname.endsWith(".gov.cn") || hostname.endsWith(".gov") || isDomainOrSubdomain(hostname, "court.gov")) {
      return "official";
    }
    if (
      hostname.endsWith(".edu") ||
      ["who.int", "nature.com", "sciencedirect.com"].some((domain) => isDomainOrSubdomain(hostname, domain))
    ) {
      return "academic";
    }
    if (["wikipedia.org", "baike.baidu.com"].some((domain) => isDomainOrSubdomain(hostname, domain))) {
      return "reference";
    }
    if (
      ["reuters.com", "apnews.com", "xinhuanet.com", "thepaper.cn"]
        .some((domain) => isDomainOrSubdomain(hostname, domain))
    ) {
      return "news";
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}

function normalizeExternalUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return "";
    }
    return url.toString();
  } catch {
    return "";
  }
}

function isDomainOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function sanitizeHeaders(headers = {}) {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => {
      const safeKey = String(key).toLowerCase();
      if (!/^[a-z0-9-]+$/.test(safeKey)) {
        throw new Error("Invalid search header name.");
      }
      return [safeKey, String(value || "").replace(/[\r\n]/g, "").slice(0, 4096)];
    })
  );
}

async function fetchWithLimits(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Search request timed out.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readLimitedJson(response) {
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    throw new Error("Search response too large.");
  }
  const text = await readLimitedText(response, MAX_RESPONSE_BYTES);
  return JSON.parse(text);
}

async function readLimitedText(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("Search response too large.");
    }
    return text;
  }
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  while (true) {
    const { done, value } = await readWithDeadline(reader, deadline);
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("Search response too large.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

function readWithDeadline(reader, deadline) {
  return new Promise((resolve, reject) => {
    const remaining = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      void reader.cancel();
      reject(new Error("Search response timed out."));
    }, remaining);
    reader.read().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
