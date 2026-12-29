import assert from "node:assert/strict";
import test from "node:test";
import { api, recent } from "../src/github.mjs";
import { matrixJob, observation, train } from "../src/history.mjs";

const job = (index) => ({
  name: `validate (ui-${index}/2)`,
  conclusion: "success",
  id: index,
  started_at: "2026-10-01T00:00:00Z",
  completed_at: "2026-10-01T00:00:30Z",
});
const log = (id) =>
  [
    "2026-10-01T00:00:10Z Running 1 test using 1 worker",
    `2026-10-01T00:00:15Z   ✓ 1 [ui] › ${id}.spec.js:1:1 › test (1s)`,
    "2026-10-01T00:00:16Z   1 passed (6s)",
  ].join("\n");
test("only successful default branch runs and complete inventories become samples", async () => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    if (path.startsWith("workflows/"))
      return JSON.stringify({
        workflow_runs: [
          { id: 1, event: "pull_request", head_branch: "main", conclusion: "success" },
          { id: 2, event: "push", head_branch: "fork", conclusion: "success" },
          { id: 3, event: "push", head_branch: "main", conclusion: "success" },
          { id: 4, event: "push", head_branch: "main", conclusion: "success" },
        ],
      });
    if (path.startsWith("runs/3")) return JSON.stringify({ jobs: [job(1)] });
    if (path.startsWith("runs/4")) return JSON.stringify({ jobs: [job(2), job(1)] });
    if (path.startsWith("jobs/")) return log(path.split("/")[1]);
    throw Error("unexpected query");
  };
  const history = await recent(request);
  assert.equal(history.length, 1);
  assert.equal(
    calls.some((p) => /^runs\/[12]/.test(p)),
    false,
  );
  assert.deepEqual(train(history, "ui"), { "1.spec.js": 1000, "2.spec.js": 1000 });
  assert.throws(() => api("../../secrets"));
  await assert.rejects(observation([job(1), job(2)], () => log("dup"), matrixJob));
  await assert.rejects(observation([job(1), job(1)], log, matrixJob));
});
