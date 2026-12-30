import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const tmp = mkdtempSync(join(tmpdir(), "ci-pacer-learn-"));
const cli = fileURLToPath(new URL("../dist/ci-pacer.mjs", import.meta.url));
const root = join(tmp, "project");
const cache = join(tmp, "cache");
const env = { ...process.env, CI_PACER_CACHE_DIR: cache, CI_PACER_OFFLINE: "0" };
const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
const testFile = (n, pass = true) => {
  writeFileSync(
    join(root, `test_${n}.py`),
    `import os
def test_case_${n}():
    with open("runs-${n}", "a") as output:
        output.write(os.environ.get("PYTEST_XDIST_WORKER","serial")+"\\n")
    assert ${pass ? "True" : "False"}
`,
  );
};
try {
  mkdirSync(root);
  writeFileSync(join(root, "requirements.txt"), "pytest==9.0.2\n");
  testFile(1);
  testFile(2);
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/example/test.git");
  git("add", "-f", "--", "requirements.txt", "test_1.py", "test_2.py");
  const setup = JSON.parse(
    execFileSync(process.execPath, [cli, "setup", "--pinned"], {
      cwd: root,
      env,
      encoding: "utf8",
    }),
  );
  assert.ok(setup.githubChecks && setup.engines.every((t) => t.state !== "deferred"));
  const steps = parse(readFileSync(join(root, ".github/workflows/ci-pacer.yml"), "utf8")).jobs
    .checks.steps;
  const { run, env: vars } = steps.at(-1);
  assert.equal(vars.CI_PACER_ADAPTIVE, "1");
  const invoke = () =>
    spawnSync(process.execPath, run.split(" ").slice(1), {
      cwd: root,
      env: { ...env, ...vars, CI_PACER_OFFLINE: "1" },
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    });
  const receipts = (n) =>
    readFileSync(join(root, `runs-${n}`), "utf8")
      .trim()
      .split(/\r?\n/);
  const two = availableParallelism() > 1;
  const rounds = two ? 4 : 1;
  for (let i = 0; i < rounds; i++) {
    const p = invoke();
    assert.equal(p.status, 0, p.stderr + p.stdout);
    assert.match(p.stdout, /2 passed/);
    const result = JSON.parse(p.stdout.slice(p.stdout.lastIndexOf("\n{\n")));
    const parallel = two && (i === 0 || i === 3);
    if (two) {
      assert.equal(result.feedback.previous, i);
      assert.equal(result.feedback.mode, parallel ? "parallel" : "original");
    }
    assert.equal(result.jobs, parallel ? 2 : 1);
    for (const n of [1, 2]) {
      const runs = receipts(n);
      assert.equal(runs.length, i + 1);
      assert.equal(runs[i] !== "serial", parallel);
    }
  }
  const snapshots = () => {
    const dir = join(cache, "ci-pacer/tools-v1");
    return readdirSync(dir)
      .filter((f) => f.startsWith("speed-"))
      .map((f) => readFileSync(join(dir, f), "utf8"));
  };
  const before = snapshots();
  if (two) assert.equal(before.length, 1);
  testFile(2, false);
  const failed = invoke();
  assert.equal(failed.status, 1, failed.stderr + failed.stdout);
  assert.match(failed.stdout, /1 failed, 1 passed/);
  assert.deepEqual(snapshots(), before);
  for (const n of [1, 2]) assert.equal(receipts(n).length, rounds + 1);
  git("rm", "--cached", "-f", "test_2.py");
  rmSync(join(root, "test_2.py"));
  const last = invoke();
  assert.equal(last.status, 0, last.stderr);
  assert.match(last.stdout, /1 passed/);
  assert.equal(receipts(1).at(-1), "serial");
  assert.deepEqual(snapshots(), before);
  console.log(
    `Generated workflow checked ${rounds} rounds, one failed suite, one single-file suite. No retries or lost checks.`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
