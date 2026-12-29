import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { npmCommand } from "../src/engines/npm.mjs";

// A real release bundle prepares all tools in an empty cache. No project
// dependency, global binary or preinstalled plugin is needed for these tests.
const tmp = mkdtempSync(join(tmpdir(), "engine-smoke-"));
const cli = fileURLToPath(new URL("../dist/ci-pacer.mjs", import.meta.url));
const env = {
  ...process.env,
  CI_PACER_CACHE_DIR: join(tmp, "cache"),
  CI_PACER_OFFLINE: "0",
  TURBO_TELEMETRY_DISABLED: "1",
};
const filename = ".github/workflows/build.yml";
const runner = ".cipacer/run.cjs";
function invoke(cwd, [bin, ...args], extra = {}, status = 0) {
  const result = spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    env: { ...env, ...extra },
    windowsHide: true,
    timeout: 150000,
    maxBuffer: 2 * 1024 * 1024,
  });
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  if (result.status !== status)
    throw Error(
      `${bin} exit ${result.status} expected ${status}: ${result.error?.message ?? ""}\n${output.slice(-2000)}`,
    );
  return result.stdout;
}
function put(root, path, value) {
  const dest = join(root, path);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, typeof value === "string" ? value : JSON.stringify(value));
}
function testRepo(root, cmd) {
  const original = `name: checks
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: ${cmd}
`;
  put(root, filename, original);
  const get = () => readFileSync(join(root, filename), "utf8");
  const setup = () => JSON.parse(invoke(root, [process.execPath, cli, "setup", "--pinned"]));
  const result = setup();
  assert.equal(result.accelerated.length, 1, JSON.stringify(result.warnings));
  assert.ok(
    result.engines.every((e) => e.state === "installed"),
    JSON.stringify(result.engines),
  );
  const repeat = setup();
  assert.deepEqual(repeat.changes, []);
  assert.ok(repeat.engines.every((e) => e.state === "cached"));
  const wrapped = parse(get()).jobs.test.steps.at(-1).run;
  const id = wrapped.match(/--id ([a-f0-9]+)/)[1];
  return {
    run: (extra = {}, status = 0) =>
      invoke(
        root,
        process.platform === "win32"
          ? [process.execPath, runner, "boost", "--id", id]
          : ["sh", "-ec", wrapped],
        { CI_PACER_OFFLINE: "1", ...extra },
        status,
      ),
    undo: () => {
      invoke(root, [process.execPath, runner, "uninstall"]);
      assert.equal(get(), original);
      assert.equal(existsSync(join(root, ".cipacer")), false);
    },
  };
}

try {
  const ws = join(tmp, "workspace");
  put(ws, "package.json", { name: "example", private: true, workspaces: ["packages/*"] });
  for (const name of ["one", "two"]) {
    put(ws, `packages/${name}/package.json`, {
      name,
      scripts: { lint: "node lint.cjs" },
      ...(name === "two" ? { dependencies: { one: "*" } } : {}),
    });
    put(ws, `packages/${name}/lint.cjs`, `console.log("linted-${name}")`);
  }
  invoke(ws, npmCommand(["install", "--no-audit", "--no-fund", "--ignore-scripts"]));
  const baseline = readFileSync(join(ws, "package-lock.json"));
  const turbo = testRepo(ws, "npm run lint --workspaces --if-present");
  const lint = turbo.run();
  assert.match(lint, /"engine": "turbo"/);
  assert.match(lint, /linted-one/);
  assert.match(lint, /linted-two/);
  assert.match(turbo.run({ CI_PACER_DISABLED: "1" }), /"engine": "original"/);
  assert.deepEqual(readFileSync(join(ws, "package-lock.json")), baseline);
  assert.ok(!existsSync(join(ws, "turbo.json")));
  turbo.undo();
  const git = (...args) =>
    invoke(ws, [
      "git",
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ]).trim();
  put(ws, ".gitignore", "node_modules/\n.turbo/\n.nx/\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  put(ws, "packages/one/input.txt", "changed");
  git("add", ".");
  git("commit", "-qm", "upstream change");
  const nx = (...args) => invoke(ws, [process.execPath, cli, ...args], { CI_PACER_OFFLINE: "1" });
  const nxGraph = JSON.parse(nx("graph", "--base", base));
  assert.equal(nxGraph.scope, "affected");
  assert.deepEqual(nxGraph.projects.find((p) => p.id === "two").dependsOn, ["one"]);
  assert.deepEqual(nxGraph.affected, ["one", "two"]);
  const targets = nx("checks", "--target", "lint", "--jobs", "2");
  assert.match(targets, /"engine": "nx"/);
  assert.match(targets, /linted-one/);
  assert.match(targets, /linted-two/);
  assert.ok(!existsSync(join(ws, "nx.json")));
  assert.equal(git("status", "--porcelain"), "");
  put(ws, "untracked.txt", "unknown");
  assert.equal(JSON.parse(nx("graph", "--base", base)).scope, "all");
  console.log(
    "Nx: discovered dependencies without nx.json, verified affected projects and dirty fallback, executed both targets",
  );
  console.log(
    "Turborepo: exact two-workspace execution, disabled fallback, unchanged lock and reversible install",
  );
  const single = join(tmp, "single");
  put(single, "package.json", { name: "scratch", scripts: { lint: "node lint.cjs" } });
  put(single, "lint.cjs", "console.log('pass-v1')");
  put(single, ".gitignore", ".turbo/\nnode_modules/\n");
  invoke(single, npmCommand(["install", "--ignore-scripts", "--no-audit", "--no-fund"]));
  const cached = () =>
    invoke(single, [process.execPath, cli, "checks", "--reuse"], { CI_PACER_OFFLINE: "1" });
  assert.match(cached(), /cache miss/);
  assert.match(cached(), /cache hit/);
  put(single, "lint.cjs", "console.log('pass-v2')");
  const changed = cached();
  assert.match(changed, /cache miss/);
  assert.match(changed, /pass-v2/);
  console.log("Turborepo: cold, warm cache and changed-input invalidation verified");
  const py = join(tmp, "python");
  put(py, "requirements.txt", "pytest\n");
  for (let i = 0; i < 4; i++)
    put(
      py,
      `test_${i}.py`,
      `import os, pathlib\ndef test_parallel():\n    with pathlib.Path("workers.txt").open("a") as f: f.write(os.environ.get("PYTEST_XDIST_WORKER","plain")+"\\n")\n`,
    );
  const python = [
    "python",
    "-c",
    "import importlib.util,pytest; assert importlib.util.find_spec('xdist') is None",
  ];
  invoke(py, python);
  const pytest = testRepo(py, "python -m pytest -q");
  const result = pytest.run();
  assert.match(result, /4 passed/);
  assert.match(result, /"engine": "pytest-xdist"/);
  const rows = () => readFileSync(join(py, "workers.txt"), "utf8").trim().split(/\r?\n/);
  assert.equal(rows().length, 4);
  assert.ok(rows().every((s) => /^gw\d+$/.test(s)));
  assert.match(pytest.run({ CI_PACER_CACHE_DIR: join(tmp, "offline") }), /"engine": "original"/);
  assert.deepEqual(rows().slice(4), Array(4).fill("plain"));
  put(
    py,
    "test_failure.py",
    "def test_failure():\n    with open('attempts.txt','a') as f: f.write('once')\n    assert False\n",
  );
  pytest.run({}, 1);
  assert.equal(readFileSync(join(py, "attempts.txt"), "utf8"), "once");
  pytest.undo();
  invoke(py, python);
  console.log(
    "pytest-xdist: wheel-only workers, cold offline fallback, one failed execution, original Python unchanged",
  );
  const dag = join(tmp, "dag");
  put(dag, "tasks.json", {
    version: 1,
    tasks: {
      parent: { command: ["node", "-e", "require('node:fs').writeFileSync('state','ready')"] },
      child: {
        command: ["node", "-e", "console.log(require('node:fs').readFileSync('state','utf8'))"],
        needs: ["parent"],
      },
      separate: {
        command: ["node", "-e", "console.log(process.argv[1])", "spaces and $metacharacters"],
      },
    },
  });
  const installed = JSON.parse(invoke(dag, [process.execPath, cli, "setup", "--pinned"]));
  assert.equal(installed.engines[0].state, "installed");
  const graph = invoke(
    dag,
    [process.execPath, runner, "checks", "--config", "tasks.json", "--jobs", "2"],
    { CI_PACER_OFFLINE: "1" },
  );
  assert.match(graph, /"engine": "moon"/);
  assert.match(graph, /ready/);
  assert.match(graph, /spaces and \$metacharacters/);
  assert.ok(!existsSync(join(dag, ".moon")));
  invoke(dag, [process.execPath, runner, "uninstall"]);
  console.log(
    "moon: clean workspace, exact argv, dependency order, no project configuration left behind",
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
