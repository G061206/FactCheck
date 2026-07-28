import { createId } from "../utils.js";

const DEFAULT_BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_REQUESTS = 8;

export async function searchEvidenceForClaims(claims, options = {}) {
  if (!options.braveApiKey) {
    return {
      sources: [],
      claimEvidence: new Map(claims.map((claim) => [claim.id, []])),
      provider: "none",
      webSearchCount: 0
    };
  }

  const sourcesByUrl = new Map();
  const claimEvidence = new Map();
  let webSearchCount = 0;

  for (const claim of claims.slice(0, 6)) {
    const queries = buildSearchQueries(claim, options.contextTitle);
    const results = [];
    for (const query of queries) {
      if (webSearchCount >= MAX_SEARCH_REQUESTS) {
        break;
      }
      results.push(...await braveSearch({
        endpoint: options.braveEndpoint || DEFAULT_BRAVE_ENDPOINT,
        apiKey: options.braveApiKey,
        query,
        locale: options.locale || "zh-CN",
        signal: options.signal
      }));
      webSearchCount += 1;
    }
    const ids = [];

    for (const result of rankAndDedupeResults(results, claim)) {
      const safeResultUrl = normalizeExternalUrl(result.url);
      if (!safeResultUrl) {
        continue;
      }

      let source = sourcesByUrl.get(safeResultUrl);
      if (!source) {
        source = {
          id: createId("src"),
          title: truncateField(result.title, 240),
          url: safeResultUrl,
          publisher: truncateField(result.publisher, 120),
          publishedAt: truncateField(result.publishedAt, 80),
          retrievedAt: new Date().toISOString(),
          snippet: result.snippet,
          reliabilityHint: inferReliability(safeResultUrl)
        };
        sourcesByUrl.set(safeResultUrl, source);
      }
      ids.push(source.id);
    }

    claimEvidence.set(claim.id, ids.slice(0, 3));
  }

  return {
    sources: [...sourcesByUrl.values()].slice(0, 18),
    claimEvidence,
    provider: "brave",
    webSearchCount
  };
}

function truncateField(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

export async function testBraveSearchConnection(apiKey, options = {}) {
  if (!sanitizeHeaderValue(apiKey)) {
    const error = new Error("请先填写 Brave Search API Key。");
    error.code = "SEARCH_CONFIG_REQUIRED";
    throw error;
  }
  const results = await braveSearch({
    endpoint: options.endpoint || DEFAULT_BRAVE_ENDPOINT,
    apiKey,
    query: "fact checking",
    locale: options.locale || "zh-CN",
    signal: options.signal,
    count: 1
  });
  return { ok: true, resultCount: results.length };
}

async function braveSearch({ endpoint, apiKey, query, locale, signal, count = 3 }) {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  url.searchParams.set("safesearch", "moderate");

  if (locale === "zh-CN") {
    url.searchParams.set("country", "CN");
    url.searchParams.set("search_lang", "zh-hans");
  } else {
    url.searchParams.set("country", "US");
    url.searchParams.set("search_lang", "en");
  }

  const response = await fetchWithLimits(url, {
    redirect: "error",
    headers: {
      accept: "application/json",
      "x-subscription-token": sanitizeHeaderValue(apiKey)
    }
  }, signal);

  if (!response.ok) {
    const error = new Error(`Brave Search 返回 HTTP ${response.status}。`);
    error.code = searchErrorCode(response.status);
    throw error;
  }

  const body = await readLimitedJson(response);
  return (body.web?.results || []).map((item) => ({
    title: item.title || item.url,
    url: item.url,
    publisher: item.profile?.name || item.meta_url?.hostname || "",
    publishedAt: item.age || item.page_age || "",
    snippet: cleanSnippet([item.description, ...(item.extra_snippets || [])].filter(Boolean).join(" "))
  }));
}

function buildSearchQueries(claim, contextTitle = "") {
  const provided = Array.isArray(claim?.searchQueries)
    ? claim.searchQueries.map((query) => String(query || "").trim().slice(0, 120)).filter(Boolean)
    : [];
  const fallback = buildSearchQuery({ ...claim, searchQueries: [] }, contextTitle);
  return dedupeTerms([...provided, fallback]).filter(Boolean).slice(0, 2);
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
    ...numericTerms.filter((term) => /^\d{4}$/.test(term)),
    ...extractChineseTerms(rawClaim),
    ...numericTerms.filter((term) => !/^\d{4}$/.test(term)),
    ...extractActionTerms(rawClaim)
  ];

  return dedupeTerms(terms).slice(0, 10).join(" ").slice(0, 120);
}

function rankAndDedupeResults(results, claim) {
  const byUrl = new Map();
  for (const result of results) {
    const url = normalizeExternalUrl(result.url);
    if (!url || byUrl.has(url)) {
      continue;
    }
    byUrl.set(url, {
      ...result,
      url,
      score: scoreSearchResult(result, claim)
    });
  }
  return [...byUrl.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

function scoreSearchResult(result, claim) {
  const reliabilityScores = {
    official: 50,
    academic: 40,
    news: 30,
    reference: 15,
    unknown: 0
  };
  const reliability = inferReliability(result.url);
  const haystack = `${result.title || ""} ${result.snippet || ""}`.toLowerCase();
  const terms = dedupeTerms([
    ...extractLatinTerms(claim?.normalizedClaim),
    ...extractNumericTerms(claim?.normalizedClaim),
    ...extractChineseTerms(claim?.normalizedClaim)
  ]);
  const relevance = terms.reduce(
    (score, term) => score + (haystack.includes(String(term).toLowerCase()) ? 3 : 0),
    0
  );
  return (reliabilityScores[reliability] || 0) + relevance;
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
      ["who.int", "nature.com", "sciencedirect.com", "pubmed.ncbi.nlm.nih.gov", "doi.org"]
        .some((domain) => isDomainOrSubdomain(hostname, domain))
    ) {
      return "academic";
    }
    if (["wikipedia.org", "baike.baidu.com"].some((domain) => isDomainOrSubdomain(hostname, domain))) {
      return "reference";
    }
    if (
      ["reuters.com", "apnews.com", "xinhuanet.com", "thepaper.cn", "people.com.cn"]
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
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|spm|fbclid|gclid|from|share_)/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    return url.toString();
  } catch {
    return "";
  }
}

function isDomainOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function sanitizeHeaderValue(value) {
  return String(value || "").replace(/[\r\n]/g, "").trim().slice(0, 4096);
}

async function fetchWithLimits(url, options, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  if (externalSignal?.aborted) {
    controller.abort();
  } else {
    externalSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      const aborted = new Error(externalSignal?.aborted ? "搜索请求已取消。" : "搜索请求超时。");
      aborted.code = externalSignal?.aborted ? "REQUEST_ABORTED" : "SEARCH_TIMEOUT";
      throw aborted;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortFromCaller);
  }
}

function searchErrorCode(status) {
  if (status === 401 || status === 403) return "SEARCH_AUTH_FAILED";
  if (status === 429) return "SEARCH_QUOTA_EXCEEDED";
  if (status === 408 || status === 504) return "SEARCH_TIMEOUT";
  return "SEARCH_ERROR";
}

async function readLimitedJson(response) {
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    throw new Error("搜索响应过大。");
  }
  const text = await readLimitedText(response, MAX_RESPONSE_BYTES, "搜索响应过大。");
  return JSON.parse(text);
}

async function readLimitedText(response, maxBytes, errorMessage) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(errorMessage);
    }
    return text;
  }
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + REQUEST_TIMEOUT_MS;
  while (true) {
    const { done, value } = await readWithDeadline(reader, deadline, "搜索响应超时。");
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(errorMessage);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function readWithDeadline(reader, deadline, errorMessage) {
  return new Promise((resolve, reject) => {
    const remaining = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      void reader.cancel();
      reject(new Error(errorMessage));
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
