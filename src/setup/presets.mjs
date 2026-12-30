import { readdirSync } from "node:fs";
import { check } from "../balance.mjs";
import { batsDirectory } from "../engines/bats.mjs";
import { manifest } from "../engines/catalog.mjs";
import pins from "./actions-v1.json" with { type: "json" };
import { dockerPlan } from "./docker.mjs";
import { textFile } from "./files.mjs";

// References are commit IDs. Keep old revisions for exact undo of existing
// integrations. User-provided values never become action names or shell text.
export function action(name, inputs) {
  check(Object.hasOwn(pins, name), "Unknown tool action");
  return { uses: `${name}@${pins[name].revision}`, ...(inputs ? { with: inputs } : {}) };
}
function downloads(manager, path, lock) {
  const prefix = `ci-pacer-${manager}-v1-\${{ runner.os }}-\${{ runner.arch }}-`;
  return {
    ...action("actions/cache", { path, key: `${prefix}\${{ hashFiles('${lock}') }}` }),
    "continue-on-error": true,
  };
}
export const profiles = {
  npm: downloads("npm", "~/.npm/_cacache", "package-lock.json"),
  shrinkwrap: downloads("shrinkwrap", "~/.npm/_cacache", "npm-shrinkwrap.json"),
  pip: downloads("pip", "~/.cache/pip", "requirements.txt"),
  go: action("actions/setup-go", { "go-version-file": "go.mod", cache: true }),
  rust: action("Swatinem/rust-cache"),
  gradle: action("gradle/actions/setup-gradle"),
  maven: action("actions/setup-java", {
    distribution: "temurin",
    "java-version-file": ".java-version",
    cache: "maven",
  }),
  uv: action("astral-sh/setup-uv", {
    version: "0.14.0",
    "enable-cache": true,
    "cache-dependency-glob": "uv.lock",
  }),
  pnpm: action("pnpm/action-setup", { cache: true }),
  bun: action("oven-sh/setup-bun", { "bun-version-file": "package.json" }),
  ruby: action("ruby/setup-ruby", { "bundler-cache": true }),
  dotnet: action("actions/setup-dotnet", { "global-json-file": "global.json", cache: true }),
  deno: action("denoland/setup-deno", { "deno-version-file": ".deno-version", cache: true }),
  mise: action("jdx/mise-action", { cache: true }),
  dart: action("dart-lang/setup-dart", { cache: true }),
  beam: action("erlef/setup-beam", { "version-file": ".tool-versions", "version-type": "strict" }),
  php: action("shivammathur/setup-php", {
    "php-version-file": ".php-version",
    tools: "composer:v2",
  }),
  sccache: action("Mozilla-Actions/sccache-action", { version: "v0.23.0" }),
};
export const recipeFiles = [
  "Dockerfile",
  "package.json",
  "pnpm-workspace.yaml",
  "bun.lock",
  "bun.lockb",
  "uv.lock",
  ".python-version",
  ".java-version",
  ".ruby-version",
  ".deno-version",
  ".php-version",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "gradlew",
  "gradle/wrapper/gradle-wrapper.properties",
  "mvnw",
  "Gemfile",
  "Gemfile.lock",
  "global.json",
  "packages.lock.json",
  "deno.json",
  "deno.lock",
  "pubspec.yaml",
  "pubspec.lock",
  "Rakefile",
  ".tool-versions",
  "mise.toml",
  ".mise.toml",
  "mix.exs",
  "mix.lock",
  "composer.json",
  "composer.lock",
  "CMakeLists.txt",
  "Package.swift",
];
export function stackInfo(root, tracked) {
  const has = (...files) => files.every((file) => tracked.includes(file));
  const read = (file) => {
    try {
      return textFile(root, file) ?? "";
    } catch {
      return "";
    }
  };
  const pkg = manifest(root);
  const manager = typeof pkg.packageManager === "string" ? pkg.packageManager : "";
  const known = (name) =>
    new RegExp(`^${name}@\\d+\\.\\d+\\.\\d+(?:\\+[a-z0-9.]+)?$`, "i").test(manager);
  const rootFiles = readdirSync(root, { withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => f.name);
  const dotnet = rootFiles.filter((f) => /\.(?:slnx?|[cf]sproj)$/i.test(f));
  const versions = read(".tool-versions");
  const cmake = read("CMakeLists.txt");
  const hasRubyTests = has("Gemfile", "Gemfile.lock", ".ruby-version");
  const standardNpm =
    ![".npmrc", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"].some((file) =>
      rootFiles.includes(file),
    ) &&
    (!manager || manager.startsWith("npm@"));
  return {
    docker: has("Dockerfile") ? dockerPlan(read("Dockerfile"), tracked) : null,
    npm: standardNpm && has("package.json", "package-lock.json") && !has("npm-shrinkwrap.json"),
    shrinkwrap:
      standardNpm && has("package.json", "npm-shrinkwrap.json") && !has("package-lock.json"),
    pip: has("requirements.txt") && !rootFiles.includes("pip.conf"),
    go: has("go.mod", "go.sum") && /^go \d+\.\d+/m.test(read("go.mod")),
    rust: has("Cargo.toml", "Cargo.lock"),
    gradle:
      has("gradlew", "gradle/wrapper/gradle-wrapper.properties") &&
      (has("build.gradle") || has("build.gradle.kts")),
    maven: has("pom.xml", ".java-version"),
    uv: has("pyproject.toml", "uv.lock") && !/\brequired-version\s*=/.test(read("pyproject.toml")),
    pnpm: has("package.json", "pnpm-lock.yaml") && known("pnpm"),
    yarn: has("package.json", "yarn.lock") && known("yarn"),
    bun: has("package.json") && (has("bun.lock") || has("bun.lockb")) && known("bun"),
    ruby: hasRubyTests,
    dotnet: has("global.json", "packages.lock.json") && dotnet.length === 1,
    deno: has("deno.json", "deno.lock", ".deno-version"),
    mise: has("mise.toml") || has(".mise.toml") || has(".tool-versions"),
    dart: has("pubspec.yaml", "pubspec.lock") && !/\bflutter\s*:/.test(read("pubspec.yaml")),
    beam:
      has("mix.exs", "mix.lock", ".tool-versions") &&
      /^erlang\s+\d/m.test(versions) &&
      /^elixir\s+\d/m.test(versions),
    php: has("composer.json", "composer.lock", ".php-version"),
    sccache:
      has("CMakeLists.txt") &&
      /\b(?:enable_testing\s*\(|include\s*\(\s*CTest)/i.test(cmake) &&
      !/(?:launcher|ccache|CMAKE_TOOLCHAIN_FILE)/i.test(cmake),
    swift: has("Package.swift"),
  };
}
const step = (run) => ({ run });
export function directCommands(root, project, locks) {
  const yes = stackInfo(root, locks);
  const has = (file) => locks.includes(file);
  const read = (path) => {
    try {
      return textFile(root, path) ?? "";
    } catch {
      return "";
    }
  };
  const children = [];
  if (yes.pnpm || yes.bun || yes.yarn) {
    const name = yes.pnpm ? "pnpm" : yes.yarn ? "yarn" : "bun";
    const scripts = project.available.filter(
      (k) => !(k === "test:unit" && project.available.includes("test")),
    );
    if (scripts.length)
      children.push({
        stack: name,
        steps:
          name === "yarn"
            ? [
                step("corepack enable"),
                step(
                  /^yarn@1\./.test(manifest(root).packageManager)
                    ? "yarn install --frozen-lockfile"
                    : "yarn install --immutable",
                ),
              ]
            : [profiles[name], step(`${name} install --frozen-lockfile`)],
        run: scripts.map((k) => `${name} run ${k}`).join(" && "),
      });
  }
  if (yes.ruby) {
    if (/^\s{4}rspec(?:-core)? \(/m.test(read("Gemfile.lock")))
      children.push({ stack: "ruby", steps: [profiles.ruby], run: "bundle exec rspec" });
    else if (has("Rakefile") && /\btest\b/.test(read("Rakefile")))
      children.push({ stack: "ruby", steps: [profiles.ruby], run: "bundle exec rake test" });
  }
  if (yes.dotnet)
    children.push({
      stack: "dotnet",
      steps: [profiles.dotnet, step("dotnet restore --locked-mode")],
      run: "dotnet test --no-restore",
    });
  if (yes.deno) children.push({ stack: "deno", steps: [profiles.deno], run: "deno test --frozen" });
  if (yes.dart && /^\s+test:/m.test(read("pubspec.yaml")))
    children.push({
      stack: "dart",
      steps: [profiles.dart, step("dart pub get --enforce-lockfile")],
      run: "dart test",
    });
  if (yes.beam)
    children.push({
      stack: "beam",
      steps: [profiles.beam, step("MIX_ENV=test mix deps.get")],
      run: "mix test",
    });
  if (yes.php) {
    let php;
    try {
      php = JSON.parse(read("composer.json"));
    } catch {}
    if (php?.scripts?.test || php?.["require-dev"]?.["phpunit/phpunit"])
      children.push({
        stack: "php",
        steps: [
          profiles.php,
          step("composer install --no-progress --no-interaction --prefer-dist"),
        ],
        run: php.scripts?.test ? "composer test" : "vendor/bin/phpunit",
      });
  }
  if (yes.sccache)
    children.push({
      stack: "cmake",
      steps: [
        profiles.sccache,
        {
          run: "cmake -S . -B build -DCMAKE_C_COMPILER_LAUNCHER=sccache -DCMAKE_CXX_COMPILER_LAUNCHER=sccache",
        },
        { run: "cmake --build build --parallel 2", env: { SCCACHE_GHA_ENABLED: "true" } },
      ],
      run: "ctest --test-dir build --output-on-failure --no-tests=error --parallel 2",
    });
  return children;
}

export function starterCommands(root, locks, stack) {
  const yes = stackInfo(root, locks);
  const has = (file) => locks.includes(file);
  const read = (file) => textFile(root, file) ?? "";
  if (stack === "bats" && batsDirectory(root, true)) return { steps: [] };
  if (stack === "rust" && has("Cargo.toml")) return { steps: yes.rust ? [profiles.rust] : [] };
  if (stack === "go" && has("go.mod"))
    return {
      steps: [
        yes.go
          ? profiles.go
          : action("actions/setup-go", { "go-version-file": "go.mod", cache: false }),
      ],
    };
  if (stack === "maven" && yes.maven) return { steps: [profiles.maven] };
  if (stack === "gradle" && yes.gradle && has(".java-version"))
    return {
      steps: [
        action("actions/setup-java", {
          distribution: "temurin",
          "java-version-file": ".java-version",
        }),
        profiles.gradle,
      ],
    };
  if (stack === "swift" && yes.swift) return { steps: [], runner: "macos-latest" };
  if (stack === "pytest") {
    if (yes.uv && /^\s*name = "pytest"/m.test(read("uv.lock")))
      return {
        steps: [
          profiles.uv,
          step("uv sync --frozen"),
          step('echo "$PWD/.venv/bin" >> "$GITHUB_PATH"'),
        ],
      };
    if (has("requirements.txt") && /^pytest(?:[<>=!~ ]|$)/im.test(read("requirements.txt")))
      return {
        steps: [
          action("actions/setup-python", {
            ...(has(".python-version")
              ? { "python-version-file": ".python-version" }
              : { "python-version": "3.x" }),
            cache: "pip",
          }),
          step("python -m pip install -r requirements.txt"),
        ],
      };
  }
  if (
    !stack &&
    yes.mise &&
    [".mise.toml", "mise.toml"].some((file) => has(file) && /^\[tasks\.ci\]/m.test(read(file)))
  )
    return { steps: [profiles.mise], run: "mise run ci" };
  return null;
}
