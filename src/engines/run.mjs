import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { check } from "../balance.mjs";
import { withProcesses } from "../execute.mjs";
import { pipeline } from "../pipeline.mjs";
import { rootDir, textFile } from "../setup/files.mjs";
import { workers } from "../setup/native.mjs";
import { analyzeLine, hookId, projectInfo } from "./catalog.mjs";
import { moonPlan } from "./moon.mjs";
import { pythonEnv } from "./pytest.mjs";
import { npmCommand, turboPlan } from "./turbo.mjs";

function original(cmd) {
  const [bin, ...args] = cmd.split(" ");
  return bin === "npm" ? npmCommand(args) : [bin, ...args];
}
async function execute(plan, launch) {
  try {
    await launch(plan.command, plan.env, plan.cwd);
  } finally {
    plan.close?.();
  }
}
function reason(e) {
  return e.cmd
    ? "could not verify external task graph"
    : String(e.message).split("\n")[0].slice(0, 180);
}
async function batch(
  root,
  commands,
  jobs,
  { disabled = false, workspace = false, reuse = false, hook = false } = {},
) {
  const lines = commands.map(analyzeLine);
  check(lines.every(Boolean), "Unsupported managed command");
  const selected =
    lines.every((l) => l.engine === "turbo") && projectInfo(root).npm
      ? "turbo"
      : lines.length === 1 && lines[0].engine === "pytest-xdist"
        ? "pytest-xdist"
        : "moon";
  const tasks = commands.map((cmd, i) => ({ id: String(i), command: original(cmd) }));
  check(!reuse || (selected === "turbo" && !hook), "Only explicit npm checks support --reuse");
  return withProcesses(async (launch) => {
    let plan;
    // The fallback boundary ends BEFORE the first actual test or build starts.
    if (!disabled && !(selected === "pytest-xdist" && jobs === 1)) {
      try {
        if (selected === "pytest-xdist") {
          const env = await pythonEnv(root, commands[0]);
          plan = {
            cwd: root,
            env,
            command: [
              ...tasks[0].command,
              "-n",
              String(jobs),
              "--dist=loadfile",
              "--max-worker-restart=0",
            ],
            count: 1,
          };
        } else if (selected === "turbo") {
          plan = await turboPlan(root, commands, jobs, { workspace, reuse });
        } else {
          plan = await moonPlan(root, tasks, jobs);
        }
      } catch (e) {
        console.error(
          `CI Pacer: ${selected} unavailable (${reason(e)}). Running original commands.`,
        );
      }
    }
    if (plan) {
      console.error(`CI Pacer: ${selected}, ${plan.count} task(s), up to ${jobs} workers.`);
      await execute(plan, launch);
      return { engine: selected, tasks: plan.count, jobs };
    }
    for (const t of tasks) await launch(t.command, {}, root);
    return { engine: "original", tasks: tasks.length, jobs: 1 };
  });
}
function disabled(root, installed) {
  if (process.env.CI_PACER_DISABLED === "1") return true;
  try {
    const text = textFile(root, ".cipacer/config.json");
    if (text === null) return installed;
    const cfg = JSON.parse(text.replace(/^\uFEFF/u, ""));
    return cfg?.schema !== 1 || cfg.enabled !== true;
  } catch {
    return true;
  }
}
export async function boost(id) {
  const root = rootDir(".");
  const lock = JSON.parse(textFile(root, ".cipacer/install.lock"));
  check(/^[a-f0-9]{24}$/.test(id) && lock?.schema === 1, "Invalid managed command");
  const spec = lock.targets
    .flatMap((t) => t.hooks)
    .find((h) => h.type === "engine" && hookId(h.cmd, h.count) === id);
  const line = analyzeLine(spec?.cmd);
  check(line, "Managed command unavailable");
  return batch(root, line.commands, workers(spec.count), {
    workspace: line.workspace,
    hook: true,
    disabled: disabled(root, true),
  });
}

export async function checks(options) {
  const root = rootDir(options.dir);
  const jobs = Number(options.jobs ?? Math.min(4, availableParallelism()));
  check(Number.isInteger(jobs) && jobs >= 1 && jobs <= 16, "Expected --jobs from 1 to 16");
  if (options.config) {
    check(!options.reuse && !options.only, "--config uses the complete pipeline");
    const config = JSON.parse(readFileSync(options.config, "utf8"));
    const { plan } = await pipeline(config, { jobs, dryRun: true });
    const tasks = Object.entries(config.tasks).map(([id, spec]) => ({ ...spec, id }));
    const external = tasks.length <= 128 && !tasks.some((t) => t.resource);
    if (options["dry-run"]) return { engine: external ? "moon" : "pipeline", plan };
    return withProcesses(async (launch) => {
      let graph;
      if (external) {
        try {
          graph = await moonPlan(root, tasks, jobs);
        } catch (e) {
          console.error(`CI Pacer: moon unavailable (${reason(e)}). Using pipeline.`);
        }
      }
      if (graph) {
        await execute(graph, launch);
        return { engine: "moon", tasks: tasks.length, jobs };
      }
      return {
        engine: "pipeline",
        ...(await pipeline(config, { jobs }, (cmd) => launch(cmd, {}, root))),
      };
    });
  }
  const project = projectInfo(root);
  const selected = project.checks.filter((c) => !options.only || options.only.includes(c.id));
  if (options.only) check(selected.length === options.only.length, "Unknown or repeated check ID");
  if (options["dry-run"]) return { checks: selected, jobs, engines: project.engines };
  check(selected.length, "No recognized checks. Supply a pipeline with --config.");
  return batch(
    root,
    selected.map((c) => c.command),
    jobs,
    { reuse: !!options.reuse, disabled: disabled(root, false) },
  );
}
