import { availableParallelism } from "node:os";
import { check, learn, median, validId } from "./balance.mjs";
import { withProcesses } from "./execute.mjs";

const plain = (x) => x && typeof x === "object" && !Array.isArray(x);

function parse(config, history) {
  check(
    plain(config) &&
      config.version === 1 &&
      plain(config.tasks) &&
      Object.keys(config).every((k) => ["version", "tasks"].includes(k)),
    "Expected pipeline version 1 and tasks",
  );
  const entries = Object.entries(config.tasks);
  check(entries.length >= 1 && entries.length <= 4096, "Expected 1..4096 pipeline tasks");
  const times = learn([history]);
  const known = entries.flatMap(([id]) => (Object.hasOwn(times, id) ? [times[id]] : []));
  const fallback = known.length ? Math.round(median(known)) : 1000;
  const tasks = new Map();
  for (const [id, spec] of entries) {
    validId(id);
    check(
      plain(spec) &&
        Object.keys(spec).every((k) => ["command", "needs", "resource", "estimateMs"].includes(k)),
      `Invalid pipeline task: ${id}`,
    );
    const { command, resource, needs = [], estimateMs = fallback } = spec;
    check(
      Array.isArray(command) &&
        command.length > 0 &&
        command.every((arg) => typeof arg === "string" && !arg.includes("\0")) &&
        command[0].trim(),
      `Expected an argument array: ${id}`,
    );
    check(
      Array.isArray(needs) && new Set(needs).size === needs.length,
      `Invalid dependencies: ${id}`,
    );
    if (resource !== undefined) validId(resource);
    check(
      Number.isSafeInteger(estimateMs) && estimateMs >= 1 && estimateMs <= 86400000,
      `Invalid estimate: ${id}`,
    );
    const measured = Object.hasOwn(times, id);
    const ms = measured ? times[id] : estimateMs;
    tasks.set(id, { id, command, resource, needs, children: [], measured, ms, rank: ms });
  }
  for (const t of tasks.values())
    for (const parent of t.needs) {
      check(tasks.has(parent), `Missing prerequisite for ${t.id}`);
      tasks.get(parent).children.push(t);
    }
  const ordered = [...tasks.values()].filter((t) => !t.needs.length);
  const left = new Map([...tasks.values()].map((t) => [t, t.needs.length]));
  for (const t of ordered)
    for (const child of t.children) {
      left.set(child, left.get(child) - 1);
      if (!left.get(child)) ordered.push(child);
    }
  check(ordered.length === tasks.size, "Pipeline dependency cycle");
  // Bottom-level priorities: running a short prerequisite first may unlock
  // a much longer path than starting a large independent task.
  for (const t of ordered.reverse()) {
    for (const child of t.children) t.rank = Math.max(t.rank, t.ms + child.rank);
  }
  return ordered.sort((a, b) => b.rank - a.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// A common dispatcher keeps the dry-run and the real scheduler consistent.
function dispatcher(tasks) {
  const done = new Set(),
    busy = new Set(),
    started = new Set();
  return {
    take() {
      const t = tasks.find(
        (t) => !started.has(t) && !busy.has(t.resource) && t.needs.every((p) => done.has(p)),
      );
      if (t) {
        started.add(t);
        if (t.resource) busy.add(t.resource);
      }
      return t;
    },
    complete(t) {
      busy.delete(t.resource);
      done.add(t.id);
    },
  };
}
function simulate(tasks, jobs) {
  const state = dispatcher(tasks),
    active = new Map(),
    timeline = [];
  let now = 0;
  while (true) {
    while (active.size < jobs) {
      const t = state.take();
      if (!t) break;
      const endMs = now + t.ms;
      active.set(t, endMs);
      timeline.push({ id: t.id, startMs: now, endMs, measured: t.measured });
    }
    if (!active.size) break;
    now = Math.min(...active.values());
    for (const [t, end] of active)
      if (end === now) {
        state.complete(t);
        active.delete(t);
      }
  }
  check(timeline.length === tasks.length, "Incomplete pipeline schedule");
  return {
    jobs,
    criticalPathMs: tasks[0].rank,
    serialMs: tasks.reduce((sum, t) => sum + t.ms, 0),
    estimatedWallMs: now,
    timeline,
  };
}

export async function pipeline(
  config,
  { jobs = Math.min(4, availableParallelism()), history = {}, dryRun = false } = {},
  executor,
) {
  check(Number.isInteger(jobs) && jobs >= 1 && jobs <= 64, "Expected 1..64 pipeline workers");
  const tasks = parse(config, history);
  const plan = simulate(tasks, jobs);
  if (dryRun) return { plan };
  const state = dispatcher(tasks),
    active = new Map(),
    timings = new Map(),
    actual = [];
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  async function run(launch) {
    let failure;
    async function execute(t) {
      const startMs = elapsed();
      try {
        const ms = await launch(t.command, t.id);
        timings.set(t.id, ms);
        actual.push({ id: t.id, startMs, endMs: elapsed() });
        state.complete(t);
      } catch (error) {
        failure ??= Object.assign(
          new Error(`Pipeline task failed: ${t.id} (${error?.message ?? "unknown"})`),
          { exitCode: error?.exitCode || 1 },
        );
      } finally {
        active.delete(t);
      }
    }
    while (true) {
      while (!failure && active.size < jobs) {
        const t = state.take();
        if (!t) break;
        // Defer launch until after registration, including synchronous failures.
        active.set(
          t,
          Promise.resolve().then(() => execute(t)),
        );
      }
      if (!active.size) break;
      await Promise.race(active.values());
    }
    if (failure) throw failure;
    check(timings.size === tasks.length, "Pipeline did not run every task");
    return { plan, wallMs: elapsed(), costs: Object.fromEntries(timings), actual };
  }
  return executor ? run(executor) : withProcesses((launch) => run((command) => launch(command)));
}
