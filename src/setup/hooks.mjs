import { isDeepStrictEqual } from "node:util";
import { isMap, isSeq } from "yaml";
import { check } from "../balance.mjs";
import { parseCI } from "./detect.mjs";

const command =
  "(command -v node >/dev/null 2>&1 && test -f .cipacer/run.cjs && node .cipacer/run.cjs ci) || true";
const cacheHooks = {
  "cache-npm": "cache: npm",
  "cache-pip": "cache: pip",
};
const runners = {
  shell: `- ${JSON.stringify(command)}`,
  circle: `- run: ${JSON.stringify(command)}`,
  azure: `- bash: ${JSON.stringify(command)}\n  displayName: CI Pacer\n  continueOnError: true`,
  actions: `- name: CI Pacer\n  continue-on-error: true\n  shell: bash\n  run: ${JSON.stringify(command)}`,
};
const ciCall = "          node tools/ci.ts\n";
const legacy = "          node .github/ci-pacer/examples/casru/prepare.mjs\n";
const nextCall =
  '          node .cipacer/run.cjs casru-plan || echo "CI Pacer unavailable. Keeping original selection."\n';
const out = `      suites: \${{ steps.plan.outputs.suites }}\n`;
const env = `          SUITE: \${{ matrix.suite }}\n          SELECTION: \${{ needs.plan.outputs.selection }}\n`;
const hook = [
  'function paced(original: string[], project: "ui" | "integration") {',
  "  const raw = process.env.CI_PACER;",
  '  if (!ci || !raw || (plan && plan[project] !== "all")) return original;',
  '  const pattern = JSON.parse(raw)[process.env.SUITE ?? ""];',
  '  if (typeof pattern !== "string" || !pattern) throw Error("分割の指定が不正です");',
  "  return [pattern];",
  "}",
  "",
].join("\n");
const casru = {
  "app-function": ["if (ui) {\n", `${hook}if (ui) {\n`],
  "app-output": [out, `${out}      pacer: \${{ steps.plan.outputs.pacer }}\n`],
  "app-call": [ciCall, ciCall + nextCall],
  "app-env": [env, `${env}          CI_PACER: \${{ needs.plan.outputs.pacer }}\n`],
  "app-migrate": [legacy, nextCall],
};
for (const project of ["ui", "integration"]) {
  const line = `  pnpm("exec", "playwright", "test", "--project=${project}", ...${project});\n`;
  casru[`app-${project}`] = [
    line,
    line.replace(`...${project}`, `...paced(${project}, "${project}")`),
  ];
}
function snippet({ type, width, number }) {
  if (Object.hasOwn(casru, type)) return casru[type];
  check(
    (Object.hasOwn(cacheHooks, type) || Object.hasOwn(runners, type)) &&
      Number.isSafeInteger(width) &&
      width >= 0 &&
      width < 128 &&
      Number.isSafeInteger(number) &&
      number >= 0 &&
      number <= 500,
    "Unknown CI Pacer hook",
  );
  const content = cacheHooks[type] ?? runners[type];
  const lines = [`# ci-pacer: ${type} ${number}`, ...content.split("\n")];
  return ["", lines.map((l) => `${" ".repeat(width) + l}\n`).join("")];
}
export function detach(source, hooks) {
  let text = source;
  for (const spec of [...hooks].reverse()) {
    const [before, after] = snippet(spec);
    check(
      text.split(after).length === 2,
      `Missing or edited CI Pacer integration (${spec.type}). No changes written.`,
    );
    text = text.replace(after, () => before);
  }
  return text;
}

function single(text, types) {
  const hooks = types.map((type) => ({ type }));
  for (const h of hooks) {
    const [before, after] = snippet(h);
    check(text.split(before).length === 2, "Unrecognized application version");
    text = text.replace(before, () => after);
  }
  return { text, hooks };
}
export function application(workflow, tools) {
  const old = workflow.includes(legacy) && tools.includes(hook);
  if (
    !old &&
    (tools.includes("CI_PACER") || workflow.includes("CI_PACER") || workflow.includes("pacer:"))
  )
    return null;
  if (
    !tools.includes("const { ui, integration, verify } = work(") ||
    !workflow.includes("SUITE: plan")
  )
    return null;
  const yaml = single(workflow, old ? ["app-migrate"] : ["app-output", "app-call", "app-env"]);
  const ts = old
    ? { text: tools, hooks: [] }
    : single(tools, ["app-function", "app-ui", "app-integration"]);
  const { data } = parseCI(yaml.text);
  check(
    data.jobs?.plan?.outputs?.pacer === `\${{ steps.plan.outputs.pacer }}` &&
      data.jobs?.plan?.steps?.some(
        (step) => step.id === "plan" && step.run?.includes("node .cipacer/run.cjs casru-plan"),
      ) &&
      data.jobs?.validate?.steps?.some(
        (step) =>
          step.env?.CI_PACER === `\${{ needs.plan.outputs.pacer }}` &&
          step.run === "node tools/ci.ts",
      ),
    "Unknown application workflow",
  );
  return { yaml, ts, old };
}

function insert(source, node, type, number) {
  if (!(isSeq(node) || isMap(node)) || node.flow || !node.range) return;
  const start = node.range[0];
  const index = source.lastIndexOf("\n", start - 1) + 1;
  const spaces = source.slice(index, start);
  if (!/^ {0,120}$/u.test(spaces)) return;
  const spec = { type, width: spaces.length, number };
  return { index, spec, content: snippet(spec)[1] };
}

function caches(source, doc, data, locks) {
  const edits = [];
  if (
    /\b(?:cache|pull_request_target|workflow_run|working-directory|self-hosted|secrets|permissions:\s*write-all)\b/iu.test(
      source,
    )
  )
    return edits;
  for (const [id, job] of Object.entries(data.jobs ?? {})) {
    if (
      !Array.isArray(job?.steps) ||
      job.container ||
      job.environment ||
      job.permissions ||
      !/^ubuntu-(?:latest|\d{2}\.\d{2})$/u.test(job["runs-on"])
    )
      continue;
    const checkout = job.steps.findIndex(
      (s) =>
        s?.uses?.startsWith("actions/checkout@") &&
        !s.if &&
        !s.with?.path &&
        !s.with?.ref &&
        !s.with?.["sparse-checkout"],
    );
    if (checkout < 0) continue;
    for (const [i, step] of job.steps.entries()) {
      if (
        i <= checkout ||
        step?.if ||
        !step?.with ||
        Object.hasOwn(step.with, "cache") ||
        Object.hasOwn(step.with, "package-manager-cache")
      )
        continue;
      const rest = job.steps.slice(i + 1).map((s) => s?.run ?? "");
      const npm =
        /^actions\/setup-node@(?:v[4-6](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses) &&
        locks.some((l) => ["package-lock.json", "npm-shrinkwrap.json"].includes(l)) &&
        rest.some((s) => /^npm ci(?: --[\w-]+)*$/u.test(s));
      const pip =
        /^actions\/setup-python@(?:v[5-6](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses) &&
        locks.includes("requirements.txt") &&
        rest.some((s) => /^(?:python -m )?pip install -r requirements\.txt$/u.test(s));
      if (!npm && !pip) continue;
      const entry = insert(
        source,
        doc.getIn(["jobs", id, "steps", i, "with"], true),
        npm ? "cache-npm" : "cache-pip",
        edits.length,
      );
      if (!entry) continue;
      step.with.cache = npm ? "npm" : "pip";
      edits.push(entry);
    }
  }
  return edits;
}

const work = /\b(?:test|pytest|vitest|jest|rspec|phpunit|lint|check|build)\b/iu;
function scriptPath(provider, data) {
  function find(path, kind = "shell") {
    const list = path.reduce((node, key) => node?.[key], data);
    if (
      !Array.isArray(list) ||
      !list.length ||
      !list.some((s) => work.test(typeof s === "string" ? s : JSON.stringify(s)))
    )
      return;
    if (kind === "shell" && !list.every((s) => typeof s === "string")) return;
    return { path, kind, list };
  }
  if (provider === "gitlab") {
    for (const [key, job] of Object.entries(data)) {
      if (key.startsWith(".") || !job?.script || job.extends || job.trigger || job.environment)
        continue;
      const scope = find([key, "script"]);
      if (scope) return scope;
    }
  }
  if (provider === "circleci" || provider === "gitea" || provider === "forgejo") {
    for (const [key, _job] of Object.entries(data.jobs ?? {})) {
      const kind = provider === "circleci" ? "circle" : "actions";
      const scope = find(["jobs", key, "steps"], kind);
      if (
        scope?.list.some((step) =>
          kind === "circle" ? step === "checkout" : step.uses?.startsWith("actions/checkout@"),
        )
      )
        return scope;
    }
  }
  if (provider === "bitbucket") {
    for (const [i] of (data.pipelines?.default ?? []).entries()) {
      const scope = find(["pipelines", "default", i, "step", "script"]);
      if (scope) return scope;
    }
  }
  if (provider === "azure") return find(["steps"], "azure");
  if (provider === "travis") return find(["script"]);
  if (provider === "codebuild") return find(["phases", "build", "commands"]);
  if (["buildkite", "drone", "woodpecker"].includes(provider)) {
    for (const [i] of (data.steps ?? []).entries()) {
      const scope = find(["steps", i, "commands"]) ?? find(["steps", i, "command"]);
      if (scope) return scope;
    }
  }
}
function portable(source, doc, data, provider) {
  if (
    /windows|powershell|pwsh|cmd\.exe|CI_PACER|\.cipacer\/run|(?:^|\s)[&*][\w-]+(?:\s|$)/imu.test(
      source,
    )
  )
    return [];
  const choice = scriptPath(provider, data);
  if (!choice) return [];
  const { path, kind, list } = choice;
  const node = doc.getIn(path, true);
  const entry = insert(source, node, kind, 0);
  if (!entry) return [];
  const value =
    kind === "circle"
      ? { run: command }
      : kind === "actions"
        ? { name: "CI Pacer", "continue-on-error": true, shell: "bash", run: command }
        : kind === "azure"
          ? { bash: command, displayName: "CI Pacer", continueOnError: true }
          : command;
  let index = 0;
  if (kind === "actions" || kind === "circle") {
    index = list.findIndex((s) => s === "checkout" || s?.uses?.startsWith("actions/checkout@")) + 1;
    if (!index || index >= list.length) return [];
    const offset = node.items[index].range[0];
    const line = source.lastIndexOf("\n", offset - 1) + 1;
    if (!source.slice(line, offset).trimStart().startsWith("-")) return [];
    entry.index = line;
  }
  list.splice(index, 0, value);
  return [entry];
}

// Only splice at YAML node boundaries. Compare the parsed result against the
// original structure with the intended addition. All unrelated bytes survive.
export function integrate(source, provider, locks = []) {
  if (source.includes("# ci-pacer:") || source.includes("\u0000")) return null;
  const { doc, data } = parseCI(source);
  const edits =
    provider === "github"
      ? caches(source, doc, data, locks)
      : portable(source, doc, data, provider);
  if (!edits.length) return null;
  let text = source;
  for (const { index, content } of edits.sort((a, b) => b.index - a.index)) {
    text = text.slice(0, index) + content + text.slice(index);
  }
  check(isDeepStrictEqual(data, parseCI(text).data), "Unexpected YAML change");
  const hooks = edits.map((e) => e.spec);
  check(detach(text, hooks) === source, "Workflow is not reversible");
  return { text, hooks };
}
