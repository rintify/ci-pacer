import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { existing, samples } from "../scripts/stack-fixtures.mjs";
import { dockerPlan, dockerSteps } from "../src/setup/docker.mjs";
import { detach, integrate } from "../src/setup/hooks.mjs";

const sample = samples.docker;
const files = Object.keys(sample);
const body = sample.Dockerfile;
const digest = dockerPlan(body, files);
const flow = samples["existing-docker"][existing];

test("Buildx exports dependencies only for a known manifest and stage graph", () => {
  assert.ok(dockerPlan(`# dependencies \u4f9d\u5b58\n${body}`, files));
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(dockerPlan(body.replaceAll("\n", "\r\n"), files), digest);
  assert.notEqual(dockerPlan(body.replace("24-alpine", "22"), files), digest);
  assert.equal(dockerPlan(body, ["package.json"]), null);
  assert.ok(dockerPlan(samples["existing-docker"].Dockerfile, ["requirements.txt"]));
  assert.ok(
    dockerPlan(
      "FROM golang:1.25 AS deps\nWORKDIR /build\nCOPY go.mod go.sum ./\nRUN go mod download\nFROM deps AS test\nCOPY . .\nRUN go test ./...\n",
      ["go.mod", "go.sum"],
    ),
  );
  for (const s of [
    `# syntax=my/frontend\n${body}`,
    `${body}RUN npm publish\n`,
    body.replace("FROM node", "FROM registry/node"),
    body.replace("npm ci", "npm ci && echo hi"),
    body.replace("npm ci", "--mount=type=secret,id=token npm ci"),
    body.replace("package.json package-lock.json", "."),
    body.replace("package.json package-lock.json", "*"),
    body.replace("package.json package-lock.json", "package.json .npmrc"),
    body.replace("AS test", "AS release"),
    body.replace("FROM deps", "FROM base"),
    body.replace("WORKDIR", "ARG TOKEN\nWORKDIR"),
    body.replace("WORKDIR", "ONBUILD RUN test\nWORKDIR"),
    body.replace("RUN node --test", "CMD node --test"),
    body.replace("RUN node --test", "RUN npm publish"),
    body.replace("RUN npm ci", "RUN npm ci \\\n"),
    body.replace("COPY", "ADD"),
    body.replace("node:24-alpine", "node:$VERSION"),
    body.replace("COPY numbers.test.cjs", "COPY --from=secret ."),
  ])
    assert.equal(dockerPlan(s, files), null, s);
});

test("Buildx installs two optional actions and preserves the mandatory test step byte for byte on undo", () => {
  const src = flow
    .replace("- run:", "- name: Verify Docker\n        run:")
    .replace('test ."', 'test ." # retain');
  const edit = integrate(src, "github", [], { profiles: { docker: digest } });
  const [checkout, setup, warm, verify, run] = parse(edit.text).jobs.checks.steps;
  assert.deepEqual(checkout, parse(flow).jobs.checks.steps[0]);
  assert.equal(setup.if, `hashFiles('Dockerfile') == '${digest}'`);
  assert.equal(setup["continue-on-error"], true);
  assert.equal(setup.with.use, false);
  assert.equal(warm.with.push, false);
  assert.equal(warm.with.target, "deps");
  assert.equal(warm.with.outputs, "type=cacheonly");
  assert.match(warm.with["cache-to"], /mode=min,ignore-error=true/);
  assert.match(warm.if, /outcome == 'success'/);
  assert.equal(run.name, "Verify Docker");
  assert.equal(run.run, "docker build --target test .");
  assert.equal(run["continue-on-error"], undefined);
  assert.equal(run.if, "steps.ci_pacer_test.outcome == 'skipped'");
  assert.equal(verify.if, "steps.ci_pacer_deps.outcome == 'success'");
  assert.equal(verify["continue-on-error"], undefined);
  assert.equal(verify.with.target, "test");
  assert.equal(verify.with["cache-from"], warm.with["cache-from"]);
  assert.equal(verify.with["no-cache-filters"], "test");
  assert.equal(verify.with["cache-to"], undefined);
  assert.equal(verify.with.load, true);
  assert.equal(verify.with.push, false);
  assert.deepEqual(verify, dockerSteps(digest)[2]);
  assert.equal(detach(edit.text, edit.hooks), src);
  assert.equal(
    detach(edit.text.replace("retain", "my edit"), edit.hooks),
    src.replace("retain", "my edit"),
  );
  assert.throws(
    () => detach(edit.text.replace("target: deps", "target: test"), edit.hooks),
    /edited/,
  );
  assert.throws(
    () => detach(edit.text, [{ ...edit.hooks[0], digest: "bad" }]),
    /Invalid Dockerfile/,
  );
  assert.equal(integrate(edit.text, "github", [], { profiles: { docker: digest } }), null);
});

test("Buildx leaves alternate builders, custom outputs and privileged jobs alone", () => {
  for (const s of [
    flow.replace("test .", "test -t img ."),
    flow.replace("test .", "test --push ."),
    flow.replace("test .", "test sub/"),
    flow.replace("test .", "test --no-cache ."),
    flow.replace("test .", "build ."),
    flow.replace("push", "pull_request_target"),
    flow.replace("ubuntu-latest", "self-hosted"),
    flow.replace("steps:", "strategy: {}\n    steps:"),
    flow.replace("- run:", "- if: success()\n        run:"),
    flow.replace("- run:", "- env: { BUilDX_BUILDER: custom }\n        run:"),
    flow.replace("persist-credentials: false", "path: source"),
    `${flow}      - run: docker images\n`,
    flow.replace("jobs:", "permissions: write-all\njobs:"),
    flow.replace("jobs:", "defaults: {}\njobs:"),
  ])
    assert.equal(integrate(s, "github", [], { profiles: { docker: digest } }), null, s);
  assert.equal(integrate(flow, "github", []), null);
});
