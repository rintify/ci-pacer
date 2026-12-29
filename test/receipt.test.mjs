import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { guardedPlan } from "../src/guard.mjs";
import { evaluate, receipt, selectedPlan } from "../src/receipt.mjs";

const groups = [
  ["a", "b"],
  ["c", "d"],
];
const ids = groups.flat();
function receipts(layout, runId, durations) {
  const plan = { version: 1, lanes: layout.map((items) => ({ items })) };
  return layout.map((items, i) =>
    receipt(
      plan,
      { runId, command: ["runner", "--token=example"], workers: 1, startedMs: 1200 },
      { lane: i + 1, success: true, items: items.length, wallMs: durations[i] },
      Object.fromEntries(items.map((id) => [id, 5])),
    ),
  );
}
const before = receipts(groups, "baseline", [170, 30]);
const after = receipts(
  [
    ["a", "d"],
    ["c", "b"],
  ],
  "candidate",
  [100, 100],
);
test("a portable comparison can qualify a measured split even if artifacts arrive unordered", () => {
  const r = evaluate(ids, [...before].reverse(), after);
  assert.equal(r.wallSavedPercent, 41.2);
  assert.equal(r.jobTimeSavedPercent, 0);
  assert.equal(r.recommendation.adopt, true);
  assert.equal(r.before.cases, 4);
  assert.deepEqual(
    selectedPlan(ids, before, after, r).lanes.map((l) => l.items),
    [
      ["a", "d"],
      ["c", "b"],
    ],
  );
  const conservative = evaluate(ids, before, after, { minGain: 0.5 });
  assert.deepEqual(
    selectedPlan(ids, before, after, conservative).lanes.map((l) => l.items),
    groups,
  );
  assert.equal(
    guardedPlan(ids, groups, { a: 90, b: 80, c: 20, d: 10 }, { evidence: [r] }).decision.reason,
    "observed improvement",
  );
  assert.doesNotMatch(JSON.stringify([before, r]), /runner|--token|baseline|candidate/);
});
test("reject stale, duplicated, modified or mismatched execution receipts", () => {
  const invalid = (changes) => [{ ...after[0], ...changes }, after[1]];
  for (const bad of [
    [after[0]],
    [after[0], after[0]],
    invalid({ success: false }),
    invalid({ run: before[0].run }),
    invalid({ items: before[0].items }),
    invalid({ elapsedMs: 0 }),
    invalid({ workers: 2 }),
    invalid({ profile: "abc" }),
    [],
    before,
    after.map((p) => ({ ...p, workers: 2 })),
    after.map((p) => ({ ...p, profile: "f".repeat(64) })),
  ]) {
    assert.throws(() => evaluate(ids, before, bad));
  }
  assert.throws(() => evaluate([...ids, "x"], before, after));
  assert.throws(() => evaluate(ids.slice(0, 3), before, after));
});
test("receipt CLI refuses to overwrite an old result and never issues a receipt on failure", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "pacer-proof-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../bin/pacer.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  const put = (file, data) => writeFileSync(join(cwd, file), JSON.stringify(data));
  put("ids", ["secret-path"]);
  put("plan", { version: 1, lanes: [{ items: ["secret-path"] }] });
  const args = ["run", "--input", "ids", "--plan", "plan", "--lane", "1", "--each"];
  const trial = (name, code) =>
    run(...args, "--receipt", name, "--trial-id", name, "--", process.execPath, "-e", code);
  assert.equal(trial("error", "process.exit(8)").status, 8);
  assert.ok(!existsSync(join(cwd, "error")));
  for (const name of ["first", "second"]) {
    const p = trial(name, "process.exit(0)");
    assert.equal(p.status, 0, p.stderr);
    assert.doesNotMatch(readFileSync(join(cwd, name), "utf8"), /secret-path|process.exit/);
  }
  assert.match(trial("first", "process.exit(7)").stderr, /fresh/);
  const result = run(
    "evaluate",
    "--input",
    "ids",
    "--before",
    "first",
    "--after",
    "second",
    "--write-plan",
    "next.json",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).after.cases, 1);
  assert.equal(run("verify", "--input", "ids", "--plan", "next.json").status, 0);
});
