import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { partition, seed } from "../examples/casru/partition.mjs";
import { guardedPlan, propose } from "../src/guard.mjs";

test("baseline adoption counts startup cost and never uses stale estimates", () => {
  const ids = ["a", "b", "c", "d"];
  const groups = [
    ["a", "b"],
    ["c", "d"],
  ];
  const times = { a: 90, b: 80, c: 10, d: 20 };
  const result = guardedPlan(ids, groups, times);
  assert.equal(result.peakMs, 100);
  assert.equal(result.decision.previousPeakMs, 170);
  const warm = guardedPlan(ids, groups, times, { startupMs: 1000 });
  assert.equal(warm.decision.adopted, false);
  assert.equal(warm.peakMs, 1170);
  const cold = guardedPlan(ids, warm, {});
  assert.equal(cold.peakMs, null);
  assert.deepEqual(
    cold.lanes.map((l) => l.items),
    groups,
  );
  assert.throws(() => guardedPlan(ids, groups, times, { shards: 4 }));
  assert.throws(() => guardedPlan([...ids, "e"], groups, times));
});

test("retain original splits on uncertain inventory, parallelism drift or small gains", () => {
  const ids = ["a", "b", "c", "d"];
  const lanes = [
    ["a", "b"],
    ["c", "d"],
  ];
  const t = { a: 90, b: 80, c: 10, d: 20 };
  const profile = { workers: 2, observedWorkers: 2 };
  assert.equal(propose(ids, lanes, t, profile).plan.peakMs, 100);
  assert.equal(propose(ids, lanes, { ...t, c: 80, d: 70 }, profile).plan, null);
  assert.equal(propose(ids, lanes, t, { ...profile, workers: 1 }).plan, null);
  assert.equal(propose(ids, lanes, { a: 9 }, profile).plan, null);
  assert.throws(() => propose(ids, [["a"], ["b"]], t, profile));
});
test("CASru adapter separates search and honors project worker counts", () => {
  const inventory = Object.fromEntries(Object.keys(seed).map((k) => [k, Object.keys(seed[k])]));
  const original = {
    "ui-1/3": "export-search",
    "ui-2/3": "/web/search",
    "ui-3/3": "^(?!.*(?:export-search|/web/search)).*",
    "integration-1/2": "^(?!.*(?:search/(?:switch|lookup)|backfill/capture)).*",
    "integration-2/2": "(?:search/(?:switch|lookup)|backfill/capture)",
  };
  const { patterns, decisions } = partition(inventory, original, [], 1);
  assert.equal(decisions.integration.reason, "worker profile mismatch");
  assert.equal(patterns["integration-2/2"], original["integration-2/2"]);
  const history = JSON.parse(
    readFileSync(new URL("../examples/casru/single-worker.json", import.meta.url), "utf8"),
  );
  const measured = partition(inventory, original, history, 1);
  assert.equal(measured.decisions.integration.source, "history");
  assert.equal(measured.decisions.integration.reason, "increased total job time");
  assert.equal(measured.patterns["integration-1/2"], original["integration-1/2"]);
  assert.equal(measured.patterns["integration-2/2"], original["integration-2/2"]);
  assert.equal(measured.decisions.ui.reason, "observed improvement");
  assert.equal(
    partition(inventory, original, history, 1, { trial: true }).decisions.integration.reason,
    "predicted improvement",
  );
  assert.equal(measured.patterns["ui-2/3"], patterns["ui-2/3"]);
  assert.equal(partition(inventory, original, history, 2).decisions.integration.source, "seed");
  const regex = Object.entries(patterns)
    .filter(([k]) => k.startsWith("ui-"))
    .map(([, p]) => new RegExp(p));
  for (const id of [...inventory.ui, ".features-gen/features/web/new.feature.spec.js"]) {
    assert.equal(regex.filter((r) => r.test(`/tmp/${id}`)).length, 1);
  }
  const search = regex.find((r) =>
    r.test("/tmp/.features-gen/features/web/search.feature.spec.js"),
  );
  assert.equal(inventory.ui.filter((id) => search.test(`/tmp/${id}`)).length, 1);
  assert.equal(search, regex[1]);
  assert.equal(
    partition(inventory, original, [], 2).decisions.integration.reason,
    "insufficient gain",
  );
});
