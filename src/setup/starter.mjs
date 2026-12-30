import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { dockerSteps } from "./docker.mjs";
import { directCommands, profiles, stackInfo, starterCommands } from "./presets.mjs";
import { starterTimings } from "./speed.mjs";
import { forDirectory, subprojects } from "./subprojects.mjs";

export function gitOrigin(root) {
  if (!existsSync(join(root, ".git"))) return false;
  try {
    return execFileSync("git", ["config", "--local", "--get", "remote.origin.url"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return false;
  }
}

export function githubOrigin(root) {
  const origin = gitOrigin(root);
  if (!origin) return null;
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/i.exec(
      origin,
    );
  return match?.[1]?.replace(/\.git$/i, "") ?? null;
}

// Each lane restores its own dependencies on a fresh runner. Only internally
// defined check IDs and commands are emitted into GitHub Actions.
function lane({ stack, checks, options }, project, locks, mixed) {
  const workspace = !!options?.workspace;
  const steps = [
    {
      uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
      with: { "persist-credentials": false },
    },
    {
      uses: "actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38",
      with: { "node-version": 24, "package-manager-cache": false },
    },
  ];
  if (stack === "npm") {
    if (
      !project.npm ||
      !locks.includes("package.json") ||
      (project.workspace && !workspace) ||
      !locks.some((l) => ["package-lock.json", "npm-shrinkwrap.json"].includes(l))
    )
      return null;
    steps[1].with.cache = "npm";
    steps.push({ run: "npm ci" });
  } else {
    if (!options) return null;
    steps.push(...options.steps);
  }
  const single =
    checks.length === 1 &&
    !workspace &&
    ["npm", "rust", "maven", "gradle", "swift"].includes(stack);
  const direct = options?.run ?? (single ? checks[0].command : undefined);
  if (direct && !/^(?:npm |pnpm |yarn |bun |mise )/.test(direct)) steps.splice(1, 1);
  const argumentsForChecks = workspace
    ? " --workspace"
    : mixed
      ? checks.map((c) => ` --only ${c.id}`).join("")
      : "";
  steps.push({
    name: "Run detected checks",
    run: direct ?? `node .cipacer/run.cjs checks${argumentsForChecks}`,
  });
  const engine = direct
    ? undefined
    : workspace
      ? project.workspaceInfo.useNx
        ? "nx"
        : undefined
      : stack === "npm"
        ? project.turboTool
        : stack === "pytest"
          ? "pytest-xdist"
          : stack === "bats"
            ? "bats"
            : "moon";
  return {
    job: { "runs-on": options?.runner ?? "ubuntu-latest", "timeout-minutes": 30, steps },
    engine,
  };
}

// Retain the original "checks" name. An unsuccessful or skipped lane must
// never silently turn into a successful aggregate.
function gate(needs) {
  const condition = needs.map((id) => `needs.${id}.result == 'success'`).join(" && ");
  return {
    needs,
    if: "always()",
    "runs-on": "ubuntu-latest",
    "timeout-minutes": 2,
    steps: [
      {
        name: "Require every detected check",
        env: { PASSED: `\${{ ${condition} }}` },
        run: 'test "$PASSED" = true',
      },
    ],
  };
}

function groupsFor(root, project, locks) {
  const indexed = new Map();
  const workspace = project.workspaceInfo?.manager;
  for (const check of project.checks) {
    const stack = check.id.split("-")[0];
    if (stack === "npm" && workspace === "npm") continue;
    if (!indexed.has(stack)) indexed.set(stack, []);
    indexed.get(stack).push(check);
  }
  const groups = Array.from(indexed, ([stack, checks]) => ({
    stack,
    checks,
    options: stack === "npm" ? undefined : starterCommands(root, locks, stack),
  }));
  if (workspace) {
    const enabled = stackInfo(root, locks);
    if (!enabled[workspace] && !(workspace === "npm" && enabled.shrinkwrap)) return null;
    const steps =
      workspace === "pnpm" ? [profiles.pnpm, { run: "pnpm install --frozen-lockfile" }] : [];
    groups.push({ stack: workspace, checks: [], options: { workspace: true, steps } });
  }
  for (const options of directCommands(root, project, locks))
    if (options.stack !== workspace) groups.push({ stack: options.stack, checks: [], options });
  if (!groups.length) {
    const options = starterCommands(root, locks, undefined);
    if (!options) return null;
    groups.push({ stack: "mise", checks: [], options });
  }
  return groups;
}

export function projectGroups(root, project, locks, warnings) {
  let children;
  try {
    children = subprojects(root, project);
  } catch {
    children = null;
  }
  const refuse = () => {
    warnings.push(
      "Independent project inputs are incomplete or ambiguous. Did not generate a partial workflow.",
    );
    return null;
  };
  if (!children) return refuse();
  const result = [],
    keys = new Set();
  for (const context of [{ root, project, locks }, ...children]) {
    const { dir } = context;
    const groups = groupsFor(context.root, context.project, context.locks);
    if (!groups?.length) {
      if (dir) return refuse();
      continue;
    }
    for (const group of groups) {
      const key = dir ? `${dir.replace(/[./]/g, "-")}-${group.stack}`.toLowerCase() : group.stack;
      if (keys.has(key) || keys.size >= 32) return refuse();
      keys.add(key);
      result.push({ ...context, ...group, key });
    }
  }
  return result;
}

export function starter(root, project, locks, warnings = []) {
  if (!githubOrigin(root)) return null;
  const groups = projectGroups(root, project, locks, warnings);
  if (!groups) return null;
  const docker = !groups.length && stackInfo(root, locks).docker;
  if (!groups.length && !docker) return null;
  const mixed = groups.length > 1;
  const jobs = {},
    engines = new Set();
  if (docker) {
    jobs.checks = {
      "runs-on": "ubuntu-latest",
      "timeout-minutes": 30,
      steps: [
        {
          uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
          with: { "persist-credentials": false },
        },
        ...dockerSteps(docker),
      ],
    };
  }
  for (const group of groups) {
    const id = mixed ? group.key : "checks";
    const info = lane(group, group.project, group.locks, mixed);
    if (!info || Object.hasOwn(jobs, id)) return null;
    jobs[id] = group.dir ? forDirectory(info.job, group.dir, group.locks) : info.job;
    if (!jobs[id]) return null;
    if (info.engine && info.engine !== "nx") {
      const steps = jobs[id].steps;
      steps.at(-1).env = { CI_PACER_ADAPTIVE: "1" };
      steps.splice(steps.length - 1, 0, starterTimings(group.key));
    }
    if (info.engine) engines.add(info.engine);
  }
  if (mixed) jobs.checks = gate(Object.keys(jobs));
  const yaml = stringify(
    {
      name: "CI Pacer checks",
      on: { pull_request: {}, push: {}, workflow_dispatch: {} },
      permissions: { contents: "read" },
      concurrency: {
        group: `ci-pacer-checks-\${{ github.event.pull_request.number || github.ref }}`,
        "cancel-in-progress": `\${{ github.event_name == 'pull_request' }}`,
      },
      jobs,
    },
    { lineWidth: 0 },
  );
  return { yaml, engines: [...engines], lanes: docker ? ["docker"] : groups.map((g) => g.key) };
}
