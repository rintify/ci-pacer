import { balance, check, learn, verify } from "./balance.mjs";
import { assertArguments, withProcesses } from "./execute.mjs";
import { guardedPlan } from "./guard.mjs";
import { evaluate, receipt } from "./receipt.mjs";

// Time complete static lanes on one host. When a check fails, drain its
// contemporaries and stop before launching the next check in any lane.
async function experiment(plan, runId, command) {
  return withProcesses(async (launch) => {
    let failed;
    const lanes = await Promise.all(
      plan.lanes.map(async ({ items }, i) => {
        const startedMs = Date.now();
        const start = performance.now();
        const timings = new Map();
        for (const id of items) {
          if (failed) return;
          try {
            timings.set(id, await launch([...command, id]));
          } catch (error) {
            failed ??= error;
            return;
          }
        }
        const result = {
          lane: i + 1,
          items: items.length,
          success: true,
          wallMs: Math.round(performance.now() - start),
        };
        const costs = Object.fromEntries(timings);
        return {
          costs,
          part: receipt(plan, { runId, command, workers: 1, startedMs }, result, costs),
        };
      }),
    );
    if (failed) throw failed;
    return { parts: lanes.map((l) => l.part), times: learn(lanes.map((l) => l.costs)) };
  });
}

// No repeated execution outside this explicit calibration command. Start with
// the existing assignment. Only pay for a trial if there is a predicted gain.
export async function tune(
  ids,
  command,
  { baseline, shards, solo = [], minGain = 0.1, rounds = 1 } = {},
  measure = experiment,
) {
  check(Array.isArray(command) && command.length > 0, "A test command is required");
  check(
    Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 5,
    "Expected 1..5 calibration rounds",
  );
  check(
    (baseline !== undefined) !== (shards !== undefined),
    "Choose --baseline or --shards for calibration",
  );
  const options = { minGain, solo };
  const initial = baseline !== undefined ? baseline : balance(ids, {}, { shards, solo });
  const original = guardedPlan(ids, initial, {}, options);
  check(
    original.lanes.length >= 2 && original.lanes.length <= 8,
    "Calibration needs 2..8 local lanes",
  );
  assertArguments(ids);
  const samples = [],
    reports = [];
  let runs = 0;
  const time = async (plan) => {
    const sample = await measure(plan, String(++runs), command);
    samples.push(sample.times);
    return sample.parts;
  };
  const first = await time(original);
  const candidate = guardedPlan(ids, initial, samples[0], options);
  if (candidate.decision.adopted) {
    for (let i = 0; i < rounds; i++) {
      // Alternate order on repeated rounds to reveal cold-start bias.
      let before, after;
      if (i % 2) {
        after = await time(candidate);
        before = await time(original);
      } else {
        before = i === 0 ? first : await time(original);
        after = await time(candidate);
      }
      const report = evaluate(ids, before, after, { minGain });
      reports.push(report);
      if (!report.recommendation.adopt) break;
    }
  }
  const times = learn(samples);
  const chosen = reports.length
    ? guardedPlan(ids, initial, times, { ...options, evidence: reports })
    : candidate;
  // Preserve the exact within-lane order actually exercised by this experiment.
  const tested = chosen.decision.adopted ? candidate : original;
  const lanes = chosen.lanes.map((l, i) => ({ ...l, items: tested.lanes[i].items }));
  const plan = {
    ...chosen,
    lanes,
    calibration: {
      runs,
      host: "local",
      rounds: reports.map((r) => ({
        beforeMs: r.before.spanMs,
        afterMs: r.after.spanMs,
        wallSavedPercent: r.wallSavedPercent,
        jobTimeSavedPercent: r.jobTimeSavedPercent,
        ...r.recommendation,
      })),
    },
  };
  verify(ids, plan);
  return { plan, times, reports };
}
