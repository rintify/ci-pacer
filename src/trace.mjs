import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "./balance.mjs";
import { changes, impact } from "./impact.mjs";

function local(source) {
  const id = relative(process.cwd(), resolve(source)).replaceAll("\\", "/");
  if (
    !id ||
    isAbsolute(id) ||
    id === ".." ||
    id.startsWith("../") ||
    id.split("/").includes("node_modules") ||
    id.startsWith(".git/")
  )
    return;
  return id;
}

function read(path) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= 64 * 1024 * 1024, "Invalid or oversized coverage file");
  return readFileSync(path, "utf8");
}

// The mapping is conservative within a report: any observed file belongs to the
// test, even if the changed function itself wasn't exercised by the last version.
export function lcov(text) {
  const files = new Set();
  let file;
  for (const row of text.split(/\r?\n/u)) {
    if (row.startsWith("SF:")) {
      check(!file && row.length > 3, "Malformed LCOV record");
      file = row.slice(3);
    } else if (row === "end_of_record") {
      check(file, "Missing SF in LCOV");
      const id = local(file);
      if (id) files.add(id);
      file = undefined;
    }
  }
  check(!file && files.size, "Incomplete or unmapped LCOV");
  return [...files].sort();
}

function v8(dir) {
  const files = new Set();
  for (const name of readdirSync(dir).filter((n) => /^coverage-.*\.json$/u.test(n))) {
    const { result } = JSON.parse(read(join(dir, name)));
    for (const entry of result) {
      if (!entry.url?.startsWith("file:")) continue;
      const id = local(fileURLToPath(entry.url));
      if (id) files.add(id);
    }
  }
  check(files.size, "No local files in Node V8 coverage");
  return [...files].sort();
}

export function cleanHead() {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  check(changes(sha)?.length === 0, "Coverage training requires a clean Git root");
  return sha;
}

export async function traceOne(format, id, execute) {
  check(format === "node" || format === "lcov", "Expected --trace node or lcov");
  const dir = mkdtempSync(join(tmpdir(), "ci-pacer-"));
  try {
    const output = join(dir, "trace.info");
    const ms = await execute(
      [id],
      format === "node" ? { NODE_V8_COVERAGE: dir } : { CI_PACER_LCOV: output },
    );
    const files = format === "node" ? v8(dir) : lcov(read(output));
    return { ms, files };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Trace shards must be from the same green base. Historical observations are not
// proofs of non-dependence, so this mode is shadow-only unless explicitly enabled.
export function tracedImpact(ids, traces, base, paths) {
  const tasks = new Map();
  function full(reason) {
    return { selected: [...ids].sort(), skipped: [], reason, reasons: {} };
  }
  check(
    Array.isArray(ids) && ids.length && new Set(ids).size === ids.length,
    "Invalid task inventory",
  );
  for (const trace of traces) {
    if (trace?.version !== 1 || trace.base !== base || !Array.isArray(trace.items))
      return full("stale trace");
    for (const item of trace.items) {
      if (!item || tasks.has(item.id) || !Array.isArray(item.files) || !item.files.length)
        return full("ambiguous trace");
      tasks.set(item.id, { inputs: item.files });
    }
  }
  if (tasks.size !== ids.length || ids.some((id) => !tasks.has(id)))
    return full("incomplete trace");
  try {
    return impact(ids, { version: 1, tasks: Object.fromEntries(tasks) }, paths);
  } catch {
    return full("invalid trace");
  }
}
