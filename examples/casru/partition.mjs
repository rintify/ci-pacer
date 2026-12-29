import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../src/balance.mjs";
import { propose } from "../../src/guard.mjs";
import { train } from "../../src/history.mjs";
import { filters } from "../../src/playwright.mjs";

export const pools = { ui: 3, integration: 2 };
export const seed = JSON.parse(readFileSync(new URL("./timings.json", import.meta.url), "utf8"));
const evidence = JSON.parse(readFileSync(new URL("./evidence.json", import.meta.url), "utf8"));

export function inventory(root, project) {
  const dir = join(root, "features");
  const files = readdirSync(dir, { recursive: true }).filter((id) => id.endsWith(".feature"));
  const tagged = new RegExp(`(?:^|\\s)@${project}\\b`, "mu");
  return files
    .filter((file) => tagged.test(readFileSync(join(dir, file), "utf8")))
    .map((file) => `.features-gen/features/${file.replaceAll("\\", "/")}.spec.js`)
    .sort();
}

export function choose(project, ids, originalGroups, samples, maxWorkers, { trial = false } = {}) {
  const shards = pools[project];
  const workers = Math.min(maxWorkers, project === "ui" ? 1 : 2);
  const complete = samples.filter(
    (s) =>
      s[project]?.length === shards &&
      s[project].every((j) => j.workers === workers) &&
      ids.every((id) => s[project].some((j) => Object.hasOwn(j.costs, id))),
  );
  const times = complete.length ? train(complete, project) : seed[project];
  const observedWorkers = complete.length ? workers : project === "ui" ? 1 : 2;
  // Changing the search flag tears down the entire reusable UI fixture.
  const solo = ids.filter((id) => project === "ui" && id.endsWith("/web/search.feature.spec.js"));
  const { reason, gain, plan } = propose(ids, originalGroups, times, {
    solo,
    workers,
    observedWorkers,
    evidence: trial ? undefined : (evidence[project] ?? []),
  });
  return { reason, gain, plan, workers, source: complete.length ? "history" : "seed" };
}

export function partition(inventories, original, samples, maxWorkers, options) {
  const patterns = { ...original },
    decisions = {};
  for (const [project, shards] of Object.entries(pools)) {
    const ids = inventories[project];
    check(
      ids.length >= shards &&
        ids.every((id) => /^\.features-gen\/features\/[\w/-]+\.feature\.spec\.js$/u.test(id)),
      "Unsupported feature paths or too few files",
    );
    const names = Array.from({ length: shards }, (_, i) => `${project}-${i + 1}/${shards}`);
    const originalGroups = names.map((name) => {
      const re = new RegExp(original[name], "i");
      return ids.filter((id) => re.test(`/${id}`));
    });
    const { plan, ...decision } = choose(
      project,
      ids,
      originalGroups,
      samples,
      maxWorkers,
      options,
    );
    decisions[project] = decision;
    if (plan) {
      const chosen = filters(plan.lanes);
      names.forEach((name, i) => {
        patterns[name] = chosen[i];
      });
    }
  }
  return { patterns, decisions };
}
