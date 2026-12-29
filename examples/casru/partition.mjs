import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { balance, check } from "../../src/balance.mjs";
import { filters } from "../../src/playwright.mjs";

export const pools = { ui: 3, integration: 2 };
export const seed = JSON.parse(readFileSync(new URL("./timings.json", import.meta.url), "utf8"));

export function inventory(root, project) {
  const dir = join(root, "features");
  const files = readdirSync(dir, { recursive: true }).filter((id) => id.endsWith(".feature"));
  const tagged = new RegExp(`(?:^|\\s)@${project}\\b`, "mu");
  return files
    .filter((file) => tagged.test(readFileSync(join(dir, file), "utf8")))
    .map((file) => `.features-gen/features/${file.replaceAll("\\", "/")}.spec.js`)
    .sort();
}

export function partition(root, history = seed) {
  const result = {};
  for (const [project, shards] of Object.entries(pools)) {
    const ids = inventory(root, project);
    check(
      ids.length >= shards &&
        ids.every((id) => /^\.features-gen\/features\/[\w/-]+\.feature\.spec\.js$/u.test(id)),
      "Unsupported feature paths or too few files",
    );
    const plan = balance(ids, history[project], { shards });
    const patterns = filters(plan.lanes);
    for (let i = 0; i < shards; i++) {
      const name = `${project}-${i + 1}/${shards}`;
      result[name] = patterns[i];
    }
  }
  return result;
}
