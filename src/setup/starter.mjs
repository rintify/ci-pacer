import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { starterCommands } from "./presets.mjs";

export function githubOrigin(root) {
  if (!existsSync(join(root, ".git"))) return false;
  try {
    const origin = execFileSync("git", ["config", "--local", "--get", "remote.origin.url"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match =
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/i.exec(
        origin,
      );
    return match?.[1]?.replace(/\.git$/i, "") ?? null;
  } catch {
    return false;
  }
}

// Create a workflow only for an identified GitHub origin with no other known
// CI. No project command is run during setup. Mixed stacks need a declared
// environment and are left to the portable runner.
export function starter(root, project, locks) {
  const workspace =
    project.npm && project.workspace && project.workspaceTargets?.length && !project.checks.length;
  if (!githubOrigin(root)) return null;
  const stacks = new Set(project.checks.map((c) => c.id.split("-")[0]));
  if (workspace) stacks.add("npm");
  if (stacks.size > 1) return null;
  const [stack] = stacks;
  let custom;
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
      (project.workspace && !workspace) ||
      !locks.some((l) => ["package-lock.json", "npm-shrinkwrap.json"].includes(l))
    )
      return null;
    steps[1].with.cache = "npm";
    steps.push({ run: "npm ci" });
  } else {
    custom = starterCommands(root, project, locks, stack);
    if (!custom) return null;
    steps.push(...custom.steps);
  }
  // One native task cannot gain any parallelism from a second scheduler.
  // npm workspaces and pytest still benefit from splitting a single command.
  const single =
    project.checks.length === 1 &&
    !workspace &&
    ["npm", "rust", "maven", "gradle", "swift"].includes(stack);
  const direct = custom?.run ?? (single ? project.checks[0].command : undefined);
  if (direct && !/^(?:npm |pnpm |yarn |bun |mise )/.test(direct)) steps.splice(1, 1);
  steps.push({
    name: "Run detected checks",
    run:
      direct ??
      `node .cipacer/run.cjs checks${workspace ? project.workspaceTargets.map((t) => ` --target ${t}`).join("") : ""}`,
  });
  return stringify(
    {
      name: "CI Pacer checks",
      on: { pull_request: {}, push: {}, workflow_dispatch: {} },
      permissions: { contents: "read" },
      concurrency: {
        group: `ci-pacer-checks-\${{ github.event.pull_request.number || github.ref }}`,
        "cancel-in-progress": `\${{ github.event_name == 'pull_request' }}`,
      },
      jobs: {
        checks: { "runs-on": custom?.runner ?? "ubuntu-latest", "timeout-minutes": 30, steps },
      },
    },
    { lineWidth: 0 },
  );
}
