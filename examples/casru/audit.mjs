// Check a complete calibrated replay without mixing unrelated baselines into one comparison.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare, measure } from "../../src/compare.mjs";
import { api } from "../../src/github.mjs";
import { parseList } from "../../src/playwright.mjs";
import { choose, pools } from "./partition.mjs";

const after = process.argv[2];
assert.match(after ?? "", /^\d+$/u, "Pass the run ID of a completed calibrated replay");
const load = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const read = api("rintify/ci-pacer", AbortSignal.timeout(90000));
const cache = new Map();
const get = (path) => {
  if (!cache.has(path)) cache.set(path, read(path));
  return cache.get(path);
};
const { jobs } = JSON.parse(await get(`runs/${after}/jobs?per_page=100`));
assert.ok(
  jobs.length === 7 && jobs.every((j) => j.conclusion === "success"),
  "Expected all replay jobs to succeed",
);
const complete = await measure(get, after, "replay");
assert.equal(complete.cases, 136);
assert.equal(complete.jobs.length, 5);
const history = load("single-worker.json");
const [fixed] = load("samples.json");
const verified = {};
for (const [group, n] of Object.entries(pools)) {
  const original = fixed[group].map((j) => Object.keys(j.costs));
  const { plan } = choose(group, original.flat(), original, history, 1, { trial: true });
  assert.ok(plan);
  let cases = 0;
  for (let i = 0; i < n; i++) {
    const name = `replay (${group}-${i + 1}/${n})`;
    const job = jobs.find((j) => j.name === name);
    const log = await get(`jobs/${job.id}/logs`);
    assert.ok(
      log.includes("8333063e4df85831270563ed3f568afb6459b2e5"),
      "Application revision mismatch",
    );
    const record = parseList(log);
    assert.equal(record.project, group);
    assert.equal(record.workers, 1);
    assert.deepEqual(Object.keys(record.costs).sort(), [...plan.lanes[i].items].sort());
    cases += record.count;
  }
  verified[group] = { files: original.flat().length, cases };
}
assert.equal(verified.ui.cases, 73);
assert.equal(verified.integration.cases, 63);
const baseline = "52571942012";
const scoped = (before, suite) => compare(get, { before, after, job: "replay", suite });
const ui = await scoped(baseline, ["ui-1/3", "ui-3/3"]);
const integration = await scoped(baseline, ["integration-1/2", "integration-2/2"]);
const changed = await scoped(baseline, ["ui-1/3", "ui-3/3", "integration-1/2", "integration-2/2"]);
// Search had no green control with the original storage setup. Check identities only.
const search = await scoped("52576873042", ["ui-2/3"]);
assert.equal(search.before.cases, 23);
assert.equal(changed.before.cases, 113);
console.log(
  JSON.stringify(
    {
      verified,
      complete,
      ui,
      integration,
      changed,
      searchIdentity: { reference: search.before.run, caseSet: search.before.caseSet },
    },
    null,
    2,
  ),
);
