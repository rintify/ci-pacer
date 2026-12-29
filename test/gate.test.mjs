import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gateGraph, gateOpportunities } from "../src/gate.mjs";

const def = `jobs:
  plan: {}
  validate:
    needs: plan
    strategy:
      matrix:
        index: [1,2]
  typecheck:
    needs: plan
    name: Types
  uploads:
    needs: validate
  gate:
    name: Ready
    needs: [validate,typecheck]
`;
const gate = gateGraph(def, "Ready");
test("saved gate measurements reproduce the full historical scenario ranking", () => {
  const read = (file) =>
    readFileSync(new URL(`../examples/casru/${file}`, import.meta.url), "utf8");
  const graph = gateGraph(read("needs.yml"), "pr-ci");
  const result = gateOpportunities(JSON.parse(read("gate-runs.json")), graph);
  assert.deepEqual({ definition: "local", ...result }, JSON.parse(read("gate.json")).gateModel);
  assert.equal(result.scenarios[0].name, "validate (ui)");
  assert.equal(result.scenarios[0].wouldHelp, 7);
  assert.ok(result.scenarios.every((x) => !["coverage", "records"].includes(x.name)));
});
const stamp = (n) => new Date(n * 1000).toISOString();
const job = (name, start, end, conclusion = "success") => ({
  name,
  conclusion,
  started_at: stamp(start),
  completed_at: stamp(end),
});
const run = (id, jobs) => ({ id, jobs, created_at: stamp(0) });
const full = run(1, [
  job("plan", 1, 3),
  job("validate (ui-1/2)", 4, 14),
  job("validate (ui-2/2)", 4, 6),
  job("Types", 5, 13),
  job("uploads", 14, 15),
  job("Ready", 16, 17),
]);
const partial = run(2, [
  job("plan", 1, 3),
  job("validate", 3, 3, "skipped"),
  job("Types", 4, 8),
  job("Ready", 10, 11),
]);
test("gate model clips an ideal balance at another dependency and ignores later non-dependencies", () => {
  assert.deepEqual(
    gate.map((j) => j.id),
    ["plan", "validate", "typecheck", "gate"],
  );
  const model = gateOpportunities([full, partial], gate);
  assert.equal(model.runs, 2);
  assert.deepEqual(model.excluded, []);
  assert.ok(model.scenarios.every((s) => s.name !== "uploads"));
  assert.deepEqual(
    model.scenarios.find((s) => s.action === "ideal-balance"),
    {
      action: "ideal-balance",
      name: "validate (ui)",
      present: 1,
      wouldHelp: 1,
      averageSavedMs: 500,
      medianSavedMs: 500,
      bestSavedMs: 1000,
    },
  );
  assert.equal(
    model.scenarios.find((s) => s.action === "reduce-job-by-25-percent" && s.name === "plan")
      .averageSavedMs,
    500,
  );
  assert.equal(
    model.scenarios.find((s) => s.action === "remove-start-delay" && s.name === "Ready")
      .averageSavedMs,
    2000,
  );
});
test("incomplete or inconsistent runs are excluded and never inflate an estimate", () => {
  const incomplete = run(
    3,
    full.jobs.filter((j) => j.name !== "Types"),
  );
  const unready = run(4, [...full.jobs.slice(0, -1), job("Ready", 13, 16)]);
  const collision = run(5, [...full.jobs, full.jobs[0]]);
  const result = gateOpportunities([full, incomplete, unready, collision], gate);
  assert.deepEqual(
    result.excluded.map((s) => s.run),
    [3, 4, 5],
  );
  assert.throws(() => gateOpportunities([incomplete], gate), /No runs/);
  const truncated = run(
    6,
    full.jobs.filter((j) => j.name !== "validate (ui-2/2)"),
  );
  assert.ok(
    gateOpportunities([truncated], gate).scenarios.every((s) => s.action !== "ideal-balance"),
  );
});
test("safe YAML parsing, bounded matrix names and invalid dependency graphs", () => {
  const named = def.replace(
    "    strategy:",
    `    name: validate (\${{ matrix.test }})\n    strategy:`,
  );
  assert.equal(gateOpportunities([full], gateGraph(named, "Ready")).runs, 1);
  assert.throws(() => gateGraph(named.replace("matrix.test", "secrets.value"), "Ready"), /dynamic/);
  assert.throws(() => gateGraph(def.replace("needs: plan", "needs: gate"), "Ready"), /cycle/);
  assert.throws(() => gateGraph(def.replace("needs: plan", "needs: missing"), "Ready"), /Missing/);
  assert.throws(() => gateGraph(def, "unknown"));
  assert.throws(() => gateGraph("jobs: {a: {}, a: {}}", "a"));
  assert.throws(() => gateGraph("jobs: {a: {uses: file}}", "a"), /unsupported/);
});
