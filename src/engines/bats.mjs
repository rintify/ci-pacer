import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { unpackTar } from "modern-tar";
import { check } from "../balance.mjs";
import { locate, sum } from "../setup/files.mjs";
import { provision } from "./provision.mjs";
import pins from "./tools.json" with { type: "json" };

const safe = /^\/[a-zA-Z0-9_./+-]+$/;
function filesIn(root, dir) {
  try {
    const folder = locate(root, dir, true);
    if (!existsSync(folder)) return [];
    const entries = readdirSync(folder, { withFileTypes: true }).filter((f) =>
      f.name.endsWith(".bats"),
    );
    if (entries.some((f) => !f.isFile() || !/^[\w][\w.+-]*\.bats$/.test(f.name))) return null;
    return entries.map((f) => `${dir}/${f.name}`).sort();
  } catch {
    return null;
  }
}

// Generate a root job only for a complete, unambiguous checked-in suite.
export function batsDirectory(root, tracked = false) {
  const dirs = ["tests", "test"].map((dir) => [dir, filesIn(root, dir)]);
  if (dirs.some(([, files]) => !files)) return;
  const selected = dirs.filter(([, files]) => files.length > 0);
  if (selected.length !== 1) return;
  const [dir, files] = selected[0];
  if (!tracked) return dir;
  try {
    const records = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "ls-files", "--stage", "-z", "--", `${dir}/*.bats`],
      {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
        stdio: "pipe",
        timeout: 4000,
      },
    )
      .split("\0")
      .filter(Boolean);
    if (
      records.length === files.length &&
      records.every(
        (r, i) => /^100(?:644|755) [a-f0-9]+ 0\t/.test(r) && r.endsWith(`\t${files[i]}`),
      )
    )
      return dir;
  } catch {}
}

// Only materialize the interpreter, its support scripts and its license.
// No lifecycle scripts, install.sh, distribution links or global PATH edits.
async function extract(root) {
  const { path } = await provision(root, "bats");
  const archive = readFileSync(path);
  check(sum(archive) === pins.bats.sha256, "Bats archive changed");
  const entries = await unpackTar(gunzipSync(archive, { maxOutputLength: 4 * 1024 * 1024 }));
  const temp = mkdtempSync(join(dirname(path), "bats-run-"));
  const close = () => rmSync(temp, { recursive: true, force: true });
  try {
    for (const entry of entries) {
      const match =
        /^package\/(bin\/bats|lib(?:exec)?\/bats-core\/[a-z][a-z_.-]+|LICENSE\.md)$/.exec(
          entry.header.name,
        );
      if (!match) continue;
      const file = join(temp, match[1]);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, entry.data, { flag: "wx", mode: 0o700 });
    }
    const bin = join(temp, "bin", "bats");
    check(
      existsSync(bin) && existsSync(join(temp, "libexec", "bats-core", "bats-exec-suite")),
      "Incomplete Bats runtime",
    );
    return { bin, close };
  } catch (e) {
    close();
    throw e;
  }
}
export async function batsPlan(root, command, count, existing) {
  if (!["linux", "darwin"].includes(process.platform)) return null;
  const dir = command[1].replace(/\/$/, "");
  const files = filesIn(root, dir);
  let jobs = Math.min(count, files?.length ?? 1);
  // Rush substitutes paths in the commands supplied by Bats. Never interpolate
  // an ambiguous checkout, test filename or temporary directory in that shell.
  if (
    !safe.test(root) ||
    !safe.test(tmpdir()) ||
    Object.keys(process.env).some((k) =>
      /^(BATS_(?:NUMBER_OF_PARALLEL_JOBS|PARALLEL_BINARY_NAME|NO_PARALLELIZE_|ROOT|LIBDIR|TMPDIR)|RUSH_)/.test(
        k,
      ),
    )
  )
    jobs = 1;
  const local =
    existing &&
    spawnSync("/bin/sh", ["-c", "command -v bats"], { cwd: root, stdio: "ignore", timeout: 3000 })
      .status === 0;
  if (local) {
    if (jobs < 2) return null;
    const usage = spawnSync("bats", ["--help"], { cwd: root, encoding: "utf8", timeout: 3000 });
    if (
      usage.status !== 0 ||
      !usage.stdout?.includes("--parallel-binary-name") ||
      !usage.stdout.includes("--no-parallelize-within-files")
    )
      return null;
  }
  const runtime = local ? { bin: "bats" } : await extract(root);
  const plan = {
    command: [runtime.bin, command[1]],
    cwd: root,
    env: {},
    close: runtime.close,
    jobs: 1,
  };
  if (jobs > 1) {
    try {
      const runner = await provision(root, "rush");
      plan.command.push(
        "--jobs",
        String(jobs),
        "--parallel-binary-name",
        runner.path,
        "--no-parallelize-within-files",
      );
      plan.jobs = jobs;
    } catch {
      console.error("CI Pacer: Rush unavailable. Running Bats sequentially.");
    }
  }
  return plan;
}
