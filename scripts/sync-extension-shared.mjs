import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const source = join(root, "packages", "shared", "src");
const target = join(root, "apps", "extension", "src", "shared");

await mkdir(target, { recursive: true });
if (!(await directoriesMatch(source, target))) {
  await cp(source, target, {
    recursive: true,
    force: true
  });
}

console.log("Synced packages/shared/src to apps/extension/src/shared.");

async function directoriesMatch(left, right) {
  try {
    const [leftEntries, rightEntries] = await Promise.all([
      readdir(left, { withFileTypes: true }),
      readdir(right, { withFileTypes: true })
    ]);
    const leftNames = leftEntries.map((entry) => entry.name).sort();
    const rightNames = rightEntries.map((entry) => entry.name).sort();
    if (JSON.stringify(leftNames) !== JSON.stringify(rightNames)) {
      return false;
    }

    for (const entry of leftEntries) {
      const leftPath = join(left, entry.name);
      const rightPath = join(right, entry.name);
      if (entry.isDirectory()) {
        if (!(await directoriesMatch(leftPath, rightPath))) {
          return false;
        }
      } else {
        const [leftContent, rightContent] = await Promise.all([
          readFile(leftPath),
          readFile(rightPath)
        ]);
        if (!leftContent.equals(rightContent)) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}
