import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { balance, check, median, verify } from "../src/balance.mjs";
import { train } from "../src/history.mjs";

const samples = JSON.parse(
  readFileSync(new URL("../examples/casru/gate-samples.json", import.meta.url)),
);
const cases = samples.slice(11).map((run, i) => {
  const training = samples
    .slice(0, i + 11)
    .filter((r) => Date.parse(r.end) <= Date.parse(run.start))
    .slice(-5);
  const times = train(training, "ui");
  const lanes = [run.ui[0], run.ui[2]];
  const original = lanes.map((x) => Object.keys(x.costs));
  const files = original.flat().sort();
  check(
    files.every((f) => Object.hasOwn(times, f)) && lanes.every((l) => l.workers === 1),
    "Need complete single-worker observations",
  );
  const actual = Object.assign({}, ...lanes.map((x) => x.costs));
  const cost = (ids) => ids.reduce((s, id) => s + actual[id], 0);
  const overhead = lanes.map((lane, k) => lane.ms - cost(original[k]));
  const other = Math.max(run.other, run.ui[1].ms + run.offset[1]);
  return { id: run.run, run, files, times, original, other, overhead, cost };
});
const methods = JSON.parse(
  execFileSync(
    process.argv[2] ?? "python",
    [fileURLToPath(new URL("compare-split.py", import.meta.url))],
    {
      input: JSON.stringify(cases.map(({ files, times }) => ({ files, times }))),
      encoding: "utf8",
    },
  ),
);
const rows = cases.map(({ id, run, files, times, original, other, overhead, cost }, i) => {
  const assignments = {
    original,
    ...methods[i],
    pacer: balance(files, times, { shards: 2 }).lanes.map((l) => l.items),
  };
  const row = {};
  for (const [name, split] of Object.entries(assignments)) {
    verify(files, { version: 1, lanes: split.map((items) => ({ items })) });
    const elapsed = split.map((items, k) => cost(items) + overhead[k]);
    row[name] = {
      peakMs: Math.max(...elapsed),
      gateMs: Math.max(elapsed[0] + run.offset[0], elapsed[1] + run.offset[2], other) + run.tail,
      sumMs: elapsed[0] + elapsed[1],
    };
  }
  check(run.pr && row.original.gateMs === run.wall, "Original gate mismatch");
  return { id, row };
});
const summary = Object.fromEntries(
  Object.keys(rows[0].row).map((name) => {
    const values = rows.map((r) => r.row[name]);
    return [
      name,
      {
        medianPairMs: median(values.map((v) => v.peakMs)),
        medianGateMs: median(values.map((v) => v.gateMs)),
        medianPairWorkMs: median(values.map((v) => v.sumMs)),
        regressions: rows.filter((r) => r.row[name].gateMs > r.row.original.gateMs).length,
      },
    ];
  }),
);
console.log(JSON.stringify({ summary, rows }, null, 2));
