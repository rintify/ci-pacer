import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseDocument } from "yaml";
import { check, median } from "./balance.mjs";

export async function remoteDefinition(repo, workflow, branch = "main") {
  check(
    /^[\w.-]+\/[\w.-]+$/u.test(repo) &&
      !repo.includes("..") &&
      /^[\w.-]+\.ya?ml$/u.test(workflow) &&
      branch,
    "Invalid workflow or repository",
  );
  const { stdout } = await promisify(execFile)(
    "gh",
    [
      "api",
      "--hostname",
      "github.com",
      `repos/${repo}/contents/.github/workflows/${workflow}?ref=${encodeURIComponent(branch)}`,
      "--header",
      "Accept: application/vnd.github.raw+json",
    ],
    { timeout: 10000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
  );
  return stdout;
}

// Walk only the named gate's ancestors. Never evaluate workflow expressions or
// execute a workflow. Only static names and simple matrix labels can be matched.
export function gateGraph(yaml, gate) {
  check(typeof yaml === "string" && yaml.length <= 2 * 1024 * 1024, "Invalid workflow size");
  const doc = parseDocument(yaml, { prettyErrors: false, logLevel: "silent" });
  check(!doc.errors.length && !doc.warnings.length, "Unsupported workflow YAML");
  const jobs = doc.toJS({ mapAsMap: true, maxAliasCount: 100 })?.get?.("jobs");
  check(jobs instanceof Map && jobs.size <= 512, "Expected workflow jobs");
  const candidates = [...jobs].filter(
    ([id, spec]) => spec instanceof Map && (spec.get("name") ?? id) === gate,
  );
  check(candidates.length === 1, "Expected a unique gate display name");
  const seen = new Set(),
    active = new Set(),
    ordered = [];
  function visit(id) {
    if (seen.has(id)) return;
    check(!active.has(id), "Workflow dependency cycle");
    active.add(id);
    const spec = jobs.get(id);
    check(
      typeof id === "string" && spec instanceof Map && !spec.has("uses"),
      "Missing or unsupported workflow job",
    );
    const parent = spec.get("needs") ?? [];
    const needs = Array.isArray(parent) ? parent : [parent];
    check(new Set(needs).size === needs.length, "Duplicate dependency");
    for (const dep of needs) visit(dep);
    const name = spec.get("name") ?? id;
    check(typeof name === "string" && name.length > 0, "Invalid job name");
    const matrix = spec.get("strategy")?.has?.("matrix") === true;
    const parts = name.split(/\$\{\{\s*matrix\.[\w-]+\s*\}\}/gu);
    check(
      parts.every((p) => !p.includes("${{")) &&
        (parts.length === 1 || (matrix && parts.length === 2)),
      "Unsupported dynamic job name",
    );
    const match =
      parts.length === 2
        ? (s) =>
            s.length > parts[0].length + parts[1].length &&
            s.startsWith(parts[0]) &&
            s.endsWith(parts[1])
        : (s) =>
            s === name ||
            (matrix && !spec.has("name") && s.startsWith(`${name} (`) && s.endsWith(")"));
    ordered.push({ id, needs, match, matrix });
    active.delete(id);
    seen.add(id);
  }
  visit(candidates[0][0]);
  check(!ordered.at(-1).matrix, "Expected a single gate job");
  return ordered;
}

const clock = (s) => Date.parse(s);
const maximum = (values) => values.reduce((n, v) => Math.max(n, v), 0);
const sum = (values) => values.reduce((n, v) => n + v, 0);
function pools(lanes) {
  const byName = new Map();
  for (const lane of lanes) {
    const m = lane.name.match(/^(.*?)(?:-| )(\d+)\/(\d+)(\)?)$/u);
    if (!m) continue;
    const label = m[1] + m[4];
    if (!byName.has(label)) byName.set(label, []);
    byName.get(label).push({ lane, i: Number(m[2]), n: Number(m[3]) });
  }
  return [...byName].filter(
    ([, entries]) =>
      entries.length > 1 &&
      entries.every(({ i, n }) => n === entries.length && i >= 1 && i <= n) &&
      new Set(entries.map((v) => v.i)).size === entries.length,
  );
}

function model(run, graph) {
  const start = clock(run.created_at);
  const assigned = new Map(graph.map((n) => [n.id, []]));
  for (const job of run.jobs) {
    const matches = graph.filter((n) => n.match(job.name));
    check(matches.length <= 1, "Ambiguous job display names");
    if (matches.length) assigned.get(matches[0].id).push(job);
  }
  const ends = new Map();
  const nodes = graph.map(({ id, needs, matrix }) => {
    const ready = maximum(needs.map((dep) => ends.get(dep)));
    const jobs = assigned.get(id);
    check(
      jobs.length > 0 &&
        (matrix || jobs.length === 1) &&
        new Set(jobs.map((j) => j.name)).size === jobs.length,
      "Missing or ambiguous workflow instance",
    );
    const lanes = [];
    for (const j of jobs) {
      if (j.conclusion === "skipped") continue;
      const began = clock(j.started_at) - start;
      const end = clock(j.completed_at) - start;
      check(
        j.conclusion === "success" && began >= ready && end >= began,
        "Inconsistent workflow timeline",
      );
      lanes.push({ name: j.name, wait: began - ready, ms: end - began, end: end - ready });
    }
    const duration = maximum(lanes.map((l) => l.end));
    ends.set(id, ready + duration);
    return { id, needs, lanes, duration, matrix };
  });
  check(nodes.at(-1).lanes.length === 1, "Gate was skipped");
  const wall = ends.get(nodes.at(-1).id);
  // Move descendants earlier by the time actually saved after joins. Keep each
  // observed dispatch delay fixed, including time waiting for an available runner.
  function savings(node, duration) {
    const updated = new Map();
    for (const n of nodes) {
      const ready = maximum(n.needs.map((id) => updated.get(id)));
      updated.set(n.id, ready + (n === node ? duration : n.duration));
    }
    return Math.max(0, Math.round(wall - updated.get(nodes.at(-1).id)));
  }
  const trials = [];
  for (const node of nodes) {
    const { lanes } = node;
    for (const l of lanes) {
      const other = maximum(lanes.filter((p) => p !== l).map((p) => p.end));
      const faster = savings(node, Math.max(other, l.end - l.ms * 0.25));
      const earlier = savings(node, Math.max(other, l.ms));
      trials.push({ name: l.name, action: "reduce-job-by-25-percent", ms: faster });
      trials.push({ name: l.name, action: "remove-start-delay", ms: earlier });
    }
    if (!node.matrix) continue;
    for (const [name, entries] of pools(lanes)) {
      const group = new Set(entries.map((e) => e.lane));
      const other = maximum(lanes.filter((l) => !group.has(l)).map((l) => l.end));
      const bound = Math.max(
        maximum([...group].map((l) => l.wait)),
        sum([...group].map((l) => l.end)) / group.size,
      );
      trials.push({ name, action: "ideal-balance", ms: savings(node, Math.max(other, bound)) });
    }
  }
  return { wall, trials };
}

// Scenarios are alternatives, never additive. Rank by all eligible runs,
// counting zero when a particular job was absent from the run.
export function gateOpportunities(runs, graph) {
  const rows = new Map();
  const excluded = [];
  let count = 0;
  for (const run of runs) {
    let sample;
    try {
      sample = model(run, graph);
    } catch (error) {
      excluded.push({ run: run.id, reason: error.message });
      continue;
    }
    for (const { name, action, ms } of sample.trials) {
      const key = JSON.stringify([action, name]);
      if (!rows.has(key)) rows.set(key, { name, action, values: [] });
      rows.get(key).values.push(ms);
    }
    count++;
  }
  check(count, "No runs matched the workflow dependency graph");
  const scenarios = [...rows.values()]
    .map(({ name, action, values }) => {
      const all = [...values, ...Array(count - values.length).fill(0)];
      return {
        name,
        action,
        present: values.length,
        wouldHelp: values.filter((n) => n > 0).length,
        averageSavedMs: Math.round(sum(values) / count),
        medianSavedMs: median(all),
        bestSavedMs: maximum(values),
      };
    })
    .sort((a, b) => b.averageSavedMs - a.averageSavedMs || a.name.localeCompare(b.name, "en"));
  return { runs: count, excluded, scenarios };
}
