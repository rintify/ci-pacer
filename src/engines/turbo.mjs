import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check } from "../balance.mjs";
import { sum } from "../setup/files.mjs";
import { manifest, projectInfo, scriptName } from "./catalog.mjs";
import { npmCommand } from "./npm.mjs";
import { privateDir, provision } from "./provision.mjs";

function query(root, [bin, ...args], extra = {}) {
  return JSON.parse(
    execFileSync(bin, args, {
      cwd: root,
      env: { ...process.env, ...extra },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      timeout: 30000,
    }),
  );
}
export function validateTasks(workspaces, tasks, names) {
  const key = (dir, name, cmd) => JSON.stringify([dir.replaceAll("\\", "/"), name, cmd]);
  const expected = workspaces
    .flatMap(({ location, scripts }) =>
      names.flatMap((name) => {
        const cmd = scripts?.[name];
        return cmd?.trim() ? [key(location, name, cmd)] : [];
      }),
    )
    .sort();
  const actual = tasks
    .filter((t) => t.command !== "<NONEXISTENT>")
    .map((t) => key(t.directory ?? "", t.task, t.command))
    .sort();
  check(
    expected.length > 0 &&
      new Set(expected).size === expected.length &&
      isDeepStrictEqual(expected, actual),
    "Turborepo and npm task lists differ",
  );
  return expected.length;
}

// Prepare and verify before executing any user scripts. A dry run must select
// exactly the scripts npm would select, including workspace paths and bodies.
export async function turboPlan(root, commands, jobs, { workspace = false, reuse = false } = {}) {
  const project = projectInfo(root);
  check(
    project.npm && project.workspace === workspace,
    "Preserved package manager or workspace settings",
  );
  const names = commands.map(scriptName);
  const pkg = manifest(root);
  const packages = workspace
    ? query(root, npmCommand(["query", ".workspace", "--json"]))
    : [{ location: "", scripts: pkg.scripts }];
  check(
    !workspace ||
      (!existsSync(join(root, ".npmrc")) && !process.env.npm_config_include_workspace_root),
    "Kept npm workspace settings",
  );
  check(
    !packages.some(({ scripts }) =>
      names.some((name) => /\b(?:turbo|nx|moon|ci-pacer|\.cipacer)\b/.test(scripts?.[name] ?? "")),
    ),
    "Kept existing task runner",
  );
  const tool = await provision(root, "turbo");
  const base = privateDir(root);
  const tmp = mkdtempSync(join(base, "turbo-run-"));
  const close = () => rmSync(tmp, { recursive: true, force: true });
  try {
    const config = join(tmp, "turbo.json");
    const settings = {
      tasks: Object.fromEntries(names.map((name) => [name, { cache: reuse }])),
      ...(reuse ? { globalEnv: ["CI_PACER_ENV_DIGEST"] } : {}),
    };
    writeFileSync(config, JSON.stringify(settings));
    const env = {
      TURBO_TELEMETRY_DISABLED: "1",
      TURBO_NO_UPDATE_NOTIFIER: "1",
      ...(reuse
        ? { CI_PACER_ENV_DIGEST: sum(JSON.stringify(Object.entries(process.env).sort())) }
        : {}),
    };
    const command = [
      tool.path,
      "run",
      ...names,
      "--skip-infer",
      "--env-mode=loose",
      `--root-turbo-json=${config}`,
      `--concurrency=${jobs}`,
      `--cache-dir=${join(base, `results-${sum(root)}`)}`,
      reuse ? "--cache=local:rw" : "--cache=local:",
      ...(!pkg.packageManager ? ["--dangerously-disable-package-manager-check"] : []),
      ...(workspace ? [] : ["--single-package"]),
    ];
    const plan = query(root, [...command, "--dry=json"], env);
    const count = validateTasks(packages, plan.tasks, names);
    return { command, env, cwd: root, close, count };
  } catch (e) {
    close();
    throw e;
  }
}

export async function configuredTurbo(root, project = projectInfo(root)) {
  const local = join(root, "node_modules/turbo/bin/turbo");
  let command;
  if (existsSync(local)) command = [process.execPath, local];
  else {
    const tool = await provision(root, project.turboTool);
    check(
      !project.declared || project.declared === tool.version,
      "Project pins a different Turbo release. Install its declared dependencies.",
    );
    command = [tool.path, "--skip-infer"];
  }
  const env = { TURBO_TELEMETRY_DISABLED: "1", TURBO_NO_UPDATE_NOTIFIER: "1" };
  return { command, env, query: (args) => query(root, [...command, ...args], env) };
}
export async function configuredPlan(root, targets, jobs) {
  check(
    targets.length > 0 &&
      targets.length <= 16 &&
      targets.every((t) => /^[\w][\w:-]{0,63}$/.test(t)),
    "Invalid Turbo targets",
  );
  const { command, env, query } = await configuredTurbo(root);
  const args = ["run", ...targets, `--concurrency=${jobs}`];
  const { tasks } = query([...args, "--dry=json"]);
  check(
    targets.every((name) =>
      tasks.some((t) => t.task === name && t.command && t.command !== "<NONEXISTENT>"),
    ),
    "Missing Turbo target",
  );
  return {
    command: [...command, ...args],
    env,
    cwd: root,
    count: tasks.length,
    tasks: tasks.map((t) => ({ id: t.taskId, needs: t.dependencies })),
  };
}
