import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { balance } from "../src/balance.mjs";
import { junit } from "../src/junit.mjs";
import { trial } from "../src/setup/trial.mjs";

test("native calibration vetoes identity drift, failures, noisy gains and unsupported test reporters", () => {
  const sample = (times, change = false) => {
    let index = 0;
    return trial(".", "pytest", "pytest -n 2", "pytest", () => {
      if (!times.length) throw Error("failed");
      return { ids: [change && index++ === 2 ? "other" : "a"], elapsed: times.shift() };
    });
  };
  assert.equal(sample([100, 80, 85, 105]).adopted, true);
  assert.equal(sample([100, 80, 85, 105], true).adopted, false);
  assert.equal(sample([100, 80, 95, 100]).adopted, false);
  assert.equal(sample([100, 80]).adopted, false);
  assert.equal(trial(".", "x", "x", "swift", assert.fail).adopted, false);
  const report = junit(
    '<testsuite><testcase name="run" classname="b"/><testcase name="run" classname="a"/></testsuite>',
    "name",
    { strict: true, identities: true },
  );
  assert.deepEqual(report.ids, ['["a","run"]', '["b","run"]']);
});
test("Gradle setup-java cache can coexist with managed command changes", (t) => {
  const path = ".github/workflows/gradle.yml";
  const source = action.replace(
    "      - run: ctest --output-on-failure",
    "      - uses: actions/setup-java@v5\n        with:\n          distribution: temurin\n          java-version: 21\n      - run: ./gradlew test",
  );
  const { run, get } = fixture(t, { [path]: source, "build.gradle.kts": "" });
  run("init", { parallel: "3" });
  assert.match(get(path), /cache: gradle/);
  assert.match(get(path), /--max-workers=3/);
  run("uninstall");
  assert.equal(get(path), source);
});

import { installProject } from "../src/setup/install.mjs";
import { nativePlan, removeNative } from "../src/setup/native.mjs";

const action = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: ctest --output-on-failure
`;
const providers = {
  ".github/workflows/ci.yml": action,
  ".gitea/workflows/ci.yml": action,
  ".forgejo/workflows/ci.yml": action,
  ".gitlab-ci.yml": "test:\n  script: 'ctest' # custom\n",
  ".circleci/config.yml":
    "jobs:\n  test:\n    steps:\n      - checkout\n      - run:\n          command: ctest\n",
  "azure-pipelines.yml": "steps:\n  - script: ctest\n",
  "bitbucket-pipelines.yml": "pipelines:\n  default:\n    - step:\n        script: [ctest]\n",
  ".buildkite/pipeline.yml": "steps:\n  - command: ctest\n",
  ".travis.yml": "script: ctest\n",
  ".drone.yml": "steps:\n  - name: build\n    commands: [ctest]\n",
  ".woodpecker.yml": "steps:\n  test:\n    commands: [ctest]\n",
  "buildspec.yml": "phases:\n  build:\n    commands: [ctest]\n",
};
function fixture(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path, raw) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), raw);
  };
  for (const [path, text] of Object.entries(files)) put(path, text);
  return {
    put,
    get: (path) => readFileSync(join(dir, path), "utf8"),
    run: (cmd, opts = {}) =>
      installProject(cmd, { dir, ...opts }, () => ({
        runner: "//runner",
        compressed: Buffer.from("data"),
      })),
  };
}
test("all twelve YAML providers support parallel builds and exact restoration", (t) => {
  const { run, get } = fixture(t, providers);
  const detected = run("detect");
  assert.equal(detected.ci.filter((c) => c.parallel?.[0].enabled).length, 12);
  run("init", { parallel: "3", "dry-run": true });
  for (const [path, text] of Object.entries(providers)) assert.equal(get(path), text);
  run("init");
  const result = run("init", { parallel: "3" });
  for (const path of Object.keys(providers)) assert.match(get(path), /ctest.*--parallel 3/, path);
  assert.equal(result.accelerated.length, 12);
  assert.deepEqual(run("init", { parallel: "3" }).changes, []);
  run("init", { parallel: "4" });
  assert.deepEqual(run("upgrade").changes, []);
  for (const path of Object.keys(providers)) assert.match(get(path), /ctest.*--parallel 4/, path);
  run("uninstall");
  for (const [path, text] of Object.entries(providers)) assert.equal(get(path), text);
});
test("eight native commands use framework discovery; explicit and ambiguous cases stay intact", () => {
  const commands = [
    "pip install pytest pytest-xdist",
    "pytest -q",
    "python manage.py test",
    "ctest",
    'cmake -S . -B build -G "Unix Makefiles"',
    "cmake --build build",
    "swift test",
    "./gradlew test",
    "mvn -B verify",
    "sudo apt install parallel",
    "bats tests",
  ];
  const yaml = `job:\n  script: ${JSON.stringify(commands)}\n`;
  const plan = nativePlan(yaml, "gitlab");
  assert.equal(plan.hooks.length, 8);
  assert.equal(removeNative(plan.text, plan.hooks), yaml);
  for (const s of [
    "ctest -j 1",
    "pytest",
    "pytest -n 2",
    "ctest && false",
    "ctest; echo ok",
    "pytest -k login",
    "echo ctest",
    "mvn -T 1 verify",
    "./gradlew test --no-parallel",
  ]) {
    const text = `job:\n  script: ${s}\n`;
    assert.equal(nativePlan(text, "gitlab").text, text);
  }
  for (const text of [
    action.replace("push", "pull_request_target"),
    action.replace("ubuntu-latest", "self-hosted"),
    action.replace("ctest", "&a ctest"),
  ])
    assert.equal(nativePlan(text, "github").text, text);
});
test("user edits are retained and parallelism cannot silently override pytest configuration", (t) => {
  const path = ".github/workflows/ci.yml";
  const yaml = action
    .replace(
      "ctest --output-on-failure",
      "pip install -r requirements.txt\n      - run: pytest -q # keep",
    )
    .replaceAll("\n", "\r\n");
  const { run, put, get } = fixture(t, {
    [path]: yaml,
    "requirements.txt": "pytest-xdist==3.9.0\n",
    "pytest.ini": "[pytest]\naddopts = -n 1\n",
  });
  assert.throws(() => run("init", { parallel: "2", "observe-only": true }));
  for (const val of ["0", "1", "17", "2;echo", "4.2"])
    assert.throws(() => run("init", { parallel: val }));
  assert.equal(run("init", { parallel: "2" }).accelerated.length, 0);
  put("pytest.ini", "[pytest]\n");
  assert.equal(run("init", { parallel: "2" }).accelerated.length, 1);
  const installed = get(path);
  assert.match(installed, /pytest -q -n 2 --dist=loadfile # keep\r\n/);
  put(path, installed.replace("-n 2", "-n 5"));
  assert.throws(() => run("uninstall"));
  assert.match(get(path), /-n 5/);
  put(path, installed);
  run("uninstall");
  assert.equal(get(path), yaml);
});
test("larger two-way plans agree with independent subset DP; multiway search is deterministic", () => {
  for (const n of [19, 23, 30, 34]) {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    const weights = ids.map((_, i) => ((i * 971 + 37 * n) % 205) + 1);
    const sums = new Set([0]);
    for (const w of weights) for (const sum of [...sums]) sums.add(sum + w);
    const total = weights.reduce((a, b) => a + b, 0);
    const optimum = Math.min(...[...sums].map((s) => Math.max(s, total - s)));
    assert.equal(
      balance(ids, weightsToMap(weights), { shards: 2, startupMs: 92 }).peakMs,
      optimum + 92,
    );
  }
  function weightsToMap(a) {
    return Object.fromEntries(a.map((w, i) => [String(i), w]));
  }
  const weights = weightsToMap([9, 8, 7, 6, 5, 4, 3, 2, 1]);
  const ids = Object.keys(weights);
  const plan = balance(ids, weights, { shards: 3 });
  assert.equal(plan.peakMs, 15);
  assert.deepEqual(plan, balance(ids.reverse(), weights, { shards: 3 }));
});
