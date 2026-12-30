import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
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

test("exclude overlapping runs and score the unchanged plan when a policy declines", () => {
  const history = [0, 1, 2].map((i) => ({
    run: i,
    start: new Date(10000 * i).toISOString(),
    end: new Date(i === 1 ? 40000 : 10000 * i + 5000).toISOString(),
    ui: [
      { ms: 17, costs: { x: 11, y: 5 } },
      { ms: 8, costs: { z: 6 } },
    ],
  }));
  const stats = replay(history, ["ui"], 2, ({ history: earlier }) => {
    assert.deepEqual(
      earlier.map((r) => r.run),
      [0],
    );
    return { plan: null, reason: "unchanged" };
  });
  assert.equal(stats.rows[0].savedPercent, 0);
  assert.equal(stats.rows[0].decisions.ui, "unchanged");
});

test("verified replay pairs can be read offline and cannot be counted twice", () => {
  const script = fileURLToPath(new URL("../scripts/current-benchmark.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { all, ui, integration, changed } = JSON.parse(result.stdout);
  assert.equal(all.cases, 139);
  assert.equal(all.cases, ui.cases + integration.cases);
  assert.equal(changed.cases, 52);
  assert.ok(all.rows.length >= 5);
  assert.equal(all.leaveOneOut.length, all.rows.length);
  for (const [i, entry] of all.leaveOneOut.entries()) {
    assert.equal(entry.omittedRuns.length, 2);
    for (const v of [0, 1]) {
      assert.equal(entry.combinedJobMs[v] + all.rows[i][v].total, all.combinedJobMs[v]);
      assert.equal(
        entry.combinedPlaywrightMs[v] + all.rows[i][v].testTotal,
        all.combinedPlaywrightMs[v],
      );
      assert.ok(all.rows[i][v].testPeak <= all.rows[i][v].peak + 1000);
    }
  }
  const duplicate = run("--append", "52641855226", "52641859515");
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /Run already included/);
  const invalid = run("--append", "1e4", "20");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Expected numeric workflow run IDs/);
});
