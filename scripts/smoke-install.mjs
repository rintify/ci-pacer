import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pkg from "../package.json" with { type: "json" };

const cwd = mkdtempSync(join(tmpdir(), "pacer consumer "));
const cli = resolve("dist/ci-pacer.mjs");
const env = {
  ...process.env,
  CI_PACER_OFFLINE: "1",
  CI_PACER_CACHE_DIR: join(cwd, "cache"),
  npm_config_update_notifier: "false",
};
for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY"])
  delete env[key];
const opts = { cwd, env, windowsHide: true, encoding: "utf8" };
const run = (...args) => execFileSync(process.execPath, args, opts);
try {
  const flow = join(cwd, ".github/workflows");
  mkdirSync(flow, { recursive: true });
  const fixture =
    "name: Test\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - run: npm ci\n      - run: npm test\n";
  writeFileSync(join(flow, "test.yml"), fixture);
  writeFileSync(join(cwd, "package-lock.json"), "{}");
  writeFileSync(join(cwd, "package.json"), '{"private":true,"scripts":{"preinstall":"exit 1"}}');
  const url = pathToFileURL(resolve("dist/ci-pacer.tgz")).href;
  if (process.platform === "win32") {
    // Invoke npm through node on Windows instead of shelling out to npx.cmd.
    const npm =
      process.env.npm_execpath ?? join(process.execPath, "..", "node_modules/npm/bin/npm-cli.js");
    run(npm, "exec", "--yes", "--", url, "setup");
  } else execFileSync("npx", ["--yes", url, "setup"], opts);
  assert.ok(existsSync(join(flow, "ci-pacer.yml")));
  // The generated files live inside the consuming repository and may be
  // checked by its existing formatter. Run it against the installed bytes.
  writeFileSync(join(cwd, "biome.json"), readFileSync("biome.json"));
  run(
    resolve("node_modules/@biomejs/biome/bin/biome"),
    "check",
    "--diagnostic-level=error",
    ".cipacer",
    ".github/workflows/ci-pacer.yml",
  );
  assert.equal(run(".cipacer/run.cjs", "--version").trim(), pkg.version);
  assert.deepEqual(JSON.parse(run(cli, "init")).changes, []);
  const settings = '{"schema":1,"enabled":true,"updates":"pinned","custom":"my settings"}';
  writeFileSync(join(cwd, ".cipacer/config.json"), settings);
  assert.deepEqual(JSON.parse(run(".cipacer/run.cjs", "upgrade")).changes, []);
  assert.equal(readFileSync(join(cwd, ".cipacer/config.json"), "utf8"), settings);
  run(".cipacer/run.cjs", "uninstall");
  assert.equal(readFileSync(join(flow, "test.yml"), "utf8"), fixture);
  assert.equal(readFileSync(join(cwd, ".cipacer/config.json"), "utf8"), settings);
  console.log("Tarball install, repeat, offline engine, config retention and removal verified");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
