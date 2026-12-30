import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import pkg from "../package.json" with { type: "json" };

const win = process.platform === "win32";
const work = mkdtempSync(join(tmpdir(), "ci pacer entry "));
const cwd = join(work, "git checkout");
const cache = join(work, "cache");
const temp = join(work, "temp");
const cli = readFileSync("dist/ci-pacer.mjs");
const expected = createHash("sha256").update(cli).digest("hex");
const suffix = win ? "ps1" : "sh";
const entry = resolve(`dist/ci-pacer.${suffix}`);
const env = {
  ...process.env,
  CI_PACER_OFFLINE: "1",
  CI_PACER_HISTORY: "0",
  CI_PACER_CACHE_DIR: cache,
  TMPDIR: temp,
  TEMP: temp,
  TMP: temp,
};
for (const key of [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_OUTPUT",
  "GITHUB_STEP_SUMMARY",
  "NODE_OPTIONS",
])
  delete env[key];
const shell = win
  ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  : "/bin/sh";
function call(file, args, error, pipe = false) {
  const result = spawnSync(
    shell,
    win ? ["-NoProfile", "-File", file, ...args] : [...(pipe ? ["-s", "--"] : [file]), ...args],
    {
      cwd,
      env,
      encoding: "utf8",
      input: pipe ? readFileSync(file) : undefined,
      timeout: 180000,
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  assert.deepEqual(
    readdirSync(temp).filter((p) => p.startsWith("ci-pacer")),
    [],
    "left a temporary runtime behind",
  );
  if (error) {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

try {
  mkdirSync(temp);
  mkdirSync(cwd);
  for (const ext of ["sh", "ps1"]) {
    const payload = readFileSync(`dist/ci-pacer.${ext}`, "utf8");
    const archive = payload.match(/^H4sI[A-Za-z0-9+/=\n]+(?=\n(?:PACER_END|'@)$)/m)?.[0];
    assert(archive);
    assert.deepEqual(gunzipSync(Buffer.from(archive, "base64")), cli);
    assert(payload.includes(expected));
    assert.equal(
      createHash("sha256").update(payload).digest("hex"),
      readFileSync(`dist/ci-pacer.${ext}.sha256`, "utf8").split(" ")[0],
    );
  }
  if (!win) {
    const syntax = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$errors=$null; $tokens=$null; $null=[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path dist/ci-pacer.ps1),[ref]$tokens,[ref]$errors); if($errors.Count){throw $errors[0]}",
      ],
      { encoding: "utf8" },
    );
    assert.equal(syntax.status, 0, syntax.stderr || String(syntax.error));
  }
  assert.equal(call(entry, ["--version"]), pkg.version);
  const tampered = join(work, `altered.${suffix}`);
  writeFileSync(tampered, readFileSync(entry, "utf8").replace(expected, "0".repeat(64)));
  call(tampered, [], /Bundle integrity check failed/);
  const pinned = process.argv.includes("--provision");
  let initial = entry;
  if (pinned) {
    env.PACER_TEST_RETRY = join(work, "network-fault.txt");
    if (win) {
      for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
      env.Path = `${env.SystemRoot}\\System32;${env.SystemRoot}`;
      initial = join(work, "retry.ps1");
      writeFileSync(
        initial,
        readFileSync(entry, "utf8").replace(
          "Invoke-WebRequest -Uri",
          `if ($attempt -eq 1) {
                          [IO.File]::WriteAllText($env:PACER_TEST_RETRY,'injected')
                          throw [Net.WebException]::new('test lookup',[Net.WebExceptionStatus]::NameResolutionFailure)
                        }
                        Invoke-WebRequest -Uri`,
        ),
      );
    } else {
      const bin = join(work, "minimal");
      mkdirSync(bin);
      for (const cmd of [
        "mktemp",
        "sha256sum",
        "shasum",
        "base64",
        "curl",
        "sleep",
        "gzip",
        "tar",
        "uname",
        "cut",
        "cp",
        "mv",
        "rm",
        "mkdir",
      ]) {
        const ref = spawnSync("/bin/sh", ["-c", `command -v ${cmd}`], { encoding: "utf8" });
        if (cmd === "curl") {
          assert.equal(ref.status, 0);
          env.PACER_TEST_CURL = ref.stdout.trim();
          writeFileSync(
            join(bin, cmd),
            '#!/bin/sh\nif [ ! -e "$PACER_TEST_RETRY" ]; then printf injected > "$PACER_TEST_RETRY"; exit 6; fi\nexec "$PACER_TEST_CURL" "$@"\n',
            { mode: 0o755 },
          );
        } else if (ref.status === 0) symlinkSync(ref.stdout.trim(), join(bin, cmd));
      }
      env.PATH = bin;
    }
    call(entry, ["--version"], /unavailable offline/);
    delete env.CI_PACER_OFFLINE;
  }
  const file = join(cwd, ".gitlab-ci.yml");
  const flow =
    "test:\n  script:\n    - python -m pip install -r requirements.txt\n    - python -m pytest -q\n";
  writeFileSync(file, flow);
  writeFileSync(join(cwd, "requirements.txt"), "pytest==9.0.2\n");
  const first = JSON.parse(call(initial, pinned ? ["--pinned"] : [], null, !win));
  if (pinned) assert.equal(readFileSync(env.PACER_TEST_RETRY, "utf8"), "injected");
  assert.equal(first.version, pkg.version);
  assert.match(readFileSync(file, "utf8"), /PIP_CACHE_DIR/);
  if (pinned) assert(first.engines.every((e) => e.state === "installed"));
  env.CI_PACER_OFFLINE = "1";
  assert.deepEqual(JSON.parse(call(entry, ["setup"])).changes, []);
  call(entry, ["uninstall"]);
  assert.equal(readFileSync(file, "utf8"), flow);
  assert(!existsSync(join(cwd, ".cipacer")));
  if (pinned) {
    const dir = join(cache, "ci-pacer", "node-v1");
    const archives = readdirSync(dir);
    assert.equal(archives.length, 1);
    writeFileSync(join(dir, archives[0]), "damaged");
    call(entry, ["--version"], /archive integrity check failed/);
  }
  console.log(
    "Verified bundled shell and PowerShell payloads, digest failures, setup, offline replay and undo",
    pinned ? "without Node or npm on PATH" : "with host runtime",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
