import { execFileSync } from "node:child_process";
import { check, validId } from "./balance.mjs";

const plain = (value) => value && typeof value === "object" && !Array.isArray(value);
function literal(path) {
  validId(path);
  check(
    !/^(?:\/|[A-Za-z]:)|[\\*?[\]]|(?:^|\/)\.{1,2}(?:\/|$)|\/\//u.test(path),
    "Use repository-relative literal paths or directories with a trailing slash",
  );
  return path;
}
const matches = (path, rule) => (rule.endsWith("/") ? path.startsWith(rule) : path === rule);
const wide =
  /(^|\/)(?:\.github\/workflows\/|\.github\/actions\/|\.gitmodules$|\.gitattributes$|[^\x2f]*\.lock$|(?:pnpm-lock\.yaml|package-lock\.json|package\.json|go\.sum|go\.mod|pom\.xml|Cargo\.toml|pyproject\.toml|tsconfig\.json|Dockerfile|turbo\.json|nx\.json)$)/u;

function validate(config) {
  check(
    plain(config) &&
      config.version === 1 &&
      plain(config.tasks) &&
      Object.keys(config).every((k) => ["version", "tasks", "global"].includes(k)),
    "Invalid impact config",
  );
  check(config.global === undefined || Array.isArray(config.global), "Invalid global rules");
  (config.global ?? []).forEach(literal);
  const tasks = new Map(Object.entries(config.tasks));
  for (const [id, task] of tasks) {
    validId(id);
    check(
      plain(task) &&
        Object.keys(task).every((k) => ["inputs", "dependsOn", "always"].includes(k)) &&
        Array.isArray(task.inputs) &&
        (task.dependsOn === undefined || Array.isArray(task.dependsOn)) &&
        (task.always === undefined || typeof task.always === "boolean") &&
        (task.always || task.inputs.length || task.dependsOn?.length),
      `Invalid task: ${id}`,
    );
    task.inputs.forEach(literal);
    for (const dep of task.dependsOn ?? []) check(tasks.has(dep), `Missing dependency: ${dep}`);
  }
  const seen = new Set(),
    visiting = new Set();
  function visit(id) {
    if (seen.has(id)) return;
    check(!visiting.has(id), `Dependency cycle at ${id}`);
    visiting.add(id);
    for (const dep of tasks.get(id).dependsOn ?? []) visit(dep);
    visiting.delete(id);
    seen.add(id);
  }
  for (const id of tasks.keys()) visit(id);
  return tasks;
}

// A task represents a check. Its command must arrange any build prerequisites itself.
// Selection follows consumers, not the direction in which tasks are run.
export function impact(ids, config, changed, { global = [] } = {}) {
  check(
    Array.isArray(ids) && ids.length && new Set(ids.map(validId)).size === ids.length,
    "Expected a nonempty independent task inventory",
  );
  const tasks = validate(config);
  const all = [...ids].sort();
  const full = (reason) => ({ selected: all, skipped: [], reason, reasons: {} });
  if (tasks.size !== all.length || all.some((id) => !tasks.has(id)))
    return full("inventory mismatch");
  if (!Array.isArray(changed) || !changed.length) return full("unknown or empty diff");
  const reasons = new Map();
  for (const [id, t] of tasks) if (t.always) reasons.set(id, "always");
  for (const path of [...new Set(changed)].sort()) {
    try {
      literal(path);
    } catch {
      return full("unsupported path");
    }
    if (
      wide.test(path) ||
      [...(config.global ?? []), ...global].some((rule) => matches(path, rule))
    )
      return full(`global input: ${path}`);
    let found = false;
    for (const [id, t] of tasks)
      if (t.inputs.some((rule) => matches(path, rule))) {
        found = true;
        if (!reasons.has(id)) reasons.set(id, `changed: ${path}`);
      }
    if (!found) return full(`unowned input: ${path}`);
  }
  const consumers = new Map(all.map((id) => [id, []]));
  for (const [id, t] of tasks) for (const dep of t.dependsOn ?? []) consumers.get(dep).push(id);
  for (const id of reasons.keys())
    for (const consumer of consumers.get(id)) {
      if (!reasons.has(consumer)) reasons.set(consumer, `depends on: ${id}`);
    }
  return {
    selected: all.filter((id) => reasons.has(id)),
    skipped: all.filter((id) => !reasons.has(id)),
    reason: "declared inputs",
    reasons: Object.fromEntries(reasons),
  };
}

export function changes(base, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
  // No shell, no branch or revision expressions. Compare a known ancestor with a clean HEAD.
  try {
    check(
      typeof base === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(base),
      "Expected a full base SHA",
    );
    if (
      git("rev-parse", "--show-prefix").toString().trim() ||
      git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none")
        .length
    )
      return null;
    git("merge-base", "--is-ancestor", base, "HEAD");
    const data = git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=none",
      "--name-only",
      "-z",
      base,
      "HEAD",
      "--",
    );
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(data)
      .split("\0")
      .filter(Boolean);
  } catch {
    return null;
  }
}

export function shadow(result, failed) {
  const inventory = new Set([...result.selected, ...result.skipped]);
  check(Array.isArray(failed) && failed.every((id) => inventory.has(id)), "Unmapped failure ID");
  const omitted = new Set(result.skipped);
  return [...new Set(failed.filter((id) => omitted.has(id)))].sort();
}
