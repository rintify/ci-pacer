import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { createSample, existing, samples } from "../scripts/stack-fixtures.mjs";
import { projectInfo } from "../src/engines/catalog.mjs";
import { verifyWorkspace } from "../src/engines/nx.mjs";
import { installProject } from "../src/setup/install.mjs";

const github = ".github/workflows/ci-pacer.yml";
const gitlab = ".gitlab-ci.yml";
test("the Nx graph must match every package and target exactly before running checks", () => {
  const required = [
    { root: "packages/one", target: "test" },
    { root: "packages/two", target: "lint" },
  ];
  const tasks = required.map((t) => ({
    projectRoot: t.root.replace("/", "\\"),
    target: { target: t.target },
  }));
  verifyWorkspace(tasks.toReversed(), required);
  for (const bad of [
    [tasks[1]],
    [tasks[1], tasks[1]],
    tasks.concat(tasks),
    [{ projectRoot: "packages/two", target: { target: "test" } }, tasks[1]],
  ]) {
    assert.throws(() => verifyWorkspace(bad, required), /differs/);
  }
});
function checkout(t, target = "github", id = "mixed") {
  const root = mkdtempSync(join(tmpdir(), "ci-pacer-starter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  const path = (f) => join(root, f);
  createSample(root, id);
  if (target === "gitlab")
    git("remote", "set-url", "origin", "ssh://git@gitlab.com/example/team/app.git");
  return {
    git,
    root,
    read: (f) => readFileSync(path(f), "utf8"),
    exists: (f) => existsSync(path(f)),
    put: (f, s) => writeFileSync(path(f), s),
    run: (cmd = "init", options = {}) =>
      installProject(cmd, { dir: root, provision: true, ...options }, () => ({
        runner: "one",
        compressed: Buffer.from("two"),
      })),
  };
}

test("GitHub mixed jobs run each declared check once and fail closed on missing results", (t) => {
  const { run, read } = checkout(t);
  const plan = run();
  const { jobs } = parse(read(github));
  assert.deepEqual(plan.lanes, ["npm", "pytest", "go", "rust"]);
  assert.deepEqual(run("status").lanes, plan.lanes);
  assert.deepEqual(jobs.checks.needs, plan.lanes);
  assert.equal(jobs.checks.if, "always()");
  assert.equal(
    jobs.checks.steps[0].env.PASSED,
    `\${{ needs.npm.result == 'success' && needs.pytest.result == 'success' && needs.go.result == 'success' && needs.rust.result == 'success' }}`,
  );
  assert.equal(jobs.checks.steps[0].run, 'test "$PASSED" = true');
  assert.deepEqual(
    plan.lanes.map((id) => jobs[id].steps.at(-1).run),
    [
      "npm run test",
      "node .cipacer/run.cjs checks --only pytest",
      "node .cipacer/run.cjs checks --only go-vet --only go-test",
      "cargo test",
    ],
  );
  assert.ok(!jobs.rust.steps.some((s) => s.uses?.includes("setup-node")));
  assert.deepEqual(run().changes, []);
});

for (const provider of ["github", "gitlab"]) {
  const file = provider === "github" ? github : gitlab;
  test(`${provider} keeps hand-edited workflows and supports growth from a single job`, (t) => {
    const { run, read, put, git, exists } = checkout(t, provider, "go");
    const original = run();
    assert.deepEqual(original.lanes, ["go"]);
    for (const key of ["Cargo.toml", "Cargo.lock"]) put(key, samples.rust[key]);
    git("add", "Cargo.toml", "Cargo.lock");
    assert.deepEqual(run().lanes, ["go", "rust"]);
    const installed = read(file);
    put(file, `${installed}# user edit\n`);
    assert.throws(() => run(), /edited or missing/);
    assert.throws(() => run("uninstall"), /edited or missing/);
    assert.equal(read(file), `${installed}# user edit\n`);
    put(file, installed);
    run("uninstall");
    assert.equal(exists(file), false);
    assert.equal(read("Cargo.toml"), samples.rust["Cargo.toml"]);
  });
  test(`${provider} will not generate partial green checks when one stack lacks required inputs`, (t) => {
    const { git, run, exists } = checkout(t, provider);
    git("rm", "--cached", "-f", "uv.lock");
    const result = run();
    assert.equal(exists(file), false);
    assert.ok(!result.gitlabChecks && !result.githubChecks);
  });
}
test("generated GitLab image jobs cover exact tasks, optional offline fallback and undo", (t) => {
  const { run, read, exists } = checkout(t, "gitlab");
  const preview = run("init", { "dry-run": true });
  assert.equal(preview.gitlabChecks, true);
  assert.ok(!exists(gitlab));
  const setup = run();
  assert.ok(!exists(github));
  assert.deepEqual(setup.lanes, ["npm", "pytest", "go", "rust"]);
  const ci = parse(read(gitlab));
  assert.deepEqual(run("status").images, setup.images);
  for (const key of setup.lanes) {
    const spec = ci[`check-${key}`];
    assert.equal(setup.images[key], spec.image.name);
    assert.match(spec.image.name, /@sha256:[a-f0-9]{64}$/);
    assert.ok(!spec.allow_failure);
    assert.equal(spec.interruptible, true);
    assert.equal(spec.stage, "test");
  }
  assert.ok(exists(".cipacer/py-run.py"));
  assert.equal(ci["check-pytest"].script.at(-1), "python -I .cipacer/py-run.py 2 python -m pytest");
  assert.equal(ci.workflow.rules[1].when, "never");
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.ok(!exists(".cipacer") && !exists(gitlab));
});
test("no generated GitLab pipeline overwrites existing CI or a look-alike remote", (t) => {
  const { run, put, read } = checkout(t, "gitlab", "go");
  const user = "publish:\n  script: deploy\n";
  put(gitlab, user);
  assert.ok(!run().gitlabChecks);
  assert.equal(read(gitlab), user);
  run("uninstall");
  assert.equal(read(gitlab), user);
  const fake = checkout(t, "github", "go");
  fake.git("remote", "set-url", "origin", "https://gitlab.com.example.org/a/b.git");
  const result = fake.run();
  assert.ok(!result.gitlabChecks && !result.githubChecks && !fake.exists(gitlab));
});

test("existing jobs use the lock of their actual run directory, preserving unrelated text", (t) => {
  const { run, read, put } = checkout(t, "github", "existing-nested");
  const original = read(existing);
  const result = run();
  assert.ok(
    result.actions.some((a) => a.dir === "apps/web" && a.uses.startsWith("actions/cache@")),
  );
  const [checkoutStep, cache, ...steps] = parse(read(existing)).jobs.checks.steps;
  assert.match(cache.with.key, /hashFiles\('apps\/web\/package-lock\.json'\)/);
  assert.deepEqual([checkoutStep, ...steps], parse(original).jobs.checks.steps);
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.equal(read(existing), original);
  const withSetup = original
    .replaceAll("      - working-directory: apps/web\n        run:", "      - run:")
    .replace(
      "    steps:",
      "    defaults:\n      run:\n        working-directory: ./apps/web/\n    steps:",
    )
    .replace(
      "      - run:",
      "      - uses: actions/setup-node@v6\n        with:\n          node-version: 24 # keep\n      - run:",
    );
  put(existing, withSetup);
  run();
  assert.deepEqual(parse(read(existing)).jobs.checks.steps[1].with, {
    "node-version": 24,
    cache: "npm",
    "cache-dependency-path": "apps/web/package-lock.json",
  });
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.equal(read(existing), withSetup);
});

for (const id of ["workspace-npm", "workspace-pnpm", "workspace-pnpm-light"]) {
  test(`${id} generates one complete workspace invocation on both providers`, (t) => {
    for (const provider of ["github", "gitlab"]) {
      const { root, run, read } = checkout(t, provider, id);
      const info = projectInfo(root).workspaceInfo;
      assert.equal(info.manager, id.split("-")[1]);
      assert.deepEqual(info.tasks.map((t) => t.root).sort(), ["packages/one", "packages/two"]);
      const setup = run();
      assert.deepEqual(
        setup.engines.map((e) => e.name),
        id.endsWith("-light") ? [] : ["nx"],
      );
      assert.equal(
        read(provider === "github" ? github : gitlab).match(/checks --workspace/g)?.length,
        1,
      );
      assert.deepEqual(run().changes, []);
      run("uninstall");
    }
  });
}
test("untracked workspace inputs and nonstandard root scripts cannot be lost on auto-install", (t) => {
  const a = checkout(t, "github", "workspace-npm");
  a.git("rm", "--cached", "-f", "packages/one/package.json");
  assert.ok(!a.run().githubChecks);
  const b = checkout(t, "github", "workspace-npm");
  b.put(
    "package.json",
    b
      .read("package.json")
      .replace("npm run test --workspaces --if-present", "node custom-root.cjs"),
  );
  assert.ok(!b.run().githubChecks);
  assert.ok(!b.exists(github));
});
test("unknown, conflicting and dynamic working directories cannot acquire cache hooks", (t) => {
  const { run, read, put } = checkout(t, "github", "existing-nested");
  const original = read(existing);
  for (const after of [
    original.replace("apps/web", "services/other"),
    original.replaceAll("apps/web", "../apps/web"),
    original.replaceAll("apps/web", `\${{ env.APP }}`),
    original.replaceAll("apps/web", "apps/web && whoami"),
    original.replace("on: push", "on: pull_request_target"),
  ]) {
    put(existing, after);
    run();
    assert.equal(read(existing), after);
    run("uninstall");
  }
});

for (const provider of ["github", "gitlab"]) {
  test(`${provider} provisions independent projects with isolated dependency keys and two Python roots`, (t) => {
    const { run, read, exists } = checkout(t, provider, "nested");
    const file = provider === "github" ? github : gitlab;
    const result = run();
    const expected = [
      "apps-web-npm",
      "backend-go",
      "modules-parse-rust",
      "services-api-pytest",
      "services-report-pytest",
    ];
    assert.deepEqual(result.lanes, expected);
    const ci = parse(read(file));
    if (provider === "github") {
      assert.deepEqual(ci.jobs.checks.needs, expected);
      const steps = (id) => ci.jobs[id].steps;
      assert.equal(
        steps("apps-web-npm")[1].with["cache-dependency-path"],
        "apps/web/package-lock.json",
      );
      assert.equal(steps("backend-go")[2].with["go-version-file"], "backend/go.mod");
      assert.equal(steps("modules-parse-rust")[1].with.workspaces, "modules/parse");
      assert.equal(steps("services-api-pytest")[2].with["working-directory"], "services/api");
      assert.equal(
        steps("services-report-pytest")[2].with["cache-dependency-path"],
        "services/report/requirements.txt",
      );
      assert.equal(
        steps("services-report-pytest").at(-1).run,
        "node .cipacer/run.cjs checks --only pytest --dir services/report",
      );
      assert.equal(steps("services-api-pytest").at(-3)["working-directory"], "services/api");
      const timings = steps("services-api-pytest").at(-2);
      assert.ok(timings.with.path.endsWith("/speed-*.json"));
      assert.notEqual(timings.with.key, steps("services-report-pytest").at(-2).with.key);
      assert.equal(steps("services-api-pytest").at(-1).env.CI_PACER_ADAPTIVE, "1");
      assert.ok(!steps("apps-web-npm").some((s) => s.name === "CI Pacer timings"));
    } else {
      const jobs = expected.map((k) => ci[`check-${k}`]);
      assert.equal(new Set(jobs.map((j) => j.cache.key.prefix)).size, 5);
      assert.deepEqual(
        jobs.map((j) => j.cache.key.files[0]),
        [
          "apps/web/package-lock.json",
          "backend/go.sum",
          "modules/parse/Cargo.lock",
          "services/api/uv.lock",
          "services/report/requirements.txt",
        ],
      );
      assert.equal(jobs[3].script[0], "cd 'services/api'");
      assert.match(jobs[3].script.at(-1), /CI_PROJECT_DIR.*\.cipacer\/py-run\.py/);
    }
    assert.deepEqual(run().changes, []);
    run("uninstall");
    assert.ok(!exists(file) && !exists(".cipacer"));
  });
  test(`${provider} refuses partial subproject plans and unsafe directory names`, (t) => {
    for (const invalid of ["missing", "unsafe", "expression"]) {
      const { run, git, exists } = checkout(t, provider, "nested");
      if (invalid === "missing") git("rm", "--cached", "-f", "services/api/uv.lock");
      else if (invalid === "unsafe") git("mv", "apps/web", "apps/web & echo test");
      else git("mv", "services/report", `services/\${{env.INPUT}}`);
      const result = run();
      assert.equal(exists(github) || exists(gitlab), false);
      assert.ok(result.warnings.some((s) => /ambiguous/.test(s)));
    }
  });
}

for (const provider of ["github", "gitlab"]) {
  test(`${provider} discovers tracked checks outside conventional folders and skips examples`, (t) => {
    const { run, root, read, exists } = checkout(t, provider, "custom");
    mkdirSync(join(root, "untracked"));
    writeFileSync(join(root, "untracked", "go.mod"), "module unfinished");
    const file = provider === "github" ? github : gitlab;
    const preview = run("init", { "dry-run": true });
    assert.equal(exists(file), false);
    assert.deepEqual(preview.lanes, [
      "console-v2-npm",
      "products-ledger-v3-query-go",
      "teams-data-ingest-pytest",
    ]);
    const result = run();
    assert.deepEqual(result.lanes, preview.lanes);
    const data = parse(read(file));
    if (provider === "github") {
      assert.deepEqual(data.jobs.checks.needs, result.lanes);
      assert.equal(
        data.jobs["console-v2-npm"].steps[1].with["cache-dependency-path"],
        "console.v2/package-lock.json",
      );
      assert.equal(
        data.jobs["products-ledger-v3-query-go"].steps[2].with["go-version-file"],
        "products/ledger/v3/query/go.mod",
      );
      assert.match(
        data.jobs["teams-data-ingest-pytest"].steps.at(-1).run,
        /--dir teams\/data\/ingest$/,
      );
    } else {
      assert.equal(data["check-console-v2-npm"].script[0], "cd 'console.v2'");
      assert.deepEqual(data["check-products-ledger-v3-query-go"].cache.key.files, [
        "products/ledger/v3/query/go.sum",
      ]);
    }
    assert.deepEqual(run("upgrade").changes, []);
    run("uninstall");
    assert.equal(exists(file) || exists(".cipacer"), false);
  });
  test(`${provider} rejects nested owners and ambiguous job names before writing a partial plan`, (t) => {
    for (const [path, source] of [
      ["products/go.work", "go 1.23"],
      ["teams/data/package.json", "{}"],
      ["products-ledger-v3-query/go.mod", "module duplicate"],
    ]) {
      const { run, root, git, exists, put } = checkout(t, provider, "custom");
      mkdirSync(join(root, path.split("/")[0]), { recursive: true });
      put(path, source);
      git("add", "--", path);
      const result = run();
      assert.ok(result.warnings.some((m) => /ambiguous/.test(m)));
      assert.equal(exists(github) || exists(gitlab), false);
    }
  });
  test(`${provider} never silently drops an existing check on upgrade`, (t) => {
    const { run, git, read } = checkout(t, provider, "custom");
    const file = provider === "github" ? github : gitlab;
    const first = run();
    const before = read(file);
    git("mv", "console.v2", "examples/console.v2");
    const result = run("upgrade");
    assert.ok(result.warnings.some((m) => /retained/.test(m)));
    assert.deepEqual(result.lanes, first.lanes);
    assert.equal(read(file), before);
    assert.deepEqual(run("status").lanes, first.lanes);
    assert.deepEqual(result.engines, first.engines);
    git("mv", "examples/console.v2", "console.v2");
    assert.deepEqual(run("upgrade").changes, []);
  });
}
test("existing custom working directories are matched without rewriting the test command", (t) => {
  const { run, git, root, put, read } = checkout(t, "github", "existing-nested");
  mkdirSync(join(root, "platform", "devices"), { recursive: true });
  git("mv", "apps/web", "platform/devices/browser.v2");
  const original = read(existing).replaceAll("apps/web", "platform/devices/browser.v2");
  put(existing, original);
  const result = run();
  assert.ok(result.actions.some((a) => a.dir === "platform/devices/browser.v2"));
  assert.match(read(existing), /hashFiles\('platform\/devices\/browser\.v2\/package-lock\.json'\)/);
  assert.deepEqual(run().changes, []);
  run("uninstall");
  assert.equal(read(existing), original);
});
