import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectInfo } from "../engines/catalog.mjs";
import { locate, textFile } from "./files.mjs";
import { recipeFiles } from "./presets.mjs";

// Only independent, checked-in projects are candidates. A workspace-level
// task graph already owns its children and must never execute them twice.
// Discover manifests wherever Git tracks them. Do not turn dependencies,
// generated trees, or example/fixture projects into executable CI jobs.
const ignored =
  /^(?:\..*|node_modules|bower_components|venv|vendor|third[-_]?party|external|generated|target|build|dist|out|coverage|__fixtures__|fixtures?|testdata|examples?|samples?|demos?|templates?)$/i;
export const safeDirectory = (dir) =>
  typeof dir === "string" &&
  dir.length <= 97 &&
  /^[A-Za-z]/.test(dir) &&
  dir
    .split("/")
    .every(
      (part) =>
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(part) &&
        !part.includes("..") &&
        !part.endsWith("."),
    );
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
const graphs = [
  "pnpm-workspace.yaml",
  "go.work",
  "lerna.json",
  "rush.json",
  "settings.gradle",
  "settings.gradle.kts",
  "nx.json",
  "turbo.json",
];
function ownsChildren(root) {
  return graphs.some((f) => existsSync(join(root, f)));
}
function owned(root, project) {
  return (
    project.workspace ||
    project.turbo ||
    project.nx ||
    ownsChildren(root) ||
    /^\s*\[workspace\]/m.test(textFile(root, "Cargo.toml") ?? "") ||
    /^\s*\[tool\.uv\.workspace\]/m.test(textFile(root, "pyproject.toml") ?? "")
  );
}

// Git handles recursive matching in the index, including inputs such as
// gradle/wrapper/gradle-wrapper.properties. No filesystem-wide walk.
const names = new Map(Array.from(inputs, (file) => [file.split("/").at(-1), file]));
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
      ...Array.from(inputs, (f) => `:(glob)**/${f}`),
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
    const file = names.get(path.slice(path.lastIndexOf("/") + 1));
    if (!file || !path.endsWith(`/${file}`)) continue;
    const dir = path.slice(0, -file.length - 1);
    if (dir.split("/").some((part) => ignored.test(part))) continue;
    if (!dirs.has(dir)) dirs.set(dir, new Map());
    dirs.get(dir).set(file, /^100(?:644|755) [a-f0-9]+ 0$/.test(record.slice(0, tab)));
  }
  const result = [];
  const parents = new Set();
  for (const [dir, indexed] of dirs) {
    if (!Array.from(indexed.keys()).some((f) => manifests.has(f))) continue;
    // The same path will become an Action input and a GitLab directory.
    if (!safeDirectory(dir) || result.length >= 32) return null;
    // An inner manifest may be a workspace member or input to its parent.
    // Refuse an overlapping plan instead of running the same checks twice.
    const parts = dir.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (parents.has(parent)) continue;
      if (Array.from(dirs.get(parent)?.keys() ?? []).some((f) => manifests.has(f))) return null;
      const folder = locate(root, parent, true);
      if (existsSync(join(folder, ".git")) || ownsChildren(folder)) return null;
      parents.add(parent);
    }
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
