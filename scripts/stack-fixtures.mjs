import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check } from "../src/balance.mjs";

const read = (path) =>
  readFileSync(new URL(`../examples/stacks/${path}`, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
const js = (manager) =>
  JSON.stringify({
    name: "pacer-sample",
    private: true,
    packageManager: manager,
    scripts: { test: "node verify.cjs" },
  });
const jsTest = 'require("node:assert/strict").equal(2+2,4);console.log("Verified JS check");\n';
export const samples = {
  bats: {
    "tests/first.bats": '@test "addition" { [ "$((17+25))" -eq 42 ]; echo yes >> first.txt; }\n',
    "tests/second.bats": '@test "product" { [ "$((6*7))" -eq 42 ]; echo yes >> second.txt; }\n',
  },
  uv: {
    "pyproject.toml": read("python/pyproject.toml"),
    "uv.lock": read("python/uv.lock"),
    "tests/test_one.py": "def test_one(): assert 6 * 7 == 42\n",
    "tests/test_two.py": "def test_two(): assert 'ci'.upper() == 'CI'\n",
  },
  go: {
    "go.mod": "module example.invalid/ci\n\ngo 1.25.0\n",
    "go.sum": "",
    "sample_test.go":
      'package sample\nimport "testing"\nfunc TestAddition(t *testing.T) { if 2+2!=4 { t.Fatal("addition") } }\n',
  },
  rust: {
    "Cargo.toml": read("rust/Cargo.toml"),
    "Cargo.lock": read("rust/Cargo.lock"),
    "src/lib.rs": '#[test]\nfn number() { assert_eq!(itoa::Buffer::new().format(42), "42"); }\n',
  },
  pnpm: {
    "package.json": js("pnpm@10.24.0"),
    "pnpm-lock.yaml":
      "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n",
    "verify.cjs": jsTest,
  },
  yarn: {
    "package.json": js("yarn@1.22.22"),
    "yarn.lock": "# yarn lockfile v1\n",
    "verify.cjs": jsTest,
  },
  bun: {
    "package.json": read("bun/package.json"),
    "bun.lock": read("bun/bun.lock"),
    "verify.cjs":
      "require('node:assert/strict').ok(require('is-number')(42)); console.log('Verified Bun check');\n",
  },
  ruby: {
    ".ruby-version": "3.3\n",
    Gemfile: 'source "https://rubygems.org"\ngem "rake", "13.2.1"\n',
    "Gemfile.lock":
      "GEM\n  remote: https://rubygems.org/\n  specs:\n    rake (13.2.1)\n\nPLATFORMS\n  ruby\n  x86_64-linux\n\nDEPENDENCIES\n  rake (= 13.2.1)\n\nBUNDLED WITH\n   2.5.23\n",
    Rakefile: 'task :test do\n  raise "sum" unless 2+2==4\n  puts "Verified Ruby check"\nend\n',
  },
  cmake: {
    "CMakeLists.txt":
      "cmake_minimum_required(VERSION 3.16)\nproject(PacerCheck C)\nenable_testing()\nadd_executable(verify verify.c)\nadd_test(NAME arithmetic COMMAND verify)\n",
    "verify.c": "int main(void) { return 2 + 2 != 4; }\n",
  },
  maven: {
    ".java-version": "21\n",
    "pom.xml": `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>sample</groupId><artifactId>ci-pacer</artifactId><version>1.0</version>
  <properties><maven.compiler.source>17</maven.compiler.source><maven.compiler.target>17</maven.compiler.target></properties>
  <dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency></dependencies>
</project>
`,
    "src/test/java/ExampleTest.java":
      "import org.junit.Test;\nimport static org.junit.Assert.assertEquals;\npublic class ExampleTest { @Test public void add() { assertEquals(4, 2 + 2); } }\n",
  },
  mise: { "mise.toml": '[tasks.ci]\nrun = "node verify.cjs"\n', "verify.cjs": jsTest },
  dotnet: {
    "global.json": '{"sdk":{"version":"9.0.321"}}',
    "packages.lock.json": read("dotnet/packages.lock.json"),
    "sample.csproj": read("dotnet/sample.csproj"),
    "Addition.cs": read("dotnet/Addition.cs"),
  },
  dart: {
    "pubspec.yaml": read("dart/pubspec.yaml"),
    "pubspec.lock": read("dart/pubspec.lock"),
    "test/add_test.dart":
      "import 'package:test/test.dart';\nvoid main() { test('addition', () => expect(2+2, 4)); }\n",
  },
  deno: {
    "deno.json": read("deno/deno.json"),
    ".deno-version": "v2.5.6\n",
    "deno.lock": read("deno/deno.lock"),
    "example_test.ts": read("deno/fixture.ts"),
  },
  beam: {
    "mix.exs":
      'defmodule Sample.MixProject do\n  use Mix.Project\n  def project, do: [app: :sample, version: "0.1.0"]\nend\n',
    "mix.lock": "%{}\n",
    ".tool-versions": "erlang 27.3.4\nelixir 1.18.4-otp-27\n",
    "test/test_helper.exs": "ExUnit.start()\n",
    "test/add_test.exs":
      'defmodule AddTest do\n use ExUnit.Case\n test "add", do: assert(2+2==4)\nend\n',
  },
  php: {
    ".php-version": "8.3\n",
    "composer.json": '{"scripts":{"test":"php verify.php"}}',
    "composer.lock": read("php/composer.lock"),
    "verify.php": "<?php if(2+2 != 4) exit(1); echo 'Verified PHP check';\n",
  },
  gradle: {
    ".java-version": "21\n",
    "settings.gradle": "rootProject.name = 'pacer-sample'\n",
    "build.gradle":
      "plugins { id 'java' }\nrepositories { mavenCentral() }\ndependencies { testImplementation 'junit:junit:4.13.2' }\n",
    "src/test/java/ExampleTest.java":
      "import org.junit.Test;\nimport static org.junit.Assert.assertEquals;\npublic class ExampleTest { @Test public void add() { assertEquals(4, 2 + 2); } }\n",
    gradlew: '#!/bin/sh\nexec gradle "$@"\n',
    "gradle/wrapper/gradle-wrapper.properties":
      "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.14.3-bin.zip\n",
  },
};

export const existing = ".github/workflows/verify.yml";
const workflow = (commands) => `name: Project checks
on: push
jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803
        with:
          persist-credentials: false
${commands.map((cmd) => `      - run: ${JSON.stringify(cmd)}`).join("\n")}
`;
samples.docker = {
  "package.json": JSON.stringify({
    name: "pacer-sample",
    private: true,
    dependencies: { "is-number": "7.0.0" },
  }),
  "package-lock.json": read("npm/package-lock.json"),
  "numbers.test.cjs":
    'const test=require("node:test");test("Buildx test executed",()=>require("node:assert/strict").ok(require("is-number")(42)));\n',
  Dockerfile: `FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
FROM deps AS test
COPY numbers.test.cjs ./
RUN node --test numbers.test.cjs
`,
};
samples["existing-docker"] = {
  "requirements.txt": "pytest==9.0.2\n",
  "test_deps.py":
    'def test_dependency():\n    print("Buildx test executed")\n    assert 6 * 7 == 42\n',
  Dockerfile: `FROM python:3.13-slim AS deps
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
FROM deps AS test
COPY test_deps.py ./
RUN python -m pytest -q -s
`,
  [existing]: workflow(["docker build --target test ."]),
};
samples["existing-npm"] = {
  "package.json": read("npm/package.json"),
  "package-lock.json": read("npm/package-lock.json"),
  "verify.cjs":
    "require('node:assert/strict').ok(require('is-number')(42)); console.log('Verified npm check');\n",
  [existing]: workflow(["npm ci", "npm test"]),
};
samples["existing-pip"] = {
  "requirements.txt": "pytest==9.0.2\n",
  "tests/test_one.py": samples.uv["tests/test_one.py"],
  "tests/test_two.py": samples.uv["tests/test_two.py"],
  [existing]: workflow([
    "python3 -m venv .venv",
    'echo "$PWD/.venv/bin" >> "$GITHUB_PATH"',
    "python -m pip install -r requirements.txt",
    "python -m pytest -q",
  ]),
};
samples["existing-cmake"] = {
  ...samples.cmake,
  [existing]: workflow([
    "cmake -S . -B build",
    "cmake --build build",
    "ctest --test-dir build --output-on-failure",
  ]),
};

samples.mixed = {
  ...samples.uv,
  ...samples.go,
  ...samples.rust,
  ...Object.fromEntries(
    Object.entries(samples["existing-npm"]).filter(([path]) => path !== existing),
  ),
};

const nested = (folder, name) =>
  Object.fromEntries(
    Object.entries(samples[name])
      .filter(([path]) => path !== existing)
      .map(([path, body]) => [`${folder}/${path}`, body]),
  );
samples.nested = {
  ...nested("apps/web", "existing-npm"),
  ...nested("backend", "go"),
  ...nested("modules/parse", "rust"),
  ...nested("services/api", "uv"),
  ...nested("services/report", "existing-pip"),
};
// None of these roots depends on the directory names of the reference app.
// The ignored trees contain real manifests with a failing script on purpose.
samples.custom = {
  ...nested("console.v2", "existing-npm"),
  ...nested("products/ledger/v3/query", "go"),
  ...nested("teams/data/ingest", "existing-pip"),
  ...Object.fromEntries(
    [
      "vendor/lib",
      "tools/examples/app",
      "examples/old",
      "tests/fixtures/bad",
      "node_modules/old",
      ".cache/pkg",
      "web/dist/app",
    ].map((dir) => [`${dir}/package.json`, JSON.stringify({ scripts: { test: "exit 1" } })]),
  ),
};
samples["existing-nested"] = {
  ...nested("apps/web", "existing-npm"),
  [existing]: workflow(["npm ci", "npm test"]).replaceAll(
    "      - run:",
    "      - working-directory: apps/web\n        run:",
  ),
};
const workspaceFiles = Object.fromEntries(
  ["one", "two"].flatMap((name) => [
    [
      `packages/${name}/package.json`,
      JSON.stringify({ name, scripts: { test: "node verify.cjs" } }),
    ],
    [
      `packages/${name}/verify.cjs`,
      `const fs = require('node:fs'); fs.writeFileSync('ran.txt','ok',{flag:'wx'}); console.log('Verified workspace ${name}');\n`,
    ],
  ]),
);
samples["workspace-npm"] = {
  ...workspaceFiles,
  "package.json": JSON.stringify({
    name: "sample",
    private: true,
    workspaces: ["packages/*"],
    scripts: { test: "npm run test --workspaces --if-present" },
  }),
  "package-lock.json": JSON.stringify({
    name: "sample",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: "sample", workspaces: ["packages/*"] },
      "node_modules/one": { resolved: "packages/one", link: true },
      "node_modules/two": { resolved: "packages/two", link: true },
      "packages/one": {},
      "packages/two": {},
    },
  }),
};
samples["workspace-pnpm-light"] = {
  ...workspaceFiles,
  "package.json": JSON.stringify({ name: "sample", private: true, packageManager: "pnpm@10.24.0" }),
  "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
  "pnpm-lock.yaml": `${samples.pnpm["pnpm-lock.yaml"]}  packages/one: {}\n  packages/two: {}\n`,
};
samples["workspace-pnpm"] = {
  ...samples["workspace-pnpm-light"],
  "package.json": JSON.stringify({
    name: "sample",
    private: true,
    packageManager: "pnpm@10.24.0",
    dependencies: { "is-number": "7.0.0" },
  }),
  "pnpm-lock.yaml": `lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      is-number:
        specifier: 7.0.0
        version: 7.0.0
  packages/one: {}
  packages/two: {}
packages:
  is-number@7.0.0:
    resolution: {integrity: sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==}
    engines: {node: '>=0.12.0'}
snapshots:
  is-number@7.0.0: {}
`,
};

export function createSample(root, id) {
  check(Object.hasOwn(samples, id), "Unknown language sample");
  check(!existsSync(join(root, ".git")), "Language samples require an isolated directory");
  const files = samples[id];
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { flag: "wx", mode: name === "gradlew" ? 0o755 : 0o644 });
  }
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/example/sample.git");
  git("add", "-f", "--", ...Object.keys(files));
}
