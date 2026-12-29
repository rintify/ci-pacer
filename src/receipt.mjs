import { createHash } from "node:crypto";
import { arch, availableParallelism, platform } from "node:os";
import { check, validId, verify } from "./balance.mjs";
import { comparison } from "./compare.mjs";
import { fingerprint, inventoryHash } from "./evidence.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const idKey = (id) => createHash("sha256").update(validId(id)).digest("hex");
const hash = (s) => typeof s === "string" && /^[0-9a-f]{64}$/u.test(s);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

// These are consistency checks, not signed attestations. Only use artifacts
// from trusted jobs. Don't include argument strings, paths or log output.
export function receipt(plan, { runId, command, workers, startedMs }, result, costs) {
  const groups = plan.lanes.map((l) => l.items);
  const items = groups[result.lane - 1];
  check(result.success && items && items.length === result.items, "Incomplete execution");
  verify(Object.keys(costs), { version: 1, lanes: [{ items }] });
  const layout = groups.map((l) => l.map(idKey));
  return {
    version: 1,
    kind: "ci-pacer-each",
    success: true,
    run: digest(validId(runId)),
    profile: digest([
      platform(),
      arch(),
      availableParallelism(),
      process.versions.node.split(".")[0],
      command,
    ]),
    workers,
    plan: digest(layout),
    lane: result.lane,
    lanes: groups.length,
    items: layout[result.lane - 1],
    startedMs,
    elapsedMs: Math.max(1, result.wallMs),
  };
}

function aggregate(ids, parts) {
  check(
    Array.isArray(parts) && parts.length && parts.length <= 256,
    "Expected one receipt per lane",
  );
  const sorted = [...parts].sort((a, b) => a.lane - b.lane);
  const first = sorted[0];
  check(
    hash(first.run) && hash(first.profile) && positive(first.workers) && first.workers <= 64,
    "Invalid receipt profile",
  );
  for (const [i, p] of sorted.entries()) {
    check(
      p.version === 1 && p.kind === "ci-pacer-each" && p.success === true,
      "Expected a successful per-item receipt",
    );
    check(
      p.lane === i + 1 && p.lanes === sorted.length && p.plan === first.plan,
      "Missing, duplicate or inconsistent lane",
    );
    check(
      p.run === first.run && p.profile === first.profile && p.workers === first.workers,
      "Mixed run or runner profile",
    );
    check(
      positive(p.startedMs) &&
        positive(p.elapsedMs) &&
        Number.isSafeInteger(p.startedMs + p.elapsedMs),
      "Invalid receipt timing",
    );
    check(Array.isArray(p.items) && p.items.length && p.items.every(hash), "Invalid receipt items");
  }
  const layout = sorted.map((p) => p.items);
  check(first.plan === digest(layout), "Assignment differs from the planned lanes");
  const keys = layout.flat();
  verify(fingerprint([ids])[0], { version: 1, lanes: layout.map((items) => ({ items })) });
  const starts = sorted.map((p) => p.startedMs);
  const durations = sorted.map((p) => p.elapsedMs);
  return {
    run: first.run,
    profile: first.profile,
    workers: first.workers,
    layout: layout.map((l) => [...l].sort()),
    cases: keys.length,
    caseSet: digest(keys.sort()),
    inventory: inventoryHash(ids),
    spanMs: Math.max(...sorted.map((p) => p.startedMs + p.elapsedMs)) - Math.min(...starts),
    peakMs: Math.max(...durations),
    totalMs: durations.reduce((n, x) => n + x, 0),
  };
}

export function evaluate(ids, before, after, options = {}) {
  const a = aggregate(ids, before);
  const b = aggregate(ids, after);
  check(a.run !== b.run, "Use different trial IDs");
  check(a.profile === b.profile && a.workers === b.workers, "Runner or command mismatch");
  check(a.layout.length === b.layout.length, "Different lane counts");
  return comparison(a, b, "per-item commands only", options);
}

export function selectedPlan(ids, before, after, report) {
  const { adopt, reason } = report.recommendation;
  const selected = adopt ? after : before;
  const { peakMs, totalMs, run } = adopt ? report.after : report.before;
  const byKey = new Map(ids.map((id) => [idKey(id), id]));
  const lanes = [...selected]
    .sort((a, b) => a.lane - b.lane)
    .map((r) => ({
      items: r.items.map((k) => byKey.get(k)),
      ms: r.elapsedMs,
    }));
  const plan = {
    version: 1,
    lanes,
    peakMs,
    totalMs,
    unknown: [],
    decision: { adopted: adopt, reason, run },
  };
  verify(ids, plan);
  return plan;
}
