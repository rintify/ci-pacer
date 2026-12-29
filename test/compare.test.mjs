import assert from "node:assert/strict";
import test from "node:test";
import { compare } from "../src/compare.mjs";

test("comparison needs successful matching tests, distinguishes work from elapsed time", async () => {
  const get = async (path) => {
    if (path.startsWith("runs/")) {
      const run = Number(path.split("/")[1]);
      return JSON.stringify({
        total_count: 2,
        jobs: [1, 2].map((i) => ({
          name: `validate (ui-${i}/2)`,
          id: run * 10 + i,
          conclusion: "success",
          started_at: "2026-01-01T00:00:00Z",
          completed_at: new Date(
            Date.parse("2026-01-01T00:00:00Z") + (run === 1 ? i * 10000 : 15000),
          ).toISOString(),
        })),
      });
    }
    const id = Number(path.split("/")[1]);
    return [
      "2026-01-01T00:00:00Z Running 1 test using 1 worker",
      `2026-01-01T00:00:01Z   ✓ 1 [ui] › a.spec.js:1:1 › test ${id > 30 ? id : id % 10} (1s)`,
      "2026-01-01T00:00:02Z   1 passed (2s)",
    ].join("\n");
  };
  const data = await compare(get, { before: 1, after: 2 });
  assert.equal(data.wallSavedPercent, 25);
  assert.equal(data.jobTimeSavedPercent, 0);
  await assert.rejects(compare(get, { before: 1, after: 3 }), /Different test/);
});
