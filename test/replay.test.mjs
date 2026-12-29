import assert from "node:assert/strict";
import test from "node:test";
import { replay } from "../src/replay.mjs";

test("holdouts are scored with measured costs, never used for fitting their own plan", () => {
  const first = {
    ui: [
      { ms: 10, costs: { a: 10 } },
      { ms: 10, costs: { b: 6, c: 4 } },
    ],
  };
  const second = {
    ui: [
      { ms: 15, costs: { a: 5, b: 10 } },
      { ms: 5, costs: { c: 5 } },
    ],
  };
  const stats = replay([first, second], ["ui"], 1);
  assert.equal(stats.medianEstimatedMs, 15);
  assert.equal(stats.medianSavedPercent, 0);
  assert.throws(() => replay([first], ["ui"], 1));
});
