import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const contentSource = await readFile(
  new URL("../src/content/content.js", import.meta.url),
  "utf8"
);
const workerSource = await readFile(
  new URL("../src/background/service-worker.js", import.meta.url),
  "utf8"
);

assert.doesNotMatch(
  contentSource,
  /chrome\.storage\.local\.(?:get|set|remove|clear)/,
  "content scripts must not access credential-bearing local storage"
);
assert.match(contentSource, /GET_PUBLIC_SETTINGS/);
assert.match(contentSource, /UPDATE_BALL_POSITION/);
assert.match(contentSource, /sanitizeExternalUrl/);
assert.match(contentSource, /rel="noopener noreferrer"/);

assert.match(workerSource, /setAccessLevel\(\{ accessLevel: "TRUSTED_CONTEXTS" \}\)/);
assert.match(workerSource, /pruneCacheEntries/);
assert.match(workerSource, /clearCacheEntries/);
assert.match(workerSource, /sender\?\.id === chrome\.runtime\.id/);
assert.match(workerSource, /CACHE_TTL_MS/);

console.log("Extension security regression tests passed.");
