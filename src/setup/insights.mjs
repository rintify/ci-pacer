import { appendFileSync, readFileSync } from "node:fs";
import { analyze, workflowRuns } from "../analyze.mjs";
import { check } from "../balance.mjs";
import { gateGraph, gateOpportunities, remoteDefinition } from "../gate.mjs";
import { api } from "../github.mjs";
import { inspect, parseCI } from "./detect.mjs";
import { rootDir } from "./files.mjs";

const safe = (s) =>
  String(s)
    .normalize()
    .replace(/[^\p{L}\p{N} ._()/+-]/gu, " ")
    .slice(0, 140);
const seconds = (ms) => `${Math.round(ms / 100) / 10}s`;
const policies = {
  "ideal-balance": "Balance parallel jobs (upper bound)",
  "reduce-job-by-25-percent": "Shorten job by 25%",
  "remove-start-delay": "Remove start delay (upper bound)",
};

export function likelyGate(yaml) {
  const { jobs } = parseCI(yaml).data;
  const names = Object.entries(jobs ?? {})
    .filter(([, j]) => j?.needs && !j.strategy?.matrix && !j.uses)
    .map(([key, j]) => j.name ?? key)
    .filter((v) => typeof v === "string" && !v.includes("${{"));
  return (
    names.find((n) =>
      /^(?:pr-ci|(?:ci[- ]?)?gate|required[- ]checks?|merge[- ]gate|ci[- ]success)$/iu.test(n),
    ) ?? (names.length === 1 ? names[0] : undefined)
  );
}

export function insightReport(runs, yaml) {
  let gate, model, report;
  if (yaml) {
    try {
      gate = likelyGate(yaml);
      if (gate) {
        const graph = gateGraph(yaml, gate);
        model = gateOpportunities(runs, graph);
        report = analyze(runs, gate);
      }
    } catch {
      gate = undefined;
      model = undefined;
    }
  }
  report ??= analyze(runs);
  const lines = [
    "## CI Pacer",
    `${report.wall.samples} successful runs, median wall time **${seconds(report.wall.medianMs)}**, median total job time **${seconds(report.totalJobTime.medianMs)}**.`,
    gate
      ? `Inferred finish job: **${safe(gate)}**.`
      : "Using the last successful job as the finish time.",
    "",
  ];
  const top = model?.scenarios.filter((s) => s.averageSavedMs > 0).slice(0, 5) ?? [];
  if (top.length) {
    lines.push(
      "| Improvement to investigate | Job | Potential mean saving | Runs helped |",
      "| --- | --- | ---: | ---: |",
    );
    for (const x of top)
      lines.push(
        `| ${policies[x.action]} | ${safe(x.name)} | ${seconds(x.averageSavedMs)} | ${x.wouldHelp}/${model.runs} |`,
      );
    lines.push(
      "",
      "Each row is an independent estimate with other dependencies held fixed. These are not measured savings.",
    );
  } else {
    lines.push("| Longest jobs | Median | P95 |", "| --- | ---: | ---: |");
    for (const x of report.slowJobs.slice(0, 5))
      lines.push(`| ${safe(x.name)} | ${seconds(x.medianMs)} | ${seconds(x.p95Ms)} |`);
    const pool = report.theoreticalPoolHeadroom[0];
    if (pool)
      lines.push(
        "",
        `Largest median gap from ideal balance: ${safe(pool.name)} (${seconds(pool.medianMs)}).`,
      );
  }
  return lines.join("\n");
}

export async function ciInsights(env = process.env) {
  let output;
  if (
    env.GITHUB_ACTIONS === "true" &&
    env.GITHUB_EVENT_PATH &&
    env.GH_TOKEN &&
    ["workflow_run", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)
  ) {
    const input = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const repo = env.GITHUB_REPOSITORY;
    const branch = input.repository?.default_branch ?? "main";
    const get = api(repo, AbortSignal.timeout(35000));
    let path = input.workflow_run?.path;
    let event = input.workflow_run?.event;
    if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
      const active = JSON.parse(await get("workflows?per_page=100")).workflows;
      path = active.find(
        (w) =>
          w.state === "active" &&
          w.path !== ".github/workflows/ci-pacer.yml" &&
          /^\.github\/workflows\/[\w.-]+\.ya?ml$/u.test(w.path),
      )?.path;
      event = "push";
    }
    check(
      path?.startsWith(".github/workflows/") && ["push", "pull_request"].includes(event),
      "No matching workflow",
    );
    const workflow = path.slice(".github/workflows/".length);
    const runs = await workflowRuns(get, { workflow, event, branch, limit: 8 });
    let yaml;
    try {
      yaml = await remoteDefinition(repo, workflow, branch);
    } catch {}
    output = insightReport(runs, yaml);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${output}\n`);
  } else {
    const meta = inspect(rootDir());
    const providers = [...new Set(meta.ci.map((e) => e.provider))];
    const stack = meta.stacks.join(", ") || "custom";
    output = `CI Pacer: ${providers.join(", ") || "local"} • ${stack} • ${meta.ci.length} workflows, ${meta.ci.filter((e) => e.hasTests).length} with recognized tests.`;
  }
  console.log(output);
}
