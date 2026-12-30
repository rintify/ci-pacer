import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { locate, sum, textFile } from "../setup/files.mjs";
import { batsDirectory } from "./bats.mjs";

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
const nxCmd = new RegExp(
  `^(?:npx )?nx run-many (?:-t |--target=)(${scriptPattern}(?: ${scriptPattern}){0,5})$`,
);
const turboCmd = new RegExp(`^(?:npx )?turbo run (${scriptPattern}(?: ${scriptPattern}){0,5})$`);
const py = /^(?:python3? -m )?pytest(?: -(?:q|v|vv))?(?: tests?\/?)?$/;
const native =
  /^(?:go (?:test|vet) \.\/\.\.\.|cargo (?:test|check|clippy|fmt --check)|dotnet (?:test|build)|swift test|(?:mvn|\.\/mvnw) (?:-B )?test|(?:\.\/gradlew|gradle) (?:test|check)|ctest(?: --test-dir (?:build|out|\.))?(?: --output-on-failure)?|ruff (?:check|format --check) \.|mypy \.)$/;

export function analyzeLine(command) {
  if (typeof command !== "string" || command.length > 240 || /[\r\n]/.test(command)) return;
  const turbo = turboCmd.exec(command);
  if (turbo)
    return { engine: "turbo", native: true, targets: turbo[1].split(" "), commands: [command] };
  const nx = nxCmd.exec(command);
  if (nx) return { engine: "nx", commands: [command], targets: nx[1].split(" ") };
  if (py.test(command)) return { engine: "pytest-xdist", commands: [command] };
  if (/^bats tests?\/?$/.test(command)) return { engine: "bats", commands: [command] };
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
export function wrapper(cmd, count, python = false, shell = false) {
  if (shell)
    return `if test -f .cipacer/run.sh; then sh .cipacer/run.sh boost --id ${hookId(cmd, count)}; else ${cmd}; fi`;
  const bin = cmd.startsWith("python ") ? "python" : "python3";
  const fallback =
    python && py.test(cmd)
      ? ` elif test -f .cipacer/py-run.py && command -v ${bin} >/dev/null 2>&1; then ${bin} -I .cipacer/py-run.py ${count} ${cmd};`
      : "";
  return `if test -f .cipacer/run.cjs && command -v node >/dev/null 2>&1; then node .cipacer/run.cjs boost --id ${hookId(cmd, count)};${fallback} else ${cmd}; fi`;
}

export function manifest(root) {
  try {
    const m = JSON.parse((textFile(root, "package.json") ?? "{}").replace(/^\uFEFF/u, ""));
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}
function workspaceTasks(root, workspaces) {
  const groups = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  if (!Array.isArray(groups) || groups.length > 64) return [];
  const tasks = [];
  const visited = new Set();
  for (const group of groups) {
    const m = typeof group === "string" && /^([a-zA-Z0-9_-]+)\/\*$/.exec(group);
    if (!m) return [];
    try {
      const folder = locate(root, m[1], true);
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
          continue;
        const path = locate(root, `${m[1]}/${entry.name}`, true);
        if (visited.has(path)) continue;
        visited.add(path);
        if (visited.size > 256) return [];
        const child = manifest(path);
        if (!existsSync(join(path, "package.json"))) continue;
        if (!child.name || child.nx || child.workspaces || existsSync(join(path, "project.json")))
          return [];
        for (const key of ["test", "lint", "typecheck", "type-check"]) {
          const cmd = child.scripts?.[key];
          if (cmd === undefined) continue;
          if (
            typeof cmd !== "string" ||
            !cmd.trim() ||
            /\b(?:turbo|nx|moon|ci-pacer|\.cipacer)\b|no test specified/i.test(cmd)
          )
            return [];
          tasks.push({ root: `${m[1]}/${entry.name}`, target: key });
        }
      }
    } catch {
      return [];
    }
  }
  return tasks;
}
function workspaceInfo(root, pkg, npm) {
  if (
    pkg.nx ||
    pkg.devDependencies?.nx ||
    pkg.dependencies?.nx ||
    ["nx.json", "project.json", "turbo.json", "turbo.jsonc", ".npmrc", "lerna.json"].some((f) =>
      existsSync(join(root, f)),
    )
  )
    return;
  let manager = "npm",
    patterns = pkg.workspaces;
  if (!npm) {
    if (
      !/^pnpm@\d+\.\d+\.\d+(?:\+[\w.]+)?$/.test(pkg.packageManager ?? "") ||
      !existsSync(join(root, "pnpm-lock.yaml"))
    )
      return;
    try {
      const doc = parseDocument(textFile(root, "pnpm-workspace.yaml") ?? "", {
        logLevel: "silent",
      });
      if (doc.errors.length || doc.warnings.length) return;
      const config = doc.toJS({ maxAliasCount: 0 });
      if (!Array.isArray(config?.packages) || config.includeWorkspaceRoot) return;
      manager = "pnpm";
      patterns = config.packages;
    } catch {
      return;
    }
  }
  const tasks = workspaceTasks(root, patterns);
  if (!tasks.length) return;
  const targets = [...new Set(tasks.map((t) => t.target))].sort();
  for (const key of scripts) {
    const run = pkg.scripts?.[key];
    if (run === undefined) continue;
    if (!targets.includes(key) || pkg.scripts[`pre${key}`] || pkg.scripts[`post${key}`]) return;
    const allowed =
      manager === "npm"
        ? [`npm run ${key} --workspaces --if-present`, `npm run ${key} --if-present --workspaces`]
        : [`pnpm -r run ${key}`, `pnpm --recursive run ${key}`];
    if (!allowed.includes(run)) return;
  }
  // Without installed packages pnpm need not produce the module metadata
  // required by Nx. Native pnpm already understands the workspace graph.
  let useNx = true;
  if (manager === "pnpm") {
    try {
      useNx = /^packages:\s*\n\s+\S/m.test(textFile(root, "pnpm-lock.yaml") ?? "");
    } catch {
      return;
    }
  }
  return { manager, targets, tasks, useNx };
}

export function projectInfo(root) {
  const pkg = manifest(root);
  const has = (f) => existsSync(join(root, f));
  const locked = has("package-lock.json") || has("npm-shrinkwrap.json");
  const turbo = has("turbo.json") || has("turbo.jsonc");
  const nativeTurbo = turbo || has("nx.json");
  const declared = pkg.devDependencies?.turbo ?? pkg.dependencies?.turbo;
  const turboTool = declared === "2.11.17" ? "turbo@2.11.17" : "turbo";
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
  const nx =
    has("nx.json") ||
    has("project.json") ||
    (!has("turbo.json") && !has("turbo.jsonc") && (!!pkg.workspaces || has("pnpm-workspace.yaml")));
  const engines = new Set();
  if (!checks.length && !nx && !turbo) {
    const directory = batsDirectory(root);
    if (directory) {
      checks.push({ id: "bats", command: `bats ${directory}` });
      engines.add("bats");
    }
  }
  if (nx) engines.add("nx");
  if ((npm && (!!pkg.workspaces || checks.length > 1)) || turbo) engines.add(turboTool);
  if (checks.some((c) => c.id === "pytest")) engines.add("pytest-xdist");
  if (
    (checks.length > 1 && checks.some(({ command }) => analyzeLine(command)?.engine === "moon")) ||
    new Set(checks.map(({ command }) => analyzeLine(command)?.engine)).size > 1 ||
    (checks.length > 1 && !nx && !turbo && !npm && available.length) ||
    (has("tasks.json") && !engines.size)
  )
    engines.add("moon");
  return {
    npm,
    nx,
    turbo,
    turboTool,
    declared,
    available,
    workspace: Boolean(pkg.workspaces),
    workspaceInfo: workspaceInfo(root, pkg, npm),
    checks,
    engines: [...engines],
  };
}
export function eligible(line, project) {
  if (line.engine === "turbo") {
    if (line.native) return project.turbo;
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
