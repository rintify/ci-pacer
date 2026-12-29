import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { check } from "../balance.mjs";

export const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const normalized = (s) => s.replaceAll("\r\n", "\n");
export const textHash = (bytes) => sum(normalized(bytes.toString("utf8")));
export function rootDir(path) {
  let root = realpathSync(resolve(path ?? "."));
  if (!path) {
    try {
      root = realpathSync(
        execFileSync("git", ["rev-parse", "--show-toplevel"], {
          cwd: root,
          encoding: "utf8",
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }).trimEnd(),
      );
    } catch {}
  }
  check(lstatSync(root).isDirectory() && dirname(root) !== root, "Choose a project directory");
  return root;
}
export function locate(root, relative, directory = false) {
  check(
    typeof relative === "string" && !isAbsolute(relative) && !/[\\:\p{Cc}]/u.test(relative),
    "Invalid project path",
  );
  let path = root;
  const parts = relative.split("/");
  for (const [i, part] of parts.entries()) {
    check(part !== "." && part !== ".." && part && !/^\.git$/iu.test(part), "Invalid project path");
    path = join(path, part);
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (!s) continue;
    check(
      !s.isSymbolicLink() &&
        (directory || i < parts.length - 1 ? s.isDirectory() : s.isFile() && s.nlink === 1),
      `Unsafe project path: ${relative}`,
    );
  }
  return path;
}
export function read(root, name, max = 2 * 1024 * 1024) {
  const path = locate(root, name);
  if (!existsSync(path)) return null;
  check(lstatSync(path).size <= max, `Project file too large: ${name}`);
  return readFileSync(path);
}
export function textFile(root, name) {
  const bytes = read(root, name);
  return bytes === null
    ? null
    : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
export function listed(root, name) {
  const path = locate(root, name, true);
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => e.isFile() && !/[\p{Cc}\\:]/u.test(e.name))
    .map((e) => e.name)
    .sort();
}
const equal = (a, b) =>
  a === b || (a != null && b != null && Buffer.from(a).equals(Buffer.from(b)));
export function edit(path, before, after) {
  return {
    path,
    before: before == null ? null : Buffer.from(before),
    after: after == null ? null : Buffer.from(after),
  };
}
function replace(root, { path: relative, before, after }) {
  const path = locate(root, relative);
  check(equal(read(root, relative), before), `File changed while planning: ${relative}`);
  if (after === null) {
    rmSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  locate(root, relative);
  if (before === null) {
    writeFileSync(path, after, { flag: "wx" });
    return;
  }
  const mode = lstatSync(path).mode & 0o777;
  const stage = join(dirname(path), `.pacer-${randomUUID()}.tmp`);
  try {
    writeFileSync(stage, after, { flag: "wx", mode });
    chmodSync(stage, mode);
    check(equal(read(root, relative), before), `Concurrent edit: ${relative}`);
    renameSync(stage, path);
  } finally {
    rmSync(stage, { force: true });
  }
}

// Plan every edit before writing anything. Refuse concurrent edits. Roll back
// only the bytes we just wrote, never an intervening third-party change.
export function commitFiles(root, changes, { dryRun = false, write = replace } = {}) {
  const unique = new Set();
  const pending = changes.filter((e) => !equal(e.before, e.after));
  for (const entry of pending) {
    const key = entry.path.toLowerCase();
    check(!unique.has(key), `Duplicate project path: ${entry.path}`);
    unique.add(key);
    check(
      equal(read(root, entry.path), entry.before),
      `File changed while planning: ${entry.path}`,
    );
  }
  if (!dryRun && pending.length) {
    const committed = [];
    try {
      for (const item of pending) {
        write(root, item);
        committed.push(item);
      }
    } catch (error) {
      const conflicts = [];
      for (const { path, before, after } of committed.reverse()) {
        try {
          replace(root, edit(path, after, before));
        } catch {
          conflicts.push(path);
        }
      }
      if (conflicts.length)
        throw Error(`Concurrent edits during rollback: ${conflicts.join(", ")}`);
      throw error;
    }
  }
  return pending.map(({ path, before, after }) => ({
    path,
    action: after === null ? "remove" : before === null ? "create" : "modify",
  }));
}

export function cleanManagedDir(root) {
  try {
    const dir = locate(root, ".cipacer", true);
    if (!readdirSync(dir).length) rmdirSync(dir);
  } catch {}
}
