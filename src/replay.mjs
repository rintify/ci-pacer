import { balance, check, median, verify } from "./balance.mjs";
import { train } from "./history.mjs";

// Hold the per-machine residual (checkout, fixtures, uploads and noise) fixed.
// Costs from the held-out run score a schedule; only strictly older runs train it.
export function simulate(sample, group, learned, policy, history = []) {
  const lanes = sample[group];
  const costs = Object.assign(Object.create(null), ...lanes.map((l) => l.costs));
  const ids = lanes.flatMap((l) => Object.keys(l.costs));
  const original = lanes.map((l) => Object.keys(l.costs));
  const decision = policy
    ? policy({ group, ids, original, history, workers: lanes.map((l) => l.workers) })
    : { plan: balance(ids, learned, { shards: lanes.length }) };
  const plan = decision.plan ?? {
    version: 1,
    lanes: original.map((items) => ({ items })),
    unknown: [],
  };
  verify(ids, plan);
  check(plan.lanes.length === lanes.length, "Replay must keep the original number of lanes");
  const sum = (items) => items.reduce((n, id) => n + costs[id], 0);
  const residual = lanes.map((l) => Math.max(0, l.ms - sum(Object.keys(l.costs))));
  const estimate = plan.lanes.map((lane, i) => residual[i] + sum(lane.items));
  return {
    actual: lanes.map((l) => l.ms),
    estimate,
    unknown: plan.unknown,
    reason: decision.reason,
  };
}

export function replay(runs, groups, window = 5, policy) {
  check(
    Number.isInteger(window) && window > 0 && runs.length > window,
    "Need hold-out runs after learning",
  );
  const rows = [];
  for (let i = window; i < runs.length; i++) {
    const sample = runs[i];
    // Overlapping runs cannot provide timings until the earlier one finishes.
    const previous = runs
      .slice(0, i)
      .filter((r) => sample.start === undefined || Date.parse(r.end) <= Date.parse(sample.start))
      .slice(-window);
    check(previous.length > 0, "No completed history before this run");
    const results = groups.map((g) => simulate(sample, g, train(previous, g), policy, previous));
    const before = Math.max(sample.otherMs ?? 0, ...results.flatMap((r) => r.actual));
    const after = Math.max(sample.otherMs ?? 0, ...results.flatMap((r) => r.estimate));
    rows.push({
      run: sample.run,
      beforeMs: before,
      estimatedMs: after,
      savedPercent: Math.round((1 - after / before) * 1000) / 10,
      unknown: results.flatMap((r) => r.unknown).length,
      ...(policy
        ? { decisions: Object.fromEntries(groups.map((g, i) => [g, results[i].reason])) }
        : {}),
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
