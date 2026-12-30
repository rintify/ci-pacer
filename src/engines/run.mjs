import { existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { check } from "../balance.mjs";
import { withProcesses } from "../execute.mjs";
import { pipeline } from "../pipeline.mjs";
import { rootDir, sum, textFile } from "../setup/files.mjs";
import { workers } from "../setup/native.mjs";
import { batsPlan } from "./bats.mjs";
import { analyzeLine, hookId, projectInfo } from "./catalog.mjs";
import { feedback } from "./feedback.mjs";
import { moonPlan } from "./moon.mjs";
import { npmCommand, pnpmCommand } from "./npm.mjs";
import { defaultTargets, nxPlan } from "./nx.mjs";
import { pytestWorkers, pythonEnv } from "./pytest.mjs";
import { configuredPlan, turboPlan } from "./turbo.mjs";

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
    lines.length === 1 && lines[0].engine === "nx"
      ? "nx"
      : lines.every((l) => l.engine === "turbo") && (lines[0].native || projectInfo(root).npm)
        ? "turbo"
        : lines.length === 1 && ["bats", "pytest-xdist"].includes(lines[0].engine)
          ? lines[0].engine
          : "moon";
  const tasks = commands.map((cmd, i) => ({ id: String(i), command: original(cmd) }));
  check(!reuse || (selected === "turbo" && !hook), "Only explicit npm checks support --reuse");
  return withProcesses(async (launch) => {
    let plan;
    // The fallback boundary ends BEFORE the first actual test or build starts.
    const single =
      !hook && !reuse && tasks.length === 1 && (selected === "moon" || selected === "turbo");
    if (selected === "bats") {
      plan = await batsPlan(root, tasks[0].command, disabled ? 1 : jobs, hook);
      if (plan) {
        console.error(`CI Pacer: Bats, ${plan.jobs} worker(s)${plan.jobs > 1 ? " via Rush" : ""}.`);
        await execute(plan, launch);
        return { engine: plan.jobs > 1 ? "bats" : "original", tasks: 1, jobs: plan.jobs };
      }
    } else if (!disabled && !single && !(selected === "pytest-xdist" && jobs === 1)) {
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
        } else if (selected === "nx") {
          plan = await nxPlan(root, lines[0].targets, jobs);
        } else if (selected === "turbo") {
          plan = lines[0].native
            ? await configuredPlan(root, lines[0].targets, jobs)
            : await turboPlan(root, commands, jobs, { workspace, reuse });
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
  const off = disabled(root, true);
  const choice =
    !off && spec.adaptive && line.engine !== "nx" ? feedback(root, id, line.engine) : null;
  return measured(
    root,
    line.commands,
    workers(spec.count),
    {
      workspace: line.workspace,
      hook: true,
      disabled: off,
    },
    choice,
  );
}
async function measured(root, commands, count, options, choice) {
  const start = performance.now();
  const result = await batch(root, commands, count, {
    ...options,
    disabled: options.disabled || choice?.mode === "original",
  });
  if (choice && (result.engine === "original") === (choice.mode === "original")) {
    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    choice.record(elapsedMs);
    result.feedback = { mode: choice.mode, previous: choice.samples, elapsedMs };
  }
  return result;
}

export async function checks(options) {
  const root = rootDir(options.dir);
  const jobs = Number(options.jobs ?? Math.min(4, availableParallelism()));
  check(Number.isInteger(jobs) && jobs >= 1 && jobs <= 16, "Expected --jobs from 1 to 16");
  if (options.workspace) {
    check(
      !options.only && !options.config && !options.target && !options.reuse,
      "Workspace checks use the complete uncached task graph",
    );
    const info = projectInfo(root).workspaceInfo;
    check(info, "Workspace scripts changed. Run setup to review the new task graph.");
    const { manager, targets, tasks } = info;
    if (options["dry-run"])
      return { engine: info.useNx ? "nx" : manager, manager, targets, tasks, jobs };
    let plan;
    if (
      info.useNx &&
      !disabled(root, false) &&
      (manager !== "pnpm" || existsSync(join(root, "node_modules/.modules.yaml")))
    ) {
      try {
        plan = await nxPlan(root, targets, jobs, { required: tasks });
      } catch (e) {
        console.error(`CI Pacer: Nx workspace unavailable (${reason(e)}). Using ${manager}.`);
      }
    }
    if (plan) {
      await withProcesses((launch) => execute(plan, launch));
      return { engine: "nx", manager, jobs, tasks: plan.tasks };
    }
    // Only fall back before starting a check. A failed Nx task is final.
    const commands = targets.map((target) =>
      manager === "npm"
        ? npmCommand(["run", target, "--workspaces", "--if-present"])
        : pnpmCommand(["-r", "run", target]),
    );
    await withProcesses(async (launch) => {
      for (const cmd of commands) await launch(cmd, {}, root);
    });
    return { engine: manager, tasks: tasks.length, targets };
  }
  check(
    !options.target || (!options.only && !options.config),
    "Choose either --target, --only or --config",
  );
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
  if (project.turbo && (options.target || (!options.only && !project.checks.length))) {
    const targets = options.target ?? ["test"];
    if (options["dry-run"]) return { engine: "turbo", targets, jobs };
    const plan = await configuredPlan(root, targets, jobs);
    await withProcesses((launch) => execute(plan, launch));
    return { engine: "turbo", jobs, tasks: plan.tasks };
  }
  if (options.target || (project.nx && !options.only && !project.checks.length)) {
    const targets = options.target ?? defaultTargets;
    if (options["dry-run"]) return { engine: "nx", targets, jobs };
    const plan = await nxPlan(root, targets, jobs, { reuse: !!options.reuse });
    await withProcesses((launch) => execute(plan, launch));
    return { engine: "nx", jobs, tasks: plan.tasks };
  }
  const selected = project.checks.filter((c) => !options.only || options.only.includes(c.id));
  if (options.only) check(selected.length === options.only.length, "Unknown or repeated check ID");
  const adaptive = process.env.CI_PACER_ADAPTIVE === "1" && !options.reuse && !options.jobs;
  const python = selected.length === 1 && selected[0].id === "pytest";
  const bats = selected.length === 1 && selected[0].id === "bats";
  const count = adaptive && python ? pytestWorkers(root, jobs) : jobs;
  if (options["dry-run"]) return { checks: selected, jobs: count, engines: project.engines };
  check(selected.length, "No recognized checks. Supply a pipeline with --config.");
  const off = disabled(root, false) || (!!options.dir && disabled(process.cwd(), false));
  const commands = selected.map((c) => c.command);
  const engine = bats
    ? "bats"
    : python
      ? "pytest-xdist"
      : project.npm && selected.every((c) => c.id.startsWith("npm-"))
        ? project.turboTool
        : "moon";
  const choice =
    adaptive && !off && count > 1 && (python || bats || commands.length > 1)
      ? feedback(root, sum(JSON.stringify(["checks", options.dir, commands, count])), engine)
      : null;
  return measured(root, commands, count, { reuse: !!options.reuse, disabled: off }, choice);
}
