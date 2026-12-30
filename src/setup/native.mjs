import { isDeepStrictEqual } from "node:util";
import { isAlias, isScalar, visit } from "yaml";
import { check } from "../balance.mjs";
import { analyzeLine, eligible, wrapper } from "../engines/catalog.mjs";
import { parseCI } from "./detect.mjs";

// Only handle complete, literal invocations. CI syntax and project scripts
// are never evaluated by the installer. The framework owns test discovery.
const rules = [
  [
    "pytest",
    /^(?:python3? -m )?pytest(?: -(?:q|v|vv))?(?: tests?\/?)?$/,
    (n) => ` -n ${n} --dist=loadfile`,
  ],
  ["django", /^python3? manage\.py test(?: --noinput)?$/, (n) => ` --parallel ${n}`],
  [
    "ctest",
    /^ctest(?: --test-dir (?:build|out|\.))?(?: --output-on-failure)?$/,
    (n) => ` --parallel ${n}`,
  ],
  [
    "cmake",
    /^cmake --build (?:build|out|\.)(?: --config (?:Debug|Release))?$/,
    (n) => ` --parallel ${n}`,
  ],
  [
    "gradle",
    /^(?:gradle|\.\/gradlew)(?: --no-daemon)? (?:test|check|build)(?: --no-daemon)?$/,
    (n) => ` --parallel --max-workers=${n}`,
  ],
  ["maven", /^(?:mvn|\.\/mvnw)(?: -B)?(?: clean)? (?:test|verify|package)$/, (n) => ` -T ${n}`],
  ["swift", /^swift test(?: -c (?:debug|release))?$/, (n) => ` --parallel --num-workers ${n}`],
  ["bats", /^bats (?:test|tests)\/?$/, (n) => ` --jobs ${n}`],
];
const supported = new Set([
  "github",
  "gitea",
  "forgejo",
  "gitlab",
  "circleci",
  "buildkite",
  "azure",
  "travis",
  "bitbucket",
  "drone",
  "woodpecker",
  "codebuild",
]);
const danger =
  /\b(?:self-hosted|pull_request_target|workflow_run|secrets|write|id-token|deploy|publish|production|release|powershell|pwsh|windows|matrix|parallelism|working-directory|extends|include|defaults|environment|services|container|continue-on-error|allow_failure|when|if)\b/i;
const containers = (x) => (x && typeof x === "object" ? Object.entries(x) : []);
function* paths(provider, d) {
  if (["github", "gitea", "forgejo", "circleci"].includes(provider)) {
    for (const [id, j] of containers(d.jobs)) {
      if (
        provider !== "circleci" &&
        !/^(ubuntu|macos)-(?:latest|\d+(?:\.\d+)?)$/.test(j?.["runs-on"])
      )
        continue;
      for (const [i, s] of containers(j?.steps)) {
        const p = ["jobs", id, "steps", Number(i), "run"];
        if (s?.run?.command && provider === "circleci") p.push("command");
        yield p;
      }
    }
  } else if (provider === "gitlab") {
    for (const [id, j] of containers(d))
      if (!id.startsWith(".") && id !== "default" && j?.script && !j.trigger && !j.parallel)
        yield [id, "script"];
  } else if (provider === "travis") yield ["script"];
  else if (provider === "codebuild") yield ["phases", "build", "commands"];
  else if (provider === "bitbucket") {
    for (const section of ["default", "branches", "pull-requests"]) {
      const base = ["pipelines", section];
      const value = d.pipelines?.[section];
      for (const [key, steps] of section === "default" ? [["", value]] : containers(value))
        for (const [i, part] of containers(steps))
          if (part?.step && !part.step.deployment)
            yield [...base, ...(key ? [key] : []), Number(i), "step", "script"];
    }
  } else {
    const groups = [[], ...containers(d.jobs).map(([i]) => ["jobs", Number(i)])];
    for (const group of groups) {
      const parent = group.reduce((v, k) => v?.[k], d);
      for (const [id, s] of containers(parent?.steps)) {
        if (s?.plugins || s?.trigger) continue;
        const key = Array.isArray(parent.steps) ? Number(id) : id;
        for (const field of provider === "azure" ? ["script", "bash"] : ["commands", "command"])
          yield [...group, "steps", key, field];
      }
    }
  }
}
const at = (data, path) => path.reduce((a, k) => a?.[k], data);
const match = (s) =>
  typeof s === "string" &&
  s.length < 180 &&
  s.trim() === s &&
  rules.find(([, pattern]) => pattern.test(s));
export function workers(n) {
  check(/^(?:[2-9]|1[0-6])$/.test(String(n)), "--parallel requires an integer from 2 to 16");
  return Number(n);
}
function options(source, framework, context, prior) {
  if (framework === "pytest") {
    if (context.pytestConfigured || /PYTEST_(?:ADDOPTS|DISABLE_PLUGIN_AUTOLOAD)/.test(source))
      return false;
    return prior.some(
      (s) =>
        /^(?:python3? -m )?pip install [\w.=\- ]+$/.test(s) &&
        (/(?:^| )pytest-xdist(?:==[\d.]+)?(?: |$)/.test(s) ||
          (context.xdist && / -r requirements\.txt(?: |$)/.test(s))),
    );
  }
  if (framework === "bats")
    return prior.some((s) =>
      /^(?:sudo )?(?:apt-get|apt) install [\w -]*\bparallel\b[\w -]*$/.test(s),
    );
  if (framework === "cmake")
    return (
      !/CMAKE_BUILD_PARALLEL_LEVEL|MAKEFLAGS|Ninja|Xcode|CMAKE_GENERATOR/i.test(source) &&
      prior.some((s) => /^cmake .*(?:-G ?["\x27]Unix Makefiles["\x27])/.test(s))
    );
  if (framework === "ctest") return !/CTEST_PARALLEL_LEVEL/.test(source);
  if (framework === "gradle") return !context.gradleConfigured && !/GRADLE_OPTS/.test(source);
  if (framework === "maven") return !context.mavenConfigured && !/MAVEN_ARGS/.test(source);
  if (framework === "django") return !/DJANGO_TEST_PROCESSES/.test(source);
  return true;
}

export function nativePlan(source, provider, context = {}, count = 2) {
  const empty = { text: source, hooks: [], candidates: [] };
  if (
    !supported.has(provider) ||
    danger.test(
      source
        .replaceAll("--if-present", "")
        .replace(
          /# ci-pacer: (?:actions|azure|setup-(?:npm|shrinkwrap|pip)-v1) \d+\n +-[^\n]*\n +(?:continue-on-error|continueOnError): true/g,
          "",
        ),
    ) ||
    source.includes("\0")
  )
    return empty;
  const { doc, data } = parseCI(source);
  let shared = false;
  visit(doc, (_, node) => {
    if (isAlias(node) || node?.anchor) {
      shared = true;
      return visit.BREAK;
    }
  });
  if (shared) return empty;
  const edits = [],
    candidates = [];
  for (const base of paths(provider, data)) {
    const value = at(data, base);
    const list = Array.isArray(value) ? value.map((_, i) => [...base, i]) : [base];
    for (const path of list) {
      const cmd = at(data, path);
      const line = context.managed && analyzeLine(cmd);
      const managed =
        line &&
        eligible(line, context.managed) &&
        !context.declined?.has(cmd) &&
        !(context.allow && line.engine !== "pytest-xdist");
      const rule = match(cmd);
      if (!managed && (!rule || context.onlyManaged)) continue;
      const node = doc.getIn(path, true);
      if (
        !isScalar(node) ||
        !node.range ||
        !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type)
      )
        continue;
      const [i, end] = node.range;
      const raw = source.slice(i, end);
      const quote = raw === cmd ? "" : raw[0];
      if (!["", '"', "'"].includes(quote) || raw !== quote + cmd + quote) continue;
      const [framework, , flags] = rule || [line.engine];
      if (
        framework === "bats" &&
        /\bBATS_(?:NUMBER_OF_PARALLEL_JOBS|PARALLEL_BINARY_NAME|NO_PARALLELIZE_[A-Z_]+|ROOT|LIBDIR)\b/.test(
          source,
        )
      )
        continue;
      const step = path.indexOf("steps");
      const before =
        step >= 0 && ["github", "gitea", "forgejo", "circleci", "azure"].includes(provider)
          ? at(data, path.slice(0, step + 1))
              ?.slice(0, path[step + 1])
              .map((s) => s?.run?.command ?? s?.run ?? s?.script ?? s?.bash)
          : Array.isArray(value)
            ? value.slice(0, path.at(-1))
            : [];
      if (
        managed &&
        framework === "pytest" &&
        (context.pytestConfigured ||
          /PYTEST_(?:ADDOPTS|DISABLE_PLUGIN_AUTOLOAD|PLUGINS)|\b(?:xdist_group|pytest-forked)\b/.test(
            source,
          ))
      )
        continue;
      const enabled =
        managed ||
        options(
          source,
          framework,
          context,
          (before ?? []).filter((s) => typeof s === "string"),
        );
      candidates.push({ framework, command: cmd, path, enabled });
      if (!enabled) continue;
      if (managed && context.keepOriginal) {
        const job = at(data, path.slice(0, 2));
        if (context.keepOriginal(job?.name ?? path[1], cmd, at(data, path.slice(0, -1))?.name))
          continue;
      }
      if (managed && /\b(?:cmd|shell: +(?:sh -|python|node|cmd))\b/i.test(source)) continue;
      const python = managed && framework === "pytest" && context.python;
      const shell = managed && framework !== "pytest" && context.shell;
      const after = managed
        ? wrapper(cmd, workers(count), python, shell)
        : cmd + flags(workers(count));
      if (context.allow && !context.allow(cmd, cmd + flags(workers(count)), framework)) continue;
      at(data, path.slice(0, -1))[path.at(-1)] = after;
      edits.push({ i: i + quote.length, cmd, after, path, managed, python, shell });
    }
  }
  if (edits.length > 250) return empty;
  let text = source;
  for (const { i, cmd, after } of edits.sort((a, b) => b.i - a.i))
    text = text.slice(0, i) + after + text.slice(i + cmd.length);
  if (edits.length) check(isDeepStrictEqual(data, parseCI(text).data), "Unexpected parallel edit");
  return {
    text,
    candidates,
    hooks: edits.map(({ cmd, path, managed, python, shell }) => ({
      type: managed ? "engine" : "native",
      ...(python ? { python: true } : {}),
      ...(shell ? { shell: true } : {}),
      ...(managed &&
      context.onlyManaged &&
      !analyzeLine(cmd).native &&
      analyzeLine(cmd).engine !== "nx"
        ? { adaptive: true }
        : {}),
      path,
      cmd,
      count: workers(count),
    })),
  };
}

export function removeNative(source, hooks) {
  const { doc, data } = parseCI(source);
  const edits = [];
  for (const { type, path, cmd, count, python, shell } of hooks) {
    const rule = match(cmd);
    check(
      (type === "engine" ? analyzeLine(cmd) : rule) &&
        Array.isArray(path) &&
        path.length > 0 &&
        path.length <= 12 &&
        path.every(
          (k) =>
            Number.isSafeInteger(k) ||
            (typeof k === "string" && !["__proto__", "constructor", "prototype"].includes(k)),
        ),
      "Invalid parallel hook",
    );
    const expected =
      type === "engine"
        ? wrapper(cmd, workers(count), python === true, shell === true)
        : cmd + rule[2](workers(count));
    const node = doc.getIn(path, true);
    check(
      isScalar(node) && node.range && at(data, path) === expected,
      "Parallel command moved or edited. Preserving local changes.",
    );
    const [start, end] = node.range;
    const raw = source.slice(start, end);
    const quote = raw === expected ? "" : raw[0];
    check(
      ["", '"', "'"].includes(quote) && raw === quote + expected + quote,
      "Edited parallel scalar",
    );
    edits.push({ start, end, raw: quote + cmd + quote });
    at(data, path.slice(0, -1))[path.at(-1)] = cmd;
  }
  for (const { start, end, raw } of edits.sort((a, b) => b.start - a.start))
    source = source.slice(0, start) + raw + source.slice(end);
  check(isDeepStrictEqual(data, parseCI(source).data), "Unsafe parallel removal");
  return source;
}
