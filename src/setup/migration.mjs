import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { check } from "../balance.mjs";
import { portableGzip } from "../compress.mjs";
import { edit, normalized, read, sum, textFile } from "./files.mjs";
import { detach } from "./hooks.mjs";

export const enginePath = ".cipacer/policy.ts";
const originals = {
  "tools/coverage-pack.ts": "89c14fe2e95d4d4e523bd1ca7e49216229dc58a2cdee7acb453905048740b9fd",
  "tools/coverage-record.ts": "7253e86e9dc34e7e2fd27d765a41db83403c5376414b57605e36c5a7ee72baa1",
  "tools/coverage-report.ts": "8fd7fe96198aa332705fc4f8ca0a305a792543e0202bd4cbd4cace88730c8675",
  "tools/ci-report.ts": "4d583e1f9245e52bf741ca511745221917918fee4373cc63ea55442570aa32af",
  ".dockerignore": "69f2def4831083b01a5f953e2639187be14d736847c22135db65da60428c0def",
  "tools/standalone.ts": "b0b3ca4a9a7c73282d53e6b29431601368119710f4dd8d7215e2b6e166cdd8a0",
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

const suites = String.raw`import { validation } from "../.cipacer/policy.ts";

export type { Selection } from "../.cipacer/policy.ts";

const pattern = (group: string) => "/features/" + group + "\\.feature\\.spec\\.js$";
export const { suite, targets, work, planned, measured, recording, complete, parseSelection } =
  validation({
    groups: {
      ui: [pattern("web/export-search"), pattern("web/search"), null],
      integration: [null, pattern("(?:search/(?:switch|lookup)|backfill/capture)")],
    },
    check: "check",
    verify: "dev-verify",
    prefix: "validate (",
    suffix: ")",
    translate: (feature) => "/" + feature + ".spec.js",
    workspace: /^(apps|packages)\/[a-z0-9-]+$/,
    tool: /^tools\/[\w.-]+\.test\.ts$/,
    feature: /^features\/[\w/-]+\.feature$/,
  });
`;
function impact(source) {
  return String.raw`import { execFileSync } from "node:child_process";
import { declaresHooks, stepUsers as findSteps } from "../.cipacer/gherkin.ts";
import { createImpact } from "../.cipacer/policy.ts";
import {
  workspaces as discover,
  onlyAddsScripts,
  read,
  references as scan,
} from "../.cipacer/workspace.ts";
import { reach } from "./reach.ts";

export type { Plan, Scope } from "../.cipacer/policy.ts";
export { declaresHooks, onlyAddsScripts };
${section(source, "export type Reader", "export type Scope")}${section(source, "export const documents", "const specifiers =")}const roots = ["apps", "packages"];
export const stepUsers = (tracked: string[]) => findSteps(tracked, read);
${section(source, "const tags =", "/** Which features use")}export const { impact, loaders } = createImpact({
  files: () =>
    execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean),
  read,
  scan: (paths) => scan(paths, roots, otherCommands, /^(@casru\/[\w-]+)(?:\/(.+))?$/),
  hooks: (path, body) => path.startsWith("features/") && declaresHooks(path, body),
  steps: stepUsers,
  tags,
  explain(path, features) {
    if (features) console.log(path, "→ 通常検査", ...features);
    else console.log("全体を選択", path, "影響を限定できません");
  },
  document: documents,
  common: commonOnly,
  traced,
  planner: planners,
  unsafe: runtime,
  manual() {
    const scripts = (read("package.json") ?? "").match(/tools\/[\w.-]+\.(?:ts|mjs)/g) ?? [];
    const files = new Set([...scripts, ...manual, ...otherCommands]);
    files.delete("tools/local.ts");
    return files;
  },
  verify: new Set(["tools/local.ts", "tools/verify.ts"]),
  test: /^tools\/.*\.test\.ts$/,
  spec: /\.feature$/,
  shared: "features/fixtures.ts",
  direct: /^\.github\/workflows\/release\.yml$/,
  isolated: /^tools\/[\w.-]+\.test\.ts$/,
  prepare: (file, base) => file === "package.json" && onlyAddsScripts(base(file), read(file)),
  root: (file) =>
    file.match(/^((?:apps|packages)\/[a-z0-9-]+)\/src\//)?.[1] ??
    (/^apps\/web\/(index\.html|vite\.config\.ts|public\/)/.test(file) ? "apps/web" : undefined),
  known: workspaceRoot,
  workspace: () => discover(roots),
  web: webOnly,
  app: /^apps\//,
  unit: /\.test\.tsx?$/,
  featureSource: /^apps\/web\//,
  featureDirectory: /^features\//,
  reach,
});
`;
}
function independent(source) {
  return (
    section(source, "// Standalone checks", "const owned =").replace(
      'import { createHash } from "node:crypto";\n',
      "",
    ) +
    section(source, "const supported =", "const definition =")
      .replace(
        "export function classify(\n",
        "export function classify(\n  owned: RegExp,\n  excluded: Set<string>,\n",
      )
      .replace(
        'path === "tools/standalone.ts" ||\n      path === "tools/standalone.test.ts"',
        "excluded.has(path)",
      ) +
    section(source, "export function verifyFiles", "  if (direct.some") +
    "}\n"
  );
}
function standalone(source) {
  return `import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { classify as choose, verifyFiles as verify } from "../.cipacer/standalone.ts";

${section(source, "const owned =", "const supported =")}${section(source, "const read =", "const files =")}export function classify(
  changes: string[],
  tracked?: string[],
  source?: (path: string) => string | undefined,
) {
  const excluded = new Set([
    "tools/standalone.ts",
    "tools/standalone.test.ts",
    ".cipacer/runtime.gz",
    ".cipacer/install.lock",
  ]);
  return choose(owned, excluded, changes, tracked, source);
}

${section(source, "const definition =", "  for (const file of direct)")}  verify(direct);
${source.slice(source.indexOf("  if (direct.some"))}`;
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
    ".cipacer/capture.ts": splice(
      files["tools/coverage-record.ts"],
      "/** Where the containers",
      "// Partial records",
      "",
    ),
    ".cipacer/v8.ts": `${section(
      files["tools/coverage-pack.ts"],
      "import { createHash",
      "// Give the containers",
    )
      .replace(
        'import { readdirSync, readFileSync } from "node:fs";\nimport { join } from "node:path";\n',
        "",
      )
      .replace(
        'import { folders, incomplete } from "./coverage-record.ts";\nimport { inScope } from "./coverage-report.ts";\n',
        "",
      )
      .replace("type Raw =", "export type Raw =")
      .replace("function relative(", "export function relative(")
      .replace(
        'function add(files: Pack["files"], script: Script, map: Cached, roots: string[])',
        'export function add(\n  files: Pack["files"],\n  script: Script,\n  map: Cached,\n  roots: string[],\n  inScope: (path: string) => boolean,\n)',
      )
      .trimEnd()}\n`,
    ".cipacer/standalone.ts": independent(files["tools/standalone.ts"]),
    ".cipacer/gherkin.ts": `${gherkin.trimEnd()}\n`,
    ".cipacer/trace.ts": trace,
    ".cipacer/records.ts": `import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { combineRecords as merge, offsetIndex } from "./policy.ts";
import { type Change, digest, hunks, type Records } from "./trace.ts";

${section(record, "type Script =", "const sorted =")}${section(record, "// A container's record", "type Run =").replace("let line = 0;\n          while ((starts[line + 1] ?? Infinity) <= offset) line++;", "const line = offsetIndex(starts, offset);").replace("collect(raw: string, roots: string[], read: (path: string) => string): Records", "collect(\n  raw: string,\n  roots: string[],\n  read: (path: string) => string,\n  inScope: (path: string) => boolean,\n): Records")}${section(record, "/** How each file", "if (process.argv[1]").trimEnd()}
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
    'import { historyIndex, proofs, publishPlan, runChecks, selectChange } from "../.cipacer/policy.ts";\nimport { attempt }',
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
  s = splice(
    s,
    "function merged(",
    "function mainPush(",
    `const { merged, passed, load } = proofs(
  command,
  { mainSelection, previousSuccess },
  "refs/heads/main",
  "validated",
  Number(process.env.GITHUB_RUN_NUMBER),
);
`,
  );
  s = splice(
    s,
    "  const { direct, rest }",
    "function pnpm(",
    `  return selectChange(
    files,
    unsafe,
    classify,
    collect,
    (rest) =>
      impact(
        rest,
        false,
        (path) => command("git", "show", \`\${base}:\${path}\`),
        () => {
          const origin = index.baseline(base);
          const dir = resolve(".local/records");
          const records = load(repository, origin, (id) =>
            fetchRecords(command, repository, origin, dir, id),
          );
          return records && { records, change: changesSince(base) };
        },
      ),
    () => command("git", "diff", "--check", base, head),
  );
}

`,
  );
  const indent = (text) =>
    text
      .trimEnd()
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
  const tools = section(
    source,
    '    pnpm("exec", "biome", "check", ...plan.tools);',
    "  } else {",
  ).replaceAll("plan.tools", "tests");
  const projects = section(source, "    const filters =", "  }\n  if (full || plan.bdd)")
    .replace('plan.tools !== "all" && plan.tools.length', "tests.length")
    .replace("...plan.tools", "...tests")
    .replace("plan.bdd", "bdd");
  const scenarios = section(
    source,
    "    if (coverage && pullRequest)",
    "\n  }\n}\nif (coverage && (run.ui",
  );
  s = splice(
    s,
    "if (run.check) {",
    "if (coverage && (run.ui",
    `if (run.check) {
  runChecks(plan, {
    installed: (dir) => existsSync(\`\${dir}/package.json\`),
    full: () => pnpm("check:base"),
    tools(tests) {
${indent(tools)}
    },
    projects(roots, tests, bdd) {
${indent(projects)}
    },
    scenarios() {
${indent(scenarios)}
    },
  });
}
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
    case "tools/ci-report.ts":
      return `import { readFileSync } from "node:fs";
import { timingReport } from "../.cipacer/policy.ts";

export const report = timingReport("pr-ci", "main");
${source.slice(source.indexOf("if (import.meta.main)"))}`;
    case "tools/coverage-record.ts":
      return `export { attempt, folders, incomplete, markIncomplete, noteKill } from "../.cipacer/capture.ts";

${section(source, "/** Where the containers", "// Partial records").trimEnd()}
`;
    case "tools/coverage-pack.ts":
      return `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { add, type Pack, type Raw, relative } from "../.cipacer/v8.ts";
import { folders, incomplete } from "./coverage-record.ts";
import { inScope } from "./coverage-report.ts";

export type { Pack, Point } from "../.cipacer/v8.ts";

${source.slice(source.indexOf("// Give the containers")).replace("add(files, script, map, roots)) used = true;", "add(files, script, map, roots, inScope))\n        used = true;")}`;
    case "tools/coverage-report.ts":
      return `import { coverageLookup, changedLines as selectLines } from "../.cipacer/policy.ts";\n${splice(
        source,
        "export function changedLines",
        "function collect(",
        `export const changedLines = (diff: string) => selectLines(diff, inScope);

`,
      )
        .replace(
          "  const rows: string[] = [];\n  const unseen:",
          "  const indices = new Map([...files].map(([path, forms]) => [path, coverageLookup(forms)]));\n  const rows: string[] = [];\n  const unseen:",
        )
        .replace("for (const forms of files.values())", "for (const [path, forms] of files)")
        .replaceAll("reached(forms, line, column)", "indices.get(path)?.(line, column)")}`;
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
      return suites;
    case "tools/impact.ts":
      return impact(source);
    case "tools/standalone.ts":
      return standalone(source);
    case ".dockerignore":
      return `${source}!.cipacer/policy.ts\n!.cipacer/trace.ts\n!.cipacer/gherkin.ts\n!.cipacer/workspace.ts\n!.cipacer/records.ts\n!.cipacer/standalone.ts\n!.cipacer/capture.ts\n!.cipacer/v8.ts\n`;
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
  return {
    digest: sum(policy),
    rollback: portableGzip(JSON.stringify(archived)).toString("base64"),
  };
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
