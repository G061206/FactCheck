import { calculateEvidenceForClaims } from "./providers/calculation.js";
import { extractCheckableClaimsWithOpenAI, generateWithOpenAI, normalizeOpenAIProvider } from "./providers/openai.js";
import { searchEvidenceForClaims } from "./providers/search.js";
import { clamp, createId, createStableHash, normalizeText, safeUrl, truncate } from "./utils.js";

const MAX_TEXT_CHARS = 100000;
const VERDICTS = new Set([
  "true",
  "mostly_true",
  "mixed",
  "uncertain",
  "mostly_false",
  "false",
  "not_checkable"
]);

const DEFAULT_DEPS = {
  extractClaimsWithOpenAI: extractCheckableClaimsWithOpenAI,
  searchEvidenceForClaims,
  calculateEvidenceForClaims,
  generateWithOpenAI
};

export async function runFactCheck(rawInput, deps = {}, options = {}) {
  const resolvedDeps = { ...DEFAULT_DEPS, ...deps };
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  throwIfAborted(options.signal);

  await emitProgress(onProgress, "prepare", "active", "正在清理文本并读取模型配置。");
  const input = normalizeInput(rawInput);
  await emitProgress(onProgress, "prepare", "completed", `已准备 ${input.text.length} 个字符。`, {
    textLength: input.text.length
  });

  if (options.requireProviderApiKey && !input.provider.apiKey) {
    const error = new Error("请先配置 LLM Provider API Key。");
    error.code = "CONFIG_REQUIRED";
    throw error;
  }

  await emitProgress(onProgress, "extract", "active", "正在让 LLM 从原文中列出需要查证的事实。");
  const claims = await resolveClaims(input, resolvedDeps, options.signal);
  await emitProgress(onProgress, "extract", "completed", `已提取 ${claims.length} 条待核实事实。`, {
    claimCount: claims.length
  });

  await emitProgress(onProgress, "plan", "active", "正在整理搜索词、计算任务和去重后的查证清单。");
  await emitProgress(onProgress, "plan", "completed", `已生成 ${claims.length} 个查证任务。`, {
    claimCount: claims.length
  });

  await emitProgress(onProgress, "evidence", "active", "正在搜索网页证据并执行本地计算。");
  const evidenceBundle = await collectEvidence(claims, input, resolvedDeps, options.signal);
  await emitProgress(onProgress, "evidence", "completed", `已收集 ${evidenceBundle.sources.length} 个证据源。`, {
    sourceCount: evidenceBundle.sources.length
  });

  let aiResult = null;
  let aiError = null;

  await emitProgress(onProgress, "judge", "active", "正在基于证据综合判断每条事实。");
  try {
    aiResult = await resolvedDeps.generateWithOpenAI({
      input,
      claims,
      sources: evidenceBundle.sources,
      claimEvidence: evidenceBundle.claimEvidence,
      signal: options.signal
    });
    await emitProgress(onProgress, "judge", "completed", "已完成证据对照和结论判断。");
  } catch (error) {
    if (error?.code === "REQUEST_ABORTED") throw error;
    aiError = error;
    console.warn("AI provider failed, using conservative fallback.", error?.code || "PROVIDER_ERROR");
    await emitProgress(onProgress, "judge", "completed", "模型判断未完成，正在转入保守降级报告。");
  }

  await emitProgress(onProgress, "report", "active", "正在整理摘要、事实列表和来源。");
  const reportOptions = {
    textHash: typeof options.buildTextHash === "function"
      ? options.buildTextHash(input.text)
      : createStableHash(input.text)
  };
  const report = aiResult
    ? hydrateAiReport({ aiResult, input, claims, evidenceBundle, options: reportOptions })
    : buildFallbackReport({ input, claims, evidenceBundle, aiError, options: reportOptions });
  await emitProgress(onProgress, "report", "completed", "报告已生成。");

  return {
    id: report.id,
    status: "completed",
    report
  };
}

async function emitProgress(onProgress, stage, status, detail = "", meta = {}) {
  if (!onProgress) {
    return;
  }
  try {
    await onProgress({ stage, status, detail, ...meta });
  } catch {
    // Progress updates are best-effort; the fact-check flow should continue.
  }
}

async function resolveClaims(input, deps, signal) {
  const fallbackClaims = extractClaims(input.text);

  try {
    const extracted = await deps.extractClaimsWithOpenAI({ input, fallbackClaims, signal });
    const claims = normalizeExtractedClaims(extracted);
    if (claims.length) {
      return claims;
    }
  } catch (error) {
    if (error?.code === "REQUEST_ABORTED") throw error;
    console.warn("Claim extraction failed, using heuristic claims.", error?.code || "PROVIDER_ERROR");
  }

  return fallbackClaims;
}

async function collectEvidence(claims, input, deps, signal) {
  let evidenceBundle = null;

  try {
    evidenceBundle = await deps.searchEvidenceForClaims(claims, {
      locale: input.locale,
      contextTitle: input.pageTitle,
      braveApiKey: input.provider.braveSearchApiKey,
      signal
    });
  } catch (error) {
    if (error?.code === "REQUEST_ABORTED") throw error;
    console.warn("Search provider failed, continuing without external evidence.", error?.code || "SEARCH_ERROR");
    evidenceBundle = {
      sources: [],
      claimEvidence: new Map(claims.map((claim) => [claim.id, []])),
      provider: "failed",
      webSearchCount: 0
    };
  }

  try {
    const calculationBundle = await deps.calculateEvidenceForClaims(claims);
    evidenceBundle = mergeEvidenceBundles(evidenceBundle, calculationBundle);
  } catch (error) {
    console.warn("Calculation provider failed, continuing without calculated evidence.", "CALCULATION_ERROR");
  }

  return evidenceBundle;
}

function mergeEvidenceBundles(primary, secondary) {
  if (!secondary?.sources?.length) {
    return primary;
  }

  const claimEvidence = new Map(primary.claimEvidence);
  for (const [claimId, sourceIds] of secondary.claimEvidence || []) {
    claimEvidence.set(claimId, [
      ...(claimEvidence.get(claimId) || []),
      ...sourceIds
    ]);
  }

  return {
    sources: [...primary.sources, ...secondary.sources],
    claimEvidence,
    provider: [primary.provider, secondary.provider].filter(Boolean).join("+"),
    webSearchCount: getWebSearchCount(primary) + getWebSearchCount(secondary)
  };
}

function getWebSearchCount(bundle = {}) {
  const count = Number(bundle.webSearchCount);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export function normalizeInput(rawInput) {
  const text = normalizeText(rawInput?.text);
  if (!text || text.length < 8) {
    const error = new Error("待核验文本过短。");
    error.statusCode = 400;
    error.code = "NO_TEXT_SELECTED";
    throw error;
  }

  return {
    pageTitle: normalizeText(rawInput.pageTitle).slice(0, 240),
    pageUrl: safeUrl(rawInput.pageUrl),
    site: normalizeText(rawInput.site || "generic").slice(0, 40),
    text: text.slice(0, MAX_TEXT_CHARS),
    locale: normalizeText(rawInput.locale || "zh-CN").slice(0, 16),
    mode: normalizeText(rawInput.mode || "balanced").slice(0, 24),
    provider: normalizeOpenAIProvider(rawInput.provider),
    capturedAt: new Date().toISOString()
  };
}

export function extractClaims(text) {
  const sentences = normalizeText(text)
    .split(/(?<=[。！？!?；;])|(?<=\.)\s+/)
    .map((item) => normalizeText(item))
    .filter((item) => item.length >= 12 && item.length <= 260);

  const scored = sentences.map((sentence, index) => ({
    sentence,
    index,
    score: scoreClaim(sentence)
  }));

  const selected = scored
    .filter((item) => item.score >= 2)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 8)
    .sort((a, b) => a.index - b.index);

  const fallback = selected.length ? selected : scored.slice(0, 4);

  return fallback.map((item, index) => ({
    id: createId("clm"),
    originalText: item.sentence,
    normalizedClaim: normalizeClaim(item.sentence),
    type: inferClaimType(item.sentence),
    verificationMethod: "search",
    searchQueries: [],
    order: index
  }));
}

function normalizeExtractedClaims(extracted) {
  const values = Array.isArray(extracted) ? extracted : extracted?.claims;
  if (!Array.isArray(values)) {
    return [];
  }

  const seen = new Set();
  return values
    .map((item, index) => {
      const normalizedClaim = normalizeClaim(
        item?.claim || item?.normalizedClaim || item?.text || item?.originalText || ""
      );
      if (!normalizedClaim || normalizedClaim.length < 6) {
        return null;
      }

      const key = normalizedClaim.toLowerCase();
      if (seen.has(key)) {
        return null;
      }
      seen.add(key);

      return {
        id: createId("clm"),
        originalText: truncate(item?.originalText || normalizedClaim, 260),
        normalizedClaim,
        type: normalizeClaimType(item?.type || inferClaimType(normalizedClaim)),
        verificationMethod: item?.verificationMethod === "calculation" ? "calculation" : "search",
        searchQueries: normalizeSearchQueries(item),
        order: index
      };
    })
    .filter(Boolean)
    .slice(0, 8);
}

function hydrateAiReport({ aiResult, input, claims, evidenceBundle, options }) {
  const report = aiResult.report || {};
  const claimById = new Map(claims.map((claim) => [claim.id, claim]));
  const seenClaimIds = new Set();
  const generatedClaims = Array.isArray(report.claims) ? report.claims.slice(0, 8) : [];

  const hydratedClaims = generatedClaims.map((claim) => {
    const claimId = typeof claim?.id === "string" ? claim.id : "";
    const original = claimById.get(claimId);
    if (!original || seenClaimIds.has(claimId)) {
      return null;
    }
    seenClaimIds.add(claimId);
    const evidenceIds = sanitizeEvidenceIds(
      claim.evidenceIds,
      evidenceBundle.sources,
      evidenceBundle.claimEvidence.get(original.id) || []
    );
    const hasEvidence = evidenceIds.length > 0;
    return {
      id: original.id || claim.id || createId("clm"),
      originalText: original.originalText || claim.originalText || "",
      normalizedClaim: original.normalizedClaim || claim.normalizedClaim || "",
      type: original.type || claim.type || "general_fact",
      verificationMethod: original.verificationMethod || "search",
      searchQueries: original.searchQueries || [],
      verdict: hasEvidence ? normalizeVerdict(claim.verdict) : "uncertain",
      confidence: hasEvidence ? normalizeConfidence(claim.confidence) : Math.min(normalizeConfidence(claim.confidence), 0.35),
      explanation: hasEvidence
        ? truncate(claim.explanation || "模型未提供解释。", 700)
        : "没有与该主张直接对应的可验证证据，暂不能判断真伪。",
      evidenceIds
    };
  }).filter(Boolean);
  const hydratedIds = new Set(hydratedClaims.map((claim) => claim.id));
  const missingClaims = buildFallbackClaims(
    claims.filter((claim) => !hydratedIds.has(claim.id)),
    evidenceBundle
  );
  const completedClaims = hydratedClaims.length
    ? [...hydratedClaims, ...missingClaims]
    : buildFallbackClaims(claims, evidenceBundle);
  const hasGroundedClaim = completedClaims.some((claim) => claim.evidenceIds.length > 0);

  return {
    id: createId("chk"),
    input: buildReportInput(input, options),
    summary: {
      verdict: hasGroundedClaim ? normalizeVerdict(report.summary?.verdict) : "uncertain",
      confidence: hasGroundedClaim
        ? normalizeConfidence(report.summary?.confidence)
        : Math.min(normalizeConfidence(report.summary?.confidence), 0.35),
      oneSentence: hasGroundedClaim
        ? truncate(report.summary?.oneSentence || "已完成基于证据的核验。", 240)
        : "当前没有与待核实主张直接对应的充分证据，暂不能给出确定结论。",
      caveats: sanitizeCaveats(report.summary?.caveats)
    },
    claims: completedClaims,
    sources: evidenceBundle.sources,
    evidenceStats: buildEvidenceStats(evidenceBundle),
    model: aiResult.model
  };
}

function buildFallbackReport({ input, claims, evidenceBundle, aiError, options }) {
  const hasEvidence = evidenceBundle.sources.length > 0;
  return {
    id: createId("chk"),
    input: buildReportInput(input, options),
    summary: {
      verdict: claims.length ? "uncertain" : "not_checkable",
      confidence: hasEvidence ? 0.35 : 0.2,
      oneSentence: claims.length
        ? "已识别出可核验主张，但当前证据不足，暂不能给出确定结论。"
        : "这段内容没有识别到明确可核验的事实主张。",
      caveats: [
        aiError ? publicModelFailure(aiError) : "",
        hasEvidence ? "当前为保守降级结果，建议检查模型配置以获得完整对比分析。" : "未配置外部搜索或未找到外部证据。",
        "事实核验结果不能替代法律、医疗、投资等专业意见。"
      ].filter(Boolean)
    },
    claims: buildFallbackClaims(claims, evidenceBundle),
    sources: evidenceBundle.sources,
    evidenceStats: buildEvidenceStats(evidenceBundle),
    model: {
      provider: "openai-compatible-fallback",
      model: "heuristic-v1",
      generatedAt: new Date().toISOString()
    }
  };
}

function publicModelFailure(error) {
  if (error?.code === "REQUEST_ABORTED") {
    return "模型调用因页面关闭或导航而取消。";
  }
  if (error?.code === "PROVIDER_AUTH_FAILED") {
    return "模型鉴权失败，请检查 API Key。";
  }
  if (error?.code === "PROVIDER_QUOTA_EXCEEDED") {
    return "模型额度不足或请求频率受限。";
  }
  if (error?.code === "PROVIDER_TIMEOUT") {
    return "模型响应超时。";
  }
  return "模型调用未完成，请检查模型配置、额度或网络后重试。";
}

function throwIfAborted(signal) {
  if (!signal?.aborted) {
    return;
  }
  const error = new Error("核验请求已取消。");
  error.code = "REQUEST_ABORTED";
  throw error;
}

function buildEvidenceStats(evidenceBundle) {
  return {
    webSearchCount: getWebSearchCount(evidenceBundle)
  };
}

function buildFallbackClaims(claims, evidenceBundle) {
  return claims.map((claim) => {
    const evidenceIds = evidenceBundle.claimEvidence.get(claim.id) || [];
    return {
      id: claim.id,
      originalText: claim.originalText,
      normalizedClaim: claim.normalizedClaim,
      type: claim.type,
      verificationMethod: claim.verificationMethod || "search",
      searchQueries: claim.searchQueries || [],
      verdict: "uncertain",
      confidence: evidenceIds.length ? 0.35 : 0.2,
      explanation: evidenceIds.length
        ? "已找到相关外部线索，但尚未启用 AI 证据对比或证据不足以直接定性。"
        : "缺少足够可验证来源，暂不能判断真伪。",
      evidenceIds
    };
  });
}

function buildReportInput(input, options = {}) {
  return {
    pageTitle: input.pageTitle,
    pageUrl: input.pageUrl,
    site: input.site,
    capturedAt: input.capturedAt,
    providerType: input.provider.type,
    textHash: options.textHash || createStableHash(input.text),
    textPreview: truncate(input.text, 280)
  };
}

function scoreClaim(sentence) {
  let score = 0;
  if (/\d|一|二|三|四|五|六|七|八|九|十|百|千|万|亿|%|％/.test(sentence)) score += 2;
  if (/(年|月|日|今天|昨日|昨天|明天|首次|最新|目前|已经|曾经|发布|宣布|研究|报告|统计|排名|增长|下降)/.test(sentence)) score += 2;
  if (/(是|为|属于|来自|导致|证明|显示|发现|超过|低于|高于|禁止|允许|要求)/.test(sentence)) score += 1;
  if (/(我觉得|我认为|可能|也许|大概|感觉|喜欢|讨厌)/.test(sentence)) score -= 2;
  if (sentence.length > 40) score += 1;
  return score;
}

function normalizeClaim(sentence) {
  return String(sentence || "")
    .replace(/^[，。；、\s]+|[，。；、\s]+$/g, "")
    .slice(0, 220);
}

function inferClaimType(sentence) {
  if (/\d|%|％|增长|下降|排名|统计|比例/.test(sentence)) return "numeric";
  if (/政策|法律|法规|处罚|禁止|允许|要求|监管/.test(sentence)) return "policy";
  if (/研究|论文|医学|疾病|治疗|药物|科学/.test(sentence)) return "science_or_medical";
  if (/年|月|日|昨日|今天|首次|曾经/.test(sentence)) return "time_fact";
  if (/公司|机构|大学|政府|部门|平台|人物|表示|宣布/.test(sentence)) return "entity_fact";
  return "general_fact";
}

function normalizeClaimType(value) {
  return new Set(["numeric", "policy", "science_or_medical", "time_fact", "entity_fact", "general_fact"]).has(value)
    ? value
    : "general_fact";
}

function normalizeSearchQueries(item = {}) {
  const rawQueries = [
    ...(Array.isArray(item.searchQueries) ? item.searchQueries : []),
    item.searchQuery,
    item.query
  ];

  return [...new Set(rawQueries.map((query) => normalizeText(query).slice(0, 120)).filter(Boolean))]
    .slice(0, 3);
}

function normalizeVerdict(value) {
  return VERDICTS.has(value) ? value : "uncertain";
}

function normalizeConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return 0.2;
  }
  return clamp(number, 0, 1);
}

function sanitizeEvidenceIds(ids, sources, claimSourceIds = []) {
  const allowed = new Set(sources.map((source) => source.id));
  const allowedForClaim = new Set(claimSourceIds);
  return [...new Set(Array.isArray(ids) ? ids : [])]
    .filter((id) => allowed.has(id) && allowedForClaim.has(id));
}

function sanitizeCaveats(caveats) {
  const values = Array.isArray(caveats) ? caveats : [];
  const safe = values.map((item) => truncate(item, 180)).filter(Boolean).slice(0, 5);
  if (!safe.length) {
    safe.push("证据来源可能存在时效性和地域差异。");
  }
  return safe;
}
