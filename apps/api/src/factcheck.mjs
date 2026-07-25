import {
  extractClaims,
  normalizeInput,
  runFactCheck as runSharedFactCheck
} from "../../../packages/shared/src/factcheck.js";
import { sha256 } from "./utils.mjs";
import { calculateEvidenceForClaims } from "./providers/calculation.mjs";
import {
  assertAllowedProviderBaseUrl,
  extractCheckableClaimsWithOpenAI,
  generateWithOpenAI
} from "./providers/openai.mjs";
import { searchEvidenceForClaims } from "./providers/search.mjs";

export { extractClaims, normalizeInput };

export async function runFactCheck(rawInput, deps = {}, options = {}) {
  if (rawInput?.provider?.baseUrl) {
    assertAllowedProviderBaseUrl(rawInput.provider.baseUrl);
  }

  return runSharedFactCheck(rawInput, {
    extractClaimsWithOpenAI: extractCheckableClaimsWithOpenAI,
    searchEvidenceForClaims,
    calculateEvidenceForClaims,
    generateWithOpenAI,
    ...deps
  }, {
    buildTextHash: sha256,
    ...options
  });
}
