import { isDeepStrictEqual } from "node:util";
import { check } from "../balance.mjs";
import pins from "./actions-v1.json" with { type: "json" };
import { parseCI } from "./detect.mjs";
import { sum } from "./files.mjs";

const actions = [
  "actions/cache@caa296126883cff596d87d8935842f9db880ef25",
  `actions/cache@${pins["actions/cache"].revision}`,
];
function snippet({ id, width, revision = 0 }) {
  check(
    Number.isInteger(revision) && revision >= 0 && revision < actions.length,
    "Unknown timings revision",
  );
  const action = actions[revision];
  check(
    /^[a-f0-9]{20}$/.test(id) && Number.isInteger(width) && width >= 1 && width <= 80,
    "Invalid timings integration",
  );
  const prefix = `ci-pacer-times-${id}-\${{ runner.os }}-\${{ runner.arch }}-`;
  const key = `${prefix}\${{ github.run_id }}-\${{ github.run_attempt }}`;
  const path = `\${{ runner.temp }}/ci-pacer/tools-v1/speed-*.json`;
  const lines = [
    `# ci-pacer: timings ${id}`,
    "- name: CI Pacer timings",
    `  uses: ${action}`,
    "  continue-on-error: true",
    "  with:",
    `    path: ${path}`,
    `    key: ${key}`,
    `    restore-keys: ${prefix}`,
  ];
  return {
    text: lines.map((l) => `${" ".repeat(width) + l}\n`).join(""),
    step: {
      name: "CI Pacer timings",
      uses: action,
      "continue-on-error": true,
      with: { path, key, "restore-keys": prefix },
    },
  };
}

// Keep immutable text for removing the original integration. New, completely
// managed workflows can take the latest reviewed cache action directly.
export function starterTimings(key) {
  const id = sum(JSON.stringify(["starter", key])).slice(0, 20);
  return snippet({ id, width: 1, revision: 1 }).step;
}
// Persist only validated duration samples, never test results or executables.
// Keep the step optional and use one cache per job, shared between runners.
export function speedCache(plan, file) {
  const adaptive = plan.hooks.filter((h) => h.type === "engine" && h.adaptive);
  if (
    !adaptive.length ||
    plan.text.includes("CI_PACER_CACHE_DIR") ||
    plan.text.includes("# ci-pacer: timings")
  )
    return plan;
  const { doc, data } = parseCI(plan.text);
  const seen = new Set(),
    edits = [];
  for (const { path } of adaptive) {
    const [collection, job, section, index] = path;
    if (collection !== "jobs" || section !== "steps" || seen.has(job) || !Number.isInteger(index))
      continue;
    const steps = data.jobs[job].steps;
    if (
      !steps.slice(0, index).some((s) => s.uses?.startsWith("actions/checkout@") && !s.with?.path)
    )
      continue;
    const start = doc.getIn(path.slice(0, 4), true)?.range?.[0];
    if (!Number.isInteger(start)) continue;
    const offset = plan.text.lastIndexOf("\n", start - 1) + 1;
    const prefix = /^( {1,80})- +$/.exec(plan.text.slice(offset, start));
    if (!prefix) continue;
    const hook = {
      type: "timings",
      revision: 1,
      id: sum(JSON.stringify([file, job])).slice(0, 20),
      width: prefix[1].length,
    };
    const entry = snippet(hook);
    steps.splice(index, 0, entry.step);
    edits.push({ offset, hook, text: entry.text });
    seen.add(job);
  }
  let text = plan.text;
  for (const e of edits.sort((a, b) => b.offset - a.offset))
    text = text.slice(0, e.offset) + e.text + text.slice(e.offset);
  if (edits.length) check(isDeepStrictEqual(data, parseCI(text).data), "Unexpected timings edit");
  return { ...plan, text, hooks: [...plan.hooks, ...edits.map((e) => e.hook)] };
}
export function removeSpeed(source, hooks) {
  for (const h of hooks)
    if (h.type === "timings") {
      const { text } = snippet(h);
      check(source.split(text).length === 2, "Missing or edited timing cache. Preserving changes.");
      source = source.replace(text, "");
    }
  return source;
}
