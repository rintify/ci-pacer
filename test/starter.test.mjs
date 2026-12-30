import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { createSample, samples } from "../scripts/stack-fixtures.mjs";
import { installProject } from "../src/setup/install.mjs";

const github = ".github/workflows/ci-pacer.yml";
const gitlab = ".gitlab-ci.yml";
function checkout(t, target = "github", id = "mixed") {
  const root = mkdtempSync(join(tmpdir(), "ci-pacer-starter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  const path = (f) => join(root, f);
  createSample(root, id);
  if (target === "gitlab")
    git("remote", "set-url", "origin", "ssh://git@gitlab.com/example/team/app.git");
  return {
    git,
    root,
    read: (f) => readFileSync(path(f), "utf8"),
    exists: (f) => existsSync(path(f)),
    put: (f, s) => writeFileSync(path(f), s),
    run: (cmd = "init", options = {}) =>
      installProject(cmd, { dir: root, provision: true, ...options }, () => ({
        runner: "one",
        compressed: Buffer.from("two"),
      })),
  };
}

test("GitHub mixed jobs run each declared check once and fail closed on missing results", (t) => {
  const { run, read } = checkout(t);
  const plan = run();
  const { jobs } = parse(read(github));
  assert.deepEqual(plan.lanes, ["npm", "pytest", "go", "rust"]);
  assert.deepEqual(run("status").lanes, plan.lanes);
  assert.deepEqual(jobs.checks.needs, plan.lanes);
  assert.equal(jobs.checks.if, "always()");
  assert.equal(
    jobs.checks.steps[0].env.PASSED,
    `\${{ needs.npm.result == 'success' && needs.pytest.result == 'success' && needs.go.result == 'success' && needs.rust.result == 'success' }}`,
  );
  assert.equal(jobs.checks.steps[0].run, 'test "$PASSED" = true');
  assert.deepEqual(
    plan.lanes.map((id) => jobs[id].steps.at(-1).run),
    [
      "npm run test",
      "node .cipacer/run.cjs checks --only pytest",
      "node .cipacer/run.cjs checks --only go-vet --only go-test",
      "cargo test",
    ],
  );
  assert.ok(!jobs.rust.steps.some((s) => s.uses?.includes("setup-node")));
  assert.deepEqual(run().changes, []);
});

for (const provider of ["github", "gitlab"]) {
  const file = provider === "github" ? github : gitlab;
  test(`${provider} keeps hand-edited workflows and supports growth from a single job`, (t) => {
    const { run, read, put, git, exists } = checkout(t, provider, "go");
    const original = run();
    assert.deepEqual(original.lanes, ["go"]);
    for (const key of ["Cargo.toml", "Cargo.lock"]) put(key, samples.rust[key]);
    git("add", "Cargo.toml", "Cargo.lock");
    assert.deepEqual(run().lanes, ["go", "rust"]);
    const installed = read(file);
    put(file, `${installed}# user edit\n`);
    assert.throws(() => run(), /edited or missing/);
    assert.throws(() => run("uninstall"), /edited or missing/);
    assert.equal(read(file), `${installed}# user edit\n`);
    put(file, installed);
    run("uninstall");
    assert.equal(exists(file), false);
    assert.equal(read("Cargo.toml"), samples.rust["Cargo.toml"]);
  });
  test(`${provider} will not generate partial green checks when one stack lacks required inputs`, (t) => {
    const { git, run, exists } = checkout(t, provider);
    git("rm", "--cached", "-f", "uv.lock");
    const result = run();
    assert.equal(exists(file), false);
    assert.ok(!result.gitlabChecks && !result.githubChecks);
  });
}
test("generated GitLab image jobs cover exact tasks, optional offline fallback and undo", (t) => {
  const { run, read, exists } = checkout(t, "gitlab");
  const preview = run("init", { "dry-run": true });
  assert.equal(preview.gitlabChecks, true);
  assert.ok(!exists(gitlab));
  const setup = run();
  assert.ok(!exists(github));
  assert.deepEqual(setup.lanes, ["npm", "pytest", "go", "rust"]);
  const ci = parse(read(gitlab));
  assert.deepEqual(run("status").images, setup.images);
  for (const key of setup.lanes) {
    const spec = ci[`check-${key}`];
    assert.equal(setup.images[key], spec.image.name);
    assert.match(spec.image.name, /@sha256:[a-f0-9]{64}$/);
    assert.ok(!spec.allow_failure);
    assert.equal(spec.interruptible, true);
    assert.equal(spec.stage, "test");
  }
  assert.ok(exists(".cipacer/py-run.py"));
  assert.equal(ci["check-pytest"].script.at(-1), "python -I .cipacer/py-run.py 2 python -m pytest");
  assert.equal(ci.workflow.rules[1].when, "never");
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.ok(!exists(".cipacer") && !exists(gitlab));
});
test("no generated GitLab pipeline overwrites existing CI or a look-alike remote", (t) => {
  const { run, put, read } = checkout(t, "gitlab", "go");
  const user = "publish:\n  script: deploy\n";
  put(gitlab, user);
  assert.ok(!run().gitlabChecks);
  assert.equal(read(gitlab), user);
  run("uninstall");
  assert.equal(read(gitlab), user);
  const fake = checkout(t, "github", "go");
  fake.git("remote", "set-url", "origin", "https://gitlab.com.example.org/a/b.git");
  const result = fake.run();
  assert.ok(!result.gitlabChecks && !result.githubChecks && !fake.exists(gitlab));
});
