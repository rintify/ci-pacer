import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import plan from "../examples/casru/integration-trial.json" with { type: "json" };
import { inventory } from "../examples/casru/partition.mjs";
import { verify } from "../src/balance.mjs";
import { filters } from "../src/playwright.mjs";

// This experiment affects only the explicitly dispatched, pinned replay.
assert.equal(process.env.MODE, "current-split");
const file = process.env.GITHUB_OUTPUT;
const original = readFileSync(file, "utf8");
const lines = original.split(/\r?\n/);
const matches = lines.filter((s) => s.startsWith("pacer="));
assert.equal(matches.length, 1);
const patterns = JSON.parse(matches[0].slice("pacer=".length));
const ids = inventory(process.cwd(), "integration");
const names = ["integration-1/2", "integration-2/2"];
for (const [i, name] of names.entries()) {
  const before = new RegExp(patterns[name], "i");
  assert.deepEqual(ids.filter((id) => before.test(`/${id}`)).sort(), plan.groups[i].toSorted());
}
const lanes = plan.candidate.map((items) => ({ items }));
verify(ids, { version: 1, lanes });
assert.equal(lanes.length, names.length);
const chosen = filters(lanes);
for (const [i, name] of names.entries()) patterns[name] = chosen[i];
writeFileSync(
  file,
  lines
    .map((line) => (line === matches[0] ? `pacer=${JSON.stringify(patterns)}` : line))
    .join("\n"),
);
