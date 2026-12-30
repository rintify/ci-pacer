import { DockerfileParser } from "dockerfile-ast";
import { isMap, isSeq, stringify } from "yaml";
import { check } from "../balance.mjs";
import pins from "./actions-v1.json" with { type: "json" };
import { normalized, sum } from "./files.mjs";

// Only dependency manifests may reach the exported stage. Anything else
// (including a frontend directive, ADD or a mount) needs human interpretation.
const recipes = [
  [
    "node",
    ["package.json", "package-lock.json"],
    /^npm ci(?: --(?:ignore-scripts|no-fund|no-audit|prefer-offline))*$/,
    /^(?:npm (?:run )?test|node --test)(?: [\w./-]+)*$/,
  ],
  ["golang", ["go.mod", "go.sum"], /^go mod download$/, /^go test(?: -\w+)* \.\/\.\.\.$/],
  [
    "python",
    ["requirements.txt"],
    /^(?:python3? -m )?pip3? install (?:--no-cache-dir )?-r requirements\.txt$/,
    /^(?:python3? -m )?pytest(?: [\w./-]+)*$/,
  ],
];
export function dockerPlan(source, tracked) {
  if (
    !source ||
    source.length > 32768 ||
    /\p{Cc}/u.test(source.replace(/[\r\n\t]/g, "")) ||
    /\\|\$|^\s*#\s*(?:syntax|escape|check)\s*=/im.test(source)
  )
    return null;
  try {
    const text = normalized(source);
    if (text.includes("\r")) return null;
    const lines = text
      .split("\n")
      .map((v) => v.trim())
      .filter((v) => v && !v.startsWith("#"));
    const instructions = DockerfileParser.parse(text).getInstructions();
    if (
      instructions.length !== 7 ||
      lines.length !== 7 ||
      !instructions.every(
        (i, n) =>
          !/[^\t -~]/.test(lines[n]) &&
          i.getTextContent() === lines[n] &&
          !i.getFlags?.().length &&
          lines[n].slice(i.getKeyword().length).trim() === i.getArgumentsContent(),
      ) ||
      instructions.map((i) => i.getKeyword()).join(" ") !== "FROM WORKDIR COPY RUN FROM COPY RUN"
    )
      return null;
    const [base, work, manifests, install, next, copy, test] = instructions.map((i) =>
      i.getArgumentsContent(),
    );
    const image =
      /^(?:docker\.io\/library\/)?(node|python|golang):[\w.-]+(?:@sha256:[a-f0-9]{64})? [Aa][Ss] deps$/.exec(
        base,
      )?.[1];
    if (
      !image ||
      !/^\/[\w/-]+$/.test(work) ||
      !/^deps [Aa][Ss] test$/.test(next) ||
      !/^(?:\.|\w[\w./-]*)(?: [\w./-]+)* \.\/?$/.test(copy) ||
      copy.includes("..")
    )
      return null;
    const [, files, setup, run] = recipes.find(([name]) => name === image);
    const args = manifests.split(" ");
    if (
      !/^\.\/*$/.test(args.pop()) ||
      args.length !== files.length ||
      !files.every((f) => args.includes(f) && tracked.includes(f)) ||
      !setup.test(install) ||
      !run.test(test)
    )
      return null;
    // hashFiles on one file hashes the binary SHA-256 of the file.
    return sum(Buffer.from(sum(text), "hex"));
  } catch {
    return null;
  }
}

const setup = "docker/setup-buildx-action";
const build = "docker/build-push-action";
export const dockerTest = "docker build --target test .";
export function dockerSteps(digest) {
  check(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest), "Invalid Dockerfile digest");
  const condition = `hashFiles('Dockerfile') == '${digest}'`;
  const scope = `type=gha,scope=ci-pacer-deps-v1-${digest.slice(0, 20)}`;
  return [
    {
      id: "ci_pacer_buildx",
      if: condition,
      uses: `${setup}@${pins[setup].revision}`,
      with: {
        use: false,
        "buildkitd-flags": "--log-format json",
      },
      "continue-on-error": true,
    },
    {
      id: "ci_pacer_deps",
      name: "Restore and export dependency layers only",
      if: "steps.ci_pacer_buildx.outcome == 'success'",
      uses: `${build}@${pins[build].revision}`,
      with: {
        builder: `\${{ steps.ci_pacer_buildx.outputs.name }}`,
        context: ".",
        target: "deps",
        outputs: "type=cacheonly",
        push: false,
        "cache-from": scope,
        "cache-to": `${scope},mode=min,ignore-error=true,timeout=2m`,
      },
      env: { DOCKER_BUILD_RECORD_UPLOAD: "false", DOCKER_BUILD_SUMMARY: "false" },
      "continue-on-error": true,
    },
    {
      // A cache-only solve can reuse remote metadata without materializing
      // the layers in the builder. Import the same scope on the actual build.
      id: "ci_pacer_test",
      name: "Build and test with cached dependencies",
      if: "steps.ci_pacer_deps.outcome == 'success'",
      uses: `${build}@${pins[build].revision}`,
      with: {
        builder: `\${{ steps.ci_pacer_buildx.outputs.name }}`,
        context: ".",
        target: "test",
        push: false,
        load: true,
        "cache-from": scope,
        "no-cache-filters": "test",
      },
      env: { DOCKER_BUILD_RECORD_UPLOAD: "false", DOCKER_BUILD_SUMMARY: "false" },
    },
    { if: "steps.ci_pacer_test.outcome == 'skipped'", run: dockerTest },
  ];
}

// Insert after the original "- ". Keep even the original step's quotes,
// comments and name intact. Fall back only if the test action never ran.
export function dockerSnippet({ width, number, digest }) {
  check(
    Number.isSafeInteger(width) &&
      width >= 2 &&
      width <= 122 &&
      Number.isSafeInteger(number) &&
      number >= 0 &&
      number < 200,
    "Unknown Buildx hook",
  );
  const [builder, warm, test, fallback] = dockerSteps(digest);
  const steps = stringify([builder, warm, test, { if: fallback.if }], { lineWidth: 0 })
    .trimEnd()
    .slice(2);
  const indent = " ".repeat(width - 2);
  const content = `# ci-pacer: buildx-v1 ${number}\n${indent}  ${steps.replaceAll("\n", `\n${indent}`)}\n${indent}  `;
  return ["", content];
}

export function dockerEdits(source, doc, data, digest, keepOriginal) {
  const edits = [];
  if (
    typeof digest !== "string" ||
    data.env ||
    data.defaults ||
    /\b(?:self-hosted|pull_request_target|workflow_run|secrets|write|id-token|deploy|publish|production|release|ci_pacer_buildx|ci_pacer_deps|ci_pacer_test|BUILDX_BUILDER)\b/i.test(
      source,
    )
  )
    return edits;
  for (const [id, job] of Object.entries(data.jobs ?? {})) {
    const steps = job?.steps;
    if (
      !Array.isArray(steps) ||
      steps.length !== 2 ||
      edits.length >= 200 ||
      !/^ubuntu-(?:latest|\d\d\.\d\d)$/.test(job["runs-on"]) ||
      Object.keys(job).some(
        (k) => !["runs-on", "name", "steps", "timeout-minutes", "needs", "permissions"].includes(k),
      )
    )
      continue;
    const [checkout, step] = steps;
    if (
      !/^actions\/checkout@(?:v[4-7](?:\.\d+){0,2}|[a-f0-9]{40})$/.test(checkout?.uses) ||
      Object.keys(checkout).some((k) => !["name", "uses", "with"].includes(k)) ||
      Object.keys(checkout.with ?? {}).some(
        (k) => !["persist-credentials", "fetch-depth"].includes(k),
      ) ||
      step?.run !== dockerTest ||
      Object.keys(step).some((k) => !["run", "name"].includes(k))
    )
      continue;
    const list = doc.getIn(["jobs", id, "steps"], true);
    const node = list?.items?.[1];
    if (!isSeq(list) || list.flow || !isMap(node) || node.flow || !node.range) continue;
    const index = node.range[0];
    const prefix = source.slice(source.lastIndexOf("\n", index - 1) + 1, index);
    if (!/^ {0,120}- $/.test(prefix)) continue;
    // Two cold trials took 22-25 seconds to provision and export. A
    // short baseline leaves too little scope to recover that overhead.
    if (keepOriginal?.(job.name ?? id, dockerTest, step.name, 30000)) continue;
    const spec = { type: "buildx-v1", width: prefix.length, number: edits.length, digest };
    const [builder, warm, test, fallback] = dockerSteps(digest);
    step.if = fallback.if;
    steps.splice(1, 0, builder, warm, test);
    edits.push({ index, spec, content: dockerSnippet(spec)[1] });
  }
  return edits;
}
