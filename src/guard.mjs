import { balance, check, learn, verify } from "./balance.mjs";
import { admission } from "./evidence.mjs";

// A conservative admission check for replacing an existing partition. Compare only
// the movable work; never reduce coverage or change the number of machines here.
export function propose(
  ids,
  groups,
  times,
  { workers, observedWorkers, solo = [], minGain = 0.1, startupMs = 0, evidence } = {},
) {
  check(Number.isFinite(minGain) && minGain >= 0 && minGain <= 1, "Invalid gain threshold");
  const retain = (reason) => ({ reason, plan: null });
  if (!Number.isInteger(workers) || workers < 1 || workers !== observedWorkers)
    return retain("worker profile mismatch");
  if (groups.some((items) => !items.length)) return retain("empty original lane");
  verify(ids, { version: 1, lanes: groups.map((items) => ({ items })) });
  if (ids.some((id) => !Object.hasOwn(times, id))) return retain("unmeasured inventory");
  let plan = balance(ids, times, { shards: groups.length, solo, startupMs });
  // Keep isolated fixtures on their existing runner (including runner-specific caches).
  for (const id of solo) {
    const target = groups.findIndex((items) => items.length === 1 && items[0] === id);
    if (target < 0) continue;
    const from = plan.lanes.findIndex((lane) => lane.items[0] === id);
    [plan.lanes[from], plan.lanes[target]] = [plan.lanes[target], plan.lanes[from]];
  }
  const previous =
    startupMs +
    Math.max(
      ...groups.map((items) => items.reduce((n, id) => n + Math.max(1, Math.round(times[id])), 0)),
    );
  let gain = 1 - plan.peakMs / previous;
  let reason = "predicted improvement";
  if (evidence !== undefined && gain > 0 && gain + Number.EPSILON >= minGain) {
    const actual = admission(groups, evidence, { workers, minGain, solo });
    if (!actual.adopt) return { ...retain(actual.reason), gain };
    // A successful experiment only validates that exact split. Reprice it with
    // current observations, even when an untested split now looks faster.
    const lanes = actual.groups.map((items) => ({
      items: [...items].sort((a, b) => times[b] - times[a]),
      ms: items.reduce((sum, id) => sum + Math.max(1, Math.round(times[id])), startupMs),
    }));
    plan = { ...plan, lanes, peakMs: Math.max(...lanes.map((l) => l.ms)) };
    gain = 1 - plan.peakMs / previous;
    reason = actual.reason;
  }
  return gain + Number.EPSILON >= minGain && gain > 0
    ? { reason, plan, gain }
    : { ...retain("insufficient gain"), gain };
}

// Apply a guard to a known, independently enumerated assignment. Never trust the
// old duration fields, even if the input happens to be a CI Pacer plan.
export function guardedPlan(
  ids,
  baseline,
  history,
  { shards, solo = [], startupMs = 0, minGain = 0.1, evidence, workers = 1 } = {},
) {
  check(Number.isSafeInteger(workers) && workers > 0, "Invalid worker count");
  const times = learn([history]);
  const original = Array.isArray(baseline)
    ? { version: 1, lanes: baseline.map((items) => ({ items })) }
    : baseline;
  verify(ids, original);
  const groups = original.lanes.map((l) => l.items);
  check(
    shards === undefined || shards === groups.length,
    "Baseline and requested lane counts differ",
  );
  check(
    Number.isSafeInteger(startupMs) && startupMs >= 0 && startupMs <= 86400000,
    "Invalid startup time",
  );
  check(
    new Set(solo).size === solo.length &&
      solo.every((id) => groups.some((items) => items.length === 1 && items[0] === id)),
    "Dedicated tasks must have a dedicated baseline lane",
  );
  const unknown = ids.filter((id) => !Object.hasOwn(times, id)).sort();
  const { plan, reason, gain } = propose(ids, groups, times, {
    solo,
    startupMs,
    minGain,
    workers,
    observedWorkers: workers,
    evidence,
  });
  const lanes = groups.map((items) => ({
    items,
    ms: items.some((id) => !Object.hasOwn(times, id))
      ? null
      : items.reduce((n, id) => n + Math.max(1, Math.round(times[id])), startupMs),
  }));
  const previousPeakMs = unknown.length ? null : Math.max(...lanes.map((l) => l.ms));
  return {
    ...(plan ?? {
      version: 1,
      lanes,
      unknown,
      peakMs: previousPeakMs,
      totalMs: unknown.length ? null : lanes.reduce((n, l) => n + l.ms, 0),
    }),
    decision: { adopted: Boolean(plan), reason, previousPeakMs, gain: gain ?? null },
  };
}
