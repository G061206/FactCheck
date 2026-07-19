import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const source = join(root, "packages", "shared", "src");
const target = join(root, "apps", "extension", "src", "shared");

await mkdir(target, { recursive: true });
await cp(source, target, {
  recursive: true,
  force: true
});

console.log("Synced packages/shared/src to apps/extension/src/shared.");
