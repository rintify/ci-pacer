import { existsSync } from "node:fs";
import { main } from "../src/cli.mjs";

const args = ["plan", "--github"];
if (process.env["INPUT_PLAN-FILE"])
  args.push("--out", process.env["INPUT_PLAN-FILE"], "--matrix-only");
for (const key of [
  "glob",
  "input",
  "shards",
  "startup-ms",
  "target-ms",
  "slack-percent",
  "baseline",
  "workers",
  "min-gain-percent",
  "auto",
  "job",
  "branch",
]) {
  const value = process.env[`INPUT_${key.toUpperCase()}`];
  if (value) args.push(`--${key}`, value);
}
for (const name of ["solo", "focus", "evidence"]) {
  for (const value of (process.env[`INPUT_${name.toUpperCase()}`] ?? "")
    .split(/\r?\n/u)
    .filter(Boolean)) {
    args.push(`--${name}`, value);
  }
}
for (const path of (process.env.INPUT_TIMES ?? "")
  .split(/\r?\n/u)
  .map((v) => v.trim())
  .filter(Boolean)) {
  if (existsSync(path)) args.push("--times", path);
}
await main(args);
