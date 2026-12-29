import assert from "node:assert/strict";
import test from "node:test";
import { queue } from "../src/execute.mjs";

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
