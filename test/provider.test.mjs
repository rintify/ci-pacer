import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { application, detach, integrate } from "../src/setup/hooks.mjs";
import { insightReport, likelyGate } from "../src/setup/insights.mjs";

for (const [provider, source] of Object.entries({
  gitlab: "test:\n  script:\n    - npm test\n",
  circleci: "version: 2.1\njobs:\n  ci:\n    steps:\n      - checkout\n      - run: npm test\n",
  buildkite: "steps:\n  - commands:\n      - cargo test\n",
  bitbucket: "pipelines:\n  default:\n    - step:\n        script:\n          - pytest\n",
  azure: "pool:\n  vmImage: ubuntu-latest\nsteps:\n  - script: go test ./...\n",
  codebuild: "version: 0.2\nphases:\n  build:\n    commands:\n      - npm test\n",
  travis: "language: node_js\nscript:\n  - npm test\n",
  drone: "kind: pipeline\nsteps:\n  - name: test\n    commands:\n      - npm test\n",
  woodpecker: "steps:\n  - name: test\n    commands:\n      - npm test\n",
  gitea:
    "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: node --test\n",
  forgejo:
    "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: cargo test\n",
})) {
  test(`${provider}: first supported test job gets one removable non-blocking hook`, () => {
    const r = integrate(source, provider);
    assert.ok(r);
    assert.equal(r.hooks.length, 1);
    assert.match(r.text, /node \.cipacer\/run\.cjs ci\) \|\| true/u);
    assert.equal(detach(r.text, r.hooks), source);
    assert.equal(integrate(r.text, provider), null);
  });
}
test("existing cache directives, deploy commands, runner overrides and flow YAML are not replaced", () => {
  const workflow =
    "on: push\njobs:\n  tests:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n      - run: pip install -r requirements.txt\n      - run: pytest\n";
  const checked = (source) => integrate(source, "github", ["requirements.txt"]);
  assert.ok(checked(workflow).text.includes("cache: pip"));
  assert.equal(integrate(workflow, "github", []), null);
  for (const candidate of [
    workflow.replace("on: push", "on: pull_request_target"),
    workflow.replace("ubuntu-latest", "self-hosted"),
    workflow.replace("with:", "with:\n          cache: false"),
    workflow.replace("python@v5", "python@v2"),
    workflow.replace("checkout@v4", "other@v4"),
    workflow.replace("requirements.txt", "other.txt"),
  ]) {
    assert.equal(checked(candidate), null);
  }
  assert.equal(integrate("job:\n  script: [npm test]\n", "gitlab"), null);
  assert.equal(integrate("job:\n  script:\n    - deploy prod\n", "gitlab"), null);
  assert.equal(integrate("job:\n  tags: [windows]\n  script:\n    - npm test\n", "gitlab"), null);
});
test("application adapter uses original selection and upgrades old snapshots without overriding them", () => {
  const workflow = `on: push
jobs:
  plan:
    outputs:
      suites: \${{ steps.plan.outputs.suites }}
    steps:
      - id: plan
        env:
          SUITE: plan
        run: |
          node tools/ci.ts
  validate:
    steps:
      - env:
          SUITE: \${{ matrix.suite }}
          SELECTION: \${{ needs.plan.outputs.selection }}
        run: node tools/ci.ts
`;
  const ts = `const { ui, integration, verify } = work(selection, ci ? process.env.SUITE : undefined);
if (ui) {
  pnpm("exec", "playwright", "test", "--project=ui", ...ui);
}
if (integration) {
  pnpm("exec", "playwright", "test", "--project=integration", ...integration);
}
`;
  const next = application(workflow, ts);
  assert.ok(!next.old);
  assert.match(next.yaml.text, /node \.cipacer\/run.cjs casru-plan/);
  assert.equal(detach(next.yaml.text, next.yaml.hooks), workflow);
  assert.equal(detach(next.ts.text, next.ts.hooks), ts);
  assert.equal(application(next.yaml.text, next.ts.text), null);
  const legacy = next.yaml.text.replace(
    /node \.cipacer\/run\.cjs casru-plan .*/u,
    "node .github/ci-pacer/examples/casru/prepare.mjs",
  );
  const update = application(legacy, next.ts.text);
  assert.equal(update.old, true);
  assert.equal(update.ts.text, next.ts.text);
  assert.equal(detach(update.yaml.text, update.yaml.hooks), legacy);
});
test("insight summaries focus on a likely gate and suppress untrusted markup", () => {
  const read = (file) =>
    readFileSync(new URL(`../examples/casru/${file}`, import.meta.url), "utf8");
  const runs = JSON.parse(read("gate-runs.json"));
  const yaml = read("needs.yml");
  assert.equal(likelyGate(yaml), "pr-ci");
  const report = insightReport(runs, yaml);
  assert.match(report, /pr-ci/);
  assert.match(report, /validate \(ui\)/);
  assert.doesNotMatch(report, /coverage/);
  for (const run of runs) for (const job of run.jobs) job.name = "|[link](x) <i>@user</i>";
  assert.doesNotMatch(insightReport(runs), /\[link\]|<i>|@user/);
});
