import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parseCI } from "../src/setup/detect.mjs";
import { commitFiles, edit } from "../src/setup/files.mjs";
import { installProject } from "../src/setup/install.mjs";

const path = ".github/workflows/pipeline.yml";
const gh = `# Keep the hand-written workflow
name: Checks
on: [push, pull_request]
permissions:
  contents: read
jobs:
  unit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22 # pin
      - run: npm ci
      - run: npm test
  required:
    needs: unit
    runs-on: ubuntu-latest
    steps:
      - run: echo gate
`;
const fixture = () => ({ runner: "// loader\n", compressed: Buffer.from([31, 139, 0, 255]) });
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "pacer repo "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, value) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), value);
  };
  const get = (name) => readFileSync(join(dir, name), "utf8");
  const run = (cmd, opts = {}, provider = fixture) =>
    installProject(cmd, { dir, ...opts }, provider);
  return { dir, get, put, run };
}

test("dry-run, repeatable install, conservative upgrade, and byte-preserving uninstall", (t) => {
  const { dir, put, get, run } = repo(t);
  const input = `\uFEFF${gh.replaceAll("\n", "\r\n")}`;
  put(path, input);
  put("package-lock.json", '{"lockfileVersion":3}');
  put("services/api/pyproject.toml", "");
  assert.ok(run("detect").stacks.includes("python"));
  assert.equal(run("init", { "dry-run": true }).changes.length, 6);
  assert.ok(!existsSync(join(dir, ".cipacer")));
  assert.equal(get(path), input);
  const result = run("init");
  assert.equal(result.githubInsights, true);
  const edited = get(path);
  assert.equal(
    edited.replace("          # ci-pacer: cache-npm 0\r\n          cache: npm\r\n", ""),
    input,
  );
  assert.deepEqual(run("init").changes, []);
  const companion = parseCI(get(".github/workflows/ci-pacer.yml")).data;
  assert.deepEqual(companion.on.workflow_run.workflows, ["Checks"]);
  assert.deepEqual(companion.permissions, { contents: "read", actions: "read" });
  assert.ok(!JSON.stringify(companion).includes("head_sha"));
  const settings = '{"schema":1,"enabled":true,"updates":"pinned","local":42}\n';
  put(".cipacer/config.json", settings);
  put(path, `${edited}# another change\r\n`);
  assert.deepEqual(run("upgrade").changes, []);
  assert.equal(get(".cipacer/config.json"), settings);
  assert.equal(run("status").companion, true);
  run("uninstall");
  assert.equal(get(path), `${input}# another change\r\n`);
  assert.equal(get(".cipacer/config.json"), settings);
  assert.ok(!existsSync(join(dir, ".github/workflows/ci-pacer.yml")));
  assert.deepEqual(run("uninstall").changes, []);
});
test("upgrades update owned assets only, skip newer clients and preserve custom user files", (t) => {
  const { run, get, put } = repo(t);
  put(".github/workflows/ci-pacer.yml", "name: Reserved by user\n");
  put(path, gh);
  put(".cipacer/other", "mine");
  const result = run("init", { pinned: true });
  assert.equal(result.githubInsights, false);
  assert.equal(get(path), gh);
  const cfg = get(".cipacer/config.json");
  assert.equal(JSON.parse(cfg).updates, "pinned");
  const state = JSON.parse(get(".cipacer/install.lock"));
  put(".cipacer/install.lock", JSON.stringify({ ...state, version: "999.0.0" }));
  assert.throws(() => run("upgrade"), /downgrade/);
  put(".cipacer/install.lock", JSON.stringify({ ...state, version: "0.1.0" }));
  run("upgrade", {}, () => ({ runner: "// second", compressed: Buffer.from("new") }));
  assert.equal(get(".cipacer/run.cjs"), "// second");
  assert.equal(get(".cipacer/config.json"), cfg);
  run("uninstall");
  assert.equal(get(".cipacer/other"), "mine");
  assert.equal(get(".github/workflows/ci-pacer.yml"), "name: Reserved by user\n");
});
test("a hand-edited snippet or loader blocks all writes", (t) => {
  const { get, put, run } = repo(t);
  put(path, gh);
  put("package-lock.json", "{}");
  run("init");
  const managed = get(path);
  const altered = managed.replace("cache: npm", "cache: pnpm");
  put(path, altered);
  for (const action of ["init", "uninstall", "upgrade"]) assert.throws(() => run(action), /edited/);
  assert.equal(get(path), altered);
  put(path, managed);
  put(".cipacer/run.cjs", "manually changed");
  assert.throws(() => run("upgrade"), /runtime edited/);
  assert.equal(get(".cipacer/run.cjs"), "manually changed");
  assert.equal(get(path), managed);
});
test("a managed filename collision fails before writing, prior user workflow remains untouched", (t) => {
  const { dir, get, put, run } = repo(t);
  put(path, gh);
  put(".cipacer/runtime.gz", "existing");
  assert.throws(() => run("init"), /not managed/);
  assert.ok(!existsSync(join(dir, ".cipacer/run.cjs")));
  assert.equal(get(".cipacer/runtime.gz"), "existing");
  assert.equal(get(path), gh);
});
test("root symlinks inside managed paths cannot redirect writes outside the checkout", (t) => {
  const { dir, run } = repo(t);
  const other = repo(t);
  symlinkSync(other.dir, join(dir, ".cipacer"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => run("init"), /Unsafe/);
  assert.ok(!existsSync(join(other.dir, "run.cjs")));
});
test("multi-file edits abort atomically on concurrency or a late write failure", (t) => {
  const { dir, put, get } = repo(t);
  put("first", "before");
  const updates = [edit("first", "before", "after"), edit("second", null, "new")];
  put("second", "someone else");
  assert.throws(() => commitFiles(dir, updates), /changed/);
  assert.equal(get("first"), "before");
  assert.equal(get("second"), "someone else");
  updates[1] = edit("second", "someone else", "replacement");
  assert.throws(
    () =>
      commitFiles(dir, updates, {
        write: (root, entry) => {
          if (entry.path === "second") throw Error("simulated disk failure");
          writeFileSync(join(root, entry.path), entry.after);
        },
      }),
    /disk failure/,
  );
  assert.equal(get("first"), "before");
  assert.equal(get("second"), "someone else");
});
test("automatic detection traverses only local, literal GitLab includes and reports ignored files", (t) => {
  const { dir, put, run, get } = repo(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  put(".gitignore", "*.gz\n");
  put(
    ".gitlab-ci.yml",
    "include:\n  - local: /ci/test.yml\n  - local: ../outside.yml\n  - project: other/remote\n    file: run.yml\n",
  );
  put("ci/test.yml", "unit:\n  script:\n    - npm test\n");
  const r = run("init");
  assert.equal(r.ci.length, 2);
  assert.ok(r.warnings.some((w) => w.includes("Ignored by Git")));
  assert.match(get("ci/test.yml"), /\.cipacer\/run.cjs/);
  assert.ok(!get(".gitlab-ci.yml").includes(".cipacer"));
});
test("inspect-only setup, malformed workflows, and unknown CIs preserve the input bytes", (t) => {
  const { put, get, run } = repo(t);
  put(path, gh);
  put("package-lock.json", "{}");
  put(".circleci/config.yml", "jobs: [\n");
  put("Jenkinsfile", "// custom pipeline");
  const result = run("init", { "observe-only": true });
  assert.equal(result.githubInsights, true);
  assert.equal(result.targets.length, 0);
  assert.equal(get(path), gh);
  assert.equal(get(".circleci/config.yml"), "jobs: [\n");
  assert.equal(get("Jenkinsfile"), "// custom pipeline");
});
