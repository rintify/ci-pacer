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
const guarded = replay(data, groups, 5, ({ group, ids, original, history, workers }) =>
  choose(group, ids, original, history.filter((r) => r.main).slice(-1), Math.min(...workers)),
);
console.log(JSON.stringify({ exploratory, guarded }, null, 2));
