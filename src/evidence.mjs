import { createHash } from "node:crypto";
import { check, verify } from "./balance.mjs";

const key = (id) => createHash("sha256").update(id).digest("hex");

export function fingerprint(groups) {
  return groups.map((items) => items.map(key).sort());
}

export function inventoryHash(ids) {
  return createHash("sha256")
    .update(JSON.stringify([...ids].sort()))
    .digest("hex");
}

// Never allow a timing report to remove or inject a task.
export function assess({ before, after }, { minGain = 0.1 } = {}) {
  check(Number.isFinite(minGain) && minGain >= 0 && minGain <= 1, "Invalid required gain");
  for (const record of [before, after]) {
    check(
      record &&
        Number.isSafeInteger(record.cases) &&
        record.cases > 0 &&
        typeof record.caseSet === "string" &&
        /^[\da-f]{64}$/u.test(record.caseSet) &&
        [record.spanMs, record.peakMs, record.totalMs].every(
          (n) => Number.isSafeInteger(n) && n > 0,
        ) &&
        record.spanMs >= record.peakMs &&
        record.totalMs >= record.peakMs,
      "Invalid comparison metrics",
    );
  }
  check(
    before.caseSet === after.caseSet && before.cases === after.cases,
    "Different test inventories",
  );
  const gain = Math.min(1 - after.spanMs / before.spanMs, 1 - after.peakMs / before.peakMs);
  const workersChanged = before.workers !== after.workers;
  const increased = after.totalMs > before.totalMs;
  const enough = gain > 0 && gain + Number.EPSILON >= minGain;
  return {
    adopt: enough && !increased,
    workersChanged,
    reason: increased
      ? "increased total job time"
      : !enough
        ? "insufficient observed gain"
        : "observed improvement",
  };
}

export function admission(groups, reports, { workers = 1, minGain = 0.1, solo = [] } = {}) {
  check(Array.isArray(reports), "Expected comparison reports");
  check(Number.isSafeInteger(workers) && workers > 0, "Invalid worker count");
  const ids = groups.flat();
  verify(ids, { version: 1, lanes: groups.map((items) => ({ items })) });
  const byKey = new Map(ids.map((id) => [key(id), id]));
  const exclusive = new Set(solo);
  const fixed = (items) => items.length === 1 && exclusive.has(items[0]);
  check(groups.filter(fixed).length === solo.length, "Invalid dedicated lanes");
  const all = inventoryHash(ids);
  const rest = inventoryHash(ids.filter((id) => !exclusive.has(id)));
  let measured;
  for (const report of reports) {
    const score = assess(report, { minGain });
    const { before, after } = report;
    if (
      ![all, rest].includes(before.inventory) ||
      before.inventory !== after.inventory ||
      score.workersChanged ||
      before.workers !== workers
    )
      continue;
    const includesSolo = before.inventory === all;
    const scoped = groups.filter((items) => includesSolo || !fixed(items));
    if (JSON.stringify(fingerprint(scoped)) !== JSON.stringify(before.layout)) continue;
    if (!score.adopt) return { adopt: false, reason: score.reason };
    check(
      Array.isArray(after.layout) && after.layout.length === scoped.length,
      "Invalid measured lane count",
    );
    let index = 0;
    const candidate = groups.map((items) => {
      if (!includesSolo && fixed(items)) return items;
      const row = after.layout[index++];
      check(Array.isArray(row) && row.length, "Invalid measured lane");
      const next = row.map((k) => byKey.get(k));
      check(!fixed(items) || (next.length === 1 && next[0] === items[0]), "Dedicated task moved");
      return next;
    });
    verify(ids, { version: 1, lanes: candidate.map((items) => ({ items })) });
    if (measured && JSON.stringify(candidate) !== JSON.stringify(measured))
      return { adopt: false, reason: "inconsistent measured assignments" };
    measured = candidate;
  }
  return measured
    ? { adopt: true, reason: "observed improvement", groups: measured }
    : { adopt: false, reason: "no matching measured comparison" };
}
