import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [run, mode] = process.argv.slice(2);
assert.ok(
  /^\d+$/.test(run) && (!mode || mode === "--warm"),
  "Usage: node scripts/check-buildx.mjs <ID> [--warm]",
);
const gh = (...args) =>
  execFileSync("gh", args, { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
const repo = "rintify/ci-pacer";
const info = JSON.parse(gh("run", "view", run, "--repo", repo, "--json", "jobs,workflowName"));
assert.equal(info.workflowName, "Generated CI checks");

for (const name of ["docker", "existing-docker"]) {
  const job = info.jobs.find((j) => j.name === name);
  assert.equal(job?.conclusion, "success", name);
  const output = gh(
    "api",
    "--hostname",
    "github.com",
    "--allow-escape-sequences",
    `repos/${repo}/actions/jobs/${job.databaseId}/logs`,
  );
  const builds = output
    .replaceAll("\r", "")
    .split(/#0 building with "/)
    .slice(1);
  assert.equal(builds.length, 2, "expected one dependency preparation and one test build");
  for (const [n, logs] of builds.entries()) {
    const [id] = /^.*?(#\d+) \[deps 4\/4\] RUN (?:npm ci|pip install) /m.exec(logs)?.slice(1) ?? [];
    assert.ok(id, "missing dependency step");
    const hit = logs.includes(`${id} CACHED\n`);
    console.log(`${name} ${n ? "test" : "prepare"} dependencies ${hit ? "cached" : "installed"}`);
    if (n || mode === "--warm")
      assert.ok(hit, `${name}: dependencies reinstalled in ${n ? "test" : "prepare"} build`);
    if (!n) assert.ok(!logs.includes("[test 2/2]"));
    else {
      const test = /\s(#\d+) \[test 2\/2\] RUN (?:node --test|python -m pytest)/.exec(logs);
      assert.ok(test, "test command missing");
      assert.ok(!logs.includes(`${test[1]} CACHED`), "test result was cached");
      assert.equal(logs.split("Buildx test executed").length, 2, "test must run exactly once");
      assert.match(logs, name === "docker" ? /\bpass 1\b/ : /\b1 passed\b/);
    }
  }
  console.log(`${name}: one successful, uncached test`);
}
