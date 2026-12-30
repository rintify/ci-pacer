import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { median } from "../src/balance.mjs";
import { measure } from "../src/compare.mjs";
import { api } from "../src/github.mjs";
import { parseList } from "../src/playwright.mjs";

const app = "8349e59fcbafa92580d5db5a8386c5699778ff30";
const runs = [
  [52641855226, 52641859515],
  [52644431083, 52644427614],
  [52646099893, 52646103696],
  [52658862118, 52658858940],
  [52661651010, 52661654610],
];
const suites = ["ui-1/3", "ui-2/3", "ui-3/3", "integration-1/2", "integration-2/2"];
const scopes = {
  all: suites,
  ui: suites.slice(0, 3),
  changed: [suites[0], suites[2]],
  integration: suites.slice(3),
};
const expected = { all: 139, ui: 75, changed: 52, integration: 64 };
const get = api("rintify/ci-pacer", AbortSignal.timeout(240000));

function browserSetup(log) {
  const install = log.match(/^(\S+Z) Installing dependencies\.\.\./m);
  const start = log.match(/^(\S+Z) Running \d+ tests? using \d+ workers?/m);
  if (!install || !start || install.index >= start.index) return;
  const ms = Date.parse(start[1]) - Date.parse(install[1]);
  if (!Number.isFinite(ms) || ms < 0) return;
  // APT reports package indexes and archives separately. Store only the
  // reported volume and duration, never the whole log or the mirror URL.
  const lines = log.slice(install.index, start.index);
  const apt = Array.from(
    lines.matchAll(/Z Fetched (\d+(?:\.\d+)?) (kB|MB|B|GB) in (?:(\d+)min )?(\d+)s\b/g),
    ([, value, units, minutes, seconds]) => ({
      value: Number(value),
      units,
      seconds: Number(minutes ?? 0) * 60 + Number(seconds),
    }),
  );
  return { ms, apt };
}

async function loadRun(id, mode) {
  const response = new Map();
  function cached(path) {
    if (!response.has(path)) response.set(path, get(path));
    return response.get(path);
  }
  const run = JSON.parse(await cached(`runs/${id}`));
  assert.equal(run.path, ".github/workflows/benchmark.yml");
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.conclusion, "success");
  assert.equal(run.run_attempt, 1);
  const all = await measure(cached, id, "replay");
  const { jobs } = JSON.parse(await cached(`runs/${id}/jobs?per_page=100`));
  assert.equal(jobs.length, 6);
  const hashes = {};
  for (const [scope, list] of Object.entries(scopes)) {
    const result = scope === "all" ? all : await measure(cached, id, "replay", list);
    assert.equal(result.cases, expected[scope]);
    hashes[scope] = result.caseSet;
  }
  const lanes = {};
  const versions = new Set();
  for (const suite of suites) {
    const job = jobs.find((j) => j.name === `replay (${suite})`);
    const log = stripVTControlCharacters(await cached(`jobs/${job.id}/logs`));
    assert.ok(log.includes(`Z ${app}`) && log.includes(`Z ${run.head_sha}`));
    assert.ok(log.includes(`MODE: current-${mode}`));
    const installed = log.match(/Z (\d+\.\d+\.\d+) 28\r?$/m)?.[1];
    assert.equal(!!installed, mode === "pacer");
    versions.add(installed ?? null);
    const { count, costs, workers, elapsedMs } = parseList(log);
    const step = job.steps.find((s) => s.name.startsWith("Run the selected suite"));
    assert.equal(step.conclusion, "success");
    lanes[suite] = {
      job: job.id,
      start: job.started_at,
      ms: Date.parse(job.completed_at) - Date.parse(job.started_at),
      testStepMs: Date.parse(step.completed_at) - Date.parse(step.started_at),
      elapsedMs,
      browserSetup: suite.startsWith("ui-") ? browserSetup(log) : undefined,
      count,
      workers,
      costs,
    };
  }
  assert.equal(versions.size, 1);
  return { run: id, commit: run.head_sha, version: [...versions][0], hashes, lanes };
}
function describe(record, scope) {
  const lanes = scopes[scope].map((s) => record.lanes[s]);
  const starts = lanes.map((l) => Date.parse(l.start));
  for (const l of lanes)
    assert.ok(l.ms >= l.testStepMs && l.testStepMs + 1000 >= l.elapsedMs && l.elapsedMs > 0);
  assert.equal(
    lanes.reduce((sum, l) => sum + l.count, 0),
    expected[scope],
  );
  return {
    span: Math.max(...lanes.map((l, i) => starts[i] + l.ms)) - Math.min(...starts),
    peak: Math.max(...lanes.map((l) => l.ms)),
    // The Playwright header and final summary bound each test run. These
    // durations omit job provisioning but include the test fixtures.
    testPeak: Math.max(...lanes.map((l) => l.elapsedMs)),
    testTotal: lanes.reduce((sum, l) => sum + l.elapsedMs, 0),
    total: lanes.reduce((sum, l) => sum + l.ms, 0),
  };
}
function summarize(rows) {
  const stat = (key, fn) => [0, 1].map((index) => fn(rows.map((row) => row[index][key])));
  const percent = ([a, b]) => Math.round((1 - b / a) * 1000) / 10;
  const sum = (v) => v.reduce((a, b) => a + b, 0);
  const span = stat("span", median);
  const total = stat("total", sum);
  const testPeak = stat("testPeak", median);
  const testTotal = stat("testTotal", sum);
  return {
    medianSpanMs: span,
    medianSpanSavedPercent: percent(span),
    medianPeakMs: stat("peak", median),
    combinedJobMs: total,
    combinedSavedPercent: percent(total),
    medianPlaywrightPeakMs: testPeak,
    medianPlaywrightPeakSavedPercent: percent(testPeak),
    combinedPlaywrightMs: testTotal,
    combinedPlaywrightSavedPercent: percent(testTotal),
  };
}
function aggregate(pairs) {
  assert.equal(pairs.length, runs.length);
  const [reference] = pairs;
  for (const [i, pair] of pairs.entries()) {
    assert.deepEqual(
      pair.map((r) => r.run),
      runs[i],
    );
    const [control, pacer] = pair;
    assert.equal(control.commit, pacer.commit);
    assert.equal(control.version, null);
    assert.ok(pacer.version);
    for (const [variant, r] of pair.entries()) {
      assert.deepEqual(r.hashes, reference[0].hashes);
      assert.deepEqual(Object.keys(r.lanes).sort(), [...suites].sort());
      for (const name of suites) {
        const lane = r.lanes[name];
        const ref = reference[variant].lanes[name];
        assert.equal(lane.workers, name.startsWith("ui") ? 1 : 2);
        assert.equal(lane.count, ref.count);
        if (lane.browserSetup) {
          const { ms, apt } = lane.browserSetup;
          assert.ok(Number.isFinite(ms) && ms >= 0 && ms + lane.elapsedMs <= lane.ms + 1000);
          for (const batch of apt) {
            assert.ok(Number.isFinite(batch.value) && batch.value >= 0);
            assert.ok(["kB", "MB", "B", "GB"].includes(batch.units));
            assert.ok(
              Number.isSafeInteger(batch.seconds) &&
                batch.seconds >= 0 &&
                batch.seconds * 1000 <= ms + 1000,
            );
          }
        }
        const files = Object.keys(lane.costs).sort();
        assert.deepEqual(files, Object.keys(ref.costs).sort());
        if (!scopes.changed.includes(name)) {
          assert.deepEqual(files, Object.keys(control.lanes[name].costs).sort());
        }
      }
      const files = scopes.changed.flatMap((name) => Object.keys(r.lanes[name].costs)).sort();
      assert.equal(new Set(files).size, files.length);
      assert.deepEqual(
        files,
        scopes.changed.flatMap((name) => Object.keys(control.lanes[name].costs)).sort(),
      );
    }
  }
  const result = {};
  for (const scope of Object.keys(scopes)) {
    const rows = pairs.map((pair) => pair.map((r) => describe(r, scope)));
    result[scope] = {
      cases: expected[scope],
      ...summarize(rows),
      // Omit each whole pair in turn. Keep both sides of every observation
      // in the primary result, even for a slow dependency mirror.
      leaveOneOut: pairs.map((pair, i) => ({
        omittedRuns: pair.map((r) => r.run),
        ...summarize(rows.filter((_, index) => index !== i)),
      })),
      rows,
    };
  }
  return result;
}
const [mode, ...ids] = process.argv.slice(2);
const append = mode === "--append";
const collect = mode === "--collect";
assert.ok(
  ((!mode || collect) && !ids.length) || (append && ids.length === 2),
  "Use --collect or --append CONTROL_RUN PACER_RUN",
);
const fetchPair = ([control, pacer]) =>
  Promise.all([loadRun(control, "control"), loadRun(pacer, "pacer")]);
let pairs;
if (collect) {
  pairs = [];
  for (const pair of runs) {
    pairs.push(await fetchPair(pair));
  }
} else {
  const data = JSON.parse(
    readFileSync(new URL("../examples/casru/current-runs.json", import.meta.url)),
  );
  assert.equal(data.app, app);
  pairs = data.pairs;
  if (append) {
    assert.ok(
      ids.every((id) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))),
      "Expected numeric workflow run IDs",
    );
    const pair = ids.map(Number);
    const all = [...runs.flat(), ...pair];
    assert.equal(new Set(all).size, all.length, "Run already included");
    // Do not silently count two retests of the same run or mix worker
    // settings, job layouts, test identities or application revisions.
    aggregate(pairs);
    runs.push(pair);
    pairs.push(await fetchPair(pair));
  }
}
const summary = aggregate(pairs);
console.log(JSON.stringify(collect || append ? { app, pairs } : summary, null, 2));
