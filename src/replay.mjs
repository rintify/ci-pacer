import { balance, check, median } from "./balance.mjs";
import { train } from "./history.mjs";

// Hold the per-machine residual (checkout, fixtures, uploads and noise) fixed.
// Costs from the held-out run score a schedule; only strictly older runs train it.
export function simulate(sample, group, learned) {
  const lanes = sample[group];
  const costs = Object.assign(Object.create(null), ...lanes.map((l) => l.costs));
  const ids = lanes.flatMap((l) => Object.keys(l.costs));
  const plan = balance(ids, learned, { shards: lanes.length });
  const sum = (items) => items.reduce((n, id) => n + costs[id], 0);
  const residual = lanes.map((l) => Math.max(0, l.ms - sum(Object.keys(l.costs))));
  const estimate = plan.lanes.map((lane, i) => residual[i] + sum(lane.items));
  return { actual: lanes.map((l) => l.ms), estimate, unknown: plan.unknown };
}

export function replay(runs, groups, window = 5) {
  check(
    Number.isInteger(window) && window > 0 && runs.length > window,
    "Need hold-out runs after learning",
  );
  const rows = [];
  for (let i = window; i < runs.length; i++) {
    const sample = runs[i];
    const previous = runs.slice(i - window, i);
    const results = groups.map((g) => simulate(sample, g, train(previous, g)));
    const before = Math.max(sample.otherMs ?? 0, ...results.flatMap((r) => r.actual));
    const after = Math.max(sample.otherMs ?? 0, ...results.flatMap((r) => r.estimate));
    rows.push({
      run: sample.run,
      beforeMs: before,
      estimatedMs: after,
      savedPercent: Math.round((1 - after / before) * 1000) / 10,
      unknown: results.flatMap((r) => r.unknown).length,
    });
  }
  return {
    rows,
    medianBeforeMs: median(rows.map((r) => r.beforeMs)),
    medianEstimatedMs: median(rows.map((r) => r.estimatedMs)),
    medianSavedPercent: median(rows.map((r) => r.savedPercent)),
    regressions: rows.filter((r) => r.estimatedMs > r.beforeMs).length,
  };
}
