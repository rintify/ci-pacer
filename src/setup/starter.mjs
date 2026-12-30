import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { directCommands, starterCommands } from "./presets.mjs";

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
  const workspace = stack === "npm" && project.workspace && !checks.length;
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
    ? project.workspaceTargets.map((t) => ` --target ${t}`).join("")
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
      ? "nx"
      : stack === "npm"
        ? project.turboTool
        : stack === "pytest"
          ? "pytest-xdist"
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

export function groupsFor(root, project, locks) {
  const indexed = new Map();
  for (const check of project.checks) {
    const stack = check.id.split("-")[0];
    if (!indexed.has(stack)) indexed.set(stack, []);
    indexed.get(stack).push(check);
  }
  if (project.npm && project.workspace && project.workspaceTargets?.length && !indexed.has("npm"))
    indexed.set("npm", []);
  const groups = Array.from(indexed, ([stack, checks]) => ({
    stack,
    checks,
    options: stack === "npm" ? undefined : starterCommands(root, locks, stack),
  }));
  for (const options of directCommands(root, project, locks))
    groups.push({ stack: options.stack, checks: [], options });
  if (!groups.length) {
    const options = starterCommands(root, locks, undefined);
    if (!options) return null;
    groups.push({ stack: "mise", checks: [], options });
  }
  return groups;
}

export function starter(root, project, locks) {
  if (!githubOrigin(root)) return null;
  const groups = groupsFor(root, project, locks);
  if (!groups) return null;
  const mixed = groups.length > 1;
  const jobs = {},
    engines = new Set();
  for (const group of groups) {
    const id = mixed ? group.stack : "checks";
    const info = lane(group, project, locks, mixed);
    if (!info || Object.hasOwn(jobs, id)) return null;
    jobs[id] = info.job;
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
  return { yaml, engines: [...engines], lanes: groups.map((g) => g.stack) };
}
