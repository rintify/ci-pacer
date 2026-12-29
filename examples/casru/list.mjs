// Run after bdd:gen in the pinned application's root. Compare Playwright's actual test IDs.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pools } from "./partition.mjs";

const { suite } = await import(pathToFileURL(resolve("tools/suite.ts")).href);
const patterns = JSON.parse(process.env.CI_PACER);
function list(group, ...args) {
  const report = JSON.parse(
    execFileSync(
      "pnpm",
      ["exec", "playwright", "test", `--project=${group}`, "--list", "--reporter=json", ...args],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ),
  );
  assert.deepEqual(report.errors, []);
  const ids = [];
  function walk(s) {
    for (const item of s.specs ?? []) ids.push(item.id);
    for (const suite of s.suites ?? []) walk(suite);
  }
  walk(report);
  assert.ok(ids.length && ids.every((id) => typeof id === "string" && id.length));
  return ids.sort();
}
for (const [project, n] of Object.entries(pools)) {
  const all = list(project);
  assert.equal(new Set(all).size, all.length);
  const parts = Array.from({ length: n }, (_, i) =>
    list(project, patterns[`${project}-${i + 1}/${n}`]),
  );
  assert.deepEqual(parts.flat().sort(), all);
  if (project === "ui") {
    assert.deepEqual(parts[1], list(project, ...suite("ui-2/3").shard));
    console.log("Movable UI cases:", parts[0].length + parts[2].length);
  }
  console.log(
    project,
    all.length,
    parts.map((p) => p.length),
    "exact partition",
  );
}
