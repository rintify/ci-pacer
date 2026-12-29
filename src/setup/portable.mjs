import { balance, check } from "../balance.mjs";
import { junit } from "../junit.mjs";
import { inspect } from "./detect.mjs";
import { listed, read } from "./files.mjs";

// Read one family of reports. Using every XML file in the checkout could
// count the same tests twice (e.g. individual suites and an aggregate).
const aggregates = [
  "junit.xml",
  "reports/junit.xml",
  "test-results/junit.xml",
  "test-results/results.xml",
  "artifacts/junit.xml",
  "coverage/junit.xml",
  ".ci-pacer/junit.xml",
];
const suites = ["target/surefire-reports", "build/test-results/test"];
const limit = 4 * 1024 * 1024;
const seconds = (ms) => `${Math.round(ms / 100) / 10}s`;
function reports(root) {
  const decode = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  for (const path of aggregates) {
    const bytes = read(root, path, limit);
    if (bytes) return [decode(bytes)];
  }
  for (const dir of suites) {
    const names = listed(root, dir).filter((n) => /^TEST-[^/\\]+\.xml$/u.test(n));
    if (!names.length) continue;
    check(names.length <= 128, "Too many JUnit suites");
    let remaining = limit;
    return names.map((name) => {
      const data = read(root, `${dir}/${name}`, remaining);
      remaining -= data.length;
      return decode(data);
    });
  }
  return [];
}

function summarize(xml, key) {
  const costs = new Map();
  let tests = 0;
  for (const report of xml) {
    const sample = junit(report, key, { strict: true });
    tests += sample.count;
    for (const [id, ms] of Object.entries(sample.costs)) costs.set(id, (costs.get(id) ?? 0) + ms);
  }
  check(costs.size >= 2 && [...costs.values()].every((ms) => ms > 0), "No usable groups");
  const ids = [...costs.keys()];
  const plan = balance(ids, Object.fromEntries(costs), {
    shards: Math.min(4, ids.length),
    slackPercent: 5,
  });
  return [
    `JUnit: ${tests} tests, ${ids.length} groups by ${key}, ${seconds(plan.totalMs)} summed case time.`,
    `Estimated longest lane with ${plan.lanes.length} parallel lanes: ${seconds(plan.peakMs)}. Assumes independent groups and excludes startup. Existing commands unchanged.`,
  ].join("\n");
}

export function portableReport(root) {
  const meta = inspect(root);
  const providers = [...new Set(meta.ci.map((e) => e.provider))];
  const stack = meta.stacks.join(", ") || "custom";
  const lines = [
    `CI Pacer: ${providers.join(", ") || "local"} • ${stack} • ${meta.ci.length} workflows, ${meta.ci.filter((e) => e.hasTests).length} with recognized tests.`,
  ];
  try {
    const xml = reports(root);
    if (xml.length) {
      try {
        lines.push(summarize(xml, "file"));
      } catch {
        lines.push(summarize(xml, "classname"));
      }
    }
  } catch {
    // Do not disclose filenames, case IDs, private logs or parser snippets.
    lines.push("No reliable JUnit estimate. Original tests unchanged.");
  }
  return lines.join("\n");
}
