import { check } from "./balance.mjs";

// CI providers disagree on whether the first machine is zero or one. Never
// silently turn an absent/ambiguous index into a successful lane-one run.
const providers = [
  ["CI_PACER_LANE", "CI_PACER_LANES", 1],
  ["CI_NODE_INDEX", "CI_NODE_TOTAL", 1],
  ["CIRCLE_NODE_INDEX", "CIRCLE_NODE_TOTAL", 0],
  ["BUILDKITE_PARALLEL_JOB", "BUILDKITE_PARALLEL_JOB_COUNT", 0],
];
export function parallelLane(count, env = process.env) {
  const found = providers.filter(
    ([index, total]) => env[index] !== undefined || env[total] !== undefined,
  );
  check(found.length === 1, "Missing or ambiguous CI parallel variables. Use --lane N");
  const [index, total, first] = found[0];
  const valid = (value) => typeof value === "string" && /^(?:0|[1-9]\d*)$/u.test(value);
  check(valid(env[index]) && valid(env[total]), "Incomplete or invalid CI parallel variables");
  check(Number(env[total]) === count, "CI machine count differs from the shared plan");
  const lane = Number(env[index]) + 1 - first;
  check(lane >= 1 && lane <= count, "CI lane outside plan");
  return lane;
}
