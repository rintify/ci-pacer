import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { installProject } from "../src/setup/install.mjs";
import { createSample, existing, samples } from "./stack-fixtures.mjs";

const runCases = [
  "bats",
  "existing-npm",
  "existing-pip",
  "existing-cmake",
  "existing-nested",
  "workspace-npm",
  "workspace-pnpm",
  "workspace-pnpm-light",
  "go",
  "rust",
  "uv",
  "cmake",
  "maven",
  "pnpm",
  "bun",
  "yarn",
  "ruby",
  "deno",
  "mise",
  "beam",
  "php",
  "gradle",
  "dotnet",
  "dart",
];
const workflow = fileURLToPath(new URL("../.github/workflows/stack-proof.yml", import.meta.url));
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const aggregate = { mixed: "checks", nested: "nested-checks", custom: "custom-checks" };
const docker = ["docker", "existing-docker"];
const planned = (dir, id) => {
  const jobs = parse(
    readFileSync(
      join(dir, samples[id][existing] ? existing : ".github/workflows/ci-pacer.yml"),
      "utf8",
    ),
  ).jobs;
  return Object.hasOwn(aggregate, id) ? jobs : jobs.checks.steps;
};
const skip = (steps) =>
  steps[1]?.uses?.startsWith("actions/setup-node@") && !steps[1].with?.cache ? 2 : 1;
function verify(report, id) {
  if (docker.includes(id)) {
    assert.ok(report.actions.some((a) => a.uses.startsWith("docker/setup-buildx-action@")));
    assert.ok(report.actions.some((a) => a.uses.startsWith("docker/build-push-action@")));
    if (id === "docker") assert.deepEqual(report.lanes, ["docker"]);
    else assert.ok(report.actions.every((a) => a.file === existing));
    return;
  }
  if (id === "bats") {
    assert.deepEqual(
      report.engines.map((e) => e.name),
      ["bats", "rush"],
    );
    assert.deepEqual(report.lanes, ["bats"]);
  }
  if (id.startsWith("workspace-")) {
    assert.deepEqual(
      report.engines.map((e) => e.name),
      id.endsWith("-light") ? [] : ["nx"],
    );
    assert.deepEqual(report.lanes, [id.split("-")[1]]);
  }
  if (id === "custom") {
    assert.deepEqual(report.lanes, [
      "console-v2-npm",
      "products-ledger-v3-query-go",
      "teams-data-ingest-pytest",
    ]);
    assert.deepEqual(report.engines.map((e) => e.name).sort(), ["execnet", "moon", "pytest-xdist"]);
  }
  if (id === "nested") {
    assert.deepEqual(report.lanes, [
      "apps-web-npm",
      "backend-go",
      "modules-parse-rust",
      "services-api-pytest",
      "services-report-pytest",
    ]);
    assert.deepEqual(report.engines.map((e) => e.name).sort(), ["execnet", "moon", "pytest-xdist"]);
  }
  if (id === "mixed") {
    assert.deepEqual(report.lanes, ["npm", "pytest", "go", "rust"]);
    assert.deepEqual(report.engines.map((e) => e.name).sort(), ["execnet", "moon", "pytest-xdist"]);
  }
  if (!samples[id][existing])
    return assert.equal(report.githubChecks, true, `Missing workflow for ${id}`);
  const name = id === "existing-cmake" ? "Mozilla-Actions/sccache-action" : "actions/cache";
  assert.ok(
    report.actions.some((a) => a.uses.startsWith(`${name}@`) && a.file === existing),
    JSON.stringify(report.warnings),
  );
  if (id === "existing-pip") assert.equal(report.accelerated[0]?.engine, "pytest-xdist");
  if (id === "existing-nested") assert.ok(report.actions.some((a) => a.dir === "apps/web"));
}

function sample(id) {
  const dir = mkdtempSync(join(tmpdir(), "ci-pacer-sample-"));
  try {
    createSample(dir, id);
    const options = { dir, provision: true, pinned: true };
    const run = (cmd) =>
      installProject(cmd, options, () => ({ runner: "test", compressed: Buffer.from("sample") }));
    const result = run("init");
    verify(result, id);
    const steps = planned(dir, id);
    if (["rust", "gradle", "maven", "dotnet", "existing-npm"].includes(id)) {
      assert.deepEqual(result.engines, [], "single checks do not need an external scheduler");
      assert.ok(!steps.some((s) => s.uses?.startsWith("actions/setup-node@")));
    }
    assert.deepEqual(run("init").changes, []);
    run("uninstall");
    assert.equal(execFileSync("git", ["diff", "--name-only"], { cwd: dir, encoding: "utf8" }), "");
    for (const [file, data] of Object.entries(samples[id]))
      assert.equal(readFileSync(join(dir, file), "utf8"), data);
    return steps;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function generate() {
  const covered = [...docker, ...Object.keys(aggregate), ...runCases].sort();
  assert.deepEqual(covered, Object.keys(samples).sort(), "Every sample needs exactly one proof");
  const fixtures = Object.fromEntries(Object.keys(samples).map((id) => [id, sample(id)]));
  const [checkout, node] = fixtures.go;
  const steps = [
    { ...checkout, with: { ...checkout.with, path: "pacer" } },
    node,
    {
      name: "Prepare a clean consumer using the release bundle",
      env: { PACER_SAMPLE: `\${{ matrix.stack }}` },
      run: 'npm ci --cache "$RUNNER_TEMP/pacer-npm" --prefix pacer --ignore-scripts --no-audit --no-fund\nnpm run --prefix pacer build\nnode pacer/scripts/stack-proof.mjs --prepare\nmv -T -- pacer "$RUNNER_TEMP/ci-pacer-source"\ntest ! -e pacer',
    },
  ];
  for (const id of runCases) {
    const first = skip(fixtures[id]);
    assert.deepEqual(fixtures[id].slice(0, first), [checkout, node].slice(0, first));
    steps.push(
      ...fixtures[id].slice(first).map((entry) => ({ if: `matrix.stack == '${id}'`, ...entry })),
    );
  }
  steps.push({
    if: "startsWith(matrix.stack, 'workspace-')",
    name: "Verify both workspace markers",
    run: 'test "$(cat packages/one/ran.txt)" = ok && test "$(cat packages/two/ran.txt)" = ok',
  });
  steps.push({
    if: "startsWith(matrix.stack, 'bats')",
    name: "Verify both Bats files ran exactly once",
    run: 'test "$(cat first.txt)" = yes && test "$(cat second.txt)" = yes',
  });
  steps.push({
    if: "matrix.stack == 'cmake' || matrix.stack == 'existing-cmake'",
    name: "Exercise warm compiler cache",
    env: { SCCACHE_GHA_ENABLED: "true" },
    run: "cmake --build build --clean-first --parallel 2\nsccache --show-stats | tee stats.txt\ngrep -E '^Cache hits +[1-9]' stats.txt",
  });
  steps.push({
    name: "Return the source checkout for action cleanup",
    if: "always()",
    run: 'if [ -d "$RUNNER_TEMP/ci-pacer-source" ]; then mv -T -- "$RUNNER_TEMP/ci-pacer-source" pacer; fi',
  });
  const lanes = {};
  for (const id of docker) {
    assert.deepEqual(fixtures[id][0], checkout);
    lanes[id] = {
      "runs-on": "ubuntu-latest",
      "timeout-minutes": 8,
      steps: [
        steps[0],
        steps[1],
        { ...steps[2], env: { PACER_SAMPLE: id } },
        ...fixtures[id].slice(1),
        {
          name: "Verify Buildx provisioned",
          if: "steps.ci_pacer_buildx.outcome != 'success' || steps.ci_pacer_deps.outcome != 'success' || steps.ci_pacer_test.outcome != 'success'",
          run: "exit 1",
        },
        steps.at(-1),
      ],
    };
  }
  for (const [sample, gate] of Object.entries(aggregate))
    for (const [id, job] of Object.entries(fixtures[sample])) {
      if (id === "checks") {
        lanes[gate] = job;
        continue;
      }
      assert.deepEqual(job.steps[0], checkout);
      assert.ok(!Object.hasOwn(lanes, id));
      lanes[id] = {
        ...job,
        steps: [
          steps[0],
          steps[1],
          { ...steps[2], env: { PACER_SAMPLE: sample, PACER_LANE: id } },
          ...job.steps.slice(1),
          steps.at(-1),
        ],
      };
    }
  const output = {
    name: "Generated CI checks",
    on: { workflow_dispatch: {} },
    permissions: { contents: "read" },
    jobs: {
      ...lanes,
      verify: {
        "runs-on": "ubuntu-latest",
        "timeout-minutes": 8,
        strategy: { "fail-fast": false, "max-parallel": 5, matrix: { stack: runCases } },
        steps,
      },
    },
  };
  console.log(`Verified installation, repeat and undo for ${Object.keys(fixtures).length} stacks.`);
  return `# Generated by node scripts/stack-proof.mjs --write\n${stringify(output, { lineWidth: 0, aliasDuplicateObjects: false })}`;
}
if (process.argv[2] === "--prepare") {
  const dir = realpathSync(process.cwd());
  const id = process.env.PACER_SAMPLE;
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(dir, realpathSync(process.env.GITHUB_WORKSPACE));
  assert.equal(root, join(dir, "pacer"));
  assert.ok(runCases.includes(id) || Object.hasOwn(aggregate, id) || docker.includes(id));
  createSample(dir, id);
  if (id === "gradle") {
    execFileSync("gradle", ["--no-daemon", "wrapper", "--gradle-version", "8.14.3"], {
      cwd: dir,
      stdio: "inherit",
    });
    execFileSync("git", ["add", "-f", "--", "gradlew", "gradle/wrapper"], { cwd: dir });
  }
  const output = execFileSync(process.execPath, ["pacer/dist/ci-pacer.mjs", "setup", "--pinned"], {
    cwd: dir,
    encoding: "utf8",
  });
  const report = JSON.parse(output);
  verify(report, id);
  assert.ok(
    report.engines.every((e) => e.state === "installed" || e.state === "cached"),
    JSON.stringify(report.engines),
  );
  const { jobs } = parse(readFileSync(workflow, "utf8"));
  const installed = planned(dir, id);
  if (docker.includes(id)) {
    assert.deepEqual(installed.slice(1), jobs[id].steps.slice(3, -2));
    console.log(`${id}: generated builder and uncached test command verified.`);
  } else if (Object.hasOwn(aggregate, id)) {
    const lane = process.env.PACER_LANE;
    assert.ok(report.lanes.includes(lane));
    assert.deepEqual(installed.checks, jobs[aggregate[id]]);
    assert.deepEqual(installed[lane].steps.slice(1), jobs[lane].steps.slice(3, -1));
    console.log(`Testing ${id} / ${lane} with the generated aggregate check.`);
  } else {
    const selected = jobs.verify.steps
      .filter(
        (s) => s.if === `matrix.stack == '${id}'` && s.name !== "Exercise warm compiler cache",
      )
      .map(({ if: _condition, ...s }) => s);
    assert.deepEqual(installed.slice(skip(installed)), selected);
    console.log(`${id}: generated actions and commands match the steps about to run.`);
  }
} else if (process.argv[2] === "--write") {
  writeFileSync(workflow, generate());
} else assert.equal(readFileSync(workflow, "utf8").replaceAll("\r\n", "\n"), generate());
