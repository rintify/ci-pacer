import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const folder = mkdtempSync(join(tmpdir(), "pacer-python-"));
const cli = fileURLToPath(new URL("../dist/ci-pacer.mjs", import.meta.url));
const original = `image: python:3.11-slim
verify:
  script:
    - python -m pytest -q tests
`;
const file = join(folder, ".gitlab-ci.yml");
const command = (arg) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, arg], {
      cwd: folder,
      encoding: "utf8",
      env: { ...process.env, CI_PACER_OFFLINE: "1" },
    }),
  );
try {
  writeFileSync(file, original);
  writeFileSync(join(folder, "requirements.txt"), "pytest==9.0.2\n");
  assert.equal(command("setup").accelerated[0].engine, "pytest-xdist");
  assert.deepEqual(command("setup").changes, []);
  const script = parse(readFileSync(file, "utf8")).verify.script.find((s) =>
    s.includes("boost --id"),
  );
  assert.match(script, /py-run\.py/);
  writeFileSync(join(folder, "command.txt"), script);
  const test = fileURLToPath(new URL("./verify-python.py", import.meta.url));
  if (process.argv.includes("--docker")) {
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--mount",
        `type=bind,source=${folder},target=/app,readonly`,
        "--mount",
        `type=bind,source=${test},target=/check.py,readonly`,
        "python:3.11-slim",
        "sh",
        "-ec",
        "python -m venv /tmp/pytest && export PATH=/tmp/pytest/bin:$PATH && python -m pip install -q --disable-pip-version-check pytest==9.0.2 && cd /tmp && cp -r /app sample && cd sample && python /check.py",
      ],
      { stdio: "inherit" },
    );
  } else {
    // Restrict the child PATH to a Python venv, just like a Python-only CI image.
    const python = execFileSync("python", ["-c", "import sys;print(sys.executable)"], {
      encoding: "utf8",
    }).trim();
    execFileSync(python, [test], {
      cwd: folder,
      env: { ...process.env, PATH: dirname(python) },
      stdio: "inherit",
    });
  }
  command("uninstall");
  assert.equal(readFileSync(file, "utf8"), original);
  console.log("GitLab job restored exactly");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
