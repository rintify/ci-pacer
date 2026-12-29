import { appendFileSync, readFileSync } from "node:fs";
import { api, recent } from "../../src/github.mjs";
import { train } from "../../src/history.mjs";
import { partition, pools, seed } from "./partition.mjs";

const out = process.env.GITHUB_OUTPUT;
const line =
  out &&
  readFileSync(out, "utf8")
    .split(/\r?\n/u)
    .find((row) => row.startsWith("selection="));
const selection = line && JSON.parse(line.slice(10));
if (selection === "all" || selection?.ui === "all" || selection?.integration === "all") {
  let history = seed;
  if (process.env.GH_TOKEN && process.env.GITHUB_REPOSITORY) {
    try {
      const request = api(process.env.GITHUB_REPOSITORY, AbortSignal.timeout(8000));
      const data = await recent(request, {
        limit: 1,
        accept: (obs) => Object.entries(pools).every(([group, n]) => obs[group]?.length === n),
      });
      if (data.length) {
        history = Object.fromEntries(
          Object.keys(pools).map((group) => [group, { ...seed[group], ...train(data, group) }]),
        );
        console.log("CI Pacer: using latest complete main sample");
      }
    } catch {
      console.log("CI Pacer: history unavailable, using bundled timings");
    }
  }
  try {
    const value = JSON.stringify(partition(process.cwd(), history));
    if (value.length <= 50000) appendFileSync(out, `pacer=${value}\n`);
  } catch {
    console.log("CI Pacer: retaining original partitions");
  }
}
