import assert from "node:assert/strict";
import test from "node:test";
import { balance, learn, verify } from "../src/index.mjs";

test("dedicated fixtures keep their lane even when small", () => {
  const ids = ["slow", "other", "search", "normal"];
  const result = balance(
    ids,
    { slow: 100, search: 1, normal: 40, other: 20 },
    { shards: 3, solo: ["search"], startupMs: 5 },
  );
  assert.deepEqual(result.lanes[0], { items: ["search"], ms: 6 });
  assert.equal(result.totalMs, 176);
  verify(ids, result);
  assert.throws(() => balance(ids, {}, { shards: 1, solo: ["search"] }));
  assert.throws(() => balance(ids, {}, { shards: 3, solo: ["absent"] }));
});

test("skew, cold start and noisy history", () => {
  const ids = ["late", "tiny", "big", "small", "new"];
  const history = learn([
    { big: 500, small: 200, tiny: 1, late: 400, retired: 99 },
    { big: 502, small: 200, tiny: 1, late: 400 },
    { big: 90000, small: 200, tiny: 1, late: 400 },
  ]);
  const plan = balance(ids, history, { shards: 3, startupMs: 100 });
  verify(ids, plan);
  assert.equal(plan.peakMs, 602);
  assert.deepEqual(plan.unknown, ["new"]);
  assert.deepEqual(balance([...ids].reverse(), history, { shards: 3, startupMs: 100 }), plan);
  assert.equal(balance(ids, {}, { shards: 10 }).lanes.length, 5);
  assert.equal(balance(ids, {}, { shards: 5, targetMs: 11000, startupMs: 3000 }).lanes.length, 1);
  assert.equal(balance(ids, {}, { shards: 5, targetMs: 4500, startupMs: 3000 }).lanes.length, 5);
});

test("two small lanes achieve the exhaustive optimum including overhead", () => {
  for (let n = 2; n <= 13; n++) {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    const times = Object.fromEntries(ids.map((id, i) => [id, ((i * 411 + n * 19) % 103) + 1]));
    const sum = ids.reduce((a, id) => a + times[id], 0);
    let optimum = sum;
    for (let mask = 1; mask < 2 ** n - 1; mask++) {
      const a = ids.reduce((s, id, i) => s + (mask & (1 << i) ? times[id] : 0), 0);
      optimum = Math.min(optimum, Math.max(a, sum - a));
    }
    assert.equal(balance(ids, times, { shards: 2, startupMs: 17 }).peakMs, optimum + 17);
  }
});
test("reject broken plans, duplicates, invalid values and unscheduled work", () => {
  for (const bad of [[], ["a", "a"], ["a", ""], ["\n"], [null]]) {
    assert.throws(() => balance(bad, {}, { shards: 2 }));
  }
  for (const bad of [-1, 0, 1.1, 257, "2", NaN])
    assert.throws(() => balance(["a"], {}, { shards: bad }));
  for (const bad of [-1, "2", Infinity, null]) assert.throws(() => learn([{ a: bad }]));
  const plan = balance(["a", "b"], {}, { shards: 2 });
  assert.throws(() => verify(["a", "b", "c"], plan));
  plan.lanes[0].items = plan.lanes[1].items;
  assert.throws(() => verify(["a", "b"], plan));
});

test("reduce only measured capacity within the elapsed-time budget", () => {
  const times = { isolated: 100, small: 30, another: 30, medium: 45 };
  const ids = Object.keys(times);
  const options = { shards: 4, solo: ["isolated"], startupMs: 10 };
  const plan = balance(ids, times, { ...options, slackPercent: 5 });
  assert.equal(plan.lanes.length, 2);
  assert.equal(plan.capacity.savedStartupMs, 20);
  assert.equal(plan.peakMs, 115);
  assert.equal(balance(ids, times, { ...options, slackPercent: 0 }).lanes.length, 3);
  assert.equal(balance(ids, {}, { ...options, slackPercent: 100 }).lanes.length, 4);
  assert.throws(() => balance(ids, times, { ...options, slackPercent: 10, targetMs: 11 }));
  assert.throws(() => balance(ids, times, { ...options, slackPercent: -1 }));
});

test("preserve inventory, even with hostile IDs, under many lengths and shard counts", () => {
  for (let n = 1; n <= 120; n++) {
    const ids = ["__proto__", "constructor", ...Array.from({ length: n }, (_, i) => `日本語 ${i}`)];
    const costs = Object.fromEntries(ids.map((id, i) => [id, (i * 1703 + n) % 151]));
    const plan = balance(ids, learn([costs]), { shards: (n % 11) + 1 });
    verify(ids, plan);
    assert.deepEqual(plan.lanes.flatMap((l) => l.items).sort(), ids.sort());
    assert.ok(plan.lanes.every((l) => l.items.length > 0));
  }
});
