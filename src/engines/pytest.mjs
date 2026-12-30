import { spawnSync } from "node:child_process";
import { delimiter } from "node:path";
import { check } from "../balance.mjs";
import { textFile } from "../setup/files.mjs";
import { provision } from "./provision.mjs";

// With --dist=loadfile starting more processes than test files cannot
// improve the schedule. This is only a concurrency hint, never a test list.
export function pytestWorkers(root, limit) {
  if (limit <= 1) return limit;
  try {
    const out = spawnSync(
      "git",
      ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--", "*.py"],
      {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        timeout: 1500,
      },
    );
    if (out.status !== 0) return limit;
    const files = out.stdout
      .split("\0")
      .filter((file) => /(?:^|\/)(?:test_[^/]*|[^/]+_test)\.py$/.test(file));
    return files.length ? Math.min(limit, files.length) : limit;
  } catch {
    return limit;
  }
}

export function pytestConfigured(root) {
  try {
    return [
      "pytest.ini",
      ".pytest.ini",
      "pyproject.toml",
      "setup.cfg",
      "tox.ini",
      "pytest.toml",
      ".pytest.toml",
    ].some((file) => /\baddopts\b/.test(textFile(root, file) ?? ""));
  } catch {
    return true;
  }
}

const probe = [
  "import sys",
  "import importlib.metadata as m",
  "if sys.version_info < (3, 9) or int(m.version('pytest').split('.')[0]) < 7: sys.exit(2)",
  "try: print(m.version('pytest-xdist'))",
  "except m.PackageNotFoundError: print('missing')",
].join("\n");

export async function pythonEnv(root, command, env = process.env) {
  check(
    !env.PYTEST_ADDOPTS &&
      !env.PYTEST_DISABLE_PLUGIN_AUTOLOAD &&
      !env.PYTEST_PLUGINS &&
      !pytestConfigured(root),
    "Kept existing pytest options",
  );
  const bin = command.startsWith("python3 ") ? "python3" : "python";
  const result = spawnSync(bin, ["-c", probe], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
  });
  check(result.status === 0, "Use Python 3.9+ and pytest 7+ for managed xdist");
  if (result.stdout.trim() !== "missing") {
    check(/^[3-9]\./.test(result.stdout.trim()), "Preserved existing xdist version");
    return {};
  }
  const wheels = await Promise.all(
    ["pytest-xdist", "execnet"].map((name) => provision(root, name, { env })),
  );
  // Both wheels are pure Python. zipimport and importlib.metadata can use
  // them directly. xdist workers inherit the same paths; no pip writes.
  return {
    PYTHONPATH: [...wheels.map((w) => w.path), env.PYTHONPATH].filter(Boolean).join(delimiter),
  };
}
