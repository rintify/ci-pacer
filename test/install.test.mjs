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
import { forwardSetup, installProject } from "../src/setup/install.mjs";
import { portableReport } from "../src/setup/portable.mjs";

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

test("setup refreshes the installer before any write, forwards flags once, and returns an installation failure", async (t) => {
  const { dir, put, get } = repo(t);
  put(path, gh);
  const args = ["setup", "--dry-run", "--dir", dir, "--observe-only"];
  const bytes = Buffer.from("verified");
  let checks = 0,
    starts = 0;
  const transport = {
    cacheRoot: () => dir,
    select: async (options) => {
      checks++;
      assert.equal(options.force, true);
      assert.equal(options.dir, dir);
      assert.equal(get(path), gh);
      assert.ok(!existsSync(join(dir, ".cipacer")));
      return { bytes };
    },
    execute: (value, argv) => {
      starts++;
      assert.equal(value, bytes);
      assert.deepEqual(argv, ["init", ...args.slice(1)]);
      return 43;
    },
  };
  assert.equal(await forwardSetup(args, { dir }, transport, {}), 43);
  assert.equal(starts, 1);
  assert.equal(checks, 1);
  assert.equal(get(path), gh);
  assert.ok(!existsSync(join(dir, ".cipacer")));
});

test("offline, explicit and repository pins bypass installer updates even when npx reuses an older package", async (t) => {
  const { dir, put } = repo(t);
  let contacts = 0;
  const transport = {
    cacheRoot: () => dir,
    select: async () => {
      contacts++;
      return null;
    },
  };
  const args = ["setup", "--dir", dir];
  assert.equal(await forwardSetup(args, { dir, pinned: true }, transport, {}), undefined);
  assert.equal(await forwardSetup(args, { dir }, transport, { CI_PACER_OFFLINE: "1" }), undefined);
  put(".cipacer/config.json", '{"schema":1,"enabled":true,"updates":"pinned"}');
  assert.equal(await forwardSetup(args, { dir }, transport, {}), undefined);
  assert.equal(contacts, 0);
  put(".cipacer/config.json", '{"schema":1,"enabled":true,"updates":"compatible"}');
  assert.equal(await forwardSetup(args, { dir }, transport, {}), undefined);
  assert.equal(contacts, 1);
  put(".cipacer/config.json", '{"schema":2,"updates":"pinned"}');
  await assert.rejects(forwardSetup(args, { dir }, transport, {}), /settings/);
  assert.equal(contacts, 1);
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
test("local GitLab includes and narrowly scoped exceptions for ignored archives", (t) => {
  const { dir, put, run, get } = repo(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  put(".gitignore", "*.gz\n*.lock\n");
  put(
    ".gitlab-ci.yml",
    "include:\n  - local: /ci/test.yml\n  - local: ../outside.yml\n  - project: other/remote\n    file: run.yml\n",
  );
  put("ci/test.yml", "unit:\n  script:\n    - npm test\n");
  const preview = run("init", { "dry-run": true });
  assert.ok(!existsSync(join(dir, ".cipacer/.gitignore")));
  const r = run("init");
  assert.equal(r.ci.length, 2);
  assert.deepEqual(preview.changes, r.changes);
  assert.ok(!r.warnings.some((w) => w.includes("Ignored by Git")));
  assert.ok(get(".cipacer/.gitignore").includes("!runtime.gz"));
  assert.equal(get(".gitignore"), "*.gz\n*.lock\n");
  put(".cipacer/custom.gz", "private");
  const git = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.match(git, /\.cipacer\/runtime\.gz/);
  assert.match(git, /\.cipacer\/install\.lock/);
  assert.doesNotMatch(git, /custom\.gz/);
  assert.deepEqual(run("init").changes, []);
  assert.match(get("ci/test.yml"), /\.cipacer\/run.cjs/);
  assert.ok(!get(".gitlab-ci.yml").includes(".cipacer"));
  run("uninstall");
  assert.ok(!existsSync(join(dir, ".cipacer/.gitignore")));
  assert.equal(get(".cipacer/custom.gz"), "private");
});
test("user ignore files and explicit directory exclusions are left alone", (t) => {
  for (const [rule, own] of [
    [".cipacer/\n", false],
    ["*.gz\n", true],
  ]) {
    const { dir, put, get, run } = repo(t);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    put(".gitignore", rule);
    if (own) put(".cipacer/.gitignore", "# owned by user\n");
    const r = run("init");
    assert.ok(r.warnings.some((w) => w.includes("Ignored by Git")));
    assert.equal(existsSync(join(dir, ".cipacer/.gitignore")), own);
    run("uninstall");
    if (own) assert.equal(get(".cipacer/.gitignore"), "# owned by user\n");
    assert.equal(get(".gitignore"), rule);
  }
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

test("cache setup waits for a lockfile to enter the Git index", (t) => {
  const { dir, put, get, run } = repo(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  put(path, gh);
  put("package-lock.json", "{}");
  assert.equal(run("init").targets.length, 0);
  assert.equal(get(path), gh);
  execFileSync("git", ["add", "package-lock.json"], { cwd: dir });
  assert.equal(run("init").targets.length, 1);
  assert.match(get(path), /cache: npm/);
  run("uninstall");
  assert.equal(get(path), gh);
});
test("GitHub analysis runs from the default branch and excludes tag-only releases", (t) => {
  const { put, get, run } = repo(t);
  put(path, gh);
  put(
    ".github/workflows/release.yml",
    gh
      .replace("Checks", "Release")
      .replace("on: [push, pull_request]", "on:\n  push:\n    tags: ['v*']"),
  );
  const result = run("init");
  assert.ok(result.ci.find((i) => i.name === "Checks").eligible);
  assert.ok(!result.ci.find((i) => i.name === "Release").eligible);
  const { data } = parseCI(get(".github/workflows/ci-pacer.yml"));
  assert.deepEqual(data.on.workflow_run.workflows, ["Checks"]);
  assert.equal(
    data.jobs.insights.steps[0].with.ref,
    `\${{ github.event.repository.default_branch }}`,
  );
  assert.equal(run("status").updates, "compatible");
});

test("portable timing advice groups valid existing JUnit reports without logging IDs", (t) => {
  const { dir, put } = repo(t);
  put(".gitlab-ci.yml", "test:\n  script: npm test\n");
  const suite = (id, t) =>
    `<testsuite tests="1"><testcase classname="private-${id}" time="${t}"/></testsuite>`;
  put("target/surefire-reports/TEST-One.xml", suite("a", 4));
  put("target/surefire-reports/TEST-Two.xml", suite("b", 3));
  const result = portableReport(dir);
  assert.match(result, /gitlab.*1 with recognized tests/);
  assert.match(result, /2 tests, 2 groups by classname, 7s/);
  assert.match(result, /2 parallel lanes: 4s/);
  assert.doesNotMatch(result, /private-/);
  put(
    "junit.xml",
    '<testsuite><testcase file="secret" time="15"/><testcase file="internal" time="12"/></testsuite>',
  );
  const report = portableReport(dir);
  assert.match(report, /2 groups by file, 27s/);
  assert.doesNotMatch(report, /secret|internal/);
  for (const bad of [
    suite("bad", 2).replace('tests="1"', 'tests="3"'),
    "<!DOCTYPE x><testsuite/>",
    "secret output",
    '<testsuite><testcase file="secret" time="1"><failure/></testcase></testsuite>',
  ]) {
    put("junit.xml", bad);
    assert.match(portableReport(dir), /No reliable JUnit/);
    assert.doesNotMatch(portableReport(dir), /secret|private-|parallel lanes/);
  }
});
