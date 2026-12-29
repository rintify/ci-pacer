import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze, workflowRuns } from "./analyze.mjs";
import { balance, check, learn, verify } from "./balance.mjs";
import { api, recent } from "./github.mjs";
import { matrixJob, train } from "./history.mjs";
import { changes, impact, shadow } from "./impact.mjs";
import { filters, parseList } from "./playwright.mjs";

const help = [
  "CI Pacer · Node 22.14+",
  "analyze --repo owner/repo --workflow ci.yml [--event push|pull_request|workflow_dispatch] [--gate name] [--branch main] [--limit 10]",
  "plan    --input ids.json | --glob 'tests/**'  --shards N [--times file] [--target-ms N] [--startup-ms N] [--github]",
  "run     --input ids.json | --glob 'tests/**'  --plan plan.json --lane N [--each | --playwright] [--record file] -- command ...",
  "verify  --input ids.json | --glob 'tests/**'  --plan plan.json",
  "learn   [--times file] [--junit file --key file|classname|name] [--log playwright.log]",
  "history --repo owner/repo --group ui [--workflow pr.yml] [--branch main] [--limit 3] [--job validate]",
  "impact  --input ids.json --config rules.json --base <green-ancestor-sha> [--failed ids.json | --junit file] [--write-input file --enforce]",
  "All commands print JSON unless --out file is given. Repeat --times, --glob, --log or --junit.",
  "Lane numbers start at 1. For GitHub outputs, pass the encoded plan via CI_PACER_PLAN.",
].join("\n");
const common = ["input", "glob"];
const commands = {
  analyze: ["repo", "workflow", "event", "limit", "gate", "branch"],
  plan: [...common, "shards", "times", "target-ms", "startup-ms", "github"],
  verify: [...common, "plan"],
  run: [...common, "plan", "lane", "each", "playwright", "record"],
  learn: ["times", "log", "junit", "key"],
  history: ["repo", "group", "workflow", "branch", "limit", "job"],
  impact: [...common, "config", "base", "failed", "junit", "key", "write-input", "enforce"],
};

function parse(argv) {
  const [cmd, ...rest] = argv;
  check(Object.hasOwn(commands, cmd), "Unknown command. Try --help");
  const spec = Object.fromEntries(
    [...commands[cmd], "out"].map((k) => [
      k,
      {
        type: ["github", "each", "playwright", "enforce"].includes(k) ? "boolean" : "string",
        multiple: ["glob", "times", "junit", "log"].includes(k),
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
    cmd === "run" ? split >= 0 && split < rest.length - 1 : split < 0,
    "Only run requires -- command ...",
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
function github(plan) {
  check(process.env.GITHUB_OUTPUT, "Missing GITHUB_OUTPUT");
  const matrix = { include: plan.lanes.map((_, i) => ({ lane: i + 1 })) };
  const encoded = Buffer.from(JSON.stringify(plan)).toString("base64url");
  check(encoded.length < 450000, "Plan too large for a job output. Transfer a file instead.");
  appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\nplan=${encoded}\n`);
}
function run(o, plan, command) {
  const lane = Number(o.lane);
  check(Number.isInteger(lane) && lane > 0 && lane <= plan.lanes.length, "Invalid lane");
  const { items } = plan.lanes[lane - 1];
  check(!(o.each && o.playwright), "Choose one invocation mode");
  check(!o.record || o.each, "--record requires --each");
  const recorded = new Map();
  const execute = (args) => {
    check(
      args.every((arg) => !arg.startsWith("-") && !arg.startsWith("@")),
      "Refusing option/response-file-like task ID",
    );
    const start = performance.now();
    const child = spawnSync(command[0], [...command.slice(1), ...args], {
      stdio: ["ignore", "inherit", "inherit"],
      shell: false,
      windowsHide: true,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) {
      process.exitCode = child.status ?? 1;
      throw Error(`Command failed: ${child.signal ?? child.status}`);
    }
    return Math.round(performance.now() - start);
  };
  if (o.each) for (const id of items) recorded.set(id, execute([id]));
  else execute(o.playwright ? [filters(plan.lanes)[lane - 1]] : items);
  if (o.record) save(o.record, Object.fromEntries(recorded));
  return { lane, items: items.length, success: true };
}

export async function main(argv) {
  if (!argv.length || (argv.includes("--help") && !argv.includes("--"))) return console.log(help);
  const [cmd, o, command] = parse(argv);
  const reports = [];
  if (o.junit) {
    const { junit } = await import("./junit.mjs");
    for (const path of o.junit) reports.push(junit(read(path), o.key));
  }
  let result;
  if (cmd === "analyze") {
    const runs = await workflowRuns(api(o.repo, AbortSignal.timeout(90000)), {
      limit: Number(o.limit ?? 10),
      workflow: o.workflow,
      branch: o.branch,
      event: o.event,
    });
    result = analyze(runs, o.gate);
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
  } else if (cmd === "impact") {
    check(o.config && o.base, "Supply --config and --base");
    const ids = inventory(o);
    const configPath = relative(process.cwd(), resolve(o.config)).replaceAll("\\", "/");
    check(configPath && !configPath.startsWith("../"), "Config must be inside the repository");
    const diff = changes(o.base);
    result = impact(ids, json(o.config), diff, { global: [configPath] });
    const failures = [...(o.failed ? json(o.failed) : []), ...reports.flatMap((r) => r.failed)];
    const missed = shadow(result, failures);
    const enforce = Boolean(o.enforce && !missed.length);
    result = { ...result, missed, enforce };
    if (o["write-input"]) save(o["write-input"], enforce ? result.selected : ids);
    if (missed.length) process.exitCode = 2;
  } else {
    const ids = inventory(o);
    if (cmd === "plan") {
      result = balance(ids, learn((o.times ?? []).map(json)), {
        shards: Number(o.shards),
        startupMs: Number(o["startup-ms"] ?? 0),
        targetMs: o["target-ms"] === undefined ? undefined : Number(o["target-ms"]),
      });
      if (o.github) github(result);
    } else {
      const plan = readPlan(o);
      verify(ids, plan);
      result =
        cmd === "run"
          ? run(o, plan, command)
          : { ok: true, items: ids.length, lanes: plan.lanes.length };
    }
  }
  save(o.out, result);
}
