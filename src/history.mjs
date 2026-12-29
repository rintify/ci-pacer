import { check, learn } from "./balance.mjs";
import { parseList } from "./playwright.mjs";

// Read only the suite matrix; never store logs, environments or titles in timing data.
export async function observation(jobs, readLog, match) {
  const grouped = new Map();
  await Promise.all(
    jobs.map(async (job) => {
      const tag = match(job.name);
      if (!tag) return;
      const { group, index, count } = tag;
      check(
        job.conclusion === "success" &&
          Number.isInteger(index) &&
          index >= 1 &&
          Number.isInteger(count) &&
          count >= index &&
          count <= 256,
        "Invalid or failed shard",
      );
      const ms = Date.parse(job.completed_at) - Date.parse(job.started_at);
      check(ms > 0, "Invalid job duration");
      const data = parseList(await readLog(job.id));
      check(data.project === group, "Project mismatch");
      const list = grouped.get(group) ?? Array(count).fill(null);
      check(list.length === count && !list[index - 1], "Duplicate or inconsistent shards");
      list[index - 1] = { ms, count: data.count, workers: data.workers, costs: data.costs };
      grouped.set(group, list);
    }),
  );
  return Object.fromEntries(
    [...grouped]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, list]) => {
        check(list.every(Boolean), "Missing shard");
        const ids = list.flatMap((s) => Object.keys(s.costs));
        check(new Set(ids).size === ids.length, "Same file split across shards");
        return [name, list];
      }),
  );
}

export function train(observations, group) {
  return learn(observations.flatMap((o) => o[group]?.map((j) => j.costs) ?? []));
}

export function matrixJob(name) {
  const m = name.match(/^validate \(([\w.-]+)-(\d+)\/(\d+)\)$/u);
  return m ? { group: m[1], index: Number(m[2]), count: Number(m[3]) } : null;
}
