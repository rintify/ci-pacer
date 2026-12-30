import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { check } from "../balance.mjs";
import { portableGzip } from "../compress.mjs";
import { analyzeLine, projectInfo } from "../engines/catalog.mjs";
import { observationKey } from "../engines/feedback.mjs";
import { requirements, versions } from "../engines/provision.mjs";
import { pytestConfigured } from "../engines/pytest.mjs";
import toolPins from "../engines/tools.json" with { type: "json" };
import updater from "./bootstrap.cjs";
import { companion } from "./companion.mjs";
import { companionPath, inspect, parseCI } from "./detect.mjs";
import { dockerSteps, dockerTest } from "./docker.mjs";
import {
  cleanManagedDir,
  commitFiles,
  edit,
  normalized,
  read,
  rootDir,
  sum,
  textFile,
  textHash,
} from "./files.mjs";
import { gitlabPath, gitlabStarter } from "./gitlab.mjs";
import { application, detach, integrate } from "./hooks.mjs";
import { checkMigration, enginePath, migrate } from "./migration.mjs";
import { nativePlan, workers } from "./native.mjs";
import { profiles as pinnedProfiles, recipeFiles, stackInfo } from "./presets.mjs";
import { shellScript } from "./shell.mjs";
import { speedCache } from "./speed.mjs";
import { starter } from "./starter.mjs";
import { subprojects } from "./subprojects.mjs";
import { timed, trial } from "./trial.mjs";

const managedEdit = (h) => h.type === "timings" || managedHook(h);
const managedHook = (h) => h.type === "engine" || h.type === "native";
const statePath = ".cipacer/install.lock";
const settings = ".cipacer/config.json";
const loader = ".cipacer/run.cjs";
const pythonRunner = ".cipacer/py-run.py";
const shellRunner = ".cipacer/run.sh";
const bundle = ".cipacer/runtime.gz";
const exceptionFile = ".cipacer/.gitignore";
const exceptionRules =
  "# Include only CI Pacer's generated files when e.g. *.gz is ignored.\n!.gitignore\n!install.lock\n!run.cjs\n!runtime.gz\n";
const pythonRules = `${exceptionRules}!py-run.py\n`;
const recognizedIgnore = (hash) =>
  [exceptionRules, pythonRules].some((s) => sum(s) === hash || sum(`${s}!run.sh\n`) === hash);
const generated = [loader, bundle, statePath, pythonRunner, shellRunner];
const pr = ".github/workflows/pr.yml",
  tools = "tools/ci.ts";
const version = pkg.version;
function pythonScript() {
  const template =
    typeof __CI_PACER_PYTHON__ !== "undefined"
      ? __CI_PACER_PYTHON__
      : readFileSync(new URL("./py-run.py", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const pins = Object.fromEntries(
    requirements(["pytest-xdist"]).map((name) => [name, toolPins[name]]),
  );
  return template.replace("__PACER_WHEELS__", JSON.stringify(pins));
}
const formatted = (v) => `${JSON.stringify(v, null, 2)}\n`;
const rank = (v) =>
  v
    .split(".")
    .map(Number)
    .reduce((a, n) => a * 1000000n + BigInt(n), 0n);
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/u;

export function runtime() {
  const standalone = typeof __CI_PACER_BOOTSTRAP__ !== "undefined";
  const template = standalone
    ? __CI_PACER_BOOTSTRAP__
    : readFileSync(new URL("./bootstrap.cjs", import.meta.url), "utf8");
  const path = standalone ? process.argv[1] : new URL("../../dist/ci-pacer.mjs", import.meta.url);
  check(existsSync(path), "Build the standalone CLI first with npm run build");
  const bytes = readFileSync(path);
  check(bytes.length <= 2097152 && bytes.includes("#!/usr/bin/env node"), "Invalid standalone CLI");
  return {
    runner: normalized(template)
      .replace("__CI_PACER_VERSION__", version)
      .replace("__CI_PACER_INTEGRITY__", sum(bytes)),
    compressed: portableGzip(bytes),
  };
}

function document(source) {
  check(!source.includes("\u0000") && !/\r(?!\n)/u.test(source), "Unsupported line endings");
  const crlf = source.includes("\r\n");
  const input = normalized(source);
  const format = (next) => (crlf ? next.replaceAll("\n", "\r\n") : next);
  check(format(input) === source, "Mixed line endings");
  return { input, format };
}
function getSettings(root) {
  const raw = textFile(root, settings);
  if (raw === null) return null;
  const cfg = JSON.parse(raw.replace(/^\uFEFF/u, ""));
  check(
    cfg?.schema === 1 &&
      ["compatible", "pinned"].includes(cfg.updates) &&
      typeof cfg.enabled === "boolean",
    "Unknown CI Pacer settings. The original file has been preserved.",
  );
  return raw;
}

// npx can reuse its first tarball for the same URL, even with --prefer-online.
// Let the fixed entrypoint resolve a compatible installer before making any
// project edits. The delegated command is always "init", never "setup" again.
export async function forwardSetup(argv, options, transport = updater, env = process.env) {
  if (options.pinned || env.CI_PACER_OFFLINE === "1") return;
  const root = rootDir(options.dir);
  const settingsText = getSettings(root);
  if (settingsText && JSON.parse(settingsText.replace(/^\uFEFF/u, "")).updates === "pinned") return;
  let next;
  try {
    next = await transport.select({
      version,
      dir: transport.cacheRoot(env),
      force: true,
    });
  } catch {
    console.error("CI Pacer: update unavailable or invalid. Installing from the bundled release.");
    return;
  }
  if (!next) return;
  // An installer that started may have written files. Never retry it locally.
  return transport.execute(next.bytes, ["init", ...argv.slice(1)]);
}
function load(root, files) {
  const raw = textFile(root, statePath);
  if (raw === null) return null;
  const data = JSON.parse(raw);
  check(
    data?.schema === 1 && versionPattern.test(data.version) && Array.isArray(data.targets),
    "Unrecognized installation. No changes written.",
  );
  for (const { file, hooks } of data.targets) {
    check(
      (files.has(file) || file === tools) && Array.isArray(hooks) && hooks.length <= 501,
      "Previous integration moved or missing. Check .cipacer/install.lock",
    );
    const src = textFile(root, file);
    check(src !== null, `Missing integration: ${file}`);
    detach(document(src).input, hooks);
  }
  const a = read(root, loader),
    b = read(root, bundle);
  check(
    a && b && textHash(a) === data.runner && sum(b) === data.fallback,
    "Managed runtime edited or missing. Preserving local changes.",
  );
  if (data.companion) {
    const bytes = read(root, companionPath);
    check(
      bytes && textHash(bytes) === data.companion,
      "Generated workflow edited or missing. Preserving local changes.",
    );
  }
  if (data.gitlab) {
    const bytes = read(root, gitlabPath);
    check(
      bytes && textHash(bytes) === data.gitlab.digest,
      "Generated GitLab workflow edited or missing. Preserving local changes.",
    );
  }
  if (data.shellRunner) {
    const bytes = read(root, shellRunner);
    check(
      bytes && textHash(bytes) === data.shellRunner,
      "Managed shell runner edited or missing. Preserving local changes.",
    );
  }
  if (data.pythonRunner) {
    const bytes = read(root, pythonRunner);
    check(
      bytes && textHash(bytes) === data.pythonRunner,
      "Managed Python runner edited or missing. Preserving local changes.",
    );
  }
  return { data, raw };
}

function ignored(root, paths) {
  if (!existsSync(join(root, ".git")) || !paths.length) return [];
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "check-ignore", "--stdin", "-z"], {
      input: `${paths.join("\0")}\0`,
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    return null;
  }
}

// A setup action may fail if its lockfile exists locally but will not be in
// a fresh CI checkout. When the index is unavailable, skip adding caches.
function cacheInputs(root, files) {
  if (!files.length || !existsSync(join(root, ".git"))) return files;
  try {
    const indexed = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "ls-files", "--cached", "-z", "--", ...files],
      {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).split("\0");
    return files.filter((file) => indexed.includes(file));
  } catch {
    return [];
  }
}

function nativeContext(root) {
  const has = (file, pattern) => {
    try {
      return pattern.test(textFile(root, file) ?? "");
    } catch {
      return true;
    }
  };
  return {
    xdist: (() => {
      try {
        return /^\s*pytest-xdist(?:==[\d.]+)?\s*$/mu.test(textFile(root, "requirements.txt") ?? "");
      } catch {
        return false;
      }
    })(),
    pytestConfigured: pytestConfigured(root),
    gradleConfigured: has("gradle.properties", /org\.gradle\.(parallel|workers)/),
    mavenConfigured: has(".mvn/maven.config", /\S/),
  };
}
export function installProject(command, options = {}, getRuntime = runtime) {
  const root = rootDir(options.dir);
  const found = inspect(root);
  const context = nativeContext(root);
  const project = projectInfo(root);
  if (command === "detect") {
    if (options.provision) context.managed = project;
    for (const item of found.ci) {
      if (item.kind !== "yaml" || (item.provider === "github" && !item.eligible)) continue;
      try {
        const { candidates } = nativePlan(
          document(textFile(root, item.file)).input,
          item.provider,
          context,
        );
        if (candidates.length) item.parallel = candidates;
      } catch {}
    }
    return { ...found, checks: project.checks, engines: project.engines };
  }
  const files = new Set(found.ci.map((i) => i.file));
  const prev = load(root, files);
  const state = prev?.data;
  const warnings = [];
  const pending = [];
  const dryRun = !!options["dry-run"];
  if (state?.policy)
    checkMigration(
      root,
      state.policy,
      command === "uninstall" ? pending : undefined,
      state.targets.find((t) => t.file === tools)?.hooks,
    );
  if (command === "status") {
    const raw = state && getSettings(root);
    const config = raw && JSON.parse(raw.replace(/^\uFEFF/u, ""));
    return {
      ...found,
      installed: state?.version ?? null,
      engines: state?.engines ?? [],
      actions: state?.actions ?? [],
      checks: project.checks,
      engine: version,
      targets: state?.targets ?? [],
      companion: !!state?.companion,
      ...(state?.starter ? { githubChecks: true, lanes: state.lanes } : {}),
      ...(state?.gitlab
        ? { gitlabChecks: true, lanes: state.gitlab.lanes, images: state.gitlab.images }
        : {}),
      policy: !!state?.policy,
      config: raw ? "present" : "not installed",
      enabled: config?.enabled,
      updates: config?.updates,
    };
  }
  if (command === "uninstall") {
    if (!state) return { installed: false, changes: [] };
    for (const { file, hooks } of state.targets) {
      if (state.policy && file === tools) continue;
      const source = textFile(root, file);
      const { input, format } = document(source);
      pending.push(edit(file, source, format(detach(input, hooks))));
    }
    if (state.companion) pending.push(edit(companionPath, read(root, companionPath), null));
    if (state.gitlab) pending.push(edit(gitlabPath, read(root, gitlabPath), null));
    if (state.pythonRunner) pending.push(edit(pythonRunner, read(root, pythonRunner), null));
    if (state.shellRunner) pending.push(edit(shellRunner, read(root, shellRunner), null));
    const config = read(root, settings);
    if (config && textHash(config) === state.config) pending.push(edit(settings, config, null));
    else if (config) warnings.push("Kept user settings in .cipacer/config.json");
    if (recognizedIgnore(state.ignore)) {
      const rules = read(root, exceptionFile);
      if (rules && textHash(rules) === state.ignore) pending.push(edit(exceptionFile, rules, null));
      else if (rules) warnings.push("Kept modified .cipacer/.gitignore");
    }
    for (const file of [loader, bundle]) pending.push(edit(file, read(root, file), null));
    pending.push(edit(statePath, prev.raw, null));
    const changes = commitFiles(root, pending, { dryRun });
    if (!dryRun) cleanManagedDir(root);
    return { dryRun, changes, warnings };
  }
  check(command === "init" || command === "upgrade", "Unsupported install command");
  check(command !== "upgrade" || prev, "Not installed. Run init first.");
  if (state)
    check(rank(version) >= rank(state.version), "Refusing to downgrade the existing installation");
  if (!prev)
    check(
      read(root, loader) === null && read(root, bundle) === null,
      "Existing .cipacer files are not managed by CI Pacer",
    );
  const priorConfig = getSettings(root);
  if (state) check(priorConfig !== null, "Configuration missing. Preserving local changes.");
  const config =
    priorConfig ??
    formatted({ schema: 1, updates: options.pinned ? "pinned" : "compatible", enabled: true });
  if (priorConfig === null) pending.push(edit(settings, null, config));
  const observe = state?.observe ?? !!options["observe-only"];
  const parallel = options.parallel === undefined ? undefined : workers(options.parallel);
  const managed = !observe && (options.provision || !!state?.engines);
  if (managed) {
    context.managed = project;
    context.python = !!state?.pythonRunner || !existsSync(join(root, pythonRunner));
    context.shell = !!state?.shellRunner || !existsSync(join(root, shellRunner));
    context.onlyManaged = !parallel;
    if (!parallel && Array.isArray(state?.declined)) context.declined = new Set(state.declined);
  }
  const fast = new Map(
    (!parallel && Array.isArray(state?.fast) ? state.fast : []).map((record) => [
      record.key,
      record,
    ]),
  );
  const trials = new Map();
  if (options["benchmark-tests"]) {
    check(
      parallel && !dryRun,
      "--benchmark-tests needs --parallel N and cannot run during --dry-run",
    );
    check(
      !state?.targets.some((t) => t.hooks.some(managedHook)),
      "Benchmark against the original commands before enabling native parallelism",
    );
    context.allow = (cmd, after, framework) => {
      if (!trials.has(cmd))
        trials.set(
          cmd,
          trial(root, cmd, after, framework, (dir, command, kind) =>
            timed(
              dir,
              command,
              kind,
              kind === "pytest" && command === after ? options.testEnv : {},
            ),
          ),
        );
      return trials.get(cmd).adopted;
    };
  }
  if (parallel)
    check(!observe && !options["observe-only"], "Cannot combine --parallel with observation only");
  if (state && options["observe-only"] && !observe)
    warnings.push("Existing mode preserved. No mode changes on reinstall.");
  if (priorConfig && options.pinned)
    warnings.push("Existing config.json preserved. Set updates to pinned there.");
  const { runner, compressed } = getRuntime();
  const next = {
    schema: 1,
    version,
    observe,
    runner: sum(runner),
    fallback: sum(compressed),
    config: state?.config ?? (priorConfig === null ? sum(config) : null),
    companion: null,
    targets: [...(state?.targets ?? [])],
  };
  const tracked = new Set(next.targets.map((t) => t.file));
  const attach = (file, source, change) => {
    if (!change?.hooks.length) return;
    const { input, format } = document(source);
    check(detach(change.text, change.hooks) === input, "Unable to reverse the proposed change");
    next.targets.push({ file, hooks: change.hooks });
    tracked.add(file);
    pending.push(edit(file, source, format(change.text)));
  };
  const locks = cacheInputs(root, [
    ...new Set([
      ...found.locks,
      ...(managed ? recipeFiles.filter((f) => existsSync(join(root, f))) : []),
    ]),
  ]);
  const profiles = managed ? stackInfo(root, locks) : null;
  if (managed && project.workspaceInfo) {
    const files = [...new Set(project.workspaceInfo.tasks.map((t) => `${t.root}/package.json`))];
    if (
      cacheInputs(root, files).length !== files.length ||
      (project.workspaceInfo.manager === "pnpm" && !locks.includes("pnpm-workspace.yaml"))
    ) {
      project.workspaceInfo = undefined;
      warnings.push("Untracked workspace definitions. Kept the original task selection.");
    }
  }
  // A new detector can infer additional jobs, but it must never silently
  // replace the checks we already installed with a smaller set or a report.
  const retainsChecks = (old, plan) => !old || old.every((id) => plan?.lanes.includes(id));
  const proposed = managed && !found.ci.length ? starter(root, project, locks, warnings) : null;
  const recipe = retainsChecks(state?.lanes, proposed) ? proposed : null;
  const gitlabPlan =
    managed &&
    !state?.companion &&
    !recipe &&
    found.ci.every((item) => state?.gitlab && item.file === gitlabPath)
      ? gitlabStarter(root, project, locks, context, warnings)
      : undefined;
  const gl = retainsChecks(state?.gitlab?.lanes, gitlabPlan) ? gitlabPlan : null;
  if (gl) {
    const before = read(root, gitlabPath);
    check(!before || state?.gitlab, "Existing GitLab workflow preserved");
    const digest = sum(gl.yaml);
    next.gitlab = {
      digest,
      lanes: gl.lanes,
      python: gl.python,
      engines: gl.engines,
      images: gl.images,
    };
    if (state?.gitlab?.digest !== digest) pending.push(edit(gitlabPath, before, gl.yaml));
  } else if (state?.gitlab) {
    next.gitlab = state.gitlab;
    warnings.push("Previously generated GitLab workflow retained. Check the environment.");
  }
  if (next.gitlab) tracked.add(gitlabPath);
  const bootstrap = recipe?.yaml;
  const github = bootstrap ?? (state?.starter ? null : companion(found.ci));
  if (github) {
    const current = textFile(root, companionPath);
    if (current !== null && !state?.companion)
      warnings.push(`Existing ${companionPath} left untouched`);
    else {
      next.companion = sum(github);
      if (bootstrap) {
        next.starter = true;
        next.lanes = recipe.lanes;
      }
      if (current === null || textHash(current) !== next.companion)
        pending.push(edit(companionPath, current, github));
    }
  } else if (state?.companion) {
    next.companion = state.companion;
    if (state.starter) {
      next.starter = true;
      next.lanes = state.lanes;
    }
    warnings.push("Previously generated GitHub workflow retained. Check the environment.");
  }

  if (!observe && files.has(pr) && !tracked.has(pr) && !tracked.has(tools)) {
    let app;
    try {
      const name = JSON.parse(textFile(root, "package.json") ?? "{}").name;
      if (name === "casru-discord-archive" && textFile(root, "tools/suite.ts")) {
        const yaml = textFile(root, pr),
          ts = textFile(root, tools);
        app = { yaml, ts, change: application(document(yaml).input, document(ts).input) };
      }
    } catch {
      warnings.push("Application adapter incompatible. Kept existing checks.");
    }
    if (app?.change) {
      attach(pr, app.yaml, app.change.yaml);
      attach(tools, app.ts, app.change.ts);
    }
  }
  if (state?.policy) next.policy = state.policy;
  check(!(options.migrate && options["keep-policy"]), "Choose either --migrate or --keep-policy");
  if ((state?.keepPolicy || options["keep-policy"]) && !options.migrate && !state?.policy)
    next.keepPolicy = true;
  const adapter = next.targets.find(
    (t) => t.file === tools && t.hooks.some((h) => h.type === "app-function"),
  );
  if (options.migrate) {
    check(
      !observe && !options["observe-only"] && adapter,
      "Migration requires a recognized CASru checkout and active adapter",
    );
    next.policy ??= migrate(root, pending, adapter.hooks);
  } else if (
    managed &&
    adapter &&
    !next.policy &&
    !next.keepPolicy &&
    !options["observe-only"] &&
    command === "init"
  ) {
    // The transformer mutates staged entries. Isolate the complete attempt
    // so an unknown source hash can never result in a partial extraction.
    const candidate = pending.map((edit) => ({ ...edit }));
    try {
      const policy = migrate(root, candidate, adapter.hooks);
      pending.splice(0, pending.length, ...candidate);
      next.policy = policy;
    } catch {
      warnings.push(
        "CI policy differs from the reviewed revision. Preserved application decisions.",
      );
    }
  }
  for (const item of found.ci) {
    if (next.gitlab && item.file === gitlabPath) continue;
    const prior = next.targets.find((t) => t.file === item.file);
    const adoptingTimings =
      prior &&
      state?.version === "1.5.0" &&
      prior.hooks.filter(managedHook).every((h) => h.type === "engine" && h.count === 2);
    // A previous installation can predate a new tool or a new manifest.
    // Replan against the exact user-owned source, preserving explicit flags
    // and previously selected commands. Never stack generated steps.
    const refresh =
      prior &&
      (["github", "gitlab"].includes(item.provider) ||
        (context.shell &&
          prior.hooks.some(
            (h) => h.type === "engine" && !h.shell && analyzeLine(h.cmd)?.engine !== "pytest-xdist",
          )) ||
        (context.python &&
          prior.hooks.some(
            (h) =>
              h.type === "engine" && !h.python && analyzeLine(h.cmd)?.engine === "pytest-xdist",
          ))) &&
      managed &&
      !parallel &&
      prior.hooks
        .filter(managedHook)
        .every(
          (h) =>
            h.type === "engine" &&
            h.count === 2 &&
            (h.adaptive ||
              adoptingTimings ||
              analyzeLine(h.cmd)?.native ||
              analyzeLine(h.cmd)?.engine === "nx"),
        );
    if (
      prior &&
      ((!parallel &&
        (!managed || (!refresh && !adoptingTimings && prior.hooks.some(managedHook)))) ||
        pending.some((p) => p.path === item.file) ||
        prior.hooks.some((h) => h.type.startsWith("app-")))
    )
      continue;
    if (item.kind !== "yaml") continue;
    if (item.provider === "github" && (!item.eligible || observe)) continue;
    try {
      const source = textFile(root, item.file);
      const { input, format } = document(source);
      const original = refresh ? detach(input, prior.hooks) : input;
      if (
        profiles &&
        item.provider === "github" &&
        original.includes("working-directory") &&
        !profiles.directories
      ) {
        profiles.directories = new Map();
        for (const child of subprojects(root, project) ?? []) {
          profiles.directories.set(child.dir, {
            ...child,
            enabled: stackInfo(child.root, child.locks),
          });
        }
      }
      context.keepOriginal =
        managed && !parallel && item.provider === "github"
          ? (job, cmd, label, threshold = 3000) => {
              if (
                [job, label].some(
                  (v) =>
                    v !== undefined &&
                    (typeof v !== "string" || !v || v.length > 256 || v.includes("${{")),
                )
              )
                return false;
              const key = observationKey(item.file, job, cmd, label);
              if (fast.has(key) && fast.get(key).command !== cmd) fast.delete(key);
              // A warmed step does not measure the original standalone command.
              if (
                !fast.has(key) &&
                prior?.hooks.some(
                  (h) => h.cmd === cmd || (cmd === dockerTest && h.type === "buildx-v1"),
                )
              )
                return false;
              const sample = options.stepHistory?.get(key);
              if (
                sample &&
                sample.count >= 2 &&
                sample.medianMs >= 0 &&
                sample.medianMs <= threshold
              )
                fast.set(key, { key, command: cmd, file: item.file, ...sample });
              else if (sample) fast.delete(key);
              return fast.has(key);
            }
          : undefined;
      const changes =
        prior && !refresh
          ? null
          : integrate(original, item.provider, locks, {
              observe,
              profiles,
              keepOriginal: context.keepOriginal,
              partial: item.provider === "gitlab" && !/^\.gitlab-ci\.ya?ml$/u.test(item.file),
            });
      if (!parallel && !managed) {
        attach(item.file, source, changes);
        continue;
      }
      const base = refresh ? (changes?.hooks ?? []) : (prior?.hooks ?? changes?.hooks ?? []);
      const native = base.filter(managedEdit);
      const text = changes?.text ?? original;
      let plan = nativePlan(
        native.length ? detach(text, native) : text,
        item.provider,
        context,
        parallel ?? 2,
      );
      if (item.provider === "github") plan = speedCache(plan, item.file);
      if (native.length && !plan.hooks.length) {
        warnings.push(`Preserved existing parallel settings in ${item.file}`);
        continue;
      }
      const hooks = [...base.filter((h) => !managedEdit(h)), ...plan.hooks];
      check(hooks.length <= 501, "Too many commands");
      if (prior) {
        if (refresh) {
          const remaining = hooks.slice();
          for (const h of prior.hooks) {
            const index = remaining.findIndex(
              (n) =>
                n.type === h.type &&
                n.cmd === h.cmd &&
                n.count === h.count &&
                (!h.adaptive || n.adaptive),
            );
            check(index !== -1, "Existing managed steps cannot be refreshed safely");
            remaining.splice(index, 1);
          }
        }
        check(
          detach(plan.text, hooks) === detach(input, prior.hooks),
          "Parallel edit is not reversible",
        );
        next.targets[next.targets.indexOf(prior)] = { file: item.file, hooks };
        if (input !== plan.text) pending.push(edit(item.file, source, format(plan.text)));
      } else attach(item.file, source, { text: plan.text, hooks });
    } catch {
      warnings.push(`Skipped unsupported syntax in ${item.file}`);
    }
  }
  if (!state || version !== state.version) {
    pending.push(
      edit(loader, read(root, loader), runner),
      edit(bundle, read(root, bundle), compressed),
    );
  } else {
    next.runner = state.runner;
    next.fallback = state.fallback;
  }
  if (
    next.gitlab?.python ||
    next.targets.some(({ hooks }) => hooks.some((h) => h.type === "engine" && h.python))
  ) {
    const text = pythonScript();
    next.pythonRunner = sum(text);
    const before = read(root, pythonRunner);
    check(!before || state?.pythonRunner, "Existing Python runner is not managed");
    if (next.pythonRunner !== state?.pythonRunner) pending.push(edit(pythonRunner, before, text));
  } else if (state?.pythonRunner) pending.push(edit(pythonRunner, read(root, pythonRunner), null));
  const shHooks = next.targets.flatMap((t) =>
    t.hooks.filter((h) => h.type === "engine" && h.shell),
  );
  if (shHooks.length) {
    const text = shellScript(shHooks);
    next.shellRunner = sum(text);
    const before = read(root, shellRunner);
    check(!before || state?.shellRunner, "Existing shell runner is not managed");
    if (next.shellRunner !== state?.shellRunner) pending.push(edit(shellRunner, before, text));
  } else if (state?.shellRunner) pending.push(edit(shellRunner, read(root, shellRunner), null));
  const accelerated = next.targets.flatMap(({ file, hooks }) =>
    hooks.filter(managedHook).map(({ type, cmd, count }) => ({
      file,
      command: cmd,
      workers: count,
      ...(type === "engine" ? { engine: analyzeLine(cmd).engine } : {}),
    })),
  );
  if (managed) {
    const declined = options["benchmark-tests"]
      ? [...trials.entries()].filter(([, trial]) => !trial.adopted).map(([cmd]) => cmd)
      : state?.declined;
    if (declined?.length) next.declined = declined;
    if (fast.size) next.fast = [...fast.values()];
    const generated = next.starter
      ? Object.values(parseCI(bootstrap ?? textFile(root, companionPath)).data.jobs).flatMap(
          (job) => job.steps,
        )
      : [];
    const setup = next.targets.flatMap((t) =>
      t.hooks.flatMap((h) => {
        if (h.type === "buildx-v1")
          return dockerSteps(h.digest)
            .filter((s) => s.uses)
            .map(({ uses }) => ({ file: t.file, uses }));
        const key = /^setup-([a-z]+)-v1$/.exec(h.type)?.[1];
        return key && Object.hasOwn(pinnedProfiles, key)
          ? [{ file: t.file, uses: pinnedProfiles[key].uses, ...(h.dir ? { dir: h.dir } : {}) }]
          : [];
      }),
    );
    const actions = [
      ...setup,
      ...generated.flatMap((s) => (s.uses ? [{ file: companionPath, uses: s.uses }] : [])),
    ];
    if (actions.length) next.actions = actions;
    const need =
      recipe?.engines ??
      next.gitlab?.engines ??
      (next.starter
        ? state?.engines?.map((e) => e.name).filter((name) => Object.hasOwn(versions, name))
        : undefined) ??
      (setup.length && !project.checks.length && !accelerated.length ? [] : project.engines);
    next.engines = requirements([
      ...need,
      ...accelerated
        .map((a) => (a.engine === "turbo" ? project.turboTool : a.engine))
        .filter(Boolean),
    ]).map((name) => ({ name, version: versions[name] }));
  }
  if (parallel && !accelerated.length)
    warnings.push("No eligible native parallel command. Existing test commands kept.");
  const skipped = found.ci.filter(
    (item) =>
      !tracked.has(item.file) && !(item.provider === "github" && item.eligible && next.companion),
  );
  for (const item of skipped)
    warnings.push(
      `Detected ${item.provider} at ${item.file}. No safe automatic hook. Existing file preserved.`,
    );
  if (!found.ci.length && !next.starter && !next.gitlab)
    warnings.push("No known workflow found. Installed the portable runner only.");
  const checkPaths = [
    ...(next.policy
      ? [
          enginePath,
          ".cipacer/gherkin.ts",
          ".cipacer/standalone.ts",
          ".cipacer/capture.ts",
          ".cipacer/v8.ts",
          ".cipacer/trace.ts",
          ".cipacer/workspace.ts",
          ".cipacer/records.ts",
        ]
      : []),
    loader,
    bundle,
    settings,
    statePath,
    ...(next.pythonRunner ? [pythonRunner] : []),
    ...(next.shellRunner ? [shellRunner] : []),
    ...(next.companion ? [companionPath] : []),
    ...(next.gitlab ? [gitlabPath] : []),
  ];
  let ignoredFiles = ignored(root, checkPaths);
  const managedRules =
    (next.pythonRunner ? pythonRules : exceptionRules) + (next.shellRunner ? "!run.sh\n" : "");
  if (recognizedIgnore(state?.ignore)) {
    next.ignore = state.ignore;
    const before = read(root, exceptionFile);
    if (before && textHash(before) === state.ignore && state.ignore !== sum(managedRules)) {
      next.ignore = sum(managedRules);
      pending.push(edit(exceptionFile, before, managedRules));
    }
  }
  let addedRules = false;
  if (
    ignoredFiles?.some((path) => generated.includes(path)) &&
    !next.ignore &&
    ignored(root, [".cipacer/"])?.length === 0 &&
    read(root, exceptionFile) === null
  ) {
    next.ignore = sum(managedRules);
    pending.push(edit(exceptionFile, null, managedRules));
    addedRules = true;
    if (dryRun) ignoredFiles = ignoredFiles.filter((path) => !generated.includes(path));
  }
  pending.push(edit(statePath, prev?.raw ?? null, formatted(next)));
  const changes = commitFiles(root, pending, { dryRun });
  if (!dryRun && addedRules) ignoredFiles = ignored(root, [...checkPaths, exceptionFile]);
  if (ignoredFiles === null) warnings.push("Unable to check Git ignore rules");
  if (ignoredFiles?.length)
    warnings.push(`Ignored by Git. Include in your commit: ${ignoredFiles.join(", ")}`);
  return {
    ...found,
    version,
    dryRun,
    changes,
    githubInsights: !!next.companion && !next.starter,
    ...(next.starter ? { githubChecks: true, lanes: next.lanes } : {}),
    ...(next.gitlab
      ? { gitlabChecks: true, lanes: next.gitlab.lanes, images: next.gitlab.images }
      : {}),
    policy: !!next.policy,
    accelerated,
    ...(next.fast
      ? {
          keptShort: next.fast.map(({ command, file, count, medianMs }) => ({
            command,
            file,
            count,
            medianMs,
          })),
        }
      : {}),
    ...(managed
      ? { engines: next.engines, checks: project.checks, actions: next.actions ?? [] }
      : {}),
    ...(options["benchmark-tests"] ? { trials: [...trials.values()] } : {}),
    targets: next.targets.map((t) => ({ file: t.file, hooks: t.hooks.map((h) => h.type) })),
    updates: JSON.parse(config.replace(/^\uFEFF/u, "")).updates,
    warnings,
  };
}
