import assert from "node:assert/strict";
import test from "node:test";
import { greenDiff } from "../src/base.mjs";

test("only a successful push in the trusted repository and local ancestry is eligible", async () => {
  const opts = { auto: "ci.yml", repo: "mine/project" };
  const item = {
    event: "push",
    head_branch: "main",
    conclusion: "success",
    id: 1,
    head_repository: { full_name: "mine/project" },
    head_sha: "1".repeat(40),
  };
  const runs = [
    { ...item, event: "pull_request" },
    { ...item, conclusion: "failure" },
    { ...item, head_branch: "dev" },
    { ...item, head_repository: { full_name: "fork/project" } },
    { ...item, head_sha: "--version" },
    item,
    { ...item, id: 2, head_sha: "2".repeat(40) },
  ];
  const req = async () => JSON.stringify({ workflow_runs: runs });
  const visited = [];
  const result = await greenDiff(opts, req, (sha) => {
    visited.push(sha);
    return sha.startsWith("1") ? null : ["abc"];
  });
  assert.deepEqual(visited, [item.head_sha, "2".repeat(40)]);
  assert.deepEqual(result, { base: "2".repeat(40), baseRun: 2, paths: ["abc"] });
  assert.equal((await greenDiff(opts, req, () => null)).base, null);
  assert.equal(
    (
      await greenDiff(opts, async () => {
        throw Error("offline");
      })
    ).paths,
    null,
  );
});
