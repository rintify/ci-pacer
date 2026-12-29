import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { check } from "./balance.mjs";
import { parseList } from "./playwright.mjs";

// Same test location AND title. Ignore the order, wall time, shard index and printed ordinal.
function caseIds(log) {
  const names = [];
  for (const raw of log.split(/\r?\n/u)) {
    const m = stripVTControlCharacters(raw).match(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z\s+✓\s+\d+\s+(\[[^\]]+\] › .+:\d+:\d+ › .*) \([\d.]+(?:ms|s|m|h)\)$/u,
    );
    if (m) names.push(createHash("sha256").update(m[1]).digest("hex"));
  }
  return names;
}
async function measure(get, id, prefix) {
  check(/^\d+$/u.test(String(id)), "Invalid run ID");
  const data = JSON.parse(await get(`runs/${id}/jobs?per_page=100`));
  check(data.jobs.length === data.total_count, "Comparison requires a single page of jobs");
  const jobs = data.jobs.filter(
    (j) => j.name.startsWith(`${prefix} (`) && /-\d+\/\d+\)$/u.test(j.name),
  );
  check(
    jobs.length > 0 &&
      jobs.length <= 64 &&
      jobs.every((j) => Number.isSafeInteger(j.id) && j.conclusion === "success"),
    "Expected successful numbered matrix jobs",
  );
  const ids = [],
    metrics = [];
  for (let i = 0; i < jobs.length; i += 4) {
    const group = await Promise.all(
      jobs.slice(i, i + 4).map(async (j) => {
        const log = await get(`jobs/${j.id}/logs`);
        const { project, count, workers, elapsedMs } = parseList(log);
        const keys = caseIds(log);
        check(keys.length === count, "Unrecognized test ID");
        ids.push(...keys);
        const jobMs = Date.parse(j.completed_at) - Date.parse(j.started_at);
        check(jobMs > 0, "Invalid job duration");
        return { name: j.name, project, workers, count, jobMs, elapsedMs };
      }),
    );
    metrics.push(...group);
  }
  check(new Set(ids).size === ids.length, "Duplicate test identities; comparison refused");
  const spanMs =
    Math.max(...jobs.map((j) => Date.parse(j.completed_at))) -
    Math.min(...jobs.map((j) => Date.parse(j.started_at)));
  const totalMs = metrics.reduce((sum, j) => sum + j.jobMs, 0);
  const peakMs = Math.max(...metrics.map((j) => j.jobMs));
  return {
    run: String(id),
    cases: ids.length,
    caseSet: createHash("sha256").update(ids.sort().join("\n")).digest("hex"),
    spanMs,
    peakMs,
    totalMs,
    jobs: metrics.sort((a, b) => a.name.localeCompare(b.name)),
  };
}
export async function compare(get, { before, after, job = "validate" }) {
  const a = await measure(get, before, job);
  const b = await measure(get, after, job);
  check(a.caseSet === b.caseSet, "Different test inventories. No speedup reported.");
  const pct = (key) => Math.round((1 - b[key] / a[key]) * 1000) / 10;
  return {
    before: a,
    after: b,
    wallSavedPercent: pct("spanMs"),
    peakSavedPercent: pct("peakMs"),
    jobTimeSavedPercent: pct("totalMs"),
  };
}
