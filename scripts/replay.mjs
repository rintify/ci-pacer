import { readFileSync } from "node:fs";
import { replay } from "../src/replay.mjs";

const data = JSON.parse(
  readFileSync(
    process.argv[2] ?? new URL("../examples/casru/samples.json", import.meta.url),
    "utf8",
  ),
);
console.log(JSON.stringify(replay(data, ["ui", "integration"]), null, 2));
