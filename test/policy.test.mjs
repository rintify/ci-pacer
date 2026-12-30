import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { parse } from "yaml";

const source = readFileSync(new URL("../src/policy.ts", import.meta.url), "utf8");
const policy = await import(
  `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`
);

test("the disposable replay measures branch push coverage even when dispatched from a tag", () => {
  const workflow = parse(
    readFileSync(new URL("../.github/workflows/benchmark.yml", import.meta.url), "utf8"),
  );
  const script = workflow.jobs.replay.steps.find((s) =>
    s.name?.startsWith("Run the selected suite"),
  ).run;
  const command = script.split("\n").find((s) => s.endsWith("profile -- node tools/ci.ts"));
  const environment = Object.fromEntries(
    [...command.matchAll(/(GITHUB_[A-Z_]+)=(\w+)/g)].map(([, key, value]) => [key, value]),
  );
  assert.deepEqual(policy.coveragePolicy("push", "tag", true, true), {
    coverage: false,
    records: false,
  });
  assert.deepEqual(
    policy.coveragePolicy(environment.GITHUB_EVENT_NAME, environment.GITHUB_REF_TYPE, true, true),
    { coverage: true, records: true },
  );
  assert.ok(script.indexOf(command) < script.indexOf("node tools/record.ts pack"));
});

test("missing workspaces force full checks before scenarios and unsafe paths keep direct checks", () => {
  const events = [];
  const steps = {
    installed: () => false,
    full: () => events.push("full"),
    scenarios: () => events.push("bdd"),
    tools: () => events.push("tools"),
    projects: () => events.push("projects"),
  };
  policy.runChecks({ check: ["gone"], bdd: false }, steps);
  policy.runChecks({ check: [], tools: ["test"], bdd: false }, steps);
  policy.runChecks({ check: ["known"], tools: [], bdd: true }, { ...steps, installed: () => true });
  assert.deepEqual(events, ["full", "bdd", "tools", "projects", "bdd"]);
  const direct = [];
  assert.equal(
    policy.selectChange(
      ["file"],
      true,
      (paths) => ({ direct: paths, rest: [] }),
      (files) => direct.push(...files),
      assert.fail,
      assert.fail,
    ),
    "all",
  );
  assert.deepEqual(direct, ["file"]);
});
test("validation groups reject invalid paths, skipped suites and missing results", () => {
  const plan = policy.validation({
    groups: { ui: ["export$", null], integration: [null, "heavy$"] },
    check: "check",
    verify: "verify",
    prefix: "test (",
    suffix: ")",
    translate: String,
    workspace: /^src$/,
    tool: /^test$/,
    feature: /^\w+$/,
  });
  const value = {
    check: ["src"],
    tools: [],
    ui: ["export"],
    integration: [],
    bdd: false,
    verify: false,
    coverage: false,
  };
  assert.deepEqual(plan.planned(plan.parseSelection(JSON.stringify(value))), ["check", "ui-1/2"]);
  assert.throws(() => plan.parseSelection(JSON.stringify({ ...value, ui: ["../x"] })));
  assert.equal(plan.complete(value, []), false);
  assert.deepEqual(plan.work(value, "ui-2/2").ui, undefined);
});
test("graph traversal keeps cyclic consumers and skips only recognized documents", () => {
  assert.equal(
    policy.changedInputs(["readme"], true, () => true),
    "all",
  );
  assert.equal(
    policy.changedInputs([], false, () => true),
    "all",
  );
  assert.equal(
    policy.changedInputs(["readme"], false, () => true),
    "docs",
  );
  assert.deepEqual(
    policy.changedInputs(["readme", "main"], false, (p) => p === "readme"),
    ["main"],
  );
  const graph = new Map([
    ["unit", ["lib"]],
    ["main", ["lib"]],
    ["lib", ["main"]],
    ["unrelated", []],
  ]);
  assert.deepEqual(policy.reverseImpact(graph, ["main"], (x) => x === "unit").tools, ["unit"]);
  const packages = Array.from(graph, ([name, uses]) => ({ dir: name, name, uses }));
  assert.deepEqual(
    [...policy.consumers(new Set(["lib"]), packages, () => true)],
    ["lib", "unit", "main"],
  );
  assert.equal(
    policy.consumers(new Set(["missing"]), packages, () => true),
    undefined,
  );
});
test("explicit and default lanes partition, ambiguous assignment never passes", () => {
  const { active, targets, lane } = policy.lanes({ test: ["red$", null] }, ["lint"]);
  assert.deepEqual(active("test", ["red", "future"], String), ["test-1/2", "test-2/2"]);
  assert.deepEqual(active("test", ["future"], String), ["test-2/2"]);
  assert.deepEqual(targets(["red", "x.ts"], "test-2/2", String), ["x\\.ts$"]);
  assert.throws(() => lane("test-1/3"));
  assert.throws(() => policy.lanes({ x: ["x"] }, []));
  assert.throws(() => policy.lanes({ x: ["x", "x", null] }, []).active("x", ["x"], String));
  const job = { name: "test 1", conclusion: "success" };
  assert.ok(policy.allSucceeded(["test 1"], [job], "test "));
  for (const jobs of [[], [job, job], [{ ...job, conclusion: "failure" }]])
    assert.ok(!policy.allSucceeded(["test 1"], jobs, "test "));
});
test("a newer failure blocks reuse even with an earlier successful gate", () => {
  const { previousSuccess, mainSelection } = policy.githubPolicy({
    workflow: "ci.yml",
    gate: "ready",
    branch: "trunk",
    emptyEdit: "label",
    marker: "ok",
  });
  const sha = "a".repeat(40),
    base = "b".repeat(40),
    head = "c".repeat(40),
    tree = "d".repeat(40);
  const item = {
    id: 1,
    head_sha: head,
    status: "completed",
    run_started_at: "2026-01-01T00:00:00Z",
    run_number: 1,
    run_attempt: 1,
    conclusion: "success",
  };
  const identity = `ok 4 ${base} ${head} ${tree}`;
  const pass =
    (runs, count = 1) =>
    (key, commit) =>
      previousSuccess(3, commit, key, (path) =>
        path.startsWith("workflows/ci.yml/")
          ? { workflow_runs: runs, total_count: runs.length }
          : {
              jobs: [
                {
                  name: "ready",
                  conclusion: "success",
                  steps: [{ name: identity, conclusion: "success" }],
                },
              ],
              total_count: count,
            },
      );
  const input = { sha, base, tree, branch: "refs/heads/trunk", parents: [base], attempt: "1" };
  const pulls = () => [
    {
      number: 4,
      merged_at: "yes",
      merge_commit_sha: sha,
      base: { ref: "trunk" },
      head: { sha: head },
    },
  ];
  assert.equal(mainSelection(input, pulls, pass([item])), "same");
  assert.equal(mainSelection(input, pulls, pass([item], 2)), "diff");
  assert.equal(mainSelection(input, pulls, pass([{ ...item, run_attempt: undefined }])), "diff");
  assert.equal(mainSelection({ ...input, tree: sha }, pulls, pass([item])), "diff");
  assert.equal(
    mainSelection(input, pulls, pass([item, { ...item, run_number: 2, conclusion: "failure" }])),
    "diff",
  );
  assert.equal(mainSelection({ ...input, parents: [] }, pulls, pass([item])), "all");
});

test("coverage union drops mixed revisions, keeps incompletes and chooses the tightest span", () => {
  const record = (hash, name) => ({
    features: [name],
    incomplete: ["retry"],
    files: {
      f: {
        hash,
        loaded: [name],
        functions: [
          [1, 9, [name]],
          [2, 5, ["inner"]],
        ],
      },
    },
  });
  const a = record("1", "one"),
    b = record("1", "two");
  const index = policy.combineRecords([a, b]);
  assert.deepEqual(index.incomplete, ["retry"]);
  assert.deepEqual(index.files.f.loaded, ["one", "two"]);
  assert.deepEqual(
    policy.hitTests(index.files.f.functions, 2, 1, () => true, []),
    ["inner"],
  );
  assert.deepEqual(
    policy.hitTests(index.files.f.functions, 2, 1, () => false, []),
    ["one", "two"],
  );
  assert.equal(policy.combineRecords([a, record("2", "other"), b]).files.f, undefined);
  assert.deepEqual(
    policy.missingRecords(["a", "b"], ["a.json"], (x) => `${x}.json`),
    ["b"],
  );
});
test("history stops on deletion, merge, unknown records and non-doc changes", () => {
  const parent = "1".repeat(40);
  const start = "2".repeat(40);
  for (const [diff, expected] of [
    ["M\0readme\0", parent],
    ["D\0readme\0", start],
    ["M\0code\0", start],
    ["A\0", start],
  ]) {
    const h = policy.historyIndex(
      (_, cmd, ...args) => (cmd === "show" ? (args.at(-1) === start ? parent : "merge") : diff),
      (paths) => paths.every((p) => p === "readme"),
    );
    assert.equal(h.baseline(start), expected);
    assert.equal(h.diverged(start, parent, [{ parents: [], removed: [] }]), true);
  }
});
test("gate requires a complete tag plan and an exact list of successful checks", () => {
  const validate = (jobs) => policy.allSucceeded(["check"], jobs, "check");
  const jobs = [{ name: "app / check", conclusion: "success" }];
  assert.equal(policy.jobGate("success", "tag", false, jobs, "app / ", validate), false);
  assert.equal(policy.jobGate("success", "tag", true, jobs, "app / ", validate), true);
  assert.equal(policy.jobGate("failure", "branch", true, jobs, "app / ", validate), false);
  assert.throws(() => policy.publishPlan("all", ["x", "x"], ["x"], false));
  assert.deepEqual(policy.publishPlan("docs", [], ["x"], false).skipped, ["x"]);
});

test("indexed coverage equals the nearest preceding marker in each compiled form", () => {
  const forms = [
    [
      [1, 7, true],
      [1, 9, false],
      [3, 2, true],
      [1, 7, false],
    ],
    [
      [1, 5, true],
      [1, 8, false],
      [2, 5, true],
    ],
  ];
  const hit = policy.coverageLookup(forms);
  for (let line = 0; line < 5; line++)
    for (let col = 0; col < 15; col++) {
      const expected = forms.some(
        (form) =>
          form
            .filter(([l, c]) => l === line && c <= col)
            .sort((a, b) => a[1] - b[1])
            .at(-1)?.[2],
      );
      assert.equal(hit(line, col), expected);
    }
  const changed = policy.changedLines("+++ b/src/a\n@@ -2 +3,2 @@\n+++ b/b\n@@ -9 +10 @@", (p) =>
    p.startsWith("src/"),
  );
  assert.deepEqual([...changed.get("src/a")], [3, 4]);
  assert.equal(changed.size, 1);
});
