import { spawn } from "node:child_process";
import { statfsSync } from "node:fs";
import { availableParallelism, cpus, freemem, totalmem } from "node:os";
import { check } from "./balance.mjs";

function counters() {
  let total = 0,
    idle = 0;
  for (const { times } of cpus()) {
    total += times.user + times.sys + times.idle + times.nice + times.irq;
    idle += times.idle;
  }
  return { total, idle };
}

const percent = (used, total) => (total > 0 ? Math.round((1000 * used) / total) / 10 : null);
const mib = (n) => Math.round(n / 1048576);

// Measure the whole runner, including containers. Never collect argv, environment, or logs.
export async function profile(command, { path = ".", interval = 2000 } = {}) {
  check(
    Number.isInteger(interval) && interval >= 100 && interval <= 60000,
    "Expected a 100..60000 ms sampling interval",
  );
  const start = performance.now(),
    initial = counters();
  let minimumFree = freemem(),
    samples = 0,
    peakDisk = null,
    minSpace = null;
  function sample() {
    minimumFree = Math.min(minimumFree, freemem());
    samples++;
    try {
      const { blocks, bavail, bsize } = statfsSync(path);
      if (blocks > 0) {
        const used = percent(blocks - bavail, blocks);
        peakDisk = Math.max(peakDisk ?? 0, used);
        minSpace = Math.min(minSpace ?? Infinity, mib(bsize * bavail));
      }
    } catch {
      // The filesystem may have been unmounted. Preserve the command's exit status.
    }
  }
  sample();
  check(peakDisk !== null, "Cannot measure the specified filesystem");
  const child = spawn(command[0], command.slice(1), {
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  const timer = setInterval(sample, interval);
  let interrupted;
  const stop = (signal) => {
    interrupted = signal;
    child.kill(signal);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const outcome = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    sample();
    const end = counters();
    const elapsed = end.total - initial.total;
    return {
      exitCode: interrupted ? 1 : (outcome.code ?? 1),
      signal: interrupted ?? outcome.signal,
      wallMs: Math.round(performance.now() - start),
      samples,
      parallelism: availableParallelism(),
      cpuBusyPercent: percent(elapsed - (end.idle - initial.idle), elapsed),
      totalMemoryMiB: mib(totalmem()),
      minimumFreeMemoryMiB: mib(minimumFree),
      minimumAvailableDiskMiB: minSpace,
      peakDiskUsedPercent: peakDisk,
    };
  } finally {
    clearInterval(timer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
