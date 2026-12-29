import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCI } from "../src/setup/detect.mjs";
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
test("single commands, inline lists and nested jobs keep comments and round trip exactly", () => {
  for (const [provider, source] of [
    ["gitlab", "job:\n  script: npm test # written by user\n"],
    ["gitlab", "job:\n  script:   'npm test -- --all' # quoted"],
    ["gitlab", "job: { script: [npm test, npm run lint] } # comment\n"],
    ["gitlab", 'job:\n  script: [ "npx jest",\n    "node --test" ]\n'],
    ["travis", "language: node_js\nscript: npm test\n"],
    ["buildkite", 'steps:\n  - command: "cargo test" # important\n    label: Run\n'],
    ["buildkite", "steps:\n  - label: Test\n    commands: pytest\n"],
    [
      "bitbucket",
      "pipelines:\n  pull-requests:\n    '**':\n      - step:\n          script: [pytest]\n",
    ],
    [
      "bitbucket",
      "pipelines:\n  branches:\n    main:\n      - step:\n          script:\n            - go test ./...\n",
    ],
    [
      "azure",
      "stages:\n- stage: checks\n  jobs:\n  - job: unit\n    steps:\n    - script: npm test\n",
    ],
    ["azure", "jobs:\n- job: unit\n  steps:\n    - script: npm test\n"],
    ["woodpecker", "steps:\n  unit:\n    image: node:24\n    commands: [npm test]\n"],
  ]) {
    const r = integrate(source, provider);
    assert.ok(r, source);
    assert.ok(!/ +\n/u.test(r.text));
    assert.equal(detach(r.text, r.hooks), source);
    assert.equal(integrate(r.text, provider), null);
  }
});
test("removing scalar hooks keeps added user commands as separate commands", () => {
  const { text, hooks } = integrate("test:\n  script: npm test # original\n", "gitlab", [], {
    partial: true,
  });
  const extended = `${text}    - npm run lint # added later\n`;
  const restored = detach(extended, hooks);
  assert.deepEqual(parseCI(restored).data.test.script, ["npm test", "npm run lint"]);
  assert.match(restored, /# original\n {4}- npm run lint # added later/);
  assert.throws(() => detach(text.replace("npm test", ""), hooks));
});
test("existing cache directives, deploy commands and runner overrides are not replaced", () => {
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
    workflow.replace("with:", "with: &common"),
  ]) {
    assert.equal(checked(candidate), null);
  }
  assert.equal(integrate("job:\n  script: [npm test, deploy prod]\n", "gitlab"), null);
  assert.equal(
    integrate("job:\n  script: |\n    npm test\n", "gitlab", [], { partial: true }),
    null,
  );
  assert.equal(integrate("job:\n  script: &common [npm test]\n", "gitlab"), null);
  assert.equal(integrate("job:\n  script:\n    - deploy prod\n", "gitlab"), null);
  assert.equal(integrate("job:\n  tags: [windows]\n  script:\n    - npm test\n", "gitlab"), null);
});
test("dependency caching is conditional on the corresponding lock and setup order", () => {
  const sample = (tool, install, before = "") => `on: pull_request
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
${before}      - uses: actions/setup-${tool}
        with:
          ${tool.split("@")[0]}-version: 22
      - run: ${install}
`;
  const before = "      - uses: pnpm/action-setup@v4\n";
  for (const [manager, file, source] of [
    ["pnpm", "pnpm-lock.yaml", sample("node@v4", "pnpm install --frozen-lockfile", before)],
    ["yarn", "yarn.lock", sample("node@v4", "yarn install --frozen-lockfile")],
    ["maven", "pom.xml", sample("java@v5", "./mvnw -B clean verify")],
  ]) {
    const r = integrate(source, "github", [file]);
    assert.ok(r.text.includes(`cache: ${manager}`));
    assert.equal(detach(r.text, r.hooks), source);
    assert.equal(integrate(source, "github"), null);
    assert.equal(integrate(source, "github", [file], { observe: true }), null);
    assert.equal(integrate(`permissions: write-all\n${source}`, "github", [file]), null);
  }
  const pnpm = sample("node@v4", "pnpm install --frozen-lockfile");
  assert.equal(integrate(pnpm, "github", ["pnpm-lock.yaml"]), null);
  assert.equal(
    integrate(sample("node@v4", "npm ci"), "github", ["package-lock.json", "yarn.lock"]),
    null,
  );
});
test("automatic GitLab download caches are per-job and never replace inherited configuration", () => {
  const src = `js:
  script:
    - npm ci
    - npm test
python:
  before_script:
    - python -m pip install -r requirements.txt
  script:
    - pytest -q
`;
  const profiles = { npm: true, pip: true };
  const changes = integrate(src, "gitlab", [], { profiles });
  const { data } = parseCI(changes.text);
  assert.deepEqual(data.js.cache.paths, [".ci-pacer/npm/_cacache/"]);
  assert.equal(data.python.variables.PIP_CACHE_DIR, "$CI_PROJECT_DIR/.ci-pacer/pip");
  assert.deepEqual(data.python.before_script, parseCI(src).data.python.before_script);
  assert.equal(detach(changes.text, changes.hooks), src);
  for (const prefix of [
    "include: base.yml\n",
    "default:\n  image: node\n",
    "variables:\n  PIP_CACHE_DIR: mine\n",
  ]) {
    const edit = integrate(prefix + src, "gitlab", [], { profiles });
    assert.equal(parseCI(edit.text).data.js.cache, undefined);
    assert.equal(detach(edit.text, edit.hooks), prefix + src);
  }
  assert.equal(
    parseCI(integrate(src, "gitlab", [], { profiles, partial: true }).text).data.python.cache,
    undefined,
  );
});
test("GitLab reuses only explicit local npm download caches and preserves the install command", () => {
  const script = "test:\n  script:\n    - npm ci --cache .npm --prefer-offline\n    - npm test\n";
  const locks = ["package-lock.json"];
  const next = integrate(script, "gitlab", locks);
  const { data } = parseCI(next.text);
  assert.deepEqual(data.test.cache.paths, [".npm/_cacache/"]);
  assert.deepEqual(data.test.script, parseCI(script).data.test.script);
  assert.equal(data.test.after_script.length, 1);
  for (const prefix of [
    "include: remote.yml\n",
    "default:\n  after_script: [echo cleanup]\n",
    "after_script: [cleanup]\n",
  ]) {
    const edit = integrate(prefix + script, "gitlab", locks);
    assert.ok(!parseCI(edit.text).data.test.after_script);
    assert.equal(detach(edit.text, edit.hooks), prefix + script);
  }
  assert.equal(detach(next.text, next.hooks), script);
  for (const input of [
    `cache: []\n${script}`,
    `include: remote.yml\n${script}`,
    script.replace("  script:", "  cache: []\n  script:"),
    script.replace(" --cache .npm", ""),
  ])
    assert.ok(!integrate(input, "gitlab", locks).text.includes("ci-pacer-npm"));
  assert.ok(!integrate(script, "gitlab", locks, { observe: true }).text.includes("ci-pacer-npm"));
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
