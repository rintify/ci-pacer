import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectInfo } from "../engines/catalog.mjs";
import { locate, textFile } from "./files.mjs";
import { recipeFiles } from "./presets.mjs";

// Only independent, checked-in projects are candidates. A workspace-level
// task graph already owns its children and must never execute them twice.
const top = ["api", "backend", "client", "frontend", "server", "ui", "web", "worker"];
const parents = ["apps", "packages", "services", "modules", "libs"];
export const safeDirectory = (dir) =>
  typeof dir === "string" &&
  /^[a-zA-Z][a-zA-Z0-9_-]{0,47}(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,47})?$/.test(dir);
const manifests = new Set([
  "package.json",
  "go.mod",
  "pyproject.toml",
  "requirements.txt",
  "Cargo.toml",
  "pom.xml",
  "CMakeLists.txt",
  "build.gradle",
  "build.gradle.kts",
  "Gemfile",
  "composer.json",
  "pubspec.yaml",
  "Package.swift",
  "deno.json",
  "mix.exs",
  "global.json",
]);
const inputs = new Set([
  ...recipeFiles,
  ...manifests,
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  ".node-version",
  ".nvmrc",
  "rust-toolchain",
  "rust-toolchain.toml",
  ".mvn/maven.config",
]);
function owned(root, project) {
  return (
    project.workspace ||
    project.turbo ||
    project.nx ||
    [
      "pnpm-workspace.yaml",
      "go.work",
      "lerna.json",
      "rush.json",
      "settings.gradle",
      "settings.gradle.kts",
    ].some((f) => existsSync(join(root, f))) ||
    /^\s*\[workspace\]/m.test(textFile(root, "Cargo.toml") ?? "") ||
    /^\s*\[tool\.uv\.workspace\]/m.test(textFile(root, "pyproject.toml") ?? "")
  );
}

export function subprojects(root, project) {
  if (owned(root, project)) return [];
  const index = execFileSync(
    "git",
    [
      "-c",
      "core.fsmonitor=false",
      "ls-files",
      "--stage",
      "-z",
      "--",
      ...[...top, ...parents].map((d) => `${d}/`),
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 8000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const dirs = new Map();
  for (const record of index.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    const path = record.slice(tab + 1);
    const parts = path.split("/");
    const level = parents.includes(parts[0]) ? 2 : 1;
    if (parts.length <= level) continue;
    const file = parts.slice(level).join("/");
    if (!inputs.has(file)) continue;
    const dir = parts.slice(0, level).join("/");
    if (!dirs.has(dir)) dirs.set(dir, new Map());
    dirs.get(dir).set(file, /^100(?:644|755) [a-f0-9]+ 0$/.test(record.slice(0, tab)));
  }
  const result = [];
  for (const [dir, indexed] of dirs) {
    if (!Array.from(indexed.keys()).some((f) => manifests.has(f))) continue;
    // The same path will become an Action input and a GitLab directory.
    if (!safeDirectory(dir) || result.length >= 32) return null;
    const path = locate(root, dir, true);
    if (!existsSync(path) || existsSync(join(path, ".git"))) return null;
    const locks = [];
    for (const [file, regular] of indexed) {
      if (!regular || !existsSync(locate(path, file))) return null;
      locks.push(file);
    }
    for (const file of inputs) if (!indexed.has(file) && existsSync(join(path, file))) return null;
    const child = projectInfo(path);
    if (owned(path, child)) return null;
    result.push({ dir, root: path, project: child, locks });
  }
  return result;
}

// Actions run from GITHUB_WORKSPACE, even when a run step has its own cwd.
export function forDirectory(job, dir, locks) {
  if (!safeDirectory(dir)) return null;
  const steps = [];
  for (const step of job.steps) {
    if (step.run) {
      if (step.run.startsWith("node .cipacer/run.cjs checks")) {
        steps.push({ ...step, run: `${step.run} --dir ${dir}` });
      } else steps.push({ ...step, "working-directory": dir });
      continue;
    }
    const name = step.uses?.split("@")[0];
    const args = { ...step.with };
    const inside = (name) => `${dir}/${name}`;
    switch (name) {
      case "actions/cache":
        if (!args.key?.includes("hashFiles('")) return null;
        args.key = args.key.replace("hashFiles('", `hashFiles('${dir}/`);
        break;
      case "actions/checkout":
        steps.push(step);
        continue;
      case "actions/setup-node":
        if (args.cache === "npm")
          args["cache-dependency-path"] = inside(
            locks.includes("npm-shrinkwrap.json") ? "npm-shrinkwrap.json" : "package-lock.json",
          );
        break;
      case "actions/setup-go":
        args["go-version-file"] = inside("go.mod");
        if (args.cache) args["cache-dependency-path"] = inside("go.sum");
        break;
      case "actions/setup-python":
        if (args["python-version-file"]) args["python-version-file"] = inside(".python-version");
        args["cache-dependency-path"] = inside("requirements.txt");
        break;
      case "astral-sh/setup-uv":
        args["working-directory"] = dir;
        break;
      case "actions/setup-java":
        args["java-version-file"] = inside(".java-version");
        if (args.cache === "maven") args["cache-dependency-path"] = inside("pom.xml");
        break;
      case "Swatinem/rust-cache":
        args.workspaces = dir;
        break;
      case "pnpm/action-setup":
        args.package_json_file = inside("package.json");
        break;
      case "oven-sh/setup-bun":
        args["bun-version-file"] = inside("package.json");
        break;
      case "actions/setup-dotnet":
        args["global-json-file"] = inside("global.json");
        args["cache-dependency-path"] = inside("packages.lock.json");
        break;
      case "Mozilla-Actions/sccache-action":
      case "gradle/actions/setup-gradle":
        steps.push(step);
        continue;
      default:
        return null;
    }
    steps.push({ ...step, with: args });
  }
  return { ...job, steps };
}
