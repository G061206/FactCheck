import { createId } from "../utils.js";

const DEFAULT_BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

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
    const query = buildSearchQuery(claim, options.contextTitle);
    const results = await braveSearch({
      endpoint: options.braveEndpoint || DEFAULT_BRAVE_ENDPOINT,
      apiKey: options.braveApiKey,
      query,
      locale: options.locale || "zh-CN"
    });
    webSearchCount += 1;
    const ids = [];

    for (const result of results) {
      if (!result.url) {
        continue;
      }

      let source = sourcesByUrl.get(result.url);
      if (!source) {
        source = {
          id: createId("src"),
          title: result.title,
          url: result.url,
          publisher: result.publisher,
          publishedAt: result.publishedAt,
          retrievedAt: new Date().toISOString(),
          snippet: result.snippet,
          reliabilityHint: inferReliability(result.url)
        };
        sourcesByUrl.set(result.url, source);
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

  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-subscription-token": apiKey
    }
  });

  if (!response.ok) {
    throw new Error(`Brave Search failed: ${response.status}`);
  }

  const body = await response.json();
  return (body.web?.results || []).map((item) => ({
    title: item.title || item.url,
    url: item.url,
    publisher: item.profile?.name || item.meta_url?.hostname || "",
    publishedAt: item.age || item.page_age || "",
    snippet: cleanSnippet([item.description, ...(item.extra_snippets || [])].filter(Boolean).join(" "))
  }));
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
    if (hostname.endsWith(".gov.cn") || hostname.endsWith(".gov") || hostname.includes("court.gov")) {
      return "official";
    }
    if (hostname.endsWith(".edu") || hostname.includes("who.int") || hostname.includes("nature.com") || hostname.includes("sciencedirect.com")) {
      return "academic";
    }
    if (hostname.includes("wikipedia.org") || hostname.includes("baike.baidu.com")) {
      return "reference";
    }
    if (hostname.includes("reuters.com") || hostname.includes("apnews.com") || hostname.includes("xinhuanet.com") || hostname.includes("thepaper.cn")) {
      return "news";
    }
  } catch {
    return "unknown";
  }
  return "unknown";
}
