import { runFactCheck } from "../shared/factcheck.js";

export async function runFactCheckDirect(rawInput, options = {}) {
  return runFactCheck(rawInput, {}, {
    onProgress: options.onProgress,
    signal: options.signal,
    requireProviderApiKey: true,
    buildTextHash: () => "browser-runtime"
  });
}
