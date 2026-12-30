// On a fresh POSIX runner with no Bats requirement, verify both the actual
// interpreter and Rush, including failed commands and loss of the accelerator.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve("dist/ci-pacer.mjs");
const tmp = mkdtempSync(join(tmpdir(), "pacer-bats-"));
const cwd = join(tmp, "test-project");
const cache = join(tmp, "cache");
const env = {
  ...process.env,
  CI_PACER_CACHE_DIR: cache,
  CI_PACER_OFFLINE: "0",
  CI_PACER_HISTORY: "0",
};
const marker = join(cwd, "calls");
const a = join(cwd, "tests", "a.bats");
const run = (args, status = 0) => {
  const child = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 90000,
  });
  assert.equal(child.status, status, (child.stdout + child.stderr).slice(-1000));
  return child.stdout;
};
const checks = (engine, status = 0) => {
  writeFileSync(marker, "");
  const out = run(["checks", "--only", "bats", "--jobs", "2"], status);
  assert.deepEqual(readFileSync(marker, "utf8").trim().split("\n").sort(), ["first", "second"]);
  if (!status) assert(out.includes(`"engine": "${engine}"`), out);
  return out;
};
try {
  mkdirSync(join(cwd, "tests"), { recursive: true });
  writeFileSync(join(cwd, ".gitlab-ci.yml"), "test:\n  script:\n    - bats tests\n");
  const first = '@test "first" { echo first >> calls; true; }\n';
  writeFileSync(a, first);
  writeFileSync(
    join(cwd, "tests", "second.bats"),
    '@test "second" { echo second >> calls; true; }\n',
  );
  const installed = JSON.parse(run(["setup", "--pinned"]));
  assert.equal(installed.accelerated[0].engine, "bats");
  assert.equal(spawnSync("sh", ["-n", ".cipacer/run.sh"], { cwd }).status, 0);
  assert.deepEqual(
    installed.engines.map((e) => [e.name, e.state]),
    [
      ["bats", "installed"],
      ["rush", "installed"],
    ],
  );
  env.CI_PACER_OFFLINE = "1";
  checks("bats");
  writeFileSync(a, first.replace("true", "false"));
  assert.match(checks(null, 1), /not ok 1 first/);
  writeFileSync(a, first);
  env.CI_PACER_DISABLED = "1";
  checks("original");
  delete env.CI_PACER_DISABLED;
  const dir = join(cache, "ci-pacer", "tools-v1");
  const rush = readdirSync(dir).find((f) => f.startsWith("rush-"));
  writeFileSync(join(dir, rush), "corrupt runner");
  checks("original");
  assert(!readdirSync(dir).some((f) => f.startsWith("bats-run-")));
  run(["uninstall"]);
  console.log(
    "Bats and Rush verified in an empty cache, including exactly-once failure, disable and damaged accelerator",
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
