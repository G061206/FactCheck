import {
  extractCheckableClaimsWithOpenAI as extractWithSharedProvider,
  generateWithOpenAI as generateWithSharedProvider
} from "../../../../packages/shared/src/providers/openai.js";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";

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
      baseUrl: provider.baseUrl || DEFAULT_BASE_URL,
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
