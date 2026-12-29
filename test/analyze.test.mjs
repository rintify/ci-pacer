import assert from "node:assert/strict";
import test from "node:test";
import { analyze, workflowRuns } from "../src/analyze.mjs";

test("wall clock, total work, matrix headroom and last finish are distinct", async () => {
  const t = (n) => new Date(n).toISOString();
  const job = (name, start, end) => ({
    name,
    conclusion: "success",
    started_at: t(start),
    completed_at: t(end),
  });
  const pages = [
    { workflow_runs: [{ id: 42, created_at: t(0) }] },
    {
      total_count: 4,
      jobs: [job("validate (ui-1/2)", 1000, 2000), job("validate (ui-2/2)", 1000, 4000)],
    },
    { total_count: 4, jobs: [job("gate", 4100, 4500), job("reports", 4400, 5000)] },
  ];
  const runs = await workflowRuns(async () => JSON.stringify(pages.shift()), {
    workflow: "test.yml",
  });
  const report = analyze(runs, "gate");
  assert.equal(report.wall.medianMs, 4500);
  assert.equal(report.totalJobTime.medianMs, 5000);
  assert.equal(report.theoreticalPoolHeadroom[0].medianMs, 1000);
  assert.deepEqual(report.lastFinishCounts, { "validate (ui-2/2)": 1 });
  assert.throws(() => analyze(runs, "missing"));
});
