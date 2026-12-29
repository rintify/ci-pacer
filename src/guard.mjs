import { balance, check, verify } from "./balance.mjs";

// A conservative admission check for replacing an existing partition. Compare only
// the movable work; never reduce coverage or change the number of machines here.
export function propose(
  ids,
  groups,
  times,
  { workers, observedWorkers, solo = [], minGain = 0.1 } = {},
) {
  check(Number.isFinite(minGain) && minGain >= 0 && minGain <= 1, "Invalid gain threshold");
  const retain = (reason) => ({ reason, plan: null });
  if (!Number.isInteger(workers) || workers < 1 || workers !== observedWorkers)
    return retain("worker profile mismatch");
  if (groups.some((items) => !items.length)) return retain("empty original lane");
  verify(ids, { version: 1, lanes: groups.map((items) => ({ items })) });
  if (ids.some((id) => !Object.hasOwn(times, id))) return retain("unmeasured inventory");
  const plan = balance(ids, times, { shards: groups.length, solo });
  const previous = Math.max(
    ...groups.map((items) => items.reduce((n, id) => n + Math.max(1, Math.round(times[id])), 0)),
  );
  const gain = 1 - plan.peakMs / previous;
  return gain + Number.EPSILON >= minGain && gain > 0
    ? { reason: "predicted improvement", plan, gain }
    : { ...retain("insufficient gain"), gain };
}
