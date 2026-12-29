import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { check } from "../balance.mjs";
import { edit, normalized, read, sum, textFile } from "./files.mjs";
import { detach } from "./hooks.mjs";

export const enginePath = ".cipacer/policy.ts";
const originals = {
  "tools/ci.ts": "14cb9a6988182f62b59edfbc553d6fc45a9f6d6a72d5c603bb7fcdd6ef522978",
  "tools/aggregate.ts": "1235273a2aa6b9fab50a16609a6e600ce90a9fc0b5925d67a57a2f9f9c522394",
  "tools/record.ts": "87213c710a7b60b03dcadbfeebb499bd3c0fc4f462297ae8a5363ba54cab7c77",
  "tools/reach.ts": "32d5189dc0830e7bb8f4df44c5209e6dfbc420bf8fe0a5de330aa8e13a87ef82",
  "tools/reuse.ts": "2c1bedd759edc036034355b435ee44f01e45bb280717f6845dd2c02e31766cc0",
  "tools/main-selection.ts": "afc50ee7db69a494ea0b57ae9f8053fb4dd57ea6d704b30179b57702fa76cdfa",
  "tools/suite.ts": "7873c6b9b2dc2cee12ff9c05f8eade565ea883a404cb704285ad59e0229fabd7",
  "tools/impact.ts": "35cf2899708f501b8263afa355709c9dfdd04a5633c588ce695a0933ec1203f2",
};
export const engine = () =>
  typeof __PACER_POLICY__ === "undefined"
    ? normalized(readFileSync(new URL("../policy.ts", import.meta.url), "utf8"))
    : __PACER_POLICY__;

function splice(s, start, end, value) {
  const a = s.indexOf(start),
    b = s.indexOf(end, a + start.length);
  check(a >= 0 && b > a, "Unknown policy layout");
  return s.slice(0, a) + value + s.slice(b);
}

function suite(source) {
  let s = `import { allSucceeded, coveragePolicy, filterScope, lanes } from "../.cipacer/policy.ts";
${source}`;
  s = splice(
    s,
    "    const found = targets(scope, name);",
    "  };",
    `    return filterScope(scope, (value) => targets(value, name));
`,
  );
  s = splice(
    s,
    '  const pull = event === "pull_request";',
    "export function complete",
    `  const full =
    selection === "all" ||
    (typeof selection === "object" && selection.ui === "all" && selection.integration === "all");
  return coveragePolicy(event, ref, measured(selection), full);
}
`,
  );
  s = splice(
    s,
    "// CLI arguments",
    "export type Selection",
    `const pattern = (group: string) => String.raw\`/features/\${group}\\.feature\\.spec\\.js$\`;
const routing = lanes(
  {
    ui: [pattern("web/export-search"), pattern("web/search"), null],
    integration: [null, pattern("(?:search/(?:switch|lookup)|backfill/capture)")],
  },
  ["check", "integration", "dev-verify"],
);
const spec = (feature: string) => \`/\${feature}.spec.js\`;
export function suite(name: string | undefined) {
  const lane = routing.lane(name);
  return {
    check: name === undefined || name === "check",
    ui: name === undefined || lane?.group === "ui",
    integration: name === undefined || name === "integration" || lane?.group === "integration",
    verify: name === undefined || name === "dev-verify",
    shard: lane ? [lane.pattern] : [],
  };
}

`,
  );
  s = splice(
    s,
    "  const [shard]",
    "/** What one runner",
    `  return routing.targets(scope, name, spec);
}
`,
  );
  s = splice(
    s,
    '  const ui = ["ui-1/3"',
    "    ...(all || selection.verify",
    `  return [
    "check",
    ...routing.active("ui", all ? "all" : selection.ui, spec),
    ...routing.active("integration", all ? "all" : selection.integration, spec),
`,
  );
  return splice(
    s,
    "  const results = jobs.filter",
    "function isPlan",
    `  return allSucceeded(expected, jobs, "validate (");
}
`,
  );
}
function impact(source) {
  let s = source.replace(
    "import { type Change",
    'import { changedInputs, closure, consumers, reverseImpact } from "../.cipacer/policy.ts";\nimport { type Change',
  );
  s = splice(s, "function closure(", "function unquote(", "");
  s = splice(
    s,
    "  const importers = new Map",
    "/** Features whose",
    String.raw`  return reverseImpact(imports, files, (f) => /^tools\/.*\.test\.ts$/.test(f));
}

`,
  );
  s = splice(
    s,
    "  if (unsafe || !files.length)",
    "  if (inputs.every",
    `  const inputs = changedInputs(files, unsafe, (file) => documents.test(file));
  if (inputs === "all") return everything("削除・改名、mainの取り込み、古い分岐、差分なし");
  if (inputs === "docs") return inputs;
`,
  );
  return splice(
    s,
    "  // Set iteration also visits newly",
    "    if (![...roots].some",
    `  const roots = consumers(changed, changed.size ? workspaces() : [], (dir) =>
    workspaceRoot.test(dir),
  );
  if (!roots) return everything("未知のワークスペース");
  if (roots.size) {
`,
  );
}
function section(source, start, end) {
  const i = source.indexOf(start),
    j = source.indexOf(end, i + start.length);
  check(i >= 0 && j > i, "Unsupported extraction");
  return source.slice(i, j);
}
// Extract the project's TS and Gherkin dialects locally. They are not bundled
// into other users' downloads or interpreted as arbitrary installer scripts.
function modules(files) {
  const impact = files["tools/impact.ts"];
  const record = files["tools/record.ts"];
  const reach = files["tools/reach.ts"];
  const gherkin =
    section(impact, "function unquote(", "const tags =") +
    section(impact, "/** Which features use", "type Targets =").replace(
      "stepUsers(tracked: string[])",
      "stepUsers(tracked: string[], read: (path: string) => string | undefined)",
    );
  const trace = splice(
    reach,
    "    // An insertion sits",
    "  }\n  return [...found]",
    `    const tests = hitTests(
      file.functions,
      from,
      removed,
      (start) => declaration.test(old[start - 1] ?? ""),
      file.loaded,
    );
    for (const feature of tests) found.add(feature);
`,
  ).replace('from "node:module";', 'from "node:module";\nimport { hitTests } from "./policy.ts";');
  return {
    ".cipacer/gherkin.ts": `${gherkin.trimEnd()}\n`,
    ".cipacer/trace.ts": trace,
    ".cipacer/records.ts": `import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { combineRecords as merge } from "./policy.ts";
import { type Change, digest, hunks, type Records } from "./trace.ts";

${section(record, "type Script =", "const sorted =")}${section(record, "// A container's record", "type Run =").replace("collect(raw: string, roots: string[], read: (path: string) => string): Records", "collect(\n  raw: string,\n  roots: string[],\n  read: (path: string) => string,\n  inScope: (path: string) => boolean,\n): Records")}${section(record, "/** How each file", "if (process.argv[1]").trimEnd()}
`,
    ".cipacer/workspace.ts": `import { existsSync, readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";

${section(impact, "const specifiers =", "function closure(")
  .replace("function read(", "export function read(")
  .replace(
    'function workspaces() {\n  return ["apps", "packages"]',
    "export function workspaces(roots: string[]) {\n  return roots",
  )
  .replace(
    "function references(tracked: string[])",
    "export function references(\n  tracked: string[],\n  roots: string[],\n  otherCommands: Set<string>,\n  packagePattern: RegExp,\n)",
  )
  .replace("workspaces().map", "workspaces(roots).map")
  .replace(/specifier\.match\(.*\) \?\? /u, "specifier.match(packagePattern) ?? ")
  .trimEnd()}
`,
  };
}
function driver(source) {
  let s = source.replace(
    "import { attempt }",
    'import { historyIndex, publishPlan } from "../.cipacer/policy.ts";\nimport { attempt }',
  );
  s = splice(
    s,
    "  const files = command(",
    "  const body =",
    `  const files = index.paths(\`\${base.sha}...\${head.sha}\`);\n`,
  );
  s = splice(
    s,
    "    commits.some(",
    "    base.sha,",
    "    index.diverged(base.sha, head.sha, commits),\n",
  );
  s = splice(
    s,
    "  const files = command(",
    "function changed(",
    `  const { files, unsafe } = index.range(before, after);
  return changed(collect, files, unsafe, before, after, repository);
}

const index = historyIndex(command, (paths) => {
  const files = paths.filter((file) => !documents.test(file));
  return !files.length || !classify(files).rest.length;
});
`,
  ).replace("recordBase(base)", "index.baseline(base)");
  s = splice(
    s,
    "  const skipped =",
    '  console.log("検査計画"',
    `  const { skipped, output } = publishPlan(
    selection,
    suites,
    planned("all"),
    capture(selection).records,
  );
`,
  );
  return splice(
    s,
    "  appendFileSync(",
    "  if (process.env.GITHUB_STEP_SUMMARY)",
    '  appendFileSync(process.env.GITHUB_OUTPUT ?? "", output);\n',
  );
}
function transform(file, source) {
  switch (file) {
    case "tools/ci.ts":
      return driver(source);
    case "tools/aggregate.ts":
      return source
        .replace(
          "import { complete",
          'import { jobGate } from "../.cipacer/policy.ts";\nimport { complete',
        )
        .replace(
          / {2}process.env.PLAN[\s\S]+?\n\)\n/u,
          `  !jobGate(
    process.env.PLAN,
    process.env.GITHUB_REF_TYPE,
    selection === "all",
    JSON.parse(readFileSync(0, "utf8")).jobs,
    "validation / ",
    (jobs) => complete(selection, jobs),
  )
)
`,
        );
    case "tools/reach.ts":
      return 'export * from "../.cipacer/trace.ts";\n';
    case "tools/record.ts":
      return `import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { combineRecords as merge, missingRecords } from "../.cipacer/policy.ts";
import { collect as collectIndex } from "../.cipacer/records.ts";
import { inScope } from "./coverage-report.ts";
import type { Records } from "./reach.ts";
import { planned } from "./suite.ts";

export { changesSince } from "../.cipacer/records.ts";
export { merge };
export const absent = (names: string[]) =>
  missingRecords(
    planned("all").filter((job) => /^(ui|integration)-/.test(job)),
    names,
    (job) => \`\${job.replace("/", "-")}.json\`,
  );
export function collect(raw: string, roots: string[], read: (path: string) => string) {
  return collectIndex(raw, roots, read, inScope);
}

${section(source, "type Run =", "/** How each file")}${source.slice(source.indexOf("if (process.argv[1]"))}`;
    case "tools/reuse.ts":
      return `import { githubPolicy } from "../.cipacer/policy.ts";

export { editOnly } from "../.cipacer/policy.ts";
export const { reusable, previousSuccess, mainSelection } = githubPolicy({
  workflow: "pr.yml",
  gate: "pr-ci",
  branch: "main",
  emptyEdit: "Validation edited",
  marker: "validated",
});
`;
    case "tools/main-selection.ts":
      return 'export { mainSelection } from "./reuse.ts";\n';
    case "tools/suite.ts":
      return suite(source);
    case "tools/impact.ts":
      return splice(
        impact(source),
        "import { existsSync,",
        "type Targets =",
        `import { declaresHooks, stepUsers as findSteps } from "../.cipacer/gherkin.ts";
import { changedInputs, closure, consumers, reverseImpact } from "../.cipacer/policy.ts";
import {
  workspaces as discover,
  onlyAddsScripts,
  read,
  references as scan,
} from "../.cipacer/workspace.ts";
import { type Change, type Records, reach } from "./reach.ts";

export { declaresHooks, onlyAddsScripts };
${section(source, "export type Reader", "const specifiers =")}const roots = ["apps", "packages"];
const workspaces = () => discover(roots);
const references = (tracked: string[]) =>
  scan(tracked, roots, otherCommands, /^(@casru\\/[\\w-]+)(?:\\/(.+))?$/);
export const stepUsers = (tracked: string[]) => findSteps(tracked, read);
${section(source, "const tags =", "/** Which features use")}`,
      );
    default:
      throw Error("Unknown migration target");
  }
}

// Allow only a reviewed input revision. Undo data can restore only matching
// original bytes at fixed paths, never an arbitrary path or content.
function original(file, raw, hooks) {
  return file === "tools/ci.ts" ? detach(raw, hooks) : raw;
}
export function migrate(root, pending, hooks) {
  check(read(root, enginePath) === null, "Existing CI policy is not managed");
  const policy = engine();
  const archived = {};
  for (const [file, hash] of Object.entries(originals)) {
    const raw = textFile(root, file);
    const staged = pending.find((e) => e.path === file);
    const input = staged ? staged.after.toString("utf8") : raw;
    check(
      raw !== null && sum(original(file, input, hooks)) === hash,
      `Unsupported CI policy in ${file}. No files modified.`,
    );
    archived[file] = input;
    const next = edit(file, raw, transform(file, input));
    if (staged) Object.assign(staged, next);
    else pending.push(next);
  }
  for (const [path, content] of Object.entries(modules(archived))) {
    check(read(root, path) === null, `Existing ${path} is not managed`);
    pending.push(edit(path, null, content));
  }
  pending.push(edit(enginePath, null, policy));
  return { digest: sum(policy), rollback: gzipSync(JSON.stringify(archived)).toString("base64") };
}

export function checkMigration(root, state, pending, hooks) {
  const policy = textFile(root, enginePath);
  check(
    policy !== null && sum(policy) === state.digest,
    "Modified policy engine. Preserving changes.",
  );
  const previous = JSON.parse(
    gunzipSync(Buffer.from(state.rollback, "base64"), { maxOutputLength: 131072 }).toString("utf8"),
  );
  for (const [file, hash] of Object.entries(originals)) {
    const raw = previous[file];
    check(
      typeof raw === "string" && sum(original(file, raw, hooks)) === hash,
      "Invalid policy restore data",
    );
    const current = textFile(root, file);
    check(current === transform(file, raw), `Edited CI policy in ${file}. No changes written.`);
    pending?.push(edit(file, current, original(file, raw, hooks)));
  }
  for (const [path, content] of Object.entries(modules(previous))) {
    check(textFile(root, path) === content, `Edited ${path}. No changes written.`);
    pending?.push(edit(path, content, null));
  }
  pending?.push(edit(enginePath, policy, null));
}
