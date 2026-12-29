import { existsSync } from "node:fs";
import { main } from "../src/cli.mjs";

const args = ["plan", "--github"];
for (const key of ["glob", "input", "shards", "startup-ms", "target-ms", "auto", "job", "branch"]) {
  const value = process.env[`INPUT_${key.toUpperCase()}`];
  if (value) args.push(`--${key}`, value);
}
for (const path of (process.env.INPUT_TIMES ?? "")
  .split(/\r?\n/u)
  .map((v) => v.trim())
  .filter(Boolean)) {
  if (existsSync(path)) args.push("--times", path);
}
await main(args);
