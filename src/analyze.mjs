import { check, median } from "./balance.mjs";

const elapsed = (j) => Date.parse(j.completed_at) - Date.parse(j.started_at);
const stat = (values) => ({
  samples: values.length,
  medianMs: median(values),
  p95Ms: [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
});
function add(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}
function rank(map) {
  return [...map]
    .map(([name, times]) => ({ name, ...stat(times) }))
    .sort((a, b) => b.medianMs - a.medianMs);
}

// Job finish times are observed, not a reconstructed DAG. Keep a gate's latency separate
// from the total billable work. Balance bounds assume infinitely divisible work and zero costs.
export function analyze(runs, gate) {
  check(
    Array.isArray(runs) &&
      runs.every(
        (r) => r && Array.isArray(r.jobs) && (!r.conclusion || r.conclusion === "success"),
      ),
    "Expected successful runs with jobs",
  );
  const jobs = new Map(),
    steps = new Map(),
    pools = new Map(),
    last = new Map(),
    sample = [];
  for (const run of runs) {
    const finished = run.jobs.filter(
      (j) => j.conclusion === "success" && Number.isFinite(elapsed(j)) && elapsed(j) >= 0,
    );
    const end = gate
      ? finished.find((j) => j.name === gate)
      : [...finished].sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at))[0];
    if (!end) continue;
    const endMs = Date.parse(end.completed_at);
    const start = Date.parse(run.created_at);
    check(Number.isFinite(start) && endMs >= start, "Invalid workflow start");
    const groups = new Map();
    const candidates = [];
    for (const j of finished) {
      const ms = elapsed(j);
      add(jobs, j.name, ms);
      if (Date.parse(j.completed_at) <= endMs && (!gate || j.name !== gate)) candidates.push(j);
      for (const s of j.steps ?? []) {
        if (s.conclusion === "success" && elapsed(s) > 0)
          add(steps, `${j.name} / ${s.name}`, elapsed(s));
      }
      const m = j.name.match(/^(.*?)(?:-| )(\d+)\/(\d+)\)?$/u);
      if (m) add(groups, m[1], { ms, i: Number(m[2]), n: Number(m[3]) });
    }
    const latest = Math.max(...candidates.map((j) => Date.parse(j.completed_at)));
    for (const j of candidates)
      if (Date.parse(j.completed_at) === latest) last.set(j.name, (last.get(j.name) ?? 0) + 1);
    for (const [name, lanes] of groups) {
      const n = lanes.length;
      if (
        n < 2 ||
        new Set(lanes.map((l) => l.i)).size !== n ||
        lanes.some((l) => l.n !== n || l.i < 1 || l.i > n)
      )
        continue;
      const peak = Math.max(...lanes.map((l) => l.ms));
      const mean = lanes.reduce((a, l) => a + l.ms, 0) / n;
      add(pools, name.includes("(") ? `${name})` : name, Math.round(peak - mean));
    }
    sample.push({
      run: run.id,
      wallMs: endMs - start,
      jobMs: finished.reduce((n, j) => n + elapsed(j), 0),
    });
  }
  check(sample.length, "No successful runs matching the gate");
  return {
    scope: gate ?? "last successful job",
    wall: stat(sample.map((s) => s.wallMs)),
    totalJobTime: stat(sample.map((s) => s.jobMs)),
    lastFinishCounts: Object.fromEntries(last),
    theoreticalPoolHeadroom: rank(pools),
    slowJobs: rank(jobs),
    slowSteps: rank(steps).slice(0, 20),
    sample,
  };
}

export async function workflowRuns(
  request,
  { workflow, branch = "main", limit = 10, event = "push" } = {},
) {
  check(
    /^[\w.-]+\.ya?ml$/u.test(workflow) &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 30 &&
      ["push", "pull_request", "workflow_dispatch", "merge_group"].includes(event),
    "Invalid workflow, event or run limit",
  );
  const params = new URLSearchParams({ status: "success", event, per_page: String(limit) });
  if (event !== "pull_request" && event !== "merge_group") params.set("branch", branch);
  const { workflow_runs: runs } = JSON.parse(await request(`workflows/${workflow}/runs?${params}`));
  const data = [];
  for (const r of runs.slice(0, limit)) {
    check(Number.isSafeInteger(r.id), "Invalid run ID");
    const jobs = [];
    for (let page = 1; page <= 10; page++) {
      const result = JSON.parse(await request(`runs/${r.id}/jobs?per_page=100&page=${page}`));
      jobs.push(...result.jobs);
      if (jobs.length >= result.total_count) break;
      check(result.jobs.length && page < 10, "Incomplete GitHub jobs");
    }
    data.push({ id: r.id, created_at: r.created_at, jobs });
  }
  return data;
}
