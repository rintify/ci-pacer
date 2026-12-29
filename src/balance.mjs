// No I/O: the same inventory and timings must yield the same plan on every runner.
export function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function validId(id) {
  check(
    typeof id === "string" && id.trim().length && !/\p{Cc}/u.test(id),
    "Expected a nonempty task ID without control characters",
  );
  return id;
}

function inventory(ids) {
  check(Array.isArray(ids) && ids.length, "Empty inventory: refusing an empty success");
  const seen = new Set(ids.map(validId));
  check(seen.size === ids.length, "Duplicate task ID");
  return seen;
}

export function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function ms(n) {
  check(
    Number.isFinite(n) && n >= 0 && n <= 86400000,
    "Expected milliseconds between 0 and 86400000",
  );
  return Math.max(1, Math.round(n));
}

export function learn(samples) {
  check(Array.isArray(samples), "Expected a list of timing maps");
  const observations = new Map();
  for (const sample of samples) {
    check(sample && typeof sample === "object" && !Array.isArray(sample), "Invalid timing map");
    for (const [id, time] of Object.entries(sample)) {
      validId(id);
      if (!observations.has(id)) observations.set(id, []);
      observations.get(id).push(ms(time));
    }
  }
  return Object.fromEntries(
    [...observations].map(([id, times]) => [id, Math.round(median(times))]),
  );
}

export function verify(ids, plan) {
  const left = inventory(ids);
  check(
    plan?.version === 1 &&
      Array.isArray(plan.lanes) &&
      plan.lanes.length > 0 &&
      plan.lanes.length <= 256,
    "Invalid plan",
  );
  for (const lane of plan.lanes) {
    check(Array.isArray(lane.items) && lane.items.length, "Empty lane");
    for (const id of lane.items) check(left.delete(id), `Duplicate or unexpected task: ${id}`);
  }
  check(left.size === 0, `Missing task: ${left.values().next().value}`);
}

const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Break symmetry by fixing the longest item on the first lane. For small
// pools search every potentially better split with a deterministic bound.
function improvePair(lanes, sorted, cost, startup) {
  const total = lanes[0].ms + lanes[1].ms - 2 * startup;
  const bound = Math.max(cost.get(sorted[0]), Math.ceil(total / 2));
  let peak = Math.max(lanes[0].ms, lanes[1].ms) - startup;
  if (peak === bound) return lanes;
  const left = [sorted[0]],
    right = [];
  function search(i, a, b) {
    if (peak === bound || Math.max(a, b) >= peak) return;
    if (i === sorted.length) {
      peak = Math.max(a, b);
      lanes = [
        { items: [...left], ms: a + startup },
        { items: [...right], ms: b + startup },
      ];
      return;
    }
    const id = sorted[i],
      time = cost.get(id);
    for (const first of a < b ? [true, false] : [false, true]) {
      if (first && a === b) continue;
      const group = first ? left : right;
      group.push(id);
      search(i + 1, a + (first ? time : 0), b + (first ? 0 : time));
      group.pop();
    }
  }
  search(1, cost.get(sorted[0]), 0);
  return lanes;
}
// Meet in the middle: the closest subset to half of the work is sufficient.
// Integer millisecond totals remain exact, and each mask has at most 17 bits.
function splitPair(initial, ids, cost, startup) {
  const total = initial[0].ms + initial[1].ms - 2 * startup;
  const lower = Math.max(cost.get(ids[0]), Math.ceil(total / 2));
  let best = Math.max(...initial.map((l) => l.ms)) - startup;
  if (best === lower) return initial;
  const mid = Math.floor(ids.length / 2);
  function sums(group) {
    const values = new Float64Array(1 << group.length);
    for (let i = 1; i < values.length; i++) {
      const bit = i & -i;
      values[i] = values[i - bit] + cost.get(group[31 - Math.clz32(bit)]);
    }
    return values;
  }
  const left = sums(ids.slice(0, mid)),
    right = sums(ids.slice(mid));
  const order = Array.from(right.keys()).sort((a, b) => right[a] - right[b]);
  let masks;
  for (let i = 1; i < left.length && best > lower; i += 2) {
    const target = total / 2 - left[i];
    let lo = 0,
      hi = order.length;
    while (lo < hi) {
      const k = (lo + hi) >>> 1;
      if (right[order[k]] < target) lo = k + 1;
      else hi = k;
    }
    for (const j of [order[lo], order[lo - 1]]) {
      if (j === undefined) continue;
      const sum = left[i] + right[j],
        peak = Math.max(sum, total - sum);
      if (peak < best) {
        best = peak;
        masks = [i, j];
      }
    }
  }
  if (!masks) return initial;
  const lanes = [
    { items: [], ms: startup },
    { items: [], ms: startup },
  ];
  for (const [i, id] of ids.entries()) {
    const chosen = i < mid ? masks[0] & (1 << i) : masks[1] & (1 << (i - mid));
    const lane = lanes[chosen ? 0 : 1];
    lane.items.push(id);
    lane.ms += cost.get(id);
  }
  return lanes;
}
// Deterministic search budget keeps plans identical across CI machines.
// The original heuristic is always an admissible incumbent.
function refine(initial, ids, cost, startup) {
  const size = initial.length;
  let best = Math.max(...initial.map((l) => l.ms)),
    result = initial;
  const total = initial.reduce((s, l) => s + l.ms, 0);
  const bound = Math.max(
    Math.ceil(total / size),
    startup + cost.get(ids[0]),
    startup + cost.get(ids[size - 1]) + cost.get(ids[size]),
  );
  if (best <= bound) return initial;
  const lanes = initial.map(() => ({ items: [], ms: startup }));
  let remaining = 50000;
  function search(i, peak) {
    if (peak >= best || best <= bound || --remaining < 0) return;
    if (i === ids.length) {
      best = peak;
      result = lanes.map((l) => ({ items: [...l.items], ms: l.ms }));
      return;
    }
    const id = ids[i],
      work = cost.get(id);
    let last = -1;
    for (const lane of [...lanes].sort((a, b) => a.ms - b.ms)) {
      if (remaining < 0 || best <= bound || lane.ms + work >= best) break;
      if (lane.ms === last) continue;
      last = lane.ms;
      lane.ms += work;
      lane.items.push(id);
      search(i + 1, Math.max(peak, lane.ms));
      lane.items.pop();
      lane.ms -= work;
    }
  }
  search(0, startup);
  return result;
}
function schedule(sorted, cost, size, startupMs) {
  const lanes = Array.from({ length: size }, () => ({ ms: startupMs, items: [] }));
  // Longest processing time first; break ties by stable lane index.
  for (const id of sorted) {
    const lane = lanes.reduce((a, b) => (a.ms <= b.ms ? a : b));
    lane.items.push(id);
    lane.ms += cost.get(id);
  }
  // Bounded pair exchanges lower the sum of squared loads without raising the maximum.
  if (size > 1 && sorted.length <= 1000) {
    for (let pass = 0; pass < 12; pass++) {
      const high = lanes.reduce((a, b) => (a.ms >= b.ms ? a : b));
      const low = lanes.reduce((a, b) => (a.ms <= b.ms ? a : b));
      const gap = high.ms - low.ms;
      if (gap <= 1) break;
      let best = gap,
        change;
      for (const [i, x] of high.items.entries()) {
        for (const [j, y] of low.items.entries()) {
          const delta = cost.get(x) - cost.get(y);
          const next = Math.abs(gap - 2 * delta);
          if (next < best) {
            best = next;
            change = { i, j, delta };
          }
        }
      }
      if (!change) break;
      const { i, j, delta } = change;
      [high.items[i], low.items[j]] = [low.items[j], high.items[i]];
      high.ms -= delta;
      low.ms += delta;
    }
  }
  if (size === 2 && sorted.length <= 18) return improvePair(lanes, sorted, cost, startupMs);
  if (size === 2 && sorted.length <= 34) return splitPair(lanes, sorted, cost, startupMs);
  if (size >= 3 && size <= 8 && sorted.length > size && sorted.length <= 32)
    return refine(lanes, sorted, cost, startupMs);
  return lanes;
}

export function balance(
  ids,
  history = {},
  { shards = 1, startupMs = 0, targetMs, solo = [], slackPercent } = {},
) {
  inventory(ids);
  check(Number.isInteger(shards) && shards >= 1 && shards <= 256, "Expected 1..256 shards");
  ms(startupMs);
  check(Number.isInteger(startupMs), "Expected an integer startup time");
  if (targetMs !== undefined)
    check(Number.isSafeInteger(targetMs) && targetMs > 0, "Invalid target time");
  if (slackPercent !== undefined) {
    check(
      Number.isFinite(slackPercent) &&
        slackPercent >= 0 &&
        slackPercent <= 100 &&
        targetMs === undefined,
      "Choose either a target or a slack percentage between 0 and 100",
    );
    const full = balance(ids, history, { shards, startupMs, solo });
    if (full.unknown.length > 0 || full.lanes.length === 1) return full;
    const target = Math.floor(full.peakMs * (1 + slackPercent / 100));
    const economical = balance(ids, history, { shards, startupMs, solo, targetMs: target });
    return {
      ...economical,
      capacity: {
        maxLanes: full.lanes.length,
        fullPeakMs: full.peakMs,
        slackPercent,
        savedStartupMs: full.totalMs - economical.totalMs,
      },
    };
  }
  const times = learn([history]);
  const unknown = ids.filter((id) => !Object.hasOwn(times, id)).sort();
  const known = ids.filter((id) => Object.hasOwn(times, id)).map((id) => times[id]);
  const fallback = known.length ? Math.round(median(known)) : 1000;
  const cost = new Map(ids.map((id) => [id, Object.hasOwn(times, id) ? times[id] : fallback]));
  check(
    Array.isArray(solo) && new Set(solo).size === solo.length && solo.every((id) => cost.has(id)),
    "Unknown or duplicate dedicated task",
  );
  if (solo.length) {
    const exclusive = new Set(solo);
    const rest = ids.filter((id) => !exclusive.has(id));
    check(
      shards >= solo.length + Number(rest.length > 0),
      "Insufficient lanes for dedicated tasks",
    );
    const lanes = [...solo].sort().map((id) => ({ items: [id], ms: startupMs + cost.get(id) }));
    if (rest.length) {
      const remaining = Object.fromEntries(rest.map((id) => [id, cost.get(id)]));
      lanes.push(
        ...balance(rest, remaining, { shards: shards - solo.length, startupMs, targetMs }).lanes,
      );
    }
    const plan = {
      version: 1,
      unknown,
      lanes,
      peakMs: Math.max(...lanes.map((l) => l.ms)),
      totalMs: lanes.reduce((s, l) => s + l.ms, 0),
    };
    verify(ids, plan);
    return plan;
  }
  const sorted = [...ids].sort((a, b) => cost.get(b) - cost.get(a) || byId(a, b));
  const limit = Math.min(ids.length, shards);
  const total = [...cost.values()].reduce((a, b) => a + b, 0);
  let count = limit;
  if (targetMs > startupMs) count = Math.min(limit, Math.ceil(total / (targetMs - startupMs)));
  let best;
  for (; count <= limit; count++) {
    const lanes = schedule(sorted, cost, count, startupMs);
    const peakMs = Math.max(...lanes.map((l) => l.ms));
    if (!best || peakMs < best.peakMs)
      best = {
        version: 1,
        peakMs,
        totalMs: total + count * startupMs,
        unknown,
        lanes,
      };
    if (peakMs <= targetMs || peakMs === startupMs + cost.get(sorted[0])) break;
  }
  verify(ids, best);
  return best;
}
