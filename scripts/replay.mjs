import { readFileSync } from "node:fs";
import { choose } from "../examples/casru/partition.mjs";
import { replay } from "../src/replay.mjs";

const data = JSON.parse(
  readFileSync(
    process.argv[2] ?? new URL("../examples/casru/samples.json", import.meta.url),
    "utf8",
  ),
);
const groups = ["ui", "integration"];
const exploratory = replay(data, groups);
const simulate = (trial) =>
  replay(data, groups, 5, ({ group, ids, original, history, workers }) =>
    choose(group, ids, original, history.filter((r) => r.main).slice(-1), Math.min(...workers), {
      trial,
    }),
  );
// Retrospective illustration only. The measurements used by admitted are later than the data.
console.log(
  JSON.stringify({ exploratory, guarded: simulate(true), admitted: simulate(false) }, null, 2),
);
