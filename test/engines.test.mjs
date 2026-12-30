import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { analyzeLine, hookId, projectInfo, wrapper } from "../src/engines/catalog.mjs";
import { prepare, provision, requirements, valid } from "../src/engines/provision.mjs";
import tools from "../src/engines/tools.json" with { type: "json" };
import { validateTasks } from "../src/engines/turbo.mjs";
import { sum } from "../src/setup/files.mjs";
import { installProject } from "../src/setup/install.mjs";
import { nativePlan, removeNative } from "../src/setup/native.mjs";

const file = ".github/workflows/test.yml";
const flow = (cmd) => `name: verify
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: ${cmd} # original
`;
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), "engine-test-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
function fixture(t, files) {
  const root = temp(t);
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [k, v] of Object.entries(files)) write(k, v);
  return {
    root,
    write,
    read: (path) => readFileSync(join(root, path), "utf8"),
    run: (cmd = "init", opts = {}) =>
      installProject(cmd, { dir: root, provision: true, ...opts }, () => ({
        runner: "test\n",
        compressed: Buffer.from("fake"),
      })),
  };
}
test("setup adopts newly eligible actions in a managed job without touching local edits", (t) => {
  const source = flow("uv sync --frozen").replace(
    " # original",
    " # original\n      - run: pytest -q",
  );
  const f = fixture(t, { [file]: source, "pyproject.toml": "[project]\nname='sample'\n" });
  assert.equal(f.run().accelerated.length, 1);
  assert.doesNotMatch(f.read(file), /astral-sh/);
  const commented = "# Keep my changes\n";
  f.write(file, commented + f.read(file));
  f.write("uv.lock", "version = 1\n");
  const r = f.run();
  assert.ok(r.actions.some((a) => a.uses.startsWith("astral-sh/setup-uv@")));
  assert.equal(r.accelerated.length, 1);
  assert.equal(f.read(file).match(/astral-sh\/setup-uv@/g).length, 1);
  assert.equal(f.read(file).match(/CI Pacer timings/g).length, 1);
  assert.deepEqual(f.run().changes, []);
  f.run("uninstall");
  assert.equal(f.read(file), commented + source);
});
test("tool pins have verified URLs, platform coverage and immutable hashes", () => {
  assert.deepEqual(requirements(["bats", "rush"]), ["bats", "rush"]);
  for (const key of ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]) {
    const pin = tools.rush.platforms[key];
    assert.equal(new URL(pin.url).hostname, "github.com");
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.match(pin.binary, /^[a-f0-9]{64}$/);
  }
  assert.equal(Object.keys(tools.moon.platforms).length, 7);
  assert.equal(Object.keys(tools.turbo.platforms).length, 6);
  for (const name of ["moon", "turbo"])
    for (const key of ["linux-x64", "win32-x64", "darwin-arm64", "linux-arm64", "darwin-x64"]) {
      const pin = tools[name].platforms[key];
      assert.equal(new URL(pin.url).hostname, "registry.npmjs.org");
      assert.match(pin.sha256, /^[a-f0-9]{64}$/);
      assert.match(pin.binary, /^[a-f0-9]{64}$/);
      assert.ok(pin.size > 1000000);
    }
  assert.deepEqual(requirements(["pytest-xdist", "execnet", "moon"]), [
    "pytest-xdist",
    "execnet",
    "moon",
  ]);
});
test("Bats setup provisions Rush without apt, and preserves existing target and runner settings", (t) => {
  const source = flow("bats tests/");
  const f = fixture(t, { [file]: source });
  const installed = f.run();
  assert.deepEqual(
    installed.engines.map((e) => e.name),
    ["bats", "rush"],
  );
  assert.equal(installed.accelerated[0].engine, "bats");
  assert.match(f.read(file), /boost --id/);
  assert.deepEqual(f.run().changes, []);
  f.run("uninstall");
  assert.equal(f.read(file), source);
  for (const custom of [
    "bats tests --jobs 3",
    "bats ./my-tests",
    "bats tests | tee report",
    "bats tests --recursive",
  ]) {
    const plan = nativePlan(flow(custom), "github", { managed: {} });
    assert.equal(plan.text, flow(custom));
  }
  assert.equal(
    nativePlan(`${source}\nenv:\n  BATS_PARALLEL_BINARY_NAME: parallel\n`, "github", {
      managed: {},
    }).hooks.length,
    0,
  );
});
test("Bats generation requires one unambiguous, fully tracked directory", (t) => {
  const f = fixture(t, { "tests/one.bats": "@test one { true; }\n" });
  const git = (...args) => execFileSync("git", args, { cwd: f.root, stdio: "pipe" });
  git("init", "-q");
  git("remote", "add", "origin", "git@github.com:sample/test.git");
  const preview = () => f.run("init", { "dry-run": true });
  assert(!preview().githubChecks);
  git("add", "tests");
  assert.equal(preview().githubChecks, true);
  f.write("tests/untracked.bats", "@test two { true; }\n");
  assert(!preview().githubChecks);
  git("add", "tests");
  assert.equal(preview().githubChecks, true);
  f.write("test/other.bats", "@test three { true; }\n");
  assert(!preview().githubChecks);
});
test("a runtime-free job has a reversible, bounded fallback map and never overwrites a local launcher", (t) => {
  const gitlab = ".gitlab-ci.yml";
  const yaml = "test:\n  script:\n    - go vet ./... && go test ./...\n    - bats tests\n";
  const script = ".cipacer/run.sh";
  const f = fixture(t, { [gitlab]: yaml });
  const installed = f.run();
  assert.equal(installed.accelerated.length, 2);
  const launcher = f.read(script);
  assert.match(launcher, /nodejs\.org\/dist/);
  assert.doesNotMatch(launcher, /__PACER_ARCHIVE__|PACER_END|__PACER_DIGEST__/);
  assert.match(launcher, /go vet \.\/\.\.\. && go test \.\/\.\.\./);
  assert.equal((launcher.match(/'boost --id /g) ?? []).length, 2);
  assert.deepEqual(f.run().changes, []);
  f.write(script, `${launcher}# keep this\n`);
  assert.throws(() => f.run("uninstall"), /Managed shell runner edited/);
  assert.throws(() => f.run(), /Managed shell runner edited/);
  f.write(script, launcher);
  f.run("uninstall");
  assert.equal(f.read(gitlab), yaml);
  assert(!existsSync(join(f.root, script)));
  const custom = "# keep my local helper\n";
  f.write(script, custom);
  f.run();
  assert.equal(f.read(script), custom);
  assert.doesNotMatch(f.read(gitlab), /run\.sh/);
  f.run("uninstall");
  assert.equal(f.read(script), custom);
});
test("offline, corrupted, truncated and oversized payloads never become executable", async (t) => {
  const root = temp(t),
    cache = temp(t);
  const env = { CI_PACER_CACHE_DIR: cache };
  const offline = { ...env, CI_PACER_OFFLINE: "1" };
  const file = join(cache, "fake");
  writeFileSync(file, "other");
  assert.equal(valid(file, sum("ok")), false);
  assert.equal(valid(file, sum("other")), true);
  assert.equal(
    (await prepare(root, ["moon"], { env: offline, transport: assert.fail }))[0].state,
    "deferred",
  );
  assert.equal(
    (await prepare(root, ["moon"], { dryRun: true, transport: assert.fail }))[0].state,
    "planned",
  );
  for (const size of [5, tools.execnet.size, tools.execnet.size + 1]) {
    await assert.rejects(
      provision(root, "execnet", { env, transport: async () => new Response(Buffer.alloc(size)) }),
      /integrity|Oversized/,
    );
  }
  await assert.rejects(
    provision(root, "execnet", { env: { CI_PACER_CACHE_DIR: root } }),
    /outside the checkout/,
  );
  await assert.rejects(provision(root, "__proto__", { env }), /Unknown engine/);
});
test("automatic provisioning is reversible and preserves existing config and quoted YAML, LF or CRLF", (t) => {
  for (const nl of ["\n", "\r\n"]) {
    const input = flow("'python -m pytest -q tests'").replaceAll("\n", nl);
    const { root, read, run } = fixture(t, {
      [file]: input,
      "requirements.txt": "pytest==9.0.0\n",
    });
    const preview = run("init", { "dry-run": true });
    assert.equal(preview.accelerated[0].engine, "pytest-xdist");
    assert.ok(!existsSync(join(root, ".cipacer")));
    const result = run();
    assert.deepEqual(
      result.engines.map((e) => e.name),
      ["pytest-xdist", "execnet"],
    );
    assert.ok(read(file).includes(wrapper("python -m pytest -q tests", 2, true)));
    assert.ok(read(".cipacer/py-run.py").includes(tools["pytest-xdist"].sha256));
    assert.doesNotMatch(read(".cipacer/py-run.py"), /__PACER_WHEELS__/);
    assert.equal(read("requirements.txt"), "pytest==9.0.0\n");
    assert.deepEqual(run().changes, []);
    assert.deepEqual(run("upgrade").changes, []);
    run("uninstall");
    assert.equal(read(file), input);
  }
});
test("automatic integration respects configured workers, sensitive jobs and edited hooks", (t) => {
  const { run, read, write } = fixture(t, {
    [file]: flow("pytest"),
    "pytest.ini": "[pytest]\naddopts = --strict-markers\n",
  });
  assert.deepEqual(run().accelerated, []);
  run("uninstall");
  write("pytest.ini", "[pytest]\n");
  write(file, flow("pytest").replace("on: push", "on: pull_request_target"));
  assert.deepEqual(run().accelerated, []);
  run("uninstall");
  write(file, flow("pytest"));
  run();
  const mutated = read(file).replace("else pytest;", "else pytest -v;");
  write(file, mutated);
  assert.throws(() => run("uninstall"), /moved or edited/);
  assert.equal(read(file), mutated);
});
test("workspace mode requires exact npm/Turbo directory, task and script equality", () => {
  const packages = [
    { location: "a/b", scripts: { lint: "node -v" } },
    { location: "c", scripts: {} },
  ];
  const item = { directory: "a\\b", task: "lint", command: "node -v" };
  assert.equal(validateTasks(packages, [item], ["lint"]), 1);
  for (const mismatch of [
    [],
    [item, item],
    [{ ...item, directory: "other" }],
    [{ ...item, command: "node fake" }],
  ])
    assert.throws(() => validateTasks(packages, mismatch, ["lint"]), /differ/);
});
test("only complete allowlisted commands are reversible, with no extra shell interpretation", (t) => {
  const { root } = fixture(t, {
    "package.json": '{"workspaces":["a/*"]}',
    "package-lock.json": "{}",
  });
  const context = { managed: projectInfo(root), onlyManaged: true };
  for (const cmd of [
    "pytest",
    "go vet ./... && go test ./...",
    "npm run lint --workspaces --if-present",
  ]) {
    const { text, hooks } = nativePlan(flow(cmd), "github", context, 3);
    assert.equal(hooks[0].type, "engine");
    assert.ok(text.includes(hookId(cmd, 3)));
    assert.equal(removeNative(text, hooks), flow(cmd));
  }
  for (const cmd of [
    "npm run deploy",
    "pytest || true",
    "pytest; exit 0",
    "go test ./... && echo done",
    "pytest -n 7",
    "pytest\n",
    "npm run lint && npm run lint",
  ]) {
    assert.equal(analyzeLine(cmd), undefined);
  }
});
test("fresh GitHub checkout gains a real CI job and no provider is fabricated for unrelated origins", (t) => {
  for (const host of ["github.com", "example.org"]) {
    const { root, read, run } = fixture(t, {
      "package.json": '{"scripts":{"lint":"node -v","test":"node --test"}}',
      "package-lock.json": "{}",
    });
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q");
    git("remote", "add", "origin", `https://${host}/example/fixture.git`);
    git("add", "package.json", "package-lock.json");
    const result = run();
    assert.equal(!!result.githubChecks, host === "github.com");
    if (result.githubChecks) {
      const config = parse(read(".github/workflows/ci-pacer.yml"));
      assert.equal(config.permissions.contents, "read");
      assert.equal(config.jobs.checks.steps.at(-1).run, "node .cipacer/run.cjs checks");
      assert.deepEqual(run().changes, []);
    }
    run("uninstall");
    assert.ok(!existsSync(join(root, ".github/workflows/ci-pacer.yml")));
  }
});

test("upgrade refreshes pre-shell integrations, preserving config, edits and the original command", (t) => {
  const cmd = "go vet ./... && go test ./...";
  const original = flow(cmd);
  const f = fixture(t, { [file]: original });
  f.run();
  const path = ".cipacer/install.lock",
    script = ".cipacer/run.sh",
    config = ".cipacer/config.json";
  const prior = JSON.parse(f.read(path));
  prior.version = "1.8.0";
  delete prior.shellRunner;
  for (const hook of prior.targets[0].hooks) {
    delete hook.shell;
    if (hook.type === "timings") delete hook.revision;
  }
  const extra = "# my settings\n";
  const source =
    extra +
    f
      .read(file)
      .replace(wrapper(cmd, 2, false, true), wrapper(cmd, 2))
      .replace(
        "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
        "caa296126883cff596d87d8935842f9db880ef25",
      );
  f.write(file, source);
  rmSync(join(f.root, script));
  f.write(path, JSON.stringify(prior));
  const edited = JSON.stringify({ ...JSON.parse(f.read(config)), extra: "preserve" });
  f.write(config, edited);
  const plan = f.run("upgrade", { "dry-run": true });
  assert(plan.changes.some((entry) => entry.path === script));
  assert.equal(f.read(file), source);
  const installed = f.run("upgrade");
  assert.equal(installed.accelerated[0].engine, "moon");
  assert.match(f.read(file), /\.cipacer\/run\.sh boost/);
  assert.match(f.read(file), /actions\/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9/);
  assert.equal(f.read(config), edited);
  assert.deepEqual(f.run("upgrade").changes, []);
  assert.deepEqual(f.run("init").changes, []);
  f.run("uninstall");
  assert.equal(f.read(file), extra + original);
  assert.equal(f.read(config), edited);
});
test("Python-only runner upgrades legacy jobs and refuses to erase local edits", (t) => {
  const gitlab = ".gitlab-ci.yml",
    script = ".cipacer/py-run.py";
  const source = "test:\n  script:\n    - pytest -q\n";
  const f = fixture(t, { [gitlab]: source, [script]: "# user-owned" });
  f.run();
  assert.equal(f.read(script), "# user-owned");
  assert.doesNotMatch(f.read(gitlab), /py-run\.py/);
  f.run("uninstall");
  assert.equal(f.read(script), "# user-owned");
  const fresh = fixture(t, { [gitlab]: source });
  fresh.run();
  const original = fresh.read(gitlab);
  const lock = ".cipacer/install.lock";
  const prior = JSON.parse(fresh.read(lock));
  delete prior.pythonRunner;
  prior.version = "1.7.0";
  for (const entry of prior.targets[0].hooks) delete entry.python;
  fresh.write(lock, JSON.stringify(prior));
  fresh.write(gitlab, original.replace(wrapper("pytest -q", 2, true), wrapper("pytest -q", 2)));
  rmSync(join(fresh.root, script));
  assert.ok(fresh.run().changes.length);
  assert.equal(fresh.read(gitlab), original);
  assert.deepEqual(fresh.run().changes, []);
  const python = fresh.read(script);
  fresh.write(script, `${python}# custom\n`);
  assert.throws(() => fresh.run(), /Python runner edited/);
  assert.throws(() => fresh.run("uninstall"), /Python runner edited/);
  assert.equal(fresh.read(gitlab), original);
  fresh.write(script, python);
  fresh.run("uninstall");
  assert.equal(fresh.read(gitlab), source);
  assert.equal(existsSync(join(fresh.root, script)), false);
});
