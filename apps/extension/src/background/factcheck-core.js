import { runFactCheck } from "../shared/factcheck.js";

export async function runFactCheckDirect(rawInput, options = {}) {
  return runFactCheck(rawInput, {}, {
    onProgress: options.onProgress,
    requireProviderApiKey: true,
    buildTextHash: () => "browser-runtime"
  });
}
