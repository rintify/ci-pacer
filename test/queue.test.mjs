import assert from "node:assert/strict";
import test from "node:test";
import { queue } from "../src/execute.mjs";
import { parallelLane } from "../src/parallel.mjs";

test("provider numbering covers every lane once and rejects missing workers or ambiguous environments", () => {
  for (const [index, total, offset] of [
    ["CI_PACER_LANE", "CI_PACER_LANES", 1],
    ["CI_NODE_INDEX", "CI_NODE_TOTAL", 1],
    ["CIRCLE_NODE_INDEX", "CIRCLE_NODE_TOTAL", 0],
    ["BUILDKITE_PARALLEL_JOB", "BUILDKITE_PARALLEL_JOB_COUNT", 0],
  ]) {
    const env = (i) => ({ [index]: String(i + offset), [total]: "3" });
    assert.deepEqual(
      [0, 1, 2].map((i) => parallelLane(3, env(i))),
      [1, 2, 3],
    );
    assert.throws(() => parallelLane(3, env(3)));
    assert.throws(() => parallelLane(2, env(1)));
    assert.throws(() => parallelLane(3, { [index]: String(offset) }));
    assert.throws(() => parallelLane(3, { [index]: "", [total]: "3" }));
  }
  assert.throws(() => parallelLane(1, {}));
  assert.throws(() =>
    parallelLane(1, {
      CI_NODE_INDEX: "1",
      CI_NODE_TOTAL: "1",
      CIRCLE_NODE_INDEX: "0",
      CIRCLE_NODE_TOTAL: "1",
    }),
  );
});

test("work-conserving queue executes each item once, bounded, with stable result order", async () => {
  const executed = [];
  let active = 0,
    peak = 0;
  const items = [3, 1, 7, 2, 12, 5];
  const values = await queue(items, 3, async (id) => {
    peak = Math.max(++active, peak);
    executed.push(id);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return id * 2;
  });
  assert.equal(peak, 3);
  assert.deepEqual(executed, items);
  assert.deepEqual(
    values,
    items.map((n) => n * 2),
  );
});
test("failure drains in-flight jobs and stops new work", async () => {
  const seen = [];
  await assert.rejects(
    queue([1, 2, 3], 2, async (id) => {
      if (id === 1) throw Error("failed");
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(id);
    }),
    /failed/,
  );
  assert.deepEqual(seen, [2]);
  await assert.rejects(queue([1], 0, async () => null));
});
