import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matrixJob, observation, train } from "../src/history.mjs";

const [dir, output, metadata] = process.argv.slice(2);
const source = JSON.parse(readFileSync(metadata, "utf8")).workflow_runs;
const byId = new Map(source.map((r) => [String(r.id), r]));
const read = (name) => readFileSync(join(dir, name), "utf8");
const runs = [];
for (const file of readdirSync(dir)
  .filter((s) => /^\d+\.json$/u.test(s))
  .sort()) {
  const { jobs } = JSON.parse(read(file));
  const run = file.split(".")[0];
  const meta = byId.get(run);
  if (meta?.conclusion !== "success") continue;
  const sample = await observation(jobs, (id) => read(`${id}.log`), matrixJob);
  if (!sample.ui || !sample.integration) continue;
  const gate = jobs.find((j) => j.name === "pr-ci");
  const other = jobs.filter((j) => /^validate \(/u.test(j.name) && !matrixJob(j.name));
  runs.push({
    run,
    gateEnd: gate.completed_at,
    otherMs: Math.max(...other.map((j) => Date.parse(j.completed_at) - Date.parse(j.started_at))),
    ...sample,
    start: meta.created_at,
    end: meta.updated_at,
    main: meta.event === "push" && meta.head_branch === "main",
  });
}
runs.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
writeFileSync(output, `${JSON.stringify(runs, null, 2)}\n`);
const seed = runs.slice(0, 5);
console.log(
  JSON.stringify(
    Object.fromEntries(["ui", "integration"].map((group) => [group, train(seed, group)])),
    null,
    2,
  ),
);
