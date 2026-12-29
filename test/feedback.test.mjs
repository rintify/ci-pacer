import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { chooseMode, feedback, observationKey, sampleSteps } from "../src/engines/feedback.mjs";
import { summarizeGraph } from "../src/engines/nx.mjs";
import nxLock from "../src/engines/nx-lock.json" with { type: "json" };
import { installProject } from "../src/setup/install.mjs";

const file = ".github/workflows/test.yml";
const source = `name: Test
on: push
jobs:
  fast:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: python -m pytest -q
  slow:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pytest
      - run: go vet ./... && go test ./...
`;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, file), source);
  const run = (cmd = "init", extra = {}) =>
    installProject(cmd, { dir, provision: true, ...extra }, () => ({
      runner: "runner",
      compressed: Buffer.from("bundle"),
    }));
  return { dir, run, read: () => readFileSync(join(dir, file), "utf8") };
}
test("GH step timings from successful pushes retain short checks, rejecting ambiguous step names", async (t) => {
  const sample = (id) => ({ id, head_branch: "main", event: "push", conclusion: "success" });
  const calls = [];
  const data = await sampleSteps(file, async (path) => {
    calls.push(path);
    if (path.startsWith("workflows"))
      return JSON.stringify({
        workflow_runs: [sample(1), sample(2), { ...sample(3), event: "pull_request" }],
      });
    const step = {
      name: "Run python -m pytest -q",
      conclusion: "success",
      started_at: "2026-01-01T12:00:00Z",
      completed_at: "2026-01-01T12:00:02Z",
    };
    const slow = { ...step, name: "Run pytest", completed_at: "2026-01-01T12:00:12Z" };
    return JSON.stringify({
      jobs: [
        { name: "fast", conclusion: "success", steps: [step] },
        { name: "slow", conclusion: "success", steps: [slow, slow] },
      ],
    });
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(data, [
    [observationKey(file, "fast", "python -m pytest -q"), { count: 2, medianMs: 2000 }],
  ]);
  const { read, run } = fixture(t);
  const report = run("init", { stepHistory: new Map(data) });
  assert.equal(report.keptShort.length, 1);
  assert.equal(report.accelerated.length, 2);
  const workflow = parse(read());
  assert.deepEqual(workflow.jobs.fast.steps, parse(source).jobs.fast.steps);
  assert.equal(workflow.jobs.slow.steps.filter((s) => s.name === "CI Pacer timings").length, 1);
  assert.deepEqual(run().changes, []);
  assert.deepEqual(run("upgrade").changes, []);
  run("uninstall");
  assert.equal(read(), source);
});
test("one optional timing cache per job, explicit worker override and precise removal", (t) => {
  const { read, run } = fixture(t);
  run();
  assert.equal(read().match(/CI Pacer timings/g).length, 2);
  const cache = parse(read()).jobs.fast.steps[1];
  assert.match(cache.uses, /^actions\/cache@[a-f0-9]{40}$/);
  assert.equal(cache["continue-on-error"], true);
  assert.ok(cache.with.path.endsWith("/speed-*.json"));
  assert.deepEqual(run().changes, []);
  run("init", { parallel: "3" });
  assert.doesNotMatch(read(), /CI Pacer timings/);
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.equal(read(), source);
});
test("edited cache step stops uninstall without replacing the user's changes", (t) => {
  const { dir, read, run } = fixture(t);
  run();
  const edited = read().replace("CI Pacer timings", "Other timings");
  writeFileSync(join(dir, file), edited);
  assert.throws(() => run("uninstall"), /edited timing cache/);
  assert.equal(read(), edited);
});
test("one observation per successful call, short commands learn the faster mode", (t) => {
  const { dir } = fixture(t),
    { dir: other } = fixture(t);
  const env = { CI_PACER_CACHE_DIR: other, GITHUB_JOB: "one" };
  const policy = () => feedback(dir, "test", "moon", env);
  const modes = [];
  for (const ms of [940, 295, 280, 850, 296, 300]) {
    const sample = policy();
    modes.push(sample.mode);
    sample.record(ms);
  }
  assert.deepEqual(modes, ["parallel", "original", "original", "parallel", "original", "original"]);
  assert.equal(feedback(dir, "test", "moon", { ...env, GITHUB_JOB: "two" }).samples, 0);
  const cache = join(other, "ci-pacer/tools-v1");
  const path = join(cache, readdirSync(cache)[0]);
  const entries = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(Object.keys(entries[0]), ["mode", "ms"]);
  writeFileSync(path, '[{"mode":"unexpected","ms":123}]');
  assert.equal(policy(), undefined);
  assert.equal(chooseMode([{ mode: "parallel", ms: 18000 }]), "parallel");
  assert.equal(
    chooseMode([
      { mode: "parallel", ms: 3500 },
      { mode: "original", ms: 6000 },
      { mode: "original", ms: 6100 },
      { mode: "parallel", ms: 3650 },
    ]),
    "parallel",
  );
});
test("Nx lock is registry only and dependency summary omits external packages and command bodies", () => {
  for (const [name, pin] of Object.entries(nxLock.packages)) {
    if (!name) continue;
    assert.equal(new URL(pin.resolved).origin, "https://registry.npmjs.org");
    assert.match(pin.integrity, /^sha512-/);
  }
  const a = { name: "a", data: { root: "packages/a", targets: { test: { command: "private" } } } };
  const b = { name: "b", data: { root: "packages/b" } };
  const data = summarizeGraph({
    nodes: { a, b },
    dependencies: { a: [{ target: "b" }, { target: "npm:external" }] },
  });
  assert.deepEqual(data[0], { id: "a", root: "packages/a", targets: ["test"], dependsOn: ["b"] });
});
