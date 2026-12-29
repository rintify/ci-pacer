import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check } from "../balance.mjs";
import { junit } from "../junit.mjs";

// Only the explicit --benchmark-tests mode invokes project code. Use fresh
// reports and compare complete test identities, not just counts or exit codes.
export function timed(root, command, framework, extra = {}) {
  const temp = mkdtempSync(join(tmpdir(), "pacer-trial-"));
  try {
    const file = join(temp, "result.xml");
    const [bin, ...args] = command.split(" ");
    check(["pytest", "python", "python3", "ctest"].includes(bin), "Unsupported test executable");
    if (framework === "pytest") args.push("--junitxml", file);
    else args.push("--output-junit", file);
    const start = performance.now();
    const result = spawnSync(bin, args, {
      cwd: root,
      env: { ...process.env, ...extra },
      timeout: 900000,
      stdio: ["ignore", 2, 2],
      windowsHide: true,
    });
    const elapsed = Math.round(performance.now() - start);
    check(!result.error && result.status === 0, "Test command failed or timed out");
    const report = junit(readFileSync(file, "utf8"), "name", { strict: true, identities: true });
    return { elapsed, ids: report.ids };
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

export function trial(root, cmd, after, framework, measure = timed) {
  const result = { command: cmd, after, originalMs: [], parallelMs: [], adopted: false };
  if (!["pytest", "ctest"].includes(framework))
    return { ...result, reason: "No supported inventory report" };
  let reference;
  try {
    for (const native of [false, true, true, false]) {
      const { elapsed, ids } = measure(root, native ? after : cmd, framework);
      reference ??= ids;
      check(ids.length > 0 && isDeepStrictEqual(ids, reference), "Different test IDs");
      (native ? result.parallelMs : result.originalMs).push(elapsed);
    }
    result.tests = reference.length;
    result.adopted = Math.max(...result.parallelMs) <= Math.min(...result.originalMs) * 0.9;
    result.reason = result.adopted ? "Both trials at least 10% faster" : "No consistent speedup";
  } catch (error) {
    result.reason = error.message;
  }
  return result;
}
