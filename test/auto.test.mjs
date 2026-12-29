import assert from "node:assert/strict";
import test from "node:test";
import { automatic, decode, emit } from "../src/auto.mjs";

test("only known IDs receive weights from successful matching jobs on the selected branch", async () => {
  const lines = [];
  emit({ "test 1": 1200, obsolete: 45 }, (s) => lines.push(`2026-01-02T00:00:01.123Z ${s}`));
  assert.ok(lines.every((l) => !l.includes("test 1")));
  const log = lines.join("\n");
  const ids = ["test 1", "new"];
  assert.deepEqual(decode(log, ids), { "test 1": 1200 });
  const opts = { auto: "ci.yml", repo: "me/project", job: "test" };
  const get = async (path) => {
    if (path.startsWith("workflows"))
      return JSON.stringify({
        workflow_runs: [
          {
            id: 1,
            event: "push",
            head_branch: "main",
            conclusion: "success",
          },
        ],
      });
    if (path.startsWith("runs/"))
      return JSON.stringify({
        jobs: [
          { id: 2, name: "test (1)", conclusion: "success" },
          { id: 3, name: "test (2)", conclusion: "failure" },
          { id: 4, name: "other", conclusion: "success" },
        ],
      });
    if (path === "jobs/2/logs") return log;
    return log.replace("1200", "2000");
  };
  assert.deepEqual(await automatic(ids, opts, get), { "test 1": 1200 });
  const history = async (path) => {
    if (path.startsWith("workflows"))
      return JSON.stringify({
        workflow_runs: [1, 2, 3].map((id) => ({
          id,
          event: "push",
          head_branch: "main",
          conclusion: "success",
        })),
      });
    const i = Number(path.split("/")[1]);
    if (path.startsWith("runs/"))
      return JSON.stringify({ jobs: [{ id: i, name: "test", conclusion: "success" }] });
    return log.replace("1200", String([0, 1200, 99000, 1300][i]));
  };
  assert.deepEqual(await automatic(ids, opts, history), { "test 1": 1300 });
  const interrupted = (path) =>
    path.startsWith("runs/2") ? Promise.reject(Error("timeout")) : history(path);
  assert.deepEqual(await automatic(ids, opts, interrupted), { "test 1": 1200 });
  assert.deepEqual(await automatic(ids, { ...opts, branch: "dev" }, get), {});
  assert.deepEqual(
    await automatic(ids, opts, async () => {
      throw Error("timeout");
    }),
    {},
  );
});
