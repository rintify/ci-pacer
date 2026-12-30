import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createSample, existing, samples } from "./stack-fixtures.mjs";

const runImages = process.argv.includes("--docker");
const validate = process.env.GITLAB_CI_LOCAL ? resolve(process.env.GITLAB_CI_LOCAL) : undefined;
const cli = fileURLToPath(new URL("../dist/ci-pacer.mjs", import.meta.url));
const stacks = [
  "bats",
  "mixed",
  "pip",
  "pnpm",
  "yarn",
  "maven",
  "ruby",
  "dart",
  "nested",
  "custom",
  "workspace-npm",
  "workspace-pnpm",
  "workspace-pnpm-light",
];
samples.pip = Object.fromEntries(
  Object.entries(samples["existing-pip"]).filter(([name]) => name !== existing),
);
const requested = process.argv.slice(2).filter((s) => !s.startsWith("--"));
let errors = 0;
for (const id of requested.length ? requested : stacks) {
  assert.ok(stacks.includes(id));
  const root = mkdtempSync(join(tmpdir(), "gitlab-check-"));
  try {
    createSample(root, id);
    const run = (bin, args, opts = {}) =>
      execFileSync(bin, args, {
        cwd: root,
        encoding: "utf8",
        timeout: 180000,
        stdio: "pipe",
        ...opts,
      });
    run("git", ["remote", "set-url", "origin", "git@gitlab.com:example/team/sample.git"]);
    run("git", [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "test fixture",
    ]);
    const entry = (command) =>
      JSON.parse(
        run(process.execPath, [cli, command], { env: { ...process.env, CI_PACER_OFFLINE: "1" } }),
      );
    const result = entry("setup");
    assert.equal(result.gitlabChecks, true, JSON.stringify(result.warnings));
    const path = join(root, ".gitlab-ci.yml");
    const data = parse(readFileSync(path, "utf8"));
    assert.deepEqual(entry("setup").changes, []);
    assert.deepEqual(entry("status").lanes, result.lanes);
    if (validate) {
      const listed = run(process.execPath, [validate, "--list", "--no-color"]);
      for (const lane of result.lanes) assert.ok(listed.includes(`check-${lane}`), listed);
    }
    for (const lane of result.lanes) {
      const spec = data[`check-${lane}`];
      assert.match(spec.image.name, /@sha256:[a-f0-9]{64}$/);
      assert.ok(spec.script.length);
      if (runImages) {
        const env = Object.entries(spec.variables ?? {}).flatMap(([k, v]) => [
          "-e",
          `${k}=${v.replaceAll("$CI_PROJECT_DIR", "/tmp/project")}`,
        ]);
        const script = ["cp -R /sample /tmp/project", "cd /tmp/project", ...spec.script].join("\n");
        const logs = run(
          "docker",
          [
            "run",
            "--rm",
            "--mount",
            `type=bind,source=${root},target=/sample,readonly`,
            "-e",
            "CI_PROJECT_DIR=/tmp/project",
            "-e",
            "CI=true",
            "-e",
            "CI_PACER_CACHE_DIR=/tmp/tools",
            ...env,
            "--entrypoint",
            "sh",
            spec.image.name,
            "-ec",
            script,
          ],
          { maxBuffer: 8 * 1024 * 1024 },
        );
        const marker = logs
          .split(/\r?\n/)
          .filter((l) => /passed|Verified |BUILD SUCCESS|^ok\s|test result: ok/i.test(l))
          .at(0);
        assert.ok(marker, `No test receipt for ${lane}`);
        if (id === "bats") {
          assert.match(logs, /^ok 1 addition$/m);
          assert.match(logs, /^ok 2 product$/m);
          assert.match(logs, /"engine": "bats"/);
        }
        if (id.startsWith("workspace-")) {
          assert.match(logs, /Verified workspace one/);
          assert.match(logs, /Verified workspace two/);
          assert.match(logs, id.endsWith("-light") ? /"engine": "pnpm"/ : /"engine": "nx"/);
        }
        console.log(lane, marker.slice(-115));
      }
    }
    entry("uninstall");
    assert.ok(!existsSync(path));
    assert.equal(run("git", ["diff", "--name-only"]), "");
    console.log(id, "verified", result.lanes.join(","), validate ? "with gitlab-ci-local" : "");
  } catch (error) {
    console.error(id, String(error.stderr ?? error.message).slice(-950));
    errors++;
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}
assert.equal(errors, 0, "GitLab verification failed");
