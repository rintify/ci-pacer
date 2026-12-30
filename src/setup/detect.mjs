import { existsSync, readdirSync } from "node:fs";
import { parseDocument } from "yaml";
import { check } from "../balance.mjs";
import { dockerTest } from "./docker.mjs";
import { listed, locate, textFile } from "./files.mjs";

export const companionPath = ".github/workflows/ci-pacer.yml";
const providers = {
  ".gitlab-ci.yml": "gitlab",
  ".gitlab-ci.yaml": "gitlab",
  ".circleci/config.yml": "circleci",
  ".circleci/config.yaml": "circleci",
  ".buildkite/pipeline.yml": "buildkite",
  ".buildkite/pipeline.yaml": "buildkite",
  "buildkite.yml": "buildkite",
  "bitbucket-pipelines.yml": "bitbucket",
  "azure-pipelines.yml": "azure",
  "azure-pipelines.yaml": "azure",
  Jenkinsfile: "jenkins",
  ".travis.yml": "travis",
  "appveyor.yml": "appveyor",
  ".appveyor.yml": "appveyor",
  ".drone.yml": "drone",
  ".drone.yaml": "drone",
  ".woodpecker.yml": "woodpecker",
  ".woodpecker.yaml": "woodpecker",
  "buildspec.yml": "codebuild",
  "buildspec.yaml": "codebuild",
  "cloudbuild.yaml": "cloudbuild",
  "cloudbuild.yml": "cloudbuild",
  ".teamcity/settings.kts": "teamcity",
  "bitrise.yml": "bitrise",
  ".semaphore/semaphore.yml": "semaphore",
  "codemagic.yaml": "codemagic",
  ".cirrus.yml": "cirrus",
  "werf.yaml": "werf",
};
const folders = {
  ".github/workflows": "github",
  ".gitea/workflows": "gitea",
  ".forgejo/workflows": "forgejo",
  ".woodpecker": "woodpecker",
  ".azure-pipelines": "azure",
};
const roots = {
  "package.json": "node",
  "package-lock.json": "npm",
  "npm-shrinkwrap.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
  "deno.json": "deno",
  "pyproject.toml": "python",
  "requirements.txt": "python",
  "pytest.ini": "python",
  "setup.py": "python",
  "uv.lock": "uv",
  "go.mod": "go",
  "go.work": "go",
  "Cargo.toml": "rust",
  "pom.xml": "maven",
  "build.gradle": "gradle",
  "build.gradle.kts": "gradle",
  Gemfile: "ruby",
  "composer.json": "php",
  "mix.exs": "elixir",
  "Package.swift": "swift",
  "pubspec.yaml": "dart",
  Makefile: "make",
  "CMakeLists.txt": "cmake",
  Dockerfile: "docker",
};
const pathOK = (p) =>
  typeof p === "string" &&
  /^[\p{L}\p{N}_. /()@-]+$/u.test(p) &&
  !p.startsWith("/") &&
  !p.split("/").some((s) => !s || s === ".." || s === ".");
const skip = new Set([
  "node_modules",
  "__pycache__",
  "target",
  "dist",
  "vendor",
  "coverage",
  ".git",
  ".cipacer",
  ".ci-pacer",
  ".cache",
  "out",
  "build",
]);
const checks =
  /\b(?:(?:npm|pnpm|yarn|bun) (?:run |)(?:test|check|validate)|pytest|go test|dotnet test|cargo test|node --test|node tools\/ci\.ts|vitest|jest|playwright test|phpunit|rspec|mvnw? (?:-\S+ )*(?:test|verify)|gradlew? test|make test)\b/iu;
function discoverStacks(root) {
  const stacks = new Set();
  const inspect = (files) => {
    for (const f of files) {
      if (Object.hasOwn(roots, f)) stacks.add(roots[f]);
      if (/\.(?:slnx?|csproj|fsproj)$/iu.test(f)) stacks.add("dotnet");
    }
  };
  const top = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
  inspect(top);
  for (const name of ["apps", "packages", "services", "modules", "src"]) {
    try {
      inspect(listed(root, name));
      const folder = locate(root, name, true);
      if (!existsSync(folder)) continue;
      for (const child of readdirSync(folder, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .slice(0, 64)) {
        if (!skip.has(child) && pathOK(child)) inspect(listed(root, `${name}/${child}`));
      }
    } catch {}
  }
  return [...stacks].sort();
}
function yamlPaths(root) {
  const results = new Map(Object.entries(providers));
  for (const [dir, provider] of Object.entries(folders)) {
    for (const name of listed(root, dir)) {
      if (/\.(?:yml|yaml)$/iu.test(name) && pathOK(name)) results.set(`${dir}/${name}`, provider);
    }
  }
  return results;
}
export function parseCI(source) {
  check(
    typeof source === "string" && source.length <= 2 * 1024 * 1024,
    "CI file exceeds size limit",
  );
  const doc = parseDocument(source, { logLevel: "silent", prettyErrors: false });
  check(doc.errors.length === 0 && doc.warnings.length === 0, "Unsupported YAML or custom tag");
  const data = doc.toJS({ maxAliasCount: 50 });
  check(data && typeof data === "object" && !Array.isArray(data), "Expected one workflow mapping");
  return { doc, data };
}

function includes(data, queue) {
  const items = Array.isArray(data.include) ? data.include : [data.include];
  for (const part of items) {
    const name = typeof part === "string" ? part : part?.local;
    if (typeof name !== "string") continue;
    const path = name.replace(/^\/|^\.\//u, "");
    if (pathOK(path) && /\.ya?ml$/iu.test(path) && !queue.has(path) && queue.size < 256)
      queue.set(path, "gitlab");
  }
}
export function inspect(root) {
  const ci = [];
  const queue = yamlPaths(root);
  const stacks = discoverStacks(root);
  for (const [file, provider] of queue) {
    if (file === companionPath) continue;
    if (!existsSync(locate(root, file))) continue;
    const item = { file, provider };
    ci.push(item);
    try {
      const source = textFile(root, file);
      item.hasTests = checks.test(source);
      if (!/\.ya?ml$/iu.test(file)) {
        item.kind = "script";
        continue;
      }
      const { data } = parseCI(source);
      if (provider === "gitlab") includes(data, queue);
      if (["github", "gitea", "forgejo"].includes(provider)) {
        const keys = Object.keys(data.jobs ?? {});
        if (
          stacks.includes("docker") &&
          keys.some(
            (id) =>
              Array.isArray(data.jobs[id]?.steps) &&
              data.jobs[id].steps.some((s) => s?.run === dockerTest),
          )
        ) {
          item.dockerTest = true;
          item.hasTests = true;
        }
        item.jobs = keys.length;
        item.matrix = keys.some((k) => data.jobs[k]?.strategy?.matrix !== undefined);
        const name = data.name ?? file;
        if (typeof name === "string" && name.length <= 180 && !/[\p{Cc}]|\$\{\{/u.test(name))
          item.name = name;
        const triggers =
          typeof data.on === "string"
            ? [data.on]
            : Array.isArray(data.on)
              ? data.on
              : Object.keys(data.on ?? {});
        const push = data.on?.push;
        const tagOnly =
          push && (push.tags || push["tags-ignore"]) && !push.branches && !push["branches-ignore"];
        item.eligible =
          !!keys.length &&
          triggers.some(
            (event) =>
              ["pull_request", "merge_group", "workflow_dispatch"].includes(event) ||
              (event === "push" && !tagOnly),
          );
      }
      item.kind = "yaml";
    } catch {
      item.kind = "unsupported";
    }
  }
  const locks = [
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "requirements.txt",
    "pyproject.toml",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
  ].filter((file) => existsSync(locate(root, file)));
  return { stacks, locks, ci };
}
