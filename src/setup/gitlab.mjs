import { stringify } from "yaml";
import { pytestConfigured } from "../engines/pytest.mjs";
import { textFile } from "./files.mjs";
import images from "./gitlab-images.json" with { type: "json" };
import { gitOrigin, projectGroups } from "./starter.mjs";

export const gitlabPath = ".gitlab-ci.yml";

const job = (image, script, key, paths, variables = {}) => ({
  image: { name: images[image], entrypoint: [""] },
  stage: "test",
  interruptible: true,
  ...(Object.keys(variables).length ? { variables } : {}),
  ...(key ? { cache: { key: { prefix: `ci-pacer-${image}-v1`, files: [key] }, paths } } : {}),
  script,
});

// Only generate complete jobs for a known combination of runtime, package
// manager and dependency files. Do not copy repository values into scripts.
function select(root, group, project, locks, context) {
  const { stack, checks, options, dir } = group;
  const runtime = dir ? '"$CI_PROJECT_DIR"/.cipacer' : ".cipacer";
  const cache = "$CI_PROJECT_DIR/.ci-pacer";
  const version = (file) => textFile(root, file)?.trim();
  const has = (file) => locks.includes(file);
  if (stack === "npm" || stack === "pnpm" || stack === "yarn") {
    if (
      [".nvmrc", ".node-version"].some(
        (file) => version(file) && !/^v?24(?:\.24(?:\.0)?)?$/.test(version(file)),
      )
    )
      return;
    if (stack !== "npm") {
      if (!options?.run && !options?.workspace) return;
      const lock = stack === "yarn" ? "yarn.lock" : "pnpm-lock.yaml";
      return {
        spec: job(
          "node",
          [
            "corepack enable",
            options.steps.at(-1).run,
            options.workspace ? "node .cipacer/run.cjs checks --workspace" : options.run,
          ],
          lock,
          [".ci-pacer/corepack/"],
          { COREPACK_HOME: `${cache}/corepack` },
        ),
        engine: options.workspace && project.workspaceInfo.useNx ? "nx" : null,
      };
    }
    const lock = has("package-lock.json")
      ? "package-lock.json"
      : has("npm-shrinkwrap.json")
        ? "npm-shrinkwrap.json"
        : null;
    if (
      !project.npm ||
      !has("package.json") ||
      !lock ||
      (!options?.workspace && (project.workspace || !checks.length))
    )
      return;
    const multi = checks.length > 1;
    const run = options?.workspace
      ? "node .cipacer/run.cjs checks --workspace"
      : multi
        ? `node ${runtime}/run.cjs checks${dir ? " --dir ." : ""}${checks.map((c) => ` --only ${c.id}`).join("")}`
        : checks[0].command;
    return {
      spec: job("node", ["npm ci --prefer-offline", run], lock, [".ci-pacer/npm/_cacache/"], {
        NPM_CONFIG_CACHE: `${cache}/npm`,
      }),
      engine: options?.workspace ? "nx" : multi ? project.turboTool : null,
    };
  }
  if (!options) return;
  if (stack === "bats")
    return { spec: job("node", ["node .cipacer/run.cjs checks --only bats"]), engine: "bats" };
  if (stack === "pytest") {
    const uv = options.steps.some((s) => s.uses?.startsWith("astral-sh/setup-uv@"));
    const v = version(".python-version");
    if (v && v !== (uv ? "3.13" : "3.11")) return;
    const python = !!context.python && !context.pytestConfigured;
    const run = python ? `python -I ${runtime}/py-run.py 2 python -m pytest` : "python -m pytest";
    const spec = uv
      ? job(
          "uv",
          ["uv sync --frozen", 'export PATH="$PWD/.venv/bin:$PATH"', run],
          "uv.lock",
          [".ci-pacer/uv/"],
          { UV_CACHE_DIR: `${cache}/uv` },
        )
      : job(
          "python",
          ["python -m pip install -r requirements.txt", run],
          "requirements.txt",
          [".ci-pacer/pip/"],
          { PIP_CACHE_DIR: `${cache}/pip` },
        );
    return { spec, python, engine: python ? "pytest-xdist" : null };
  }
  if (stack === "go")
    return {
      spec: job(
        "go",
        ["go vet ./...", "go test ./..."],
        has("go.sum") ? "go.sum" : "go.mod",
        [".ci-pacer/go/"],
        { GOCACHE: `${cache}/go/build`, GOMODCACHE: `${cache}/go/modules` },
      ),
    };
  if (
    stack === "rust" &&
    has("Cargo.lock") &&
    !version("rust-toolchain") &&
    !version("rust-toolchain.toml")
  )
    return {
      spec: job("rust", ["cargo test --locked"], "Cargo.lock", [".ci-pacer/cargo/registry/"], {
        CARGO_HOME: `${cache}/cargo`,
      }),
    };
  if (stack === "maven" && version(".java-version") === "21" && !context.mavenConfigured)
    return {
      spec: job(
        "maven",
        [
          `${has("mvnw") ? "./mvnw" : "mvn"} -B -Dmaven.repo.local="$CI_PROJECT_DIR"/.ci-pacer/m2 test`,
        ],
        "pom.xml",
        [".ci-pacer/m2/"],
      ),
    };
  if (stack === "ruby" && version(".ruby-version") === "3.3")
    return {
      spec: job("ruby", ["bundle install", options.run], "Gemfile.lock", [".ci-pacer/gems/"], {
        BUNDLE_PATH: `${cache}/gems`,
        BUNDLE_FROZEN: "true",
      }),
    };
  if (stack === "dart")
    return {
      spec: job(
        "dart",
        ["dart pub get --enforce-lockfile", "dart test"],
        "pubspec.lock",
        [".ci-pacer/pub/"],
        { PUB_CACHE: `${cache}/pub` },
      ),
    };
}

export function gitlabStarter(root, project, locks, context, warnings = []) {
  if (
    !/^(?:https:\/\/gitlab\.com\/|git@gitlab\.com:|ssh:\/\/git@gitlab\.com\/)(?:[\w.-]+\/){1,15}[\w.-]+\/?$/i.test(
      gitOrigin(root) || "",
    )
  )
    return;
  const groups = projectGroups(root, project, locks, warnings);
  if (!groups?.length) return;
  const config = {
    workflow: {
      rules: [
        { if: '$CI_PIPELINE_SOURCE == "merge_request_event"' },
        {
          if: '$CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS && $CI_PIPELINE_SOURCE == "push"',
          when: "never",
        },
        { if: "$CI_COMMIT_BRANCH" },
      ],
    },
    stages: ["test"],
  };
  const engines = new Set(),
    lanes = [];
  let python = false;
  for (const group of groups) {
    const { dir, key } = group;
    const ctx = dir
      ? {
          ...context,
          pytestConfigured: pytestConfigured(group.root),
          mavenConfigured: group.locks.includes(".mvn/maven.config"),
        }
      : context;
    const plan = select(group.root, group, group.project, group.locks, ctx);
    if (!plan || lanes.includes(key)) return;
    if (dir) {
      const { cache, script } = plan.spec;
      cache.key.files = cache.key.files.map((f) => `${dir}/${f}`);
      cache.key.prefix += `-${key}`;
      plan.spec.script = [`cd '${dir}'`, ...script];
    }
    config[`check-${key}`] = plan.spec;
    lanes.push(key);
    if (plan.python) python = true;
    if (plan.engine) engines.add(plan.engine);
  }
  const selectedImages = Object.fromEntries(
    lanes.map((id) => [id, config[`check-${id}`].image.name]),
  );
  return {
    yaml: stringify(config, { lineWidth: 0 }),
    python,
    engines: [...engines],
    lanes,
    images: selectedImages,
  };
}
