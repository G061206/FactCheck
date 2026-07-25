import {
  extractCheckableClaimsWithOpenAI as extractWithSharedProvider,
  generateWithOpenAI as generateWithSharedProvider
} from "../../../../packages/shared/src/providers/openai.js";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";
const BUILT_IN_BASE_URLS = [
  DEFAULT_BASE_URL,
  "https://dashscope.aliyuncs.com/compatible-mode/v1",
  "https://api.deepseek.com"
];

export async function extractCheckableClaimsWithOpenAI(args) {
  return extractWithSharedProvider(withResolvedProvider(args));
}

export async function generateWithOpenAI(args) {
  return generateWithSharedProvider(withResolvedProvider(args));
}

function withResolvedProvider(args = {}) {
  return {
    ...args,
    input: {
      ...args.input,
      provider: resolveOpenAIConfig(args.input?.provider)
    }
  };
}

function resolveOpenAIConfig(provider = {}) {
  if (provider.type === "openaiApiKey") {
    return {
      type: "openaiApiKey",
      apiKey: provider.apiKey || "",
      baseUrl: assertAllowedProviderBaseUrl(provider.baseUrl || DEFAULT_BASE_URL),
      model: provider.model || DEFAULT_OPENAI_MODEL,
      braveSearchApiKey: provider.braveSearchApiKey || ""
    };
  }

  return {
    type: "openaiApiKey",
    apiKey: process.env.OPENAI_API_KEY || "",
    baseUrl: process.env.OPENAI_BASE_URL || DEFAULT_BASE_URL,
    model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
    braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY || ""
  };
}

export function assertAllowedProviderBaseUrl(value) {
  const normalized = normalizeBaseUrl(value);
  const allowed = new Set([
    ...BUILT_IN_BASE_URLS,
    process.env.OPENAI_BASE_URL,
    ...String(process.env.FACTCHECK_PROVIDER_BASE_URLS || "").split(",")
  ].map(normalizeBaseUrl).filter(Boolean));

  if (!normalized || !allowed.has(normalized)) {
    const error = new Error("模型 Base URL 未在服务端白名单中。");
    error.statusCode = 400;
    error.code = "PROVIDER_URL_NOT_ALLOWED";
    throw error;
  }
  return normalized;
}

function normalizeBaseUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return "";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}
