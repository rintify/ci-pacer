import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { check } from "../balance.mjs";
import { sum } from "../setup/files.mjs";
import nxLock from "./nx-lock.json" with { type: "json" };

export function npmCommand(args) {
  if (process.platform !== "win32") return ["npm", ...args];
  const cli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  check(existsSync(cli), "Cannot locate npm-cli.js");
  return [process.execPath, cli, ...args];
}
export function pnpmCommand(args) {
  if (process.platform !== "win32") return ["pnpm", ...args];
  const cli = join(dirname(process.execPath), "node_modules", "corepack", "dist", "pnpm.js");
  check(existsSync(cli), "Cannot locate the pnpm Corepack shim");
  return [process.execPath, cli, ...args];
}
export const nxVersion = nxLock.packages[""].dependencies.nx;
const lock = JSON.stringify(nxLock);
const main = "node_modules/nx/dist/bin/nx.js";

// npm ci validates every package against the release's integrity pins. Keep a
// separate local seal to detect accidental modification between invocations.
function tree(dir) {
  const hash = createHash("sha256");
  function visit(folder) {
    for (const file of readdirSync(folder).sort()) {
      const path = join(folder, file);
      const info = lstatSync(path);
      check(!info.isSymbolicLink(), "Unexpected symlink in installed Nx");
      if (info.isDirectory()) visit(path);
      else {
        check(
          info.isFile() && info.nlink === 1 && info.size < 200 * 1024 * 1024,
          "Unsafe Nx package file",
        );
        hash
          .update(relative(dir, path))
          .update("\0")
          .update(sum(readFileSync(path)))
          .update("\0");
      }
    }
  }
  visit(join(dir, "node_modules"));
  return hash.digest("hex");
}
function verify(dir) {
  check(
    lstatSync(dir).isDirectory() &&
      existsSync(join(dir, main)) &&
      readFileSync(join(dir, "seal"), "utf8") === tree(dir),
    "Modified Nx cache",
  );
}

export async function installNx(base, key, env) {
  const dir = join(base, `nx-${key}-${sum(lock)}`);
  const result = { name: "nx", version: nxVersion, path: join(dir, main) };
  if (lstatSync(dir, { throwIfNoEntry: false })) {
    verify(dir);
    return { ...result, state: "cached" };
  }
  check(env.CI_PACER_OFFLINE !== "1", "Nx is not available offline");
  const tmp = mkdtempSync(join(base, "nx-stage-"));
  try {
    writeFileSync(join(tmp, "package-lock.json"), lock);
    writeFileSync(
      join(tmp, "package.json"),
      JSON.stringify({ ...nxLock.packages[""], private: true }),
    );
    const [bin, ...args] = npmCommand([
      "ci",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      "--no-progress",
      "--include=optional",
      "--no-bin-links",
      "--fetch-retries=1",
      "--registry=https://registry.npmjs.org/",
      "--cache",
      join(base, "npm-cache"),
    ]);
    try {
      await promisify(execFile)(bin, args, { cwd: tmp, env, windowsHide: true, timeout: 120000 });
    } catch {
      throw Error("npm ci could not prepare the locked Nx distribution");
    }
    check(existsSync(join(tmp, main)), "Nx entry not found");
    writeFileSync(join(tmp, "seal"), tree(tmp));
    try {
      renameSync(tmp, dir);
    } catch (e) {
      if (!existsSync(dir)) throw e;
      verify(dir);
    }
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
  return { ...result, state: "installed" };
}
