import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lcov, tracedImpact } from "../src/trace.mjs";

test("LCOV maps hit files conservatively and refuses missing records", () => {
  assert.deepEqual(
    lcov("TN:a\nSF:lib/x.c\nDA:1,1\nend_of_record\nSF:lib/y.c\nDA:2,0\nend_of_record\n"),
    ["lib/x.c", "lib/y.c"],
  );
  for (const text of ["", "TN:a\nSF:lib/y.c", "end_of_record\n", "SF:../outside\nend_of_record"])
    assert.throws(() => lcov(text));
  const map = { version: 1, base: "A", items: [{ id: "a", files: ["src/a"] }] };
  for (const parts of [[map], [map, map], [null], []])
    assert.deepEqual(tracedImpact(["a", "b"], parts, "A", ["src/a"]).skipped, []);
  assert.equal(tracedImpact(["a"], [map], "B", ["src/a"]).reason, "stale trace");
});

test("train on a real Node test run, then select, shadow and detect a missed failure", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-pacer-trace-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = fileURLToPath(new URL("../bin/pacer.mjs", import.meta.url));
  const put = (path, text) => writeFileSync(join(cwd, path), text);
  const get = (path) => JSON.parse(readFileSync(join(cwd, path), "utf8"));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Pacer",
        "-c",
        "user.email=ci@example.org",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: "pipe" },
    ).trim();
  function cli(status, ...args) {
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8", env });
    assert.equal(result.status, status, `${result.stdout}\n${result.stderr}`);
    return result.stdout;
  }
  const input = ["--glob", "*.test.mjs"];
  git("init", "-q");
  put(".gitignore", ".ci-pacer/\n");
  for (const name of ["one", "two"]) {
    put(`${name}.mjs`, "export const value = 123;\n");
    put(`${name}.test.mjs`, `import './${name}.mjs';\n`);
  }
  git("add", ".");
  git("commit", "-qm", "green");
  const sha = git("rev-parse", "HEAD");
  const plan = ".ci-pacer/plan.json",
    map = ".ci-pacer/map.json";
  cli(0, "plan", ...input, "--shards", "1", "--out", plan);
  cli(
    0,
    "run",
    ...input,
    "--lane",
    "1",
    "--plan",
    plan,
    "--each",
    "--trace",
    "node",
    "--map",
    map,
    "--",
    process.execPath,
    "--test",
  );
  const trace = get(map);
  assert.equal(trace.base, sha);
  assert.deepEqual(trace.items[0].files, ["one.mjs", "one.test.mjs"]);
  put("one.mjs", "export const value = 999;\n");
  git("add", ".");
  git("commit", "-qm", "edit one");
  const out = ".ci-pacer/ids.json";
  const args = ["impact", ...input, "--base", sha, "--map", map, "--write-input", out];
  assert.deepEqual(JSON.parse(cli(0, ...args)).skipped, ["two.test.mjs"]);
  assert.equal(get(out).length, 2);
  cli(0, ...args, "--enforce");
  assert.deepEqual(get(out), ["one.test.mjs"]);
  put(".ci-pacer/fail.json", '["two.test.mjs"]');
  const result = JSON.parse(cli(2, ...args, "--enforce", "--failed", ".ci-pacer/fail.json"));
  assert.deepEqual(result.missed, ["two.test.mjs"]);
  assert.equal(get(out).length, 2);
  put(map, "broken");
  cli(0, ...args, "--enforce");
  assert.equal(get(out).length, 2);
});
