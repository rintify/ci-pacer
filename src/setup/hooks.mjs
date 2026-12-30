import { isDeepStrictEqual } from "node:util";
import { isAlias, isMap, isScalar, isSeq, stringify, visit } from "yaml";
import { check } from "../balance.mjs";
import { parseCI } from "./detect.mjs";
import { dockerEdits, dockerSnippet } from "./docker.mjs";
import { removeNative } from "./native.mjs";
import { removeSpeed } from "./speed.mjs";
import { safeDirectory } from "./subprojects.mjs";
import { actionHooks, jobDirectory, scopedHook, toolSteps } from "./tool-steps.mjs";

const command =
  "(command -v node >/dev/null 2>&1 && test -f .cipacer/run.cjs && node .cipacer/run.cjs ci) || true";
const cacheHooks = {
  ...actionHooks,
  "cache-dotnet": "cache: true",
  "cache-npm": "cache: npm",
  "cache-pnpm": "cache: pnpm",
  "cache-yarn": "cache: yarn",
  "cache-pip": "cache: pip",
  "cache-maven": "cache: maven",
  "cache-gradle": "cache: gradle",
  "gitlab-npm":
    "cache:\n  key:\n    prefix: ci-pacer-npm\n    files:\n      - package-lock.json\n  paths:\n    - .npm/_cacache/",
};
const gitlabDownloads = {
  npm: {
    variables: { NPM_CONFIG_CACHE: "$CI_PROJECT_DIR/.ci-pacer/npm" },
    cache: {
      key: { prefix: "ci-pacer-npm-v1", files: ["package-lock.json"] },
      paths: [".ci-pacer/npm/_cacache/"],
    },
  },
  pip: {
    variables: { PIP_CACHE_DIR: "$CI_PROJECT_DIR/.ci-pacer/pip" },
    cache: {
      key: { prefix: "ci-pacer-pip-v1", files: ["requirements.txt"] },
      paths: [".ci-pacer/pip/"],
    },
  },
};
for (const [name, config] of Object.entries(gitlabDownloads)) {
  cacheHooks[`gitlab-download-${name}-v1`] = stringify(config).trimEnd();
}
const runners = {
  shell: `- ${JSON.stringify(command)}`,
  "gitlab-after": `after_script:\n  - ${JSON.stringify(command)}`,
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
const scopedLocks = {
  "cache-npm": "package-lock.json",
  "cache-pip": "requirements.txt",
  "cache-maven": "pom.xml",
  "cache-dotnet": "packages.lock.json",
};
function snippet({ type, width, number, dir, digest }) {
  if (type === "buildx-v1") return dockerSnippet({ width, number, digest });
  if (Object.hasOwn(casru, type)) return casru[type];
  if (type === "inline") return ["", `${JSON.stringify(command)}, `];
  check(
    (type === "scalar" || Object.hasOwn(cacheHooks, type) || Object.hasOwn(runners, type)) &&
      Number.isSafeInteger(width) &&
      width >= 0 &&
      width < 128 &&
      Number.isSafeInteger(number) &&
      number >= 0 &&
      number <= 500,
    "Unknown CI Pacer hook",
  );
  if (type === "scalar") {
    const indent = " ".repeat(width);
    return ["", `\n${indent}# ci-pacer: scalar 0\n${indent}${runners.shell}\n${indent}-`];
  }
  let content = cacheHooks[type] ?? runners[type];
  if (dir !== undefined) {
    check(safeDirectory(dir), "Invalid managed project directory");
    content = Object.hasOwn(scopedLocks, type)
      ? `${content}\ncache-dependency-path: ${dir}/${scopedLocks[type]}`
      : scopedHook(type, dir);
    check(content, "Unknown scoped hook");
  }
  const lines = [`# ci-pacer: ${type} ${number}`, ...content.split("\n")];
  return ["", lines.map((l) => `${" ".repeat(width) + l}\n`).join("")];
}

// A scalar became a list during installation. Folding it back to a scalar
// after somebody appended commands could silently concatenate two commands.
function removeScalar(text, after, width) {
  const { data } = parseCI(text);
  const nodes = [data],
    seen = new Set();
  let found = false,
    keepList = false;
  while (nodes.length) {
    const node = nodes.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    for (const [key, child] of Object.entries(node)) {
      if (Array.isArray(child) && child[0] === command) {
        check(
          !found &&
            child.length >= 2 &&
            child.slice(1).every((arg) => typeof arg === "string" && arg.trim()),
          "Edited CI Pacer command list",
        );
        found = true;
        keepList = child.length > 2;
        node[key] = keepList ? child.slice(1) : child[1];
      } else if (child && typeof child === "object") nodes.push(child);
    }
  }
  const restored = text.replace(after, () => (keepList ? `\n${" ".repeat(width)}-` : ""));
  check(found && isDeepStrictEqual(data, parseCI(restored).data), "Changed CI Pacer command list");
  return restored;
}
export function detach(source, hooks) {
  source = removeSpeed(source, hooks);
  const native = hooks.filter((h) => h.type === "native" || h.type === "engine");
  let text = native.length ? removeNative(source, native) : source;
  for (const spec of [...hooks].reverse()) {
    if (spec.type === "native" || spec.type === "engine" || spec.type === "timings") continue;
    const [before, after] = snippet(spec);
    check(
      text.split(after).length === 2,
      `Missing or edited CI Pacer integration (${spec.type}). No changes written.`,
    );
    text =
      spec.type === "scalar"
        ? removeScalar(text, after, spec.width)
        : text.replace(after, () => before);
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

function insert(source, node, type, number, dir) {
  if (!(isSeq(node) || isMap(node)) || node.flow || !node.range) return;
  const start = node.range[0];
  const index = source.lastIndexOf("\n", start - 1) + 1;
  const spaces = source.slice(index, start);
  if (!/^ {0,120}$/u.test(spaces)) return;
  const spec = { type, width: spaces.length, number, ...(dir ? { dir } : {}) };
  return { index, spec, content: snippet(spec)[1] };
}

function caches(source, doc, data, rootLocks, profiles) {
  const edits = [];
  const scoped = /\bworking-directory\b/i.test(source);
  if (
    (scoped &&
      (!profiles?.directories?.size ||
        /\b(?:matrix|continue-on-error|NPM_CONFIG_CACHE|PIP_CACHE_DIR|PIP_NO_CACHE_DIR|NUGET_PACKAGES)\b/iu.test(
          source,
        ))) ||
    /\b(?:cache|pull_request_target|workflow_run|self-hosted|secrets|write|deploy|publish|release|id-token)\b/iu.test(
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
    const directory = scoped ? jobDirectory(data, job, profiles) : undefined;
    if (scoped && !directory) continue;
    const locks = directory?.locks ?? rootLocks;
    for (const [i, step] of job.steps.entries()) {
      if (
        i <= checkout ||
        step?.if ||
        !step?.with ||
        Object.hasOwn(step.with, "cache") ||
        Object.hasOwn(step.with, "package-manager-cache")
      )
        continue;
      const rest = job.steps
        .slice(i + 1)
        .filter((s) => !s?.if)
        .map((s) => s?.run?.trim() ?? "");
      let manager;
      if (/^actions\/setup-node@(?:v[4-7](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses)) {
        const nodeLocks = locks.filter((l) =>
          ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"].includes(l),
        );
        if (nodeLocks.length !== 1) continue;
        const lock = nodeLocks[0];
        if (lock.endsWith(".json") && rest.some((s) => /^npm ci(?: --[\w-]+)*$/u.test(s)))
          manager = "npm";
        if (lock === "yarn.lock" && rest.some((s) => /^yarn install --frozen-lockfile$/u.test(s)))
          manager = "yarn";
        if (
          lock === "pnpm-lock.yaml" &&
          job.steps
            .slice(0, i)
            .some(
              (s) =>
                !s?.if &&
                /^pnpm\/action-setup@(?:v[4-6](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(s?.uses),
            ) &&
          rest.some((s) => /^pnpm (?:i|install) --frozen-lockfile$/u.test(s))
        )
          manager = "pnpm";
      }
      if (
        /^actions\/setup-python@(?:v[5-7](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses) &&
        locks.includes("requirements.txt") &&
        rest.some((s) => /^(?:python -m )?pip install -r requirements\.txt$/u.test(s))
      )
        manager = "pip";
      if (
        /^actions\/setup-java@(?:v[4-6](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses) &&
        locks.includes("pom.xml") &&
        !source.includes("maven.repo.local") &&
        rest.some((s) =>
          /^(?:mvn|\.\/mvnw) (?:(?:-B|--batch-mode|--no-transfer-progress|clean) )*(?:test|verify|package)$/u.test(
            s,
          ),
        )
      )
        manager = "maven";
      if (
        /^actions\/setup-java@(?:v[4-6](?:\.\d+){0,2}|[a-f0-9]{40})$/u.test(step.uses) &&
        locks.some((l) => l === "build.gradle" || l === "build.gradle.kts") &&
        !locks.includes("pom.xml") &&
        !/GRADLE_USER_HOME|gradle\/(?:actions|gradle-build-action)|setup-gradle/iu.test(source) &&
        rest.some((s) =>
          /^(?:\.\/gradlew|gradle)(?: --no-daemon)? (?:build|test|check)(?: --no-daemon)?$/u.test(
            s,
          ),
        )
      )
        manager = "gradle";
      if (
        /^actions\/setup-dotnet@(?:v[4-6](?:\.\d+){0,2}|[a-f0-9]{40})$/.test(step.uses) &&
        locks.includes("packages.lock.json") &&
        !source.includes("NUGET_PACKAGES") &&
        rest.some((cmd) => /^dotnet (?:restore|test|build)(?: --[\w-]+)*$/.test(cmd))
      )
        manager = "dotnet";
      if (!manager) continue;
      if (
        directory &&
        (!Object.hasOwn(scopedLocks, `cache-${manager}`) || !directory.enabled[manager])
      )
        continue;
      const entry = insert(
        source,
        doc.getIn(["jobs", id, "steps", i, "with"], true),
        `cache-${manager}`,
        edits.length,
        directory?.dir,
      );
      if (!entry) continue;
      step.with.cache = manager === "dotnet" ? true : manager;
      if (directory)
        step.with["cache-dependency-path"] = `${directory.dir}/${scopedLocks[entry.spec.type]}`;
      edits.push(entry);
      break;
    }
  }
  return edits;
}

const work = /\b(?:test|pytest|vitest|jest|rspec|phpunit|lint|check|build)\b/iu;
const entries = (values) =>
  Array.isArray(values) ? values.entries() : Object.entries(values ?? {});
function scriptPath(provider, data) {
  function find(path, kind = "shell") {
    const parent = path.slice(0, -1).reduce((node, key) => node?.[key], data);
    const value = parent?.[path.at(-1)];
    const scalar =
      kind === "shell" &&
      typeof value === "string" &&
      ["gitlab", "buildkite", "travis"].includes(provider);
    const list = scalar ? [value] : value;
    if (
      !Array.isArray(list) ||
      !list.length ||
      !list.some((s) => work.test(typeof s === "string" ? s : JSON.stringify(s)))
    )
      return;
    if (kind === "shell" && !list.every((s) => typeof s === "string")) return;
    if (/\b(?:deploy|publish|release|production|terraform apply)\b/iu.test(JSON.stringify(list)))
      return;
    return { path, kind, list, scalar, parent };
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
    const groups = [["pipelines", "default"]];
    for (const name of ["pull-requests", "branches"]) {
      for (const key of Object.keys(data.pipelines?.[name] ?? {}))
        groups.push(["pipelines", name, key]);
    }
    for (const group of groups) {
      for (const [i, part] of entries(group.reduce((node, key) => node?.[key], data))) {
        if (!part?.step || part.step.deployment) continue;
        const scope = find([...group, i, "step", "script"]);
        if (scope) return scope;
      }
    }
  }
  if (provider === "azure") {
    const basic = find(["steps"], "azure");
    if (basic) return basic;
    const groups = [
      [[], data],
      ...Array.from(entries(data.stages), ([i, stage]) => [["stages", i], stage]),
    ];
    for (const [prefix, stage] of groups) {
      for (const [i, job] of entries(stage?.jobs)) {
        if (!job?.job || job.deployment) continue;
        const scope = find([...prefix, "jobs", i, "steps"], "azure");
        if (scope) return scope;
      }
    }
  }
  if (provider === "travis") return find(["script"]);
  if (provider === "codebuild") return find(["phases", "build", "commands"]);
  if (["buildkite", "drone", "woodpecker"].includes(provider)) {
    for (const [i, step] of entries(data.steps)) {
      if (!step || step.plugins || step.trigger) continue;
      const scope =
        find(["steps", i, "commands"]) ??
        (provider === "buildkite" && find(["steps", i, "command"]));
      if (scope) return scope;
    }
  }
}
function shellEntry(source, node, scalar) {
  if (scalar) {
    if (
      !isScalar(node) ||
      !node.range ||
      !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type)
    )
      return;
    const start = node.range[0],
      line = source.lastIndexOf("\n", start - 1) + 1;
    const match = /^( {0,120}(?:- )?)(?:script|commands?):( +)$/u.exec(source.slice(line, start));
    if (!match || source.slice(start, node.range[1]).includes("\n")) return;
    const spec = { type: "scalar", width: match[1].length + 2, number: 0 };
    return { index: start - match[2].length, spec, content: snippet(spec)[1] };
  }
  if (isSeq(node) && node.flow && source[node.range?.[0]] === "[") {
    const spec = { type: "inline" };
    return { index: node.range[0] + 1, spec, content: snippet(spec)[1] };
  }
  return insert(source, node, "shell", 0);
}
function portable(source, doc, data, provider, locks, observe, partial) {
  if (
    /windows|powershell|pwsh|cmd\.exe|CI_PACER|\.cipacer\/run|pull_request_target|workflow_run|(?:^|\s)[&*][\w-]+(?:\s|$)/imu.test(
      source,
    )
  )
    return [];
  const choice = scriptPath(provider, data);
  if (!choice) return [];
  const { path, kind, list, scalar, parent } = choice;
  const node = doc.getIn(path, true);
  const gitlabJob =
    provider === "gitlab" &&
    !partial &&
    !/\b(?:include|extends|default|after_script|inherit|environment|deploy|release|secrets)\s*:/iu.test(
      source,
    ) &&
    !Object.hasOwn(parent, "after_script");
  // The post-test shell can read JUnit files created by the existing job.
  // Never shadow an inherited after_script from an include or a default.
  const after = gitlabJob && insert(source, doc.getIn([path[0]], true), "gitlab-after", 0);
  const entry =
    after || (kind === "shell" ? shellEntry(source, node, scalar) : insert(source, node, kind, 0));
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
  if (
    kind === "actions" ||
    kind === "circle" ||
    (kind === "azure" && list.some((step) => step?.checkout))
  ) {
    index =
      list.findIndex(
        (s) =>
          s === "checkout" || s?.uses?.startsWith("actions/checkout@") || s?.checkout === "self",
      ) + 1;
    if (!index || index >= list.length) return [];
    const offset = node.items[index].range[0];
    const line = source.lastIndexOf("\n", offset - 1) + 1;
    if (!source.slice(line, offset).trimStart().startsWith("-")) return [];
    entry.index = line;
  }
  const edits = [entry];
  // Only reuse an npm download directory the user already selected. Do not
  // redirect npm's cache, override templates, or archive credentials and logs.
  if (
    !observe &&
    !partial &&
    provider === "gitlab" &&
    locks.includes("package-lock.json") &&
    !/(?:\b(?:include|default|extends|environment|deploy|release|secrets)\b|\bcache\s*:)/iu.test(
      source,
    ) &&
    !Object.hasOwn(parent, "cache") &&
    list.some((s) => /^npm ci --cache(?:=| )\.npm\/?(?: --prefer-offline)?$/u.test(s))
  ) {
    const cache = insert(source, doc.getIn([path[0]], true), "gitlab-npm", 0);
    if (cache) {
      parent.cache = {
        key: { prefix: "ci-pacer-npm", files: ["package-lock.json"] },
        paths: [".npm/_cacache/"],
      };
      edits.push(cache);
    }
  }
  if (after) parent.after_script = [command];
  else {
    list.splice(index, 0, value);
    if (scalar) parent[path.at(-1)] = list;
  }
  return edits;
}

function gitlabCaches(source, doc, data, profiles) {
  if (
    !profiles ||
    /\b(?:include|extends|inherit|default|environment|deploy|publish|production|release|secrets|windows|powershell|pwsh|NPM_CONFIG_CACHE|PIP_CACHE_DIR|PIP_NO_CACHE_DIR)\b/i.test(
      source,
    ) ||
    data.cache ||
    data.before_script
  )
    return [];
  const edits = [];
  for (const [key, job] of Object.entries(data)) {
    if (
      key.startsWith(".") ||
      !job?.script ||
      job.trigger ||
      Object.hasOwn(job, "variables") ||
      Object.hasOwn(job, "cache") ||
      job.services ||
      job.environment ||
      job.parallel ||
      edits.length >= 200
    )
      continue;
    const lines = [job.before_script ?? [], job.script].flat();
    if (
      !lines.every(
        (s) =>
          typeof s === "string" &&
          !/[\n\r]|\b(?:cd|pushd)\b|--cache|--no-cache|(?:npm|pip) config/.test(s),
      )
    )
      continue;
    const npm =
      profiles.npm &&
      lines.some((s) =>
        /^npm ci(?: --(?:prefer-offline|ignore-scripts|no-fund|no-audit))*$/.test(s),
      );
    const pip =
      profiles.pip &&
      lines.some((s) => /^(?:python3? -m )?pip3? install -r requirements\.txt$/.test(s));
    if (!!npm === !!pip) continue;
    const name = npm ? "npm" : "pip";
    const entry = insert(
      source,
      doc.getIn([key], true),
      `gitlab-download-${name}-v1`,
      edits.length,
    );
    if (!entry) continue;
    Object.assign(job, gitlabDownloads[name]);
    edits.push(entry);
  }
  return edits;
}

// Only splice at YAML node boundaries. Compare the parsed result against the
// original structure with the intended addition. All unrelated bytes survive.
export function integrate(
  source,
  provider,
  locks = [],
  { observe = false, partial = false, profiles, keepOriginal } = {},
) {
  if (
    source.includes("# ci-pacer:") ||
    source.includes("\u0000") ||
    (observe && provider === "github")
  )
    return null;
  const { doc, data } = parseCI(source);
  let shared = false;
  visit(doc, (_, node) => {
    if (isAlias(node) || node?.anchor) {
      shared = true;
      return visit.BREAK;
    }
  });
  if (shared) return null;
  const edits =
    provider === "github"
      ? [
          ...caches(source, doc, data, locks, profiles),
          ...toolSteps(source, doc, data, profiles, snippet),
          ...dockerEdits(source, doc, data, profiles?.docker, keepOriginal),
        ]
      : portable(source, doc, data, provider, locks, observe, partial);
  if (provider === "gitlab" && !observe && !partial)
    edits.push(...gitlabCaches(source, doc, data, profiles));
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
