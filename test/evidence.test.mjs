import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { admission, assess, fingerprint, inventoryHash } from "../src/evidence.mjs";
import { guardedPlan } from "../src/guard.mjs";

const groups = [
  ["a", "b"],
  ["c", "d"],
];
const ids = groups.flat();
const times = { a: 90, b: 80, c: 20, d: 10 };
const changed = [
  ["a", "c"],
  ["b", "d"],
];
function record(layout, spanMs, peakMs, totalMs) {
  return {
    cases: 4,
    caseSet: "a".repeat(64),
    inventory: inventoryHash(ids),
    workers: 1,
    layout: fingerprint(layout),
    spanMs,
    peakMs,
    totalMs,
  };
}
const report = { before: record(groups, 180, 170, 200), after: record(changed, 120, 110, 200) };
const edit = (props) => ({ ...report, after: { ...report.after, ...props } });
const plan = (evidence, options) => guardedPlan(ids, groups, times, { evidence, ...options });
test("require a net measured improvement in both completion and longest job, even at the boundary", () => {
  assert.equal(assess(report).adopt, true);
  assert.equal(assess(edit({ spanMs: 162, peakMs: 153 })).adopt, true);
  assert.equal(plan([edit({ spanMs: 163 })]).decision.reason, "insufficient observed gain");
  assert.equal(plan([edit({ spanMs: 164, peakMs: 154 })]).decision.adopted, false);
  assert.equal(plan([report, edit({ totalMs: 201 })]).decision.reason, "increased total job time");
  assert.throws(() => plan([edit({ caseSet: "A".repeat(64) })]), /metrics/);
  assert.throws(() => plan([edit({ spanMs: 109 })]), /metrics/);
  assert.throws(() => plan([edit({ cases: 5 })]), /inventories/);
  assert.throws(() => plan([report], { workers: 0 }), /worker/);
});
test("reuse only the measured layout, reprice it and preserve dedicated lanes", () => {
  assert.equal(guardedPlan(ids, groups, times).peakMs, 100);
  const result = plan([report, report]);
  assert.equal(result.decision.reason, "observed improvement");
  assert.equal(result.peakMs, 110);
  assert.deepEqual(
    result.lanes.map((lane) => lane.items),
    changed,
  );
  assert.equal(
    guardedPlan(ids, groups, { ...times, c: 70, d: 1 }, { evidence: [report] }).decision.adopted,
    false,
  );
  const isolated = guardedPlan(
    [...ids, "db"],
    [groups[0], ["db"], groups[1]],
    { ...times, db: 10 },
    { evidence: [report], solo: ["db"] },
  );
  assert.deepEqual(
    isolated.lanes.map((lane) => lane.items),
    [changed[0], ["db"], changed[1]],
  );
  assert.equal(
    plan([
      report,
      edit({
        layout: fingerprint([
          ["a", "d"],
          ["b", "c"],
        ]),
      }),
    ]).decision.reason,
    "inconsistent measured assignments",
  );
});
test("mismatched worker, inventory, or original split cannot authorize an assignment", () => {
  assert.equal(assess(edit({ workers: 2 })).workersChanged, true);
  for (const evidence of [
    [],
    [edit({ workers: 2 })],
    [edit({ inventory: null })],
    [{ ...report, before: { ...report.before, layout: fingerprint(changed) } }],
  ]) {
    assert.equal(plan(evidence).decision.reason, "no matching measured comparison");
    assert.deepEqual(
      plan(evidence).lanes.map((l) => l.items),
      groups,
    );
  }
  assert.equal(plan([report], { workers: 2 }).decision.adopted, false);
  assert.throws(
    () =>
      admission(groups, [
        edit({
          layout: fingerprint([
            ["a", "d"],
            ["c", "a"],
          ]),
        }),
      ]),
    /Duplicate/,
  );
  assert.throws(() => plan([edit({ layout: [] })]), /lane count/);
});
test("shipped application evidence is reproducible from stored comparisons without private run links", () => {
  const saved = readFileSync(new URL("../examples/casru/evidence.json", import.meta.url), "utf8");
  const script = fileURLToPath(new URL("../scripts/evidence.mjs", import.meta.url));
  assert.deepEqual(
    JSON.parse(saved),
    JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8" })),
  );
  assert.doesNotMatch(saved, /github|5257\d{7}|\.feature\.spec\.js/u);
});

test("a faster process count is not evidence that changing file assignments was beneficial", () => {
  const workers = JSON.parse(
    readFileSync(new URL("../examples/casru/workers.json", import.meta.url), "utf8"),
  );
  assert.equal(workers.before.cases, 63);
  assert.equal(workers.before.caseSet, workers.after.caseSet);
  assert.deepEqual(workers.before.layout, workers.after.layout);
  assert.deepEqual(assess(workers), workers.recommendation);
  assert.equal(workers.recommendation.workersChanged, true);
  assert.equal(workers.recommendation.adopt, true);
});
