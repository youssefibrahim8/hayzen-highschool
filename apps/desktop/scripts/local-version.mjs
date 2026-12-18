import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DESCRIBE = /^v?(.+)-(\d+)-g([0-9a-f]+)(-dirty)?$/;

/**
 * Version reported by an unpackaged build: the newest tag this checkout contains, plus how far
 * past it the working tree is, so Settings never claims an older release than the code being run.
 */
export function localVersion(rootDir) {
  const fallback = JSON.parse(
    readFileSync(join(rootDir, "apps/desktop/package.json"), "utf8"),
  ).version;
  let described;
  try {
    described = execFileSync("git", ["describe", "--tags", "--long", "--dirty", "--always"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return fallback;
  }

  const match = DESCRIBE.exec(described);
  if (!match) return described.replace(/^v/, "");

  const [, tag, distance, sha, dirty] = match;
  if (distance === "0" && !dirty) return tag;
  return `${tag}+${distance}.g${sha}${dirty ? ".dirty" : ""}`;
}
