import assert from "node:assert/strict";
import test from "node:test";
import { pipeline } from "../src/pipeline.mjs";

const task = (estimateMs, needs = [], resource) => ({
  command: ["ignored"],
  estimateMs,
  needs,
  resource,
});
const graph = {
  version: 1,
  tasks: {
    free: task(15),
    setup: task(3),
    compile: task(20, ["setup"]),
    test: task(5, ["compile"]),
    smoke: task(1, ["compile"]),
  },
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("dry run looks ahead through short shared prerequisites without executing commands", async () => {
  const { plan } = await pipeline(graph, { jobs: 2, dryRun: true }, () => {
    throw Error("must not run");
  });
  assert.equal(plan.timeline[0].id, "setup");
  assert.equal(plan.criticalPathMs, 28);
  assert.equal(plan.estimatedWallMs, 28);
  assert.equal(plan.serialMs, 44);
  const result = await pipeline(graph, { jobs: 2, dryRun: true, history: { free: 37 } });
  assert.equal(result.plan.timeline[0].id, "free");
  assert.equal(result.plan.criticalPathMs, 37);
  assert.equal(result.plan.timeline[0].measured, true);
});

test("diamond prerequisite runs once, mutual exclusion holds, idle workers pick up ready work", async () => {
  const config = {
    version: 1,
    tasks: { ...graph.tasks, db1: task(7, [], "db"), db2: task(5, [], "db") },
  };
  const done = new Set(),
    active = new Set();
  let peak = 0;
  const result = await pipeline(config, { jobs: 3 }, async (_, id) => {
    assert.ok(!done.has(id));
    assert.ok(config.tasks[id].needs.every((parent) => done.has(parent)));
    if (id.startsWith("db")) assert.ok(!active.has("db1") && !active.has("db2"));
    active.add(id);
    peak = Math.max(peak, active.size);
    await tick();
    active.delete(id);
    done.add(id);
    return 2;
  });
  assert.equal(peak, 3);
  assert.equal(done.size, 7);
  assert.equal(result.actual.length, 7);
  assert.equal(result.costs.db1, 2);
  const rows = result.plan.timeline.filter((t) => t.id.startsWith("db"));
  assert.ok(rows[0].endMs <= rows[1].startMs);
});

test("validate first, refuse cycles and missing inputs, propagate exits after draining running work", async () => {
  for (const config of [
    { version: 1, tasks: { a: task(2, ["x"]) } },
    { version: 1, tasks: { x: task(1, ["y"]), y: task(1, ["x"]) } },
    { version: 1, tasks: { x: { command: "bad" } } },
    { version: 1, tasks: { x: { command: ["cmd"], dependsOn: ["misspelled"] } } },
    { version: 1, tasks: {} },
  ])
    await assert.rejects(pipeline(config, { dryRun: true }));
  const seen = [];
  await assert.rejects(
    pipeline(graph, { jobs: 2 }, async (_, id) => {
      if (id === "setup") throw Object.assign(Error("failed"), { exitCode: 11 });
      await tick();
      seen.push(id);
      return 1;
    }),
    { exitCode: 11 },
  );
  assert.deepEqual(seen, ["free"]);
  await assert.rejects(
    pipeline(graph, { jobs: 1 }, () => {
      throw Error("sync");
    }),
    /sync/,
  );
  await assert.rejects(
    pipeline({
      version: 1,
      tasks: { fail: { command: [process.execPath, "-e", "process.exit(17)"] } },
    }),
    { exitCode: 17 },
  );
});
