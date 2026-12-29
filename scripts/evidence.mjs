// Package only anonymous assignments and metrics needed for the offline decision.
import { readFileSync } from "node:fs";

const read = (file) =>
  JSON.parse(readFileSync(new URL(`../examples/casru/${file}.json`, import.meta.url), "utf8"));
const fields = [
  "cases",
  "caseSet",
  "inventory",
  "workers",
  "layout",
  "spanMs",
  "peakMs",
  "totalMs",
];
const compact = (report) =>
  Object.fromEntries(
    ["before", "after"].map((side) => [
      side,
      Object.fromEntries(fields.map((k) => [k, report[side][k]])),
    ]),
  );
const full = read("calibrated");
console.log(
  JSON.stringify(
    {
      ui: [compact(read("comparison")), compact(full.ui)],
      integration: [compact(full.integration)],
    },
    null,
    2,
  ),
);
