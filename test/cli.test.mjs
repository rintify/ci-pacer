import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Reporter from "../src/reporter.mjs";

const bin = fileURLToPath(new URL("../bin/pacer.mjs", import.meta.url));
function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), "pacer-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GITHUB_OUTPUT: join(cwd, "out") };
  env.GITHUB_STEP_SUMMARY = join(cwd, "summary");
  delete env.CI_PACER_PLAN;
  const run = (...args) =>
    spawnSync(process.execPath, [bin, ...args], { env, cwd, encoding: "utf8" });
  function good(...args) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }
  const put = (file, value) => writeFileSync(join(cwd, file), JSON.stringify(value));
  const get = (file) => readFileSync(join(cwd, file), "utf8");
  return { cwd, run, good, put, get, env };
}

test("the GitHub Action can transport a file-backed plan with a fixed assignment", (t) => {
  const { cwd, env, put, get } = sandbox(t);
  put("ids", ["a", "b", "c", "d"]);
  put("history", { a: 9, b: 8, c: 2, d: 1 });
  put("baseline", [
    ["a", "b"],
    ["c", "d"],
  ]);
  for (const name of Object.keys(env)) if (name.startsWith("INPUT_")) delete env[name];
  const action = fileURLToPath(new URL("../bin/action.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [action], {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      INPUT_INPUT: "ids",
      INPUT_SHARDS: "2",
      INPUT_TIMES: "history",
      INPUT_BASELINE: "baseline",
      "INPUT_PLAN-FILE": "output.json",
      "INPUT_MIN-GAIN-PERCENT": "10",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(get("output.json")).decision.adopted, true);
  assert.equal(JSON.parse(get("out").slice(7)).include.length, 2);
});

test("measured evidence is a baseline-only constraint in both CLI and Action", (t) => {
  const { cwd, env, run, good, put, get } = sandbox(t);
  const report = JSON.parse(
    readFileSync(new URL("../examples/casru/comparison.json", import.meta.url), "utf8"),
  );
  put("evidence", report);
  put("ids", ["a", "b", "c", "d"]);
  put("history", { a: 80, b: 90, c: 20, d: 10 });
  put("baseline", [
    ["a", "b"],
    ["c", "d"],
  ]);
  const args = [
    "plan",
    "--input",
    "ids",
    "--times",
    "history",
    "--workers",
    "1",
    "--evidence",
    "evidence",
  ];
  assert.match(run(...args).stderr, /require --baseline/);
  const plan = JSON.parse(good(...args, "--baseline", "baseline", "--evidence", "evidence"));
  assert.equal(plan.decision.adopted, false);
  for (const name of Object.keys(env)) if (name.startsWith("INPUT_")) delete env[name];
  const action = fileURLToPath(new URL("../bin/action.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [action], {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      INPUT_INPUT: "ids",
      INPUT_SHARDS: "2",
      INPUT_TIMES: "history",
      INPUT_BASELINE: "baseline",
      INPUT_WORKERS: "1",
      INPUT_EVIDENCE: "evidence\nevidence",
      "INPUT_PLAN-FILE": "file.json",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(get("file.json")), plan);
});

test("matrix transport, literal arguments, records and stale-plan detection", (t) => {
  const { put, good, get, env, run } = sandbox(t);
  const ids = ["a path", "a; echo oops", "日本語", "x+y$"];
  put("items.json", ids);
  put("times.json", Object.fromEntries(ids.map((id, i) => [id, (i + 1) * 10])));
  const input = ["--input", "items.json"];
  good(
    "plan",
    ...input,
    "--shards",
    "2",
    "--times",
    "times.json",
    "--out",
    "plan.json",
    "--github",
  );
  assert.deepEqual(JSON.parse(good("verify", ...input, "--plan", "plan.json")), {
    ok: true,
    items: 4,
    lanes: 2,
  });
  const [matrix, plan] = get("out").trim().split("\n");
  assert.match(get("summary"), /4 checks .* 2 lanes .* 4 measured/);
  assert.doesNotMatch(get("summary"), /echo oops/);
  env.CI_PACER_PLAN = plan.slice(5);
  assert.equal(JSON.parse(matrix.slice(7)).include.length, 2);
  const all = [];
  for (const lane of ["1", "2"]) {
    const file = `lane${lane}.json`;
    good(
      "run",
      ...input,
      "--lane",
      lane,
      "--record",
      file,
      "--each",
      "--",
      process.execPath,
      "-e",
      "require('fs').appendFileSync('literal',JSON.stringify(process.argv.slice(1))+'\\n')",
    );
    all.push(...Object.keys(JSON.parse(get(file))));
  }
  assert.deepEqual(all.sort(), ids.sort());
  const verified = JSON.parse(
    good("verify", ...input, "--times", "lane1.json", "--times", "lane2.json"),
  );
  assert.equal(verified.matchedLanes, 2);
  assert.equal(run("verify", ...input, "--times", "lane2.json", "--times", "lane1.json").status, 1);
  assert.equal(run("verify", ...input, "--times", "lane1.json").status, 1);
  assert.equal(run("verify", ...input, "--times", "lane2.json", "--times", "lane2.json").status, 1);
  assert.deepEqual(
    get("literal")
      .trim()
      .split("\n")
      .flatMap((row) => JSON.parse(row))
      .sort(),
    ids,
  );
  assert.equal(
    run("run", ...input, "--lane", "1", "--", process.execPath, "-e", "process.exit(7)").status,
    7,
  );
  assert.equal(run("run", ...input, "--lane", "3", "--", process.execPath).status, 1);
  put("items.json", [...ids, "new"]);
  assert.equal(run("verify", ...input).status, 1);
});

test("invalid invocation cannot silently produce a successful check", (t) => {
  const { put, run } = sandbox(t);
  put("ids", ["--help"]);
  const args = ["--input", "ids"];
  assert.equal(run("plan", ...args, "--shards", "0").status, 1);
  assert.equal(run("plan", ...args, "--shards", "1", "--shards", "2").status, 1);
  assert.equal(run("plan", ...args, "--shards", "1", "--out", "p").status, 0);
  assert.equal(run("run", ...args, "--plan", "p", "--lane", "1", "--", process.execPath).status, 1);
});

test("large matrices transfer as files and commands accept bounded batches", (t) => {
  const { good, put, get, run } = sandbox(t);
  const ids = Array.from(
    { length: 5000 },
    (_, i) => `long/path/to/test/file-${String(i).padStart(4, "0")}.js`,
  );
  put("ids", ids);
  const common = ["--input", "ids"];
  const args = ["plan", ...common, "--shards", "100", "--out", "shared.json", "--github"];
  assert.equal(run(...args).status, 1);
  good(...args, "--matrix-only");
  assert.doesNotMatch(get("out"), /plan=/);
  assert.equal(JSON.parse(get("out").slice(7)).include.length, 100);
  const launch = ["run", ...common, "--plan", "shared.json", "--lane", "1", "--batch-size", "19"];
  good(
    ...launch,
    "--",
    process.execPath,
    "-e",
    "require('fs').appendFileSync('batches',JSON.stringify(process.argv.slice(1))+'\\n')",
  );
  const batches = get("batches")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    batches.map((group) => group.length),
    [19, 19, 12],
  );
  assert.deepEqual(batches.flat(), JSON.parse(get("shared.json")).lanes[0].items);
  assert.equal(run(...launch, "--each", "--", process.execPath).status, 1);
});

test("local retries the failed ID first, then runs all remaining items on recovery", (t) => {
  const { run, put, get, good } = sandbox(t);
  put("ids", ["a", "b", "c"]);
  put("timing", { a: 1000, b: 10, c: 1 });
  const args = ["local", "--input", "ids", "--record", "timing", "--", process.execPath, "-e"];
  const record = "const id=process.argv[1];require('fs').appendFileSync('order',id);";
  const fail = `${record}if(id==='c')process.exit(9)`;
  assert.equal(run(...args, fail).status, 9);
  assert.equal(get("order"), "abc");
  assert.equal(run(...args, fail).status, 9);
  assert.equal(get("order"), "abcc");
  assert.deepEqual(JSON.parse(get("timing")), { a: 1000, b: 10, c: 1 });
  good(...args, record);
  assert.equal(get("order"), "abcccab");
  assert.deepEqual(JSON.parse(get("timing.failed.json")).failed, []);
});

test("order within each lane by impacted or failed items while preserving all checks", (t) => {
  const { cwd, good, put } = sandbox(t);
  put("ids", ["a", "b", "c", "d", "e"]);
  put("focus", { selected: ["b", "obsolete"] });
  writeFileSync(
    join(cwd, "cases.xml"),
    '<testsuite><testcase file="d"><failure/></testcase></testsuite>',
  );
  const result = JSON.parse(
    good("plan", "--input", "ids", "--shards", "1", "--focus", "focus", "--focus", "cases.xml"),
  );
  assert.deepEqual(result.lanes[0].items, ["b", "d", "a", "c", "e"]);
  assert.equal(result.peakMs, 5000);
});

test("profile preserves failure and does not retain commands or their output", (t) => {
  const { get, run } = sandbox(t);
  const result = run(
    "profile",
    "--out",
    "data",
    "--",
    process.execPath,
    "-e",
    "console.log('private-example'); process.exit(13)",
  );
  assert.equal(result.status, 13, result.stderr);
  assert.match(result.stdout, /private-example/);
  assert.doesNotMatch(get("data"), /private-example/);
  const report = JSON.parse(get("data"));
  assert.equal(report.exitCode, 13);
  assert.ok(report.samples >= 2 && report.totalMemoryMiB > 0 && report.peakDiskUsedPercent <= 100);
  assert.equal(run("profile", "--interval-ms", "0", "--", process.execPath, "-v").status, 1);
});

test("reporter exports timings per file and only the last passing retry", (t) => {
  const { cwd, get, good } = sandbox(t);
  const reporter = new Reporter({ outputFile: join(cwd, "report") });
  const info = { location: { file: join(process.cwd(), "my.spec.ts") }, id: "t1" };
  reporter.onTestEnd(info, { status: "passed", duration: 123 });
  reporter.onTestEnd(info, { status: "passed", duration: 50 });
  reporter.onTestEnd({ ...info, id: "t2" }, { status: "passed", duration: 21 });
  reporter.onEnd({ status: "passed" });
  assert.deepEqual(JSON.parse(good("learn", "--times", "report")), { "my.spec.ts": 71 });
  reporter.onEnd({ status: "failed" });
  assert.deepEqual(JSON.parse(get("report")), {});
});
