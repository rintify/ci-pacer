import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = mkdtempSync(join(tmpdir(), "pacer-timing-"));
const cli = fileURLToPath(new URL("../dist/ci-pacer.mjs", import.meta.url));
const file = join(root, ".github/workflows/verify.yml");
const fixture = `name: Verify
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: python -m pytest -q
`;

try {
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(file, fixture);
  writeFileSync(join(root, "requirements.txt"), "pytest\n");
  for (let i = 0; i < 3; i++)
    writeFileSync(join(root, `test_${i}.py`), `def test_${i}(): assert True\n`);
  const run = (cmd, args, offline = false) =>
    execFileSync(cmd, args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CI_PACER_OFFLINE: offline ? "1" : "0" },
    });
  const report = JSON.parse(run(process.execPath, [cli, "setup", "--pinned"]));
  assert.ok(report.engines.every((e) => e.state !== "deferred"));
  const steps = parse(readFileSync(file, "utf8")).jobs.test.steps;
  const cache = steps.find((s) => s.name === "CI Pacer timings");
  assert.ok(cache.with.path.endsWith("speed-*.json"));
  const call = steps.at(-1).run;
  const output =
    process.platform === "win32"
      ? run(
          process.execPath,
          [".cipacer/run.cjs", "boost", "--id", call.match(/--id ([a-f0-9]+)/)[1]],
          true,
        )
      : run("sh", ["-ec", call], true);
  assert.match(output, /3 passed/);
  const feedback = JSON.parse(output.slice(output.lastIndexOf("\n{\n"))).feedback;
  assert.ok(Number.isSafeInteger(feedback.previous));
  console.log("Real timing sample", JSON.stringify(feedback));
  run(process.execPath, [".cipacer/run.cjs", "uninstall"], true);
  assert.equal(readFileSync(file, "utf8"), fixture);
} finally {
  rmSync(root, { recursive: true, force: true });
}
