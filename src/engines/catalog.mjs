import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sum, textFile } from "../setup/files.mjs";

const scripts = [
  "lint",
  "typecheck",
  "type-check",
  "check:types",
  "format:check",
  "test:unit",
  "test",
];
const scriptPattern = "(?:lint|typecheck|type-check|check:types|format:check|test:unit|test)";
const single = new RegExp(`^npm (?:run ${scriptPattern}|test)$`);
const workspace = new RegExp(
  `^npm (?:run ${scriptPattern}|test) (?:--workspaces --if-present|--if-present --workspaces)$`,
);
const py = /^(?:python3? -m )?pytest(?: -(?:q|v|vv))?(?: tests?\/?)?$/;
const native =
  /^(?:go (?:test|vet) \.\/\.\.\.|cargo (?:test|check|clippy|fmt --check)|dotnet (?:test|build)|swift test|(?:mvn|\.\/mvnw) (?:-B )?test|(?:\.\/gradlew|gradle) (?:test|check)|ctest(?: --test-dir (?:build|out|\.))?(?: --output-on-failure)?|ruff (?:check|format --check) \.|mypy \.)$/;

export function analyzeLine(command) {
  if (typeof command !== "string" || command.length > 240 || /[\r\n]/.test(command)) return;
  if (py.test(command)) return { engine: "pytest-xdist", commands: [command] };
  if (workspace.test(command)) return { engine: "turbo", workspace: true, commands: [command] };
  const commands = command.split(" && ");
  if (new Set(commands).size !== commands.length || commands.length > 6) return;
  if (
    commands.every((cmd) => single.test(cmd)) &&
    new Set(commands.map(scriptName)).size === commands.length
  )
    return { engine: "turbo", commands };
  if (commands.every((cmd) => native.test(cmd))) return { engine: "moon", commands };
}
export const scriptName = (cmd) => (cmd.split(" ")[1] === "test" ? "test" : cmd.split(" ")[2]);
export const hookId = (cmd, count) => sum(`${count}\n${cmd}`).slice(0, 24);
export function wrapper(cmd, count) {
  return `if test -f .cipacer/run.cjs && command -v node >/dev/null 2>&1; then node .cipacer/run.cjs boost --id ${hookId(cmd, count)}; else ${cmd}; fi`;
}

export function manifest(root) {
  try {
    const m = JSON.parse((textFile(root, "package.json") ?? "{}").replace(/^\uFEFF/u, ""));
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}
export function projectInfo(root) {
  const pkg = manifest(root);
  const has = (f) => existsSync(join(root, f));
  const locked = has("package-lock.json") || has("npm-shrinkwrap.json");
  const nativeTurbo = has("turbo.json") || has("turbo.jsonc") || has("nx.json");
  const manager =
    ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"].some(has) ||
    (pkg.packageManager && !/^npm@/.test(pkg.packageManager))
      ? null
      : "npm";
  const npm = Boolean(locked && manager && !nativeTurbo);
  const available = scripts.filter(
    (k) =>
      typeof pkg.scripts?.[k] === "string" &&
      pkg.scripts[k].trim() &&
      !/\b(?:turbo|nx|moon|ci-pacer|\.cipacer)\b|no test specified/i.test(pkg.scripts[k]),
  );
  const checks = [];
  if (manager && available.length) {
    for (const k of available) {
      if (k === "test:unit" && available.includes("test")) continue;
      checks.push({ id: `npm-${k.replaceAll(":", "-")}`, command: `npm run ${k}` });
    }
  }
  const python = [
    "pytest.ini",
    "pytest.toml",
    "pyproject.toml",
    "setup.cfg",
    "requirements.txt",
    "tox.ini",
    "uv.lock",
    "setup.py",
  ].some(has);
  if (
    python &&
    (has("tests") ||
      has("test") ||
      has("pytest.ini") ||
      has("pytest.toml") ||
      readdirSync(root).some((n) => /^test_.+\.py$/.test(n)))
  )
    checks.push({ id: "pytest", command: "python -m pytest" });
  if (has("go.mod"))
    checks.push(
      { id: "go-vet", command: "go vet ./..." },
      { id: "go-test", command: "go test ./..." },
    );
  if (has("Cargo.toml")) checks.push({ id: "rust-test", command: "cargo test" });
  if (has("Package.swift")) checks.push({ id: "swift-test", command: "swift test" });
  if (has("pom.xml"))
    checks.push({ id: "maven-test", command: has("mvnw") ? "./mvnw -B test" : "mvn -B test" });
  if (has("build.gradle") || has("build.gradle.kts"))
    checks.push({
      id: "gradle-check",
      command: has("gradlew") ? "./gradlew check" : "gradle check",
    });
  const engines = new Set();
  if (npm) engines.add("turbo");
  if (python) engines.add("pytest-xdist");
  if (
    !engines.size ||
    checks.some(({ command }) => analyzeLine(command)?.engine === "moon") ||
    new Set(checks.map(({ command }) => analyzeLine(command)?.engine)).size > 1 ||
    (!npm && available.length)
  )
    engines.add("moon");
  return { npm, available, workspace: Boolean(pkg.workspaces), checks, engines: [...engines] };
}
export function eligible(line, project) {
  if (line.engine === "turbo") {
    if (!project.npm) return false;
    if (line.workspace) return project.workspace;
    return (
      !project.workspace &&
      line.commands.length > 1 &&
      line.commands.every((cmd) => project.available.includes(scriptName(cmd)))
    );
  }
  if (line.engine === "moon") {
    // Only group independent checks. Never reorder a build before its tests.
    return (
      line.commands.length > 1 &&
      line.commands.every((cmd) => /^(?:go |ruff |mypy |cargo (?:fmt|clippy))/.test(cmd))
    );
  }
  return true;
}
