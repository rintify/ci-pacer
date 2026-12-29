import { appendFileSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { api, recent } from "../../src/github.mjs";
import { inventory, partition, pools } from "./partition.mjs";

const out = process.env.GITHUB_OUTPUT;
const line =
  out &&
  readFileSync(out, "utf8")
    .split(/\r?\n/u)
    .find((row) => row.startsWith("selection="));
const selection = line && JSON.parse(line.slice(10));
if (selection === "all" || selection?.ui === "all" || selection?.integration === "all") {
  let history = [];
  if (process.argv[2] === "--history") {
    // Offline replay with explicitly supplied, per-job measurements.
    history = JSON.parse(readFileSync(process.argv[3], "utf8"));
  } else if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
    try {
      const request = api(process.env.GITHUB_REPOSITORY, AbortSignal.timeout(8000));
      history = await recent(request, {
        limit: 1,
        accept: (obs) => Object.entries(pools).every(([group, n]) => obs[group]?.length === n),
      });
    } catch {
      console.log("CI Pacer: history unavailable, using bundled timings");
    }
  }
  try {
    const { suite } = await import(pathToFileURL(resolve("tools/suite.ts")).href);
    const original = {},
      inventories = {};
    for (const [project, n] of Object.entries(pools)) {
      inventories[project] = inventory(process.cwd(), project);
      for (let i = 1; i <= n; i++) {
        const name = `${project}-${i}/${n}`;
        original[name] = suite(name).shard[0];
      }
    }
    const { patterns, decisions } = partition(
      inventories,
      original,
      history,
      Math.max(1, Math.floor(availableParallelism() / 2)),
      { trial: process.argv[2] === "--history" && process.argv[4] === "--trial" },
    );
    console.log("CI Pacer:", JSON.stringify(decisions));
    const value = JSON.stringify(patterns);
    if (value.length <= 50000) appendFileSync(out, `pacer=${value}\n`);
  } catch {
    console.log("CI Pacer: retaining original partitions");
  }
}
