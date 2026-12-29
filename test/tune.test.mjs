import assert from "node:assert/strict";
import test from "node:test";
import { receipt } from "../src/receipt.mjs";
import { tune } from "../src/tune.mjs";

const baseline = [
  ["a", "b"],
  ["c", "d"],
];
const ids = baseline.flat();
const times = { a: 90, b: 80, c: 20, d: 10 };
const command = ["runner", "--quiet"];

function mock({ regress, history = times } = {}) {
  const calls = [];
  return {
    calls,
    measure: async (plan, runId, cmd) => {
      calls.push(plan.lanes.map((l) => [...l.items]));
      const parts = plan.lanes.map(({ items }, i) => {
        const costs = Object.fromEntries(items.map((id) => [id, history[id]]));
        const ms =
          Object.values(costs).reduce((s, t) => s + t, 0) + (calls.length === regress ? 30 : 0);
        return receipt(
          plan,
          { runId, command: cmd, workers: 1, startedMs: 1000 },
          { lane: i + 1, items: items.length, success: true, wallMs: ms },
          costs,
        );
      });
      return { times: history, parts };
    },
  };
}
test("calibration alternates controls, rechecks all comparisons, and uses the tested order", async () => {
  const { calls, measure } = mock();
  const { plan, times: observed } = await tune(ids, command, { baseline, rounds: 2 }, measure);
  const candidate = [
    ["a", "d"],
    ["b", "c"],
  ];
  assert.deepEqual(calls, [baseline, candidate, candidate, baseline]);
  assert.equal(plan.decision.adopted, true);
  assert.deepEqual(
    plan.lanes.map((l) => l.items),
    candidate,
  );
  assert.equal(plan.calibration.runs, 4);
  assert.deepEqual(observed, times);
});
test("skip wasted trials on an already balanced baseline, and stop at the first observed regression", async () => {
  const equal = mock({ history: { a: 20, b: 20, c: 20, d: 20 } });
  const held = await tune(ids, command, { shards: 2, rounds: 5 }, equal.measure);
  assert.equal(held.plan.calibration.runs, 1);
  assert.equal(held.plan.decision.adopted, false);
  const costly = mock({ regress: 3 });
  const { plan } = await tune(ids, command, { baseline, rounds: 4 }, costly.measure);
  assert.equal(costly.calls.length, 4);
  assert.equal(plan.decision.adopted, false);
  assert.equal(plan.decision.reason, "increased total job time");
  assert.deepEqual(
    plan.lanes.map((l) => l.items),
    baseline,
  );
});
test("calibration rejects unsafe settings before launch and propagates real failures", async () => {
  const { calls, measure } = mock();
  for (const options of [
    { baseline, shards: 2 },
    { shards: 1 },
    { baseline, rounds: 6 },
    { baseline, minGain: -1 },
    {},
  ]) {
    await assert.rejects(tune(ids, command, options, measure));
  }
  await assert.rejects(tune(["a", "-flag"], command, { shards: 2 }, measure), /Refusing/);
  assert.equal(calls.length, 0);
  await assert.rejects(tune(ids, [process.execPath, "-e", "process.exit(9)"], { baseline }), {
    exitCode: 9,
  });
});
