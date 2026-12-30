import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { samples } from "../scripts/stack-fixtures.mjs";
import pins from "../src/setup/actions-v1.json" with { type: "json" };
import { detach, integrate } from "../src/setup/hooks.mjs";
import { profiles } from "../src/setup/presets.mjs";

const inputs = {
  npm: "npm ci",
  shrinkwrap: "npm ci --prefer-offline",
  pip: "python -m pip install -r requirements.txt",
  go: "go test ./...",
  rust: "cargo test --locked",
  gradle: "./gradlew --no-daemon test",
  maven: "mvn -B verify",
  uv: "uv sync --frozen",
  pnpm: "pnpm install --frozen-lockfile",
  bun: "bun install --frozen-lockfile",
  ruby: "bundle exec rspec",
  dotnet: "dotnet restore --locked-mode",
  deno: "deno test --frozen",
  mise: "mise run ci",
  dart: "dart pub get",
  beam: "mix test",
  php: "composer install --prefer-dist --no-interaction",
};
const flow = (cmd) => `name: Test
on: push
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run project checks
        run: ${cmd} # keep
`;
test("setup actions are pinned to reviewed commits", () => {
  for (const { revision, release } of Object.values(pins)) {
    assert.match(revision, /^[a-f0-9]{40}$/);
    assert.match(release, /^v?\d+\.\d+\.\d+$/);
  }
  assert.equal(Object.keys(samples).length, 20);
});
test("CMake uses sccache only for the matching configure and build steps", () => {
  const source = `${flow("cmake -S . -B build")}      - run: cmake --build build\n      - run: ctest --test-dir build\n`;
  const edit = integrate(source, "github", [], { profiles });
  const steps = parse(edit.text).jobs.verify.steps;
  assert.equal(steps[1].uses, profiles.sccache.uses);
  assert.equal(steps[2].env.CMAKE_C_COMPILER_LAUNCHER, "sccache");
  assert.equal(steps[3].env.SCCACHE_GHA_ENABLED, "true");
  assert.equal(steps[4].env, undefined);
  assert.equal(detach(edit.text, edit.hooks), source);
  for (const changed of [
    source.replace("--build build", "--build out"),
    source.replace(
      "run: cmake --build",
      "env: { SCCACHE_DIR: elsewhere }\n        run: cmake --build",
    ),
    source.replace("run: cmake --build", "if: success()\n        run: cmake --build"),
    source.replace("cmake -S", "CC=clang cmake -S"),
    source.replace("on: push", "on: push\nenv: { CMAKE_C_COMPILER_LAUNCHER: ccache }"),
  ])
    assert.equal(integrate(changed, "github", [], { profiles }), null);
});
for (const [key, command] of Object.entries(inputs)) {
  test(`${key}: insert once before a recognized command, preserve job and remove exactly`, () => {
    const input = flow(command);
    const result = integrate(input, "github", [], { profiles: { [key]: true } });
    const entries = parse(result.text).jobs.verify.steps;
    assert.deepEqual(entries[1], profiles[key]);
    assert.deepEqual(entries[2], { name: "Run project checks", run: command });
    assert.equal(integrate(result.text, "github", [], { profiles }), null);
    assert.equal(detach(result.text, result.hooks), input);
    assert.throws(
      () => detach(result.text.replace(entries[1].uses, "custom/action@v2"), result.hooks),
      /edited/,
    );
    assert.equal(integrate(input, "github", [], { profiles: {} }), null);
  });
}
test("existing setup, custom conditions, unrelated workloads or sensitive events prevent insertion", () => {
  const source = flow("cargo test");
  for (const modified of [
    source.replace("ubuntu-latest", "self-hosted"),
    source.replace("push", "pull_request_target"),
    source.replace("      - name:", "      - uses: Swatinem/rust-cache@v2\n      - name:"),
    source.replace("      - name:", "      - uses: actions/cache@v5\n      - name:"),
    source.replace("        run:", "        if: always()\n        run:"),
    source.replace("cargo test", "cargo test && deploy"),
    source.replace("cargo test", "cargo test || true"),
  ])
    assert.equal(integrate(modified, "github", [], { profiles }), null);
});
test("API versions and cache types in current standard setup actions", () => {
  for (const [uses, cmd, file, cache] of [
    ["actions/setup-node@v7", "npm ci", "package-lock.json", "npm"],
    [
      "actions/setup-python@v7",
      "python -m pip install -r requirements.txt",
      "requirements.txt",
      "pip",
    ],
    ["actions/setup-java@v6", "mvn test", "pom.xml", "maven"],
    ["actions/setup-dotnet@v6", "dotnet test", "packages.lock.json", true],
  ]) {
    const input = flow(cmd).replace(
      "      - name:",
      `      - uses: ${uses}\n        with:\n          key: value\n      - name:`,
    );
    const result = integrate(input, "github", [file]);
    assert.equal(parse(result.text).jobs.verify.steps[1].with.cache, cache);
    assert.equal(detach(result.text, result.hooks), input);
  }
});
