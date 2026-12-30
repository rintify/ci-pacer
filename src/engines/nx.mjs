import { execFileSync } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { check } from "../balance.mjs";
import { sum } from "../setup/files.mjs";
import { privateDir, provision } from "./provision.mjs";

export const defaultTargets = [
  "lint",
  "typecheck",
  "type-check",
  "check:types",
  "format:check",
  "test",
];
export function summarizeGraph(graph) {
  check(graph?.nodes && graph.dependencies, "Invalid Nx project graph");
  return Object.entries(graph.nodes)
    .map(([id, node]) => {
      const { root, targets = {} } = node.data;
      check(typeof root === "string" && node.name === id, "Invalid Nx project");
      const dependsOn = [
        ...new Set(
          (graph.dependencies[id] ?? [])
            .map((e) => e.target)
            .filter((k) => Object.hasOwn(graph.nodes, k)),
        ),
      ].sort();
      return {
        id,
        root: root.replaceAll("\\", "/"),
        targets: Object.keys(targets).sort(),
        dependsOn,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export async function nxContext(root) {
  const nx = await provision(root, "nx");
  const modules = dirname(dirname(dirname(dirname(nx.path))));
  const base = join(privateDir(root), `workspace-${sum(root)}`);
  const env = {
    NODE_PATH: [modules, process.env.NODE_PATH].filter(Boolean).join(delimiter),
    NX_WORKSPACE_ROOT_PATH: root,
    NX_DAEMON: "false",
    NX_NO_CLOUD: "true",
    NX_INTERACTIVE: "false",
    NX_TUI: "false",
    NX_CACHE_DIRECTORY: join(base, "cache"),
    NX_WORKSPACE_DATA_DIRECTORY: join(base, "data"),
    NX_NATIVE_FILE_CACHE_DIRECTORY: join(base, "native"),
    NX_PLUGIN_NO_TIMEOUTS: "false",
  };
  const command = [process.execPath, nx.path];
  const query = (args) =>
    JSON.parse(
      execFileSync(command[0], [command[1], ...args], {
        cwd: root,
        env: { ...process.env, ...env },
        windowsHide: true,
        timeout: 90000,
        maxBuffer: 48 * 1024 * 1024,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  return { query, command, env };
}

export function verifyWorkspace(tasks, required) {
  const key = (root, target) => JSON.stringify([root.replaceAll("\\", "/"), target]);
  const expected = required.map((t) => key(t.root, t.target)).sort();
  const actual = tasks.map((t) => key(t.projectRoot, t.target.target)).sort();
  check(
    expected.length > 0 &&
      expected.length === actual.length &&
      new Set(expected).size === expected.length &&
      expected.every((v, i) => v === actual[i]),
    "Nx workspace task set differs from package scripts",
  );
}
export async function nxPlan(root, targets, jobs, { reuse = false, required } = {}) {
  check(
    targets.length && targets.length <= 16 && targets.every((t) => /^[\w][\w:-]{0,63}$/.test(t)),
    "Invalid Nx targets",
  );
  const { query, command, env } = await nxContext(root);
  const args = [
    "run-many",
    "-t",
    ...targets,
    `--parallel=${jobs}`,
    "--outputStyle=static",
    ...(reuse ? [] : ["--skip-nx-cache"]),
  ];
  const plan = query([...args, "--graph=stdout"]);
  const projects = summarizeGraph(plan.graph);
  const expected = projects.flatMap((p) =>
    p.targets.filter((k) => targets.includes(k)).map((k) => [p.id, k]),
  );
  const tasks = Object.values(plan.tasks?.tasks ?? {});
  if (required) verifyWorkspace(tasks, required);
  const active = new Set(tasks.map((t) => JSON.stringify([t.target.project, t.target.target])));
  check(
    expected.length > 0 && expected.every((t) => active.has(JSON.stringify(t))),
    "Nx plan is missing checks",
  );
  return {
    command: [...command, ...args],
    env,
    cwd: root,
    count: tasks.length,
    tasks: tasks.map((t) => ({
      id: t.id,
      needs: (plan.tasks.dependencies[t.id] || []).map((d) => (typeof d === "string" ? d : d.id)),
    })),
  };
}
