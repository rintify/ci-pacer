import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { changes, impact, shadow } from "../src/impact.mjs";
import { focused, priorityPaths } from "../src/priority.mjs";

const config = {
  version: 1,
  global: ["infra/"],
  tasks: {
    core: { inputs: ["lib/", "common"] },
    server: { inputs: ["api/"], dependsOn: ["core"] },
    e2e: { inputs: ["tests/"], dependsOn: ["server"] },
    doc: { inputs: ["guide/", "common"] },
    rules: { inputs: [], always: true },
  },
};
const ids = Object.keys(config.tasks);
test("all owners, transitive consumers and always tasks; measure would-be misses", () => {
  const r = impact(ids, config, ["lib/foo"]);
  assert.deepEqual(r.selected, ["core", "e2e", "rules", "server"]);
  assert.deepEqual(shadow(r, ["doc", "server"]), ["doc"]);
  assert.throws(() => shadow(r, ["unknown"]));
  assert.deepEqual(impact(ids, config, ["common"]).skipped, []);
  assert.deepEqual(impact(ids, config, ["tests/a", "guide/a"]).selected, ["doc", "e2e", "rules"]);
});
test("unknown, mixed, missing, unsafe and global changes widen to all; invalid rules fail loudly", () => {
  for (const diff of [
    null,
    [],
    ["lib/a", "???"],
    ["lib/a", "lib2/new"],
    ["infra/new"],
    ["api/../no"],
    ["lib/go.sum"],
    ["lib/package.json"],
    [".github/workflows/a.yml"],
  ])
    assert.deepEqual(impact(ids, config, diff).skipped, []);
  assert.deepEqual(impact([...ids, "new"], config, ["guide/a"]).skipped, []);
  assert.throws(() =>
    impact(["a"], { version: 1, tasks: { a: { inputs: [], dependsOn: ["a"] } } }, ["z"]),
  );
  assert.throws(() => impact(ids, { ...config, glboal: [] }, ["guide/a"]));
});
test("read both sides of a Git rename, reject dirty trees and invalid bases", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "pacer-git-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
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
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  writeFileSync(join(cwd, "a"), "old");
  git("add", "a");
  git("commit", "-qm", "old");
  const sha = git("rev-parse", "HEAD");
  git("mv", "a", "b");
  git("commit", "-qm", "new");
  assert.deepEqual(changes(sha, cwd), ["a", "b"]);
  assert.equal(changes("--help", cwd), null);
  writeFileSync(join(cwd, "untracked"), "");
  assert.equal(changes(sha, cwd), null);
  writeFileSync(join(cwd, "b"), "local edit");
  const head = git("rev-parse", "HEAD");
  assert.deepEqual(priorityPaths(head, cwd), ["b", "untracked"]);
  assert.deepEqual(priorityPaths("-c", cwd), []);
  const trace = {
    version: 1,
    base: head,
    items: [
      { id: "fast", files: ["b"] },
      { id: "cold", files: ["z"] },
    ],
  };
  assert.deepEqual(
    focused(trace, (base) => priorityPaths(base, cwd)),
    ["fast"],
  );
});
