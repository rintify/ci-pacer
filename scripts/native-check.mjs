// Run the generated commands in a disposable project. Never evaluate user YAML.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

const cwd = mkdtempSync(join(tmpdir(), "pacer-native-"));
const options = { cwd, encoding: "utf8", env: { ...process.env, CI_PACER_OFFLINE: "1" } };
const run = (cmd, ...args) => execFileSync(cmd, args, options);
const put = (name, text) => writeFileSync(join(cwd, name), text);
const workflow = ".github/workflows/check.yml";
const read = () => readFileSync(join(cwd, workflow), "utf8");
const cli = (...args) =>
  JSON.parse(run(process.execPath, resolve("dist/ci-pacer.mjs"), ...args, "--dir", cwd));
const yaml = `name: native checks
on: push
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pip install pytest pytest-xdist
      - run: python -m pytest -q tests
      - run: python manage.py test
      - run: cmake -S . -B build -G Ninja
      - run: cmake --build build
      - run: ctest --test-dir build --output-on-failure
`;
try {
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  mkdirSync(join(cwd, "tests"));
  put(workflow, yaml);
  put(
    "manage.py",
    `import sys
from django.conf import settings
settings.configure(SECRET_KEY="fixture", INSTALLED_APPS=[], DATABASES={})
from django.core.management import execute_from_command_line
if __name__ == "__main__":
    execute_from_command_line(sys.argv)
`,
  );
  put("tests/__init__.py", "");
  for (let i = 0; i < 6; i++)
    put(
      `tests/test_${i}.py`,
      `import unittest
import time
class Example${i}(unittest.TestCase):
    def test_case(self):
        time.sleep(0.03)
        self.assertTrue(True)
`,
    );
  put(
    "CMakeLists.txt",
    `cmake_minimum_required(VERSION 3.16)
project(native NONE)
enable_testing()
foreach(id RANGE 1 8)
  add_custom_target(build\${id} ALL COMMAND "\${CMAKE_COMMAND}" -E sleep 0.15)
  add_test(NAME check\${id} COMMAND "\${CMAKE_COMMAND}" -E sleep 0.15)
endforeach()
`,
  );
  run("cmake", "-G", "Ninja", "-S", ".", "-B", "build");
  const commands = (text) =>
    parse(text)
      .jobs.verify.steps.slice(2)
      .filter((s) => !s.run.includes("-G Ninja"))
      .map((s) => s.run);
  assert.equal(cli("setup", "--parallel", "2").accelerated.length, 3);
  const parallel = commands(read());
  assert.equal(parallel[2], "cmake --build build");
  const execute = (line, i) => {
    const id = line.match(/--id ([0-9a-f]+)/)?.[1];
    const [cmd, ...args] = id
      ? [process.execPath, ".cipacer/run.cjs", "boost", "--id", id]
      : line.split(" ");
    const start = performance.now();
    const r = spawnSync(cmd, args, options);
    const ms = Math.round(performance.now() - start);
    const log = r.stdout + r.stderr;
    assert.equal(r.status, 0, log);
    if (i === 0) assert.match(log, /6 passed/);
    if (i === 1) assert.match(log, /Ran 6 tests/);
    if (i === 3) assert.match(log, /100% tests passed(?:, 0 tests failed)? out of 8/);
    return ms;
  };
  for (const [i, original] of commands(yaml).entries()) {
    const baselineMs = execute(original, i),
      parallelMs = execute(parallel[i], i);
    console.log(JSON.stringify({ original, after: parallel[i], baselineMs, parallelMs }));
  }
  cli("uninstall");
  const measured = cli("setup", "--parallel", "2", "--benchmark-tests");
  console.log(JSON.stringify(measured.trials));
  for (const [command, count] of [
    ["python -m pytest -q tests", 6],
    ["ctest --test-dir build --output-on-failure", 8],
  ]) {
    const result = measured.trials.find((t) => t.command === command);
    assert.equal(result.tests, count, JSON.stringify(result));
    assert.equal(
      measured.accelerated.some((a) => a.command === command),
      result.adopted,
    );
  }
  assert.deepEqual(cli("setup").changes, []);
  cli("uninstall");
  cli("setup", "--parallel", "2");
  put("tests/test_bad.py", "def test_failure():\n    assert False\n");
  const [cmd, ...args] = [
    process.execPath,
    ".cipacer/run.cjs",
    "boost",
    "--id",
    parallel[0].match(/--id ([0-9a-f]+)/)[1],
  ];
  const failure = spawnSync(cmd, args, options);
  assert.equal(failure.status, 1);
  assert.match(failure.stdout, /1 failed, 6 passed/);
  cli("uninstall");
  assert.equal(read(), yaml);
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
