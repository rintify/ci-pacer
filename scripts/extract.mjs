import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { matrixJob, observation, train } from "../src/history.mjs";

const [dir, output] = process.argv.slice(2);
const read = (name) => readFileSync(join(dir, name), "utf8");
const runs = [];
for (const file of readdirSync(dir)
  .filter((s) => /^\d+\.json$/u.test(s))
  .sort()) {
  const { jobs } = JSON.parse(read(file));
  const sample = await observation(jobs, (id) => read(`${id}.log`), matrixJob);
  if (!sample.ui || !sample.integration) continue;
  const gate = jobs.find((j) => j.name === "pr-ci");
  const other = jobs.filter((j) => /^validate \(/u.test(j.name) && !matrixJob(j.name));
  runs.push({
    run: file.split(".")[0],
    gateEnd: gate.completed_at,
    otherMs: Math.max(...other.map((j) => Date.parse(j.completed_at) - Date.parse(j.started_at))),
    ...sample,
  });
}
writeFileSync(output, `${JSON.stringify(runs, null, 2)}\n`);
const seed = runs.slice(0, 5);
console.log(
  JSON.stringify(
    Object.fromEntries(["ui", "integration"].map((group) => [group, train(seed, group)])),
    null,
    2,
  ),
);
