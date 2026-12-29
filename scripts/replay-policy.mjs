// Run twice from the same disposable CASru checkout, before and after migration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const load = (name) => import(pathToFileURL(resolve("tools", name)).href);
const { impact } = await load("impact.ts");
const { complete, planned, work, recording } = await load("suite.ts");
const args = process.argv.slice(2);
assert.ok(["save", "compare"].includes(args[0]) && args[1]);
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trimEnd();
const paths = git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter(Boolean);
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const suite = (selection) => {
  const jobs = planned(selection);
  const results = jobs.map((name) => ({ name: `validate (${name})`, conclusion: "success" }));
  assert.ok(complete(selection, results));
  if (results.length) {
    assert.ok(!complete(selection, results.slice(1)));
    assert.ok(!complete(selection, results.concat(results[0])));
    assert.ok(
      !complete(selection, [{ ...results[0], conclusion: "failure" }, ...results.slice(1)]),
    );
  }
  return [
    selection,
    jobs,
    jobs.map((name) => work(selection, name)),
    recording(selection, "pull_request"),
    recording(selection, "push", "branch"),
  ];
};
const log = console.log;
console.log = () => {};
const samples = {};
for (const [i, path] of paths.entries()) {
  for (const [kind, files, unsafe] of [
    ["single", [path], false],
    ["pair", [path, paths[(i * 37 + 11) % paths.length]], false],
    ["unsafe", [path], true],
  ]) {
    const selection = impact(files, unsafe);
    if (unsafe) assert.equal(selection, "all");
    samples[`${kind} ${path}`] = sha(suite(selection));
  }
}
for (const value of ["all", "same", "docs", "direct"]) samples[value] = sha(suite(value));
const report = { head: git("rev-parse", "HEAD"), samples };
if (args[0] === "save") writeFileSync(args[1], JSON.stringify(report), { flag: "wx" });
else {
  const prior = JSON.parse(readFileSync(args[1], "utf8"));
  assert.equal(prior.head, report.head);
  assert.deepEqual(Object.keys(prior.samples), Object.keys(samples));
  const failures = Object.keys(samples).filter((key) => prior.samples[key] !== samples[key]);
  assert.deepEqual(failures, []);
}
log(args[0], report.head, paths.length, "files", Object.keys(samples).length, "cases", sha(report));
