// The release tarball is deliberately independent from this development package.
// It has one executable, no dependencies, and no lifecycle scripts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };

const target = resolve("dist");
mkdirSync(target, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), "ci-pacer-pack-"));
try {
  const data = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    private: true,
    type: "module",
    bin: { "ci-pacer": "ci-pacer.mjs" },
    engines: pkg.engines,
    repository: { type: "git", url: "git+https://github.com/rintify/ci-pacer.git" },
  };
  writeFileSync(join(stage, "package.json"), `${JSON.stringify(data, null, 2)}\n`);
  copyFileSync(join(target, "ci-pacer.mjs"), join(stage, "ci-pacer.mjs"));
  copyFileSync("NOTICE.md", join(stage, "NOTICE.md"));
  chmodSync(join(stage, "ci-pacer.mjs"), 0o755);
  const npm = process.env.npm_execpath;
  if (!npm) throw Error("Use npm run bundle");
  const output = execFileSync(
    process.execPath,
    [npm, "pack", "--ignore-scripts", "--json", "--no-fund", "--no-audit"],
    { cwd: stage, encoding: "utf8", windowsHide: true },
  );
  const [info] = JSON.parse(output);
  if (info.files.length !== 3 || !info.filename.endsWith(".tgz"))
    throw Error("Unexpected npm contents");
  const bytes = readFileSync(join(stage, info.filename));
  const sha = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(target, "ci-pacer.tgz"), bytes);
  writeFileSync(join(target, "ci-pacer.tgz.sha256"), `${sha}  ci-pacer.tgz\n`);
  console.log(sha, "dist/ci-pacer.tgz");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
