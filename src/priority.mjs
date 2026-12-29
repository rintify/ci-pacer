import { execFileSync } from "node:child_process";
import { check, validId } from "./balance.mjs";

// Ordering hints can look at uncommitted edits. Never use this diff to skip work.
export function priorityPaths(base, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
  try {
    if (
      typeof base !== "string" ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(base) ||
      git("rev-parse", "--show-prefix").toString().trim()
    )
      return [];
    git("merge-base", "--is-ancestor", base, "HEAD");
    const tracked = git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "--",
    );
    const added = git("ls-files", "--others", "--exclude-standard", "-z", "--");
    return new TextDecoder("utf8", { fatal: true, ignoreBOM: true })
      .decode(Buffer.concat([tracked, added]))
      .split("\0")
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function focused(data, changes = priorityPaths) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.selected)) return data.selected;
  if (Array.isArray(data?.failed)) return data.failed;
  check(
    data?.version === 1 && Array.isArray(data.items) && data.base,
    "Expected an ID list, impact result, failure list or trace",
  );
  const paths = new Set(changes(data.base));
  return data.items
    .filter((t) => paths.has(t.id) || t.files.some((p) => paths.has(p)))
    .map((t) => t.id);
}

// Only permute within a lane. Hints never create tasks or filter the inventory.
export function prioritize(plan, { failed = [], focus = [] } = {}) {
  const red = new Set(failed.map(validId)),
    fast = new Set(focus.map(validId));
  const rank = (id) => (red.has(id) ? 0 : fast.has(id) ? 1 : 2);
  return {
    ...plan,
    lanes: plan.lanes.map((l) => ({ ...l, items: [...l.items].sort((a, b) => rank(a) - rank(b)) })),
  };
}
