import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const extensionRoot = join(root, "apps", "extension");
const manifestPath = join(extensionRoot, "manifest.json");

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

assert.equal(manifest.manifest_version, 3, "manifest_version must be 3");
assert.ok(manifest.name, "manifest name is required");
assert.ok(manifest.version, "manifest version is required");
assert.ok(manifest.background?.service_worker, "service worker is required");
assert.ok(Array.isArray(manifest.content_scripts), "content_scripts is required");
assert.ok(manifest.options_page || manifest.options_ui, "options page is required");

await access(join(extensionRoot, manifest.background.service_worker));
await validateStaticImports(join(extensionRoot, manifest.background.service_worker));

for (const contentScript of manifest.content_scripts) {
  for (const jsFile of contentScript.js || []) {
    await access(join(extensionRoot, jsFile));
    await validateStaticImports(join(extensionRoot, jsFile));
  }
}

if (manifest.options_page) {
  const optionsPath = join(extensionRoot, manifest.options_page);
  await access(optionsPath);
  const optionsHtml = await readFile(optionsPath, "utf8");
  const scriptPattern = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  const optionsDir = optionsPath.slice(0, Math.max(optionsPath.lastIndexOf("/"), optionsPath.lastIndexOf("\\")));
  for (const match of optionsHtml.matchAll(scriptPattern)) {
    const scriptPath = join(optionsDir, match[1]);
    await access(scriptPath);
    await validateStaticImports(scriptPath);
  }
}

console.log("Extension manifest validation passed.");

async function validateStaticImports(filePath) {
  await validateStaticImportsRecursive(filePath, new Set());
}

async function validateStaticImportsRecursive(filePath, seen) {
  if (seen.has(filePath)) {
    return;
  }
  seen.add(filePath);

  const source = await readFile(filePath, "utf8");
  const importPattern = /^\s*import\s+(?:[^"']+\s+from\s+)?["'](\.[^"']+)["']/gm;
  const fileDir = filePath.slice(0, Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")));

  for (const match of source.matchAll(importPattern)) {
    const resolvedPath = join(fileDir, match[1]);
    await access(resolvedPath);
    await validateStaticImportsRecursive(resolvedPath, seen);
  }
}
