import { spawn } from "node:child_process";
import { check } from "./balance.mjs";
import { parallelLane } from "./parallel.mjs";
import { filters } from "./playwright.mjs";
import { cleanHead, traceOne } from "./trace.mjs";

export async function queue(items, jobs, task) {
  check(Number.isInteger(jobs) && jobs >= 1 && jobs <= 64, "Expected 1..64 local workers");
  const results = [];
  let cursor = 0,
    failure;
  async function worker() {
    while (!failure && cursor < items.length) {
      const i = cursor++;
      try {
        results[i] = await task(items[i]);
      } catch (error) {
        failure ??= error ?? new Error("Task failed");
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, worker));
  if (failure) throw failure;
  return results;
}

export async function withProcesses(body) {
  const active = new Set();
  let stopped;
  function stop(signal) {
    stopped = signal;
    for (const child of active) child.kill(signal);
  }
  function launch(command, extra = {}, cwd) {
    check(!stopped, "Interrupted");
    const start = performance.now();
    return new Promise((resolve, reject) => {
      const child = spawn(command[0], command.slice(1), {
        cwd,
        env: { ...process.env, ...extra },
        stdio: ["ignore", "inherit", "inherit"],
        shell: false,
        windowsHide: true,
      });
      active.add(child);
      child.once("error", reject);
      child.once("close", (status, signal) => {
        active.delete(child);
        if (status === 0 && !stopped) resolve(Math.max(1, Math.round(performance.now() - start)));
        else
          reject(
            Object.assign(new Error(`Command failed: ${signal ?? stopped ?? status}`), {
              exitCode: status || 1,
            }),
          );
      });
    });
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    return await body(launch, () => stopped);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export function assertArguments(args) {
  check(
    args.every((arg) => !arg.startsWith("-") && !arg.startsWith("@")),
    "Refusing option/response-file-like task ID",
  );
}

export async function executeLane(o, plan, command) {
  const lane = o.lane === "auto" ? parallelLane(plan.lanes.length) : Number(o.lane);
  check(Number.isInteger(lane) && lane > 0 && lane <= plan.lanes.length, "Invalid lane");
  const { items } = plan.lanes[lane - 1];
  const batches = o["batch-size"] !== undefined;
  const limit = Number(o["batch-size"]);
  check(
    !batches || (Number.isInteger(limit) && limit >= 1 && limit <= 1000000),
    "Invalid batch size",
  );
  check([o.each, o.playwright, batches].filter(Boolean).length <= 1, "Choose one invocation mode");
  check(!(o.record || o.emit) || o.each, "--record and --emit require --each");
  check(o.jobs === undefined || o.each || batches, "--jobs requires --each or --batch-size");
  check(
    (!o.map && !o.trace) || (o.each && o.trace && o.map?.length === 1),
    "Trace requires --each --trace node|lcov --map <path>",
  );
  const trace = o.trace && { version: 1, base: cleanHead(), items: [] };
  const start = performance.now();
  return withProcesses(async (launch, interrupted) => {
    function execute(args, extra) {
      assertArguments(args);
      return launch([...command, ...args], extra);
    }
    let costs;
    if (o.each) {
      const failed = [];
      const results = await queue(items, Number(o.jobs ?? 1), async (id) => {
        try {
          const observation = trace
            ? await traceOne(o.trace, id, execute)
            : { ms: await execute([id]) };
          return { id, ...observation };
        } catch (error) {
          if (error.exitCode && !interrupted()) failed.push(id);
          error.failed = failed;
          throw error;
        }
      });
      costs = Object.fromEntries(results.map((r) => [r.id, r.ms]));
      if (trace) {
        check(cleanHead() === trace.base, "Worktree changed while tracing");
        trace.items = results.map(({ id, files }) => ({ id, files }));
      }
    } else if (batches) {
      const groups = [];
      for (let i = 0; i < items.length; i += limit) groups.push(items.slice(i, i + limit));
      await queue(groups, Number(o.jobs ?? 1), (args) => execute(args));
    } else {
      await execute(o.playwright ? [filters(plan.lanes)[lane - 1]] : items);
    }
    return {
      trace,
      costs,
      result: {
        lane,
        items: items.length,
        success: true,
        wallMs: Math.round(performance.now() - start),
      },
    };
  });
}
