import { profiles } from "./presets.mjs";
import { forDirectory, safeDirectory } from "./subprojects.mjs";

// Each entry names one static, pinned action and the complete command shapes
// that need it. The last expression vetoes competing setup or cache ownership.
const npmCommand = /^npm ci(?: --(?:prefer-offline|no-fund|ignore-scripts|no-audit))*$/;
const npmConflict = /setup-node|NPM_CONFIG_CACHE|npm config|\.npmrc|--cache/i;
const rules = [
  ["npm", npmCommand, npmConflict],
  ["shrinkwrap", npmCommand, npmConflict],
  [
    "sccache",
    /^cmake -S \. -B (?:build|out)$/,
    /launcher|ccache|CMAKE_TOOLCHAIN_FILE|CMAKE_GENERATOR|CMAKE_PREFIX_PATH/i,
  ],
  [
    "pip",
    /^(?:python3? -m )?pip3? install -r requirements\.txt$/,
    /setup-python|setup-uv|PIP_(?:CACHE_DIR|NO_CACHE_DIR|CONFIG_FILE)|XDG_CACHE_HOME|pip config|--no-cache-dir/i,
  ],
  [
    "rust",
    /^cargo (?:test|build|check|clippy)(?: --[\w-]+)*$/,
    /rust-cache|sccache|CARGO_HOME|CARGO_TARGET_DIR|RUSTC_WRAPPER/i,
  ],
  [
    "go",
    /^go (?:test|vet|build|mod download)(?: \.\/\.\.\.)?$/,
    /setup-go|GOCACHE|GOMODCACHE|go env|GOTOOLCHAIN/i,
  ],
  [
    "uv",
    /^uv (?:sync|run|lock|pip)(?: [\w./-]+)*$/,
    /setup-uv|uv-action|install (?:.+ )?uv\b|UV_(?:CACHE_DIR|NO_CACHE)|astral\.sh\/uv/i,
  ],
  [
    "pnpm",
    /^pnpm (?:i|install) --frozen-lockfile$/,
    /pnpm\/action-setup|install .*pnpm|corepack|PNPM_HOME|store-dir|setup-pnpm/i,
  ],
  ["bun", /^bun (?:install|i) --frozen-lockfile$/, /setup-bun|bun\.sh\/install|BUN_INSTALL/i],
  [
    "maven",
    /^(?:mvn|\.\/mvnw)(?: -B)?(?: clean)? (?:test|verify|package)$/,
    /setup-java|JAVA_HOME|maven\.repo\.local/i,
  ],
  [
    "gradle",
    /^\.\/gradlew(?: --no-daemon)? (?:test|check|build)(?: --no-daemon)?$/,
    /setup-gradle|gradle\/actions|gradle-build-action|GRADLE_USER_HOME/i,
  ],
  [
    "ruby",
    /^bundle exec (?:rspec|rake test)$/,
    /setup-ruby|bundler-cache|bundle install|BUNDLE_PATH|rbenv/i,
  ],
  [
    "dotnet",
    /^dotnet (?:restore|test|build)(?: --[\w-]+)*$/,
    /setup-dotnet|NUGET_PACKAGES|dotnet-install/i,
  ],
  ["deno", /^deno (?:task test|test)(?: --[\w-]+)*$/, /setup-deno|DENO_DIR|deno\.land\/install/i],
  ["dart", /^dart pub get(?: --enforce-lockfile)?$/, /setup-dart|flutter-action|PUB_CACHE/i],
  [
    "beam",
    /^(?:MIX_ENV=test )?mix (?:deps\.get|test)$/,
    /setup-beam|setup-elixir|asdf|mise-action/i,
  ],
  [
    "php",
    /^composer install(?: --(?:prefer-dist|no-progress|no-interaction|no-ansi|no-scripts))*$/,
    /setup-php|setup-composer|composer-action|COMPOSER_HOME|COMPOSER_CACHE_DIR|install .*composer|composer\.phar/i,
  ],
  [
    "mise",
    /^mise run (?:ci|lint|test|check|build)$/,
    /mise-action|mise install|mise\.run|mise activate/i,
  ],
];
function describe(entry) {
  const content = [`- uses: ${entry.uses}`];
  if (entry["continue-on-error"]) content.push("  continue-on-error: true");
  if (entry.with)
    content.push(
      "  with:",
      ...Object.entries(entry.with).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`),
    );
  return content.join("\n");
}
export const actionHooks = Object.fromEntries(
  Object.entries(profiles).map(([key, entry]) => [`setup-${key}-v1`, describe(entry)]),
);
// Recreate hooks entirely from the pinned catalogue, including on undo.
export function scopedHook(type, dir) {
  const key = /^setup-([a-z]+)-v1$/.exec(type)?.[1];
  if (!key || !Object.hasOwn(profiles, key)) return;
  const entry = forDirectory({ steps: [profiles[key]] }, dir, [])?.steps[0];
  if (entry) return describe(entry);
}

export function jobDirectory(data, job, enabled) {
  if (
    !enabled?.directories?.size ||
    job.if ||
    job.strategy ||
    job.services ||
    job.environment ||
    job.permissions ||
    job.container
  )
    return;
  const defaults = job.defaults?.run ?? data.defaults?.run;
  if (defaults?.shell || (job.defaults?.run && data.defaults?.run)) return;
  const dirs = new Set();
  for (const step of job.steps) {
    if (!step?.run) continue;
    const dir = step["working-directory"] ?? defaults?.["working-directory"];
    if (typeof dir !== "string" || step.shell || step.if) return;
    const relative = dir.replace(/^\.\//, "").replace(/\/$/, "");
    if (!safeDirectory(relative)) return;
    dirs.add(relative);
  }
  return dirs.size === 1 ? enabled.directories.get([...dirs][0]) : undefined;
}

const cmakeEnv = {
  "cmake-launchers-v1": {
    CMAKE_C_COMPILER_LAUNCHER: "sccache",
    CMAKE_CXX_COMPILER_LAUNCHER: "sccache",
    SCCACHE_GHA_ENABLED: "true",
  },
  "cmake-storage-v1": { SCCACHE_GHA_ENABLED: "true" },
};
for (const [name, env] of Object.entries(cmakeEnv)) {
  actionHooks[name] = [
    "env:",
    ...Object.entries(env).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`),
  ].join("\n");
}
function cmakeSteps(source, doc, id, steps, i, number, snippet) {
  const dir = steps[i].run.split(" ").at(-1);
  const j = steps.findIndex(
    (s, n) => n > i && [`cmake --build ${dir}`, `cmake --build ${dir} --parallel`].includes(s?.run),
  );
  if (
    j < 0 ||
    steps[j].env ||
    steps[j].if ||
    steps[j].shell ||
    steps.some((s, n) => n !== i && n !== j && /\bcmake\b/.test(s?.run))
  )
    return;
  const result = [];
  for (const [step, type] of [
    [i, "cmake-launchers-v1"],
    [j, "cmake-storage-v1"],
  ]) {
    const entry = doc.getIn(["jobs", id, "steps", step], true);
    const range = entry?.get?.("run", true)?.range;
    if (!range || entry.flow || entry.range[0] === undefined) return;
    const indent = entry.range[0] - source.lastIndexOf("\n", entry.range[0] - 1) - 1;
    const end = source.indexOf("\n", range[1]);
    if (indent > 100 || end < 0 || !/^\s*(?:#.*)?$/.test(source.slice(range[1], end))) return;
    const spec = { type, number: number + 1 + result.length, width: indent };
    result.push({ index: end + 1, spec, content: snippet(spec)[1] });
  }
  steps[i].env = cmakeEnv["cmake-launchers-v1"];
  steps[j].env = cmakeEnv["cmake-storage-v1"];
  return result;
}

export function toolSteps(source, doc, data, enabled, snippet) {
  const edits = [];
  const scoped = /\b(?:working-directory|defaults)\b/i.test(source);
  if (
    !enabled ||
    (scoped && !enabled.directories?.size) ||
    /\b(?:pull_request_target|workflow_run|self-hosted|secrets|write|deploy|publish|release|id-token|environment|container|matrix|continue-on-error)\b|^\s*services\s*:/im.test(
      source,
    ) ||
    /(?:cache|NPM_CONFIG|XDG_CACHE_HOME|PIP_CONFIG)/i.test(JSON.stringify(data.env))
  )
    return edits;
  for (const [id, job] of Object.entries(data.jobs ?? {})) {
    const steps = job?.steps;
    if (
      !Array.isArray(steps) ||
      job.permissions ||
      job.services ||
      job.if ||
      job.strategy ||
      !/^ubuntu-(?:latest|\d{2}\.\d{2})$/.test(job?.["runs-on"])
    )
      continue;
    const checkout = steps.findIndex(
      (s) =>
        /^actions\/checkout@(?:v[4-7](?:\.\d+){0,2}|[a-f0-9]{40})$/.test(s?.uses) &&
        !s.if &&
        !s.with?.path &&
        !s.with?.ref &&
        !s.with?.["sparse-checkout"],
    );
    if (checkout < 0) continue;
    const directory = scoped ? jobDirectory(data, job, enabled) : undefined;
    if (scoped && !directory) continue;
    const jobText = JSON.stringify(job);
    if (/\b(?:cache|cache-dependency-path|package-manager-cache)\b/i.test(jobText)) continue;
    const changes = [];
    for (const [name, match, conflict] of rules) {
      if (!(directory?.enabled ?? enabled)[name] || conflict.test(jobText)) continue;
      if (name === "sccache" && conflict.test(JSON.stringify(data.env))) continue;
      if (name === "gradle" && steps.some((s) => s.with?.cache === "gradle")) continue;
      const i = steps.findIndex(
        (s, n) =>
          n > checkout &&
          s &&
          !s.if &&
          !s.shell &&
          !s.env &&
          typeof s.run === "string" &&
          match.test(s.run),
      );
      if (i < 0) continue;
      const start = doc.getIn(["jobs", id, "steps", i], true)?.range?.[0];
      if (!Number.isSafeInteger(start)) continue;
      const index = source.lastIndexOf("\n", start - 1) + 1;
      const prefix = /^( {1,80})- +$/.exec(source.slice(index, start));
      if (!prefix) continue;
      const spec = { type: `setup-${name}-v1`, width: prefix[1].length, number: edits.length };
      let step = profiles[name];
      if (directory) {
        spec.dir = directory.dir;
        step = forDirectory({ steps: [step] }, directory.dir, directory.locks)?.steps[0];
        if (!step) continue;
      }
      if (spec.number >= 240) break;
      if (name === "sccache") {
        const compiler = cmakeSteps(source, doc, id, steps, i, spec.number, snippet);
        if (!compiler) continue;
        edits.push(...compiler);
      }
      edits.push({ spec, index, content: snippet(spec)[1] });
      changes.push({ i, step });
    }
    for (const { i, step } of changes.sort((a, b) => b.i - a.i)) steps.splice(i, 0, step);
  }
  return edits;
}
