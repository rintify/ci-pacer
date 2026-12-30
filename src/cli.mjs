import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import pkg from "../package.json" with { type: "json" };
import { analyze, workflowRuns } from "./analyze.mjs";
import { automatic, emit } from "./auto.mjs";
import { balance, check, learn, validId, verify } from "./balance.mjs";
import { greenDiff } from "./base.mjs";
import { compare } from "./compare.mjs";
import { executeLane } from "./execute.mjs";
import { api, recent } from "./github.mjs";
import { guardedPlan } from "./guard.mjs";
import { matrixJob, train } from "./history.mjs";
import { changes, impact, shadow } from "./impact.mjs";
import { pipeline } from "./pipeline.mjs";
import { parseList } from "./playwright.mjs";
import { focused, prioritize } from "./priority.mjs";
import { profile } from "./profile.mjs";
import { evaluate, receipt, selectedPlan } from "./receipt.mjs";
import { tracedImpact } from "./trace.mjs";
import { tune } from "./tune.mjs";

const help = [
  `CI Pacer ${pkg.version} · Node 22.14+`,
  "setup [--dir path] [--dry-run] [--observe-only] [--pinned] detects CI and installs the newest verified compatible release.",
  "init installs the bundled release. setup/init/upgrade provision selected engines. CI_PACER_OFFLINE=1 forbids network access.",
  "graph [--dir path] [--base sha] uses Nx or Turbo to discover projects, target names, dependencies and affected projects.",
  "engines [--dir path] [--dry-run] prepares verified OSS tools in the user cache.",
  "checks [--dir path] [--only ID ... | --target task ... | --workspace | --config tasks.json] [--jobs N] [--dry-run] [--reuse] runs detected checks or a task graph.",
  "--benchmark-tests with --parallel N executes local pytest/CTest suites up to four times. Trusted projects only.",
  "--parallel N enables native workers (2..16) on recognized build and test commands. See detect for candidates.",
  "setup migrates exact reviewed CI policy versions. --keep-policy preserves application policy. --migrate requires a match.",
  "policy prints the portable TypeScript decision library for any project.",
  "detect | status [--dir path] inspects the project without edits.",
  "upgrade | uninstall [--dir path] [--dry-run] preserves user edits and settings.",
  "ci summarizes the detected environment or a completed GitHub Actions workflow.",
  "pipeline --config tasks.json [--jobs N] [--record times.json] [--dry-run] [--auto ci.yml --job checks] [--emit]",
  "profile [--path .] [--interval-ms 2000] [--out report.json] -- command ...",
  "local --glob pattern | --input ids.json [--jobs N] [--record times.json] -- command ...",
  "tune --glob pattern (--baseline existing.json | --shards N) [--rounds 1] [--record times.json] --out next.json -- command ...",
  "Calibration repeats all checks when warranted. Use only for independent, repeatable commands on one host.",
  "Plan option: --solo ID reserves a dedicated worker for one item (repeatable).",
  "Large plans: plan --github --matrix-only --out plan.json, transfer the file, run --plan plan.json --batch-size N.",
  "plan --baseline existing.json [--min-gain-percent 10] [--evidence comparison.json ... --workers 1] retains a complete split unless worth changing.",
  "plan --shards N --slack-percent 5 uses fewer runners if within 5% of the predicted maximum-capacity time.",
  "plan/local --focus path (repeatable): run previous failures, changed traces or selected IDs first, keeping all checks.",
  "compare --repo owner/repo --before runID --after runID [--job validate] [--suite ui-1/3 ...] (Playwright list)",
  "run --each --receipt lane.json --trial-id run123 records successful command IDs and elapsed time.",
  "evaluate --input ids.json --before a1.json --before a2.json --after b1.json --after b2.json [--write-plan next.json] (one receipt per lane)",
  "Self-tuning: plan --auto ci.yml --job test [--repo owner/repo] [--branch main] reads run --each --emit or learn --emit logs.",
  "analyze --repo owner/repo --workflow ci.yml [--event push|pull_request|workflow_dispatch] [--gate name [--definition auto|none|file.yml]] [--branch main] [--limit 10]",
  "analyze --runs local.json [--gate name --definition workflow.yml] reads an offline array of successful runs and jobs.",
  "plan    --input ids.json | --glob 'tests/**'  --shards N [--times file] [--target-ms N] [--startup-ms N] [--github]",
  "run     --input ids.json | --glob 'tests/**'  --plan plan.json --lane N [--each [--jobs N] | --playwright] [--record file] [--trace node|lcov --map file] -- command ...",
  "verify  --input ids.json | --glob 'tests/**'  --plan plan.json [--times lane.json ... | --junit lane.xml ... | --log lane.log ...]",
  "learn   [--times file] [--junit file --key file|classname|name] [--log playwright.log]",
  "history --repo owner/repo --group ui [--workflow pr.yml] [--branch main] [--limit 3] [--job validate]",
  "impact  --input ids.json (--config rules.json | --map file ...) (--base <green-ancestor-sha> | --auto ci.yml [--repo owner/repo]) [--failed ids.json | --junit file] [--write-input file --enforce]",
  "All commands print JSON unless --out file is given. Repeat --times, --glob, --log or --junit.",
  "Lanes start at 1. --lane auto reads GitLab, CircleCI, Buildkite or CI_PACER_LANE + CI_PACER_LANES. GitHub accepts CI_PACER_PLAN.",
].join("\n");
const common = ["input", "glob"];
const commands = {
  detect: ["dir"],
  engines: ["dir", "dry-run"],
  graph: ["dir", "base"],
  checks: ["dir", "dry-run", "jobs", "config", "only", "reuse", "target", "workspace"],
  boost: ["id"],
  status: ["dir"],
  setup: [
    "dir",
    "dry-run",
    "pinned",
    "observe-only",
    "migrate",
    "keep-policy",
    "parallel",
    "benchmark-tests",
  ],
  init: [
    "dir",
    "dry-run",
    "pinned",
    "observe-only",
    "migrate",
    "keep-policy",
    "parallel",
    "benchmark-tests",
  ],
  upgrade: ["dir", "dry-run"],
  uninstall: ["dir", "dry-run"],
  ci: [],
  "casru-plan": [],
  pipeline: ["config", "jobs", "record", "dry-run", "auto", "job", "repo", "branch", "emit"],
  profile: ["path", "interval-ms"],
  compare: ["repo", "before", "after", "job", "suite"],
  evaluate: [...common, "before", "after", "write-plan", "min-gain-percent"],
  analyze: ["repo", "workflow", "event", "limit", "gate", "branch", "definition", "runs"],
  plan: [
    ...common,
    "focus",
    "key",
    "shards",
    "baseline",
    "evidence",
    "workers",
    "min-gain-percent",
    "slack-percent",
    "solo",
    "times",
    "target-ms",
    "startup-ms",
    "github",
    "matrix-only",
    "auto",
    "repo",
    "job",
    "branch",
  ],
  verify: [...common, "plan", "times", "junit", "log", "key"],
  local: [...common, "jobs", "record", "trace", "map", "emit", "focus", "key"],
  tune: [...common, "baseline", "shards", "solo", "min-gain-percent", "rounds", "record"],
  run: [
    ...common,
    "jobs",
    "plan",
    "lane",
    "each",
    "playwright",
    "record",
    "trace",
    "map",
    "emit",
    "batch-size",
    "receipt",
    "trial-id",
  ],
  learn: ["times", "log", "junit", "key", "emit"],
  history: ["repo", "group", "workflow", "branch", "limit", "job"],
  impact: [
    ...common,
    "config",
    "base",
    "auto",
    "repo",
    "branch",
    "failed",
    "junit",
    "key",
    "write-input",
    "enforce",
    "map",
  ],
};

function parse(argv) {
  const [cmd, ...rest] = argv;
  check(Object.hasOwn(commands, cmd), "Unknown command. Try --help");
  const spec = Object.fromEntries(
    [...commands[cmd], "out"].map((k) => [
      k,
      {
        type: [
          "github",
          "each",
          "playwright",
          "enforce",
          "emit",
          "dry-run",
          "pinned",
          "observe-only",
          "benchmark-tests",
          "migrate",
          "keep-policy",
          "matrix-only",
          "reuse",
          "workspace",
        ].includes(k)
          ? "boolean"
          : "string",
        multiple:
          (cmd === "evaluate" && ["before", "after"].includes(k)) ||
          [
            "glob",
            "times",
            "junit",
            "log",
            "map",
            "solo",
            "suite",
            "focus",
            "evidence",
            "only",
            "target",
          ].includes(k),
      },
    ]),
  );
  const split = rest.indexOf("--");
  const { values, tokens } = parseArgs({
    args: split < 0 ? rest : rest.slice(0, split),
    options: spec,
    tokens: true,
  });
  const used = new Set();
  for (const token of tokens) {
    check(spec[token.name].multiple || !used.has(token.name), `Repeated option: ${token.name}`);
    used.add(token.name);
  }
  check(
    ["run", "local", "profile", "tune"].includes(cmd)
      ? split >= 0 && split < rest.length - 1
      : split < 0,
    "run, local, tune and profile require -- command ...",
  );
  return [cmd, values, rest.slice(split + 1)];
}

const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));
function save(path, result) {
  const data = `${JSON.stringify(result, null, 2)}\n`;
  if (path) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  } else process.stdout.write(data);
}
function inventory(o) {
  check(Boolean(o.input) !== Boolean(o.glob), "Supply exactly one of --input and --glob");
  if (o.input) return json(o.input);
  const stdout = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ...o.glob.map((g) => `:(glob)${g}`),
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(stdout)
    .split("\0")
    .filter(Boolean);
}
function readPlan(o) {
  if (o.plan) return json(o.plan);
  check(process.env.CI_PACER_PLAN, "Supply --plan or CI_PACER_PLAN");
  return JSON.parse(Buffer.from(process.env.CI_PACER_PLAN, "base64url").toString("utf8"));
}
function github(plan, matrixOnly) {
  check(process.env.GITHUB_OUTPUT, "Missing GITHUB_OUTPUT");
  const matrix = { include: plan.lanes.map((_, i) => ({ lane: i + 1 })) };
  const encoded = matrixOnly ? "" : Buffer.from(JSON.stringify(plan)).toString("base64url");
  check(
    encoded.length < 120000,
    "Plan too large for an environment variable. Use --matrix-only --out plan.json and transfer that file.",
  );
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `matrix=${JSON.stringify(matrix)}\n${encoded ? `plan=${encoded}\n` : ""}`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    const seconds = (ms) => (ms == null || plan.unknown.length ? "—" : (ms / 1000).toFixed(1));
    const count = plan.lanes.reduce((n, l) => n + l.items.length, 0);
    const notes = [
      "### CI Pacer",
      `${count} checks · ${plan.lanes.length} lanes · ${count - plan.unknown.length} measured. All checks assigned once.`,
      "",
      "| Lane | Checks | Estimated seconds |",
      "| ---: | ---: | ---: |",
      ...plan.lanes.map((l, i) => `| ${i + 1} | ${l.items.length} | ${seconds(l.ms)} |`),
    ];
    if (plan.decision) notes.push("", `Baseline: ${plan.decision.reason}.`);
    if (plan.capacity)
      notes.push(
        "",
        `Estimated startup time saved across runners: ${seconds(plan.capacity.savedStartupMs)} s.`,
      );
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${notes.join("\n")}\n`);
  }
}
async function run(o, plan, command) {
  const startedMs = Date.now();
  if (o.receipt !== undefined || o["trial-id"] !== undefined) {
    check(
      o.each && o.receipt && o["trial-id"],
      "Receipts require --each, --receipt and --trial-id",
    );
    validId(o["trial-id"]);
    check(
      !existsSync(o.receipt) &&
        [o.out, o.record, ...(o.map ?? [])].every(
          (path) => !path || resolve(path) !== resolve(o.receipt),
        ),
      "Use a fresh, distinct receipt file",
    );
  }
  const { result, costs, trace } = await executeLane(o, plan, command);
  if (trace) save(o.map[0], trace);
  if (o.record) save(o.record, costs);
  if (o.emit) emit(costs);
  if (o.receipt) {
    const data = receipt(
      plan,
      { runId: o["trial-id"], command, workers: Number(o.jobs ?? 1), startedMs },
      result,
      costs,
    );
    mkdirSync(dirname(o.receipt), { recursive: true });
    writeFileSync(o.receipt, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx" });
  }
  return result;
}

async function ordered(plan, o, failed = []) {
  const focus = [];
  for (const path of o.focus ?? []) {
    const text = read(path).trim();
    if (text.startsWith("<")) {
      const { junit } = await import("./junit.mjs");
      for (const id of junit(text, o.key).failed) focus.push(id);
    } else {
      for (const id of focused(JSON.parse(text))) focus.push(id);
    }
  }
  return prioritize(plan, { failed, focus });
}

function validateReports(ids, plan, o, reports) {
  const result = { ok: true, items: ids.length, lanes: plan.lanes.length };
  const sources = ["junit", "times", "log"].filter((key) => o[key]);
  if (!sources.length) return result;
  check(sources.length === 1, "Choose a single report format");
  const kind = sources[0];
  check(o[kind].length === plan.lanes.length, "Expected one report per lane, in lane order");
  let project;
  for (const [i, path] of o[kind].entries()) {
    let costs;
    if (kind === "times") costs = learn([json(path)]);
    else if (kind === "junit") costs = reports[i].costs;
    else {
      const log = parseList(read(path));
      project ??= log.project;
      check(log.project === project, "Mixed Playwright projects");
      costs = log.costs;
    }
    const actual = new Set(Object.keys(costs));
    const { items } = plan.lanes[i];
    check(
      actual.size === items.length && items.every((id) => actual.has(id)),
      `Report differs from planned lane ${i + 1}`,
    );
  }
  return { ...result, reports: kind, matchedLanes: plan.lanes.length };
}

async function local(ids, o, command) {
  const history = o.record && existsSync(o.record) ? json(o.record) : {};
  const last = o.record && `${o.record}.failed.json`;
  const previous = last && existsSync(last) ? json(last) : { version: 1, failed: [] };
  check(previous?.version === 1 && Array.isArray(previous.failed), "Invalid local failure record");
  const plan = await ordered(balance(ids, history), o, previous.failed);
  try {
    const result = await run({ ...o, each: true, lane: 1 }, plan, command);
    if (previous.failed.length) save(last, { version: 1, failed: [] });
    return result;
  } catch (error) {
    if (last && error.failed?.length) {
      try {
        save(last, { version: 1, failed: error.failed.sort() });
      } catch {
        console.error("CI Pacer: could not record failed IDs");
      }
    }
    throw error;
  }
}

export async function main(argv) {
  if (argv.length === 1 && argv[0] === "policy") {
    const { engine } = await import("./setup/migration.mjs");
    return process.stdout.write(engine());
  }
  if (argv.length === 1 && argv[0] === "--version") return console.log(pkg.version);
  if (!argv.length || (argv.includes("--help") && !argv.includes("--"))) return console.log(help);
  const [cmd, o, command] = parse(argv);
  const reports = [];
  if (o.junit) {
    const { junit } = await import("./junit.mjs");
    for (const path of o.junit)
      reports.push(junit(read(path), o.key, { strict: cmd === "verify" }));
  }
  let result;
  if (cmd === "graph") {
    const { projectGraph } = await import("./engines/graph.mjs");
    result = await projectGraph(o);
  } else if (cmd === "checks" || cmd === "boost") {
    const { checks, boost } = await import("./engines/run.mjs");
    result = cmd === "checks" ? await checks(o) : await boost(o.id);
  } else if (
    ["detect", "init", "setup", "upgrade", "status", "uninstall", "engines"].includes(cmd)
  ) {
    const { installProject, forwardSetup } = await import("./setup/install.mjs");
    check(!o.out, "Redirect output instead of using --out during installation");
    if (cmd === "setup" && !o["dry-run"]) {
      const code = await forwardSetup(argv, o);
      if (code !== undefined) {
        process.exitCode = code;
        return;
      }
    }
    const { rootDir } = await import("./setup/files.mjs");
    const { prepare } = await import("./engines/provision.mjs");
    const root = rootDir(o.dir);
    if (cmd === "engines") {
      const state = installProject("status", o);
      const names = state.installed
        ? state.engines.map((e) => e.name)
        : installProject("detect", o).engines;
      result = { engines: await prepare(root, names, { dryRun: o["dry-run"] }) };
      if (result.engines.some((e) => e.state === "deferred")) process.exitCode = 1;
    } else {
      const provision = ["setup", "init", "upgrade"].includes(cmd);
      if (
        provision &&
        !o.parallel &&
        !o["dry-run"] &&
        !o["observe-only"] &&
        process.env.CI_PACER_OFFLINE !== "1"
      ) {
        const { historicalSteps } = await import("./engines/feedback.mjs");
        o.stepHistory = await historicalSteps(
          root,
          installProject("detect", { ...o, provision: true }),
        );
      }
      if (provision && o["benchmark-tests"] && o.parallel && !o["dry-run"] && !o["observe-only"]) {
        const { pythonEnv } = await import("./engines/pytest.mjs");
        try {
          o.testEnv = await pythonEnv(root, "python -m pytest");
        } catch {}
      }
      result = installProject(cmd === "setup" ? "init" : cmd, {
        ...o,
        provision: provision || cmd === "detect",
      });
      if (provision && result.engines) {
        result.engines = await prepare(
          root,
          result.engines.map((e) => e.name),
          { dryRun: o["dry-run"] },
        );
        for (const e of result.engines)
          if (e.state === "deferred")
            result.warnings.push(
              `${e.name} will be provisioned at execution. Original checks remain available.`,
            );
      }
    }
  } else if (cmd === "ci") {
    const { ciInsights } = await import("./setup/insights.mjs");
    await ciInsights();
    return;
  } else if (cmd === "casru-plan") {
    await import("../examples/casru/prepare.mjs");
    return;
  } else if (cmd === "pipeline") {
    check(o.config, "Expected --config with pipeline tasks");
    const config = json(o.config);
    const samples = o.record && existsSync(o.record) ? [json(o.record)] : [];
    if (o.auto) samples.push(await automatic(Object.keys(config.tasks), o));
    result = await pipeline(config, {
      jobs: o.jobs === undefined ? undefined : Number(o.jobs),
      history: learn(samples),
      dryRun: o["dry-run"],
    });
    if (result.costs) {
      if (o.record) save(o.record, result.costs);
      if (o.emit) emit(result.costs);
    }
  } else if (cmd === "profile") {
    result = await profile(command, { path: o.path, interval: Number(o["interval-ms"] ?? 2000) });
    process.exitCode = result.exitCode;
  } else if (cmd === "compare") {
    result = await compare(api(o.repo, AbortSignal.timeout(90000)), o);
  } else if (cmd === "evaluate") {
    const ids = inventory(o),
      before = o.before?.map(json),
      after = o.after?.map(json);
    result = evaluate(ids, before, after, { minGain: Number(o["min-gain-percent"] ?? 10) / 100 });
    if (o["write-plan"]) {
      check(
        [o.out, o.input, ...o.before, ...o.after].every(
          (p) => !p || resolve(p) !== resolve(o["write-plan"]),
        ),
        "Choose a separate plan path",
      );
      save(o["write-plan"], selectedPlan(ids, before, after, result));
    }
  } else if (cmd === "analyze") {
    check(o.definition === undefined || o.gate, "--definition requires --gate");
    if (o.runs)
      check(
        !o.repo && !o.workflow && !o.event && !o.limit && !o.branch && o.definition !== "auto",
        "Offline analysis cannot use GitHub options",
      );
    const runs = o.runs
      ? json(o.runs)
      : await workflowRuns(api(o.repo, AbortSignal.timeout(90000)), {
          limit: Number(o.limit ?? 10),
          workflow: o.workflow,
          branch: o.branch,
          event: o.event,
        });
    result = analyze(runs, o.gate);
    if (o.gate && o.definition !== "none" && (!o.runs || o.definition)) {
      const { gateGraph, gateOpportunities, remoteDefinition } = await import("./gate.mjs");
      try {
        const remote = !o.definition || o.definition === "auto";
        const yaml = remote
          ? await remoteDefinition(o.repo, o.workflow, o.branch)
          : read(o.definition);
        result.gateModel = {
          definition: remote ? (o.branch ?? "main") : "local",
          ...gateOpportunities(runs, gateGraph(yaml, o.gate)),
        };
      } catch (error) {
        if (o.definition) throw error;
        result.gateModel = {
          unavailable: true,
          reason:
            "Workflow definition unavailable or incompatible. Specify --definition to diagnose.",
        };
      }
    }
  } else if (cmd === "history") {
    check(o.group && o.repo, "Supply --repo and --group");
    const prefix = `${o.job ?? "validate"} (`;
    const match = (name) => {
      if (!name.startsWith(prefix)) return null;
      const tag = matrixJob(`validate (${name.slice(prefix.length)}`);
      return tag?.group === o.group ? tag : null;
    };
    const data = await recent(api(o.repo, AbortSignal.timeout(60000)), {
      limit: Number(o.limit ?? 3),
      workflow: o.workflow,
      branch: o.branch,
      match,
    });
    check(data.length, "No complete successful GitHub matrix found");
    result = train(data, o.group);
  } else if (cmd === "learn") {
    const samples = [
      ...(o.times ?? []).map(json),
      ...reports.map((r) => r.costs),
      ...(o.log ?? []).map((path) => parseList(read(path)).costs),
    ];
    check(samples.length, "No timing sources");
    result = learn(samples);
    if (o.emit) emit(result);
  } else if (cmd === "impact") {
    check(
      Boolean(o.config) !== Boolean(o.map) && Boolean(o.base) !== Boolean(o.auto),
      "Supply --config or --map and either --base or --auto",
    );
    const ids = inventory(o);
    const {
      base,
      baseRun,
      paths: diff,
    } = o.auto ? await greenDiff(o) : { base: o.base, paths: changes(o.base) };
    if (o.map) {
      const traces = o.map.map((path) => {
        try {
          return json(path);
        } catch {
          return null;
        }
      });
      result = tracedImpact(ids, traces, base, diff);
    } else {
      const configPath = relative(process.cwd(), resolve(o.config)).replaceAll("\\", "/");
      check(configPath && !configPath.startsWith("../"), "Config must be inside the repository");
      result = impact(ids, json(o.config), diff, { global: [configPath] });
    }
    const failures = [...(o.failed ? json(o.failed) : []), ...reports.flatMap((r) => r.failed)];
    const missed = shadow(result, failures);
    const enforce = Boolean(o.enforce && !missed.length);
    result = { ...result, base, baseRun, missed, enforce };
    if (o["write-input"]) save(o["write-input"], enforce ? result.selected : ids);
    if (missed.length) process.exitCode = 2;
  } else {
    const ids = inventory(o);
    if (cmd === "local") {
      result = await local(ids, o, command);
    } else if (cmd === "tune") {
      const paths = [o.out, o.record, o.baseline, o.input].filter(Boolean).map((p) => resolve(p));
      check(
        o.out && new Set(paths).size === paths.length,
        "Supply --out and distinct paths for calibration",
      );
      const trial = await tune(ids, command, {
        baseline: o.baseline ? json(o.baseline) : undefined,
        shards: o.shards === undefined ? undefined : Number(o.shards),
        solo: o.solo,
        minGain: Number(o["min-gain-percent"] ?? 10) / 100,
        rounds: Number(o.rounds ?? 1),
      });
      if (o.record) save(o.record, trial.times);
      result = trial.plan;
      console.error(
        "CI Pacer calibration:",
        result.decision.reason,
        JSON.stringify(result.calibration),
      );
    } else if (cmd === "plan") {
      const samples = (o.times ?? []).map(json);
      if (o.auto) {
        const weights = await automatic(ids, o);
        console.error(`CI Pacer: restored ${Object.keys(weights).length} of ${ids.length} weights`);
        samples.push(weights);
      }
      const options = { solo: o.solo, startupMs: Number(o["startup-ms"] ?? 0) };
      const times = learn(samples);
      if (o.baseline) {
        check(
          o["target-ms"] === undefined && o["slack-percent"] === undefined,
          "A baseline fixes the number of lanes",
        );
        result = guardedPlan(ids, json(o.baseline), times, {
          ...options,
          shards: o.shards === undefined ? undefined : Number(o.shards),
          minGain: Number(o["min-gain-percent"] ?? 10) / 100,
          evidence: o.evidence?.map(json),
          workers: Number(o.workers ?? 1),
        });
      } else {
        check(
          o["min-gain-percent"] === undefined && !o.evidence && o.workers === undefined,
          "Evidence, workers and minimum gain require --baseline",
        );
        result = balance(ids, times, {
          ...options,
          shards: Number(o.shards),
          slackPercent: o["slack-percent"] === undefined ? undefined : Number(o["slack-percent"]),
          targetMs: o["target-ms"] === undefined ? undefined : Number(o["target-ms"]),
        });
      }
      result = await ordered(result, o);
      check(!o["matrix-only"] || (o.github && o.out), "--matrix-only requires --github and --out");
      if (o.github) github(result, o["matrix-only"]);
    } else {
      const plan = readPlan(o);
      verify(ids, plan);
      result = cmd === "run" ? await run(o, plan, command) : validateReports(ids, plan, o, reports);
    }
  }
  save(o.out, result);
}
