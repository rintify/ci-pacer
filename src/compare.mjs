import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { check } from "./balance.mjs";
import { assess, fingerprint, inventoryHash } from "./evidence.mjs";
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
function suites(jobs, prefix, only) {
  const matrix = new Map(),
    counts = new Map();
  for (const job of jobs) {
    if (!job.name.startsWith(`${prefix} (`) || !job.name.endsWith(")")) continue;
    const suite = job.name.slice(prefix.length + 2, -1);
    const match = suite.match(/^(.+)-([0-9]+)\/([0-9]+)$/u);
    if (!match || (only && !only.includes(suite))) continue;
    const [, group, i, n] = match;
    check(
      !matrix.has(suite) &&
        Number(i) > 0 &&
        Number(i) <= Number(n) &&
        Number(n) <= 256 &&
        suite === `${group}-${Number(i)}/${Number(n)}`,
      "Invalid matrix suite",
    );
    check(!counts.has(group) || counts.get(group) === Number(n), "Inconsistent matrix");
    counts.set(group, Number(n));
    matrix.set(suite, job);
  }
  const expected = only?.length ?? [...counts.values()].reduce((x, y) => x + y, 0);
  check(matrix.size === expected && expected > 0, "Missing or duplicate matrix suite");
  return [...matrix.values()];
}
export async function measure(get, id, prefix = "validate", only) {
  check(/^\d+$/u.test(String(id)), "Invalid run ID");
  const data = JSON.parse(await get(`runs/${id}/jobs?per_page=100`));
  check(data.jobs.length === data.total_count, "Comparison requires a single page of jobs");
  const jobs = suites(data.jobs, prefix, only).sort((a, b) =>
    a.name.localeCompare(b.name, "en", { numeric: true }),
  );
  check(
    jobs.length > 0 &&
      jobs.length <= 64 &&
      jobs.every((j) => Number.isSafeInteger(j.id) && j.conclusion === "success"),
    "Expected successful numbered matrix jobs",
  );
  const ids = [],
    groups = [],
    metrics = [];
  for (let i = 0; i < jobs.length; i += 4) {
    const group = await Promise.all(
      jobs.slice(i, i + 4).map(async (j, offset) => {
        const log = await get(`jobs/${j.id}/logs`);
        const { project, count, workers, elapsedMs, costs } = parseList(log);
        groups[i + offset] = Object.keys(costs);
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
  const files = groups.flat();
  const unique = new Set(files).size === files.length;
  return {
    run: String(id),
    cases: ids.length,
    inventory: unique ? inventoryHash(files) : null,
    layout: unique ? fingerprint(groups) : null,
    workers: metrics.every((m) => m.workers === metrics[0].workers) ? metrics[0].workers : null,
    caseSet: createHash("sha256").update(ids.sort().join("\n")).digest("hex"),
    spanMs,
    peakMs,
    totalMs,
    jobs: metrics,
  };
}
export async function compare(get, { before, after, job = "validate", suite }) {
  check(suite === undefined || Array.isArray(suite), "Expected named suites");
  const a = await measure(get, before, job, suite);
  const b = await measure(get, after, job, suite);
  return comparison(a, b, suite ?? "all numbered matrix jobs");
}

export function comparison(a, b, scope, options = {}) {
  check(a.caseSet === b.caseSet, "Different test inventories. No speedup reported.");
  const pct = (key) => Math.round((1 - b[key] / a[key]) * 1000) / 10;
  return {
    scope,
    before: a,
    after: b,
    recommendation: assess({ before: a, after: b }, options),
    wallSavedPercent: pct("spanMs"),
    peakSavedPercent: pct("peakMs"),
    jobTimeSavedPercent: pct("totalMs"),
  };
}
