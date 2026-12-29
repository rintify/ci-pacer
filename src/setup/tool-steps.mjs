import { profiles } from "./presets.mjs";

// Each entry names one static, pinned action and the complete command shapes
// that need it. The last expression vetoes competing setup or cache ownership.
const rules = [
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
export const actionHooks = Object.fromEntries(
  Object.entries(profiles).map(([key, entry]) => {
    const content = [`- uses: ${entry.uses}`];
    if (entry.with)
      content.push(
        "  with:",
        ...Object.entries(entry.with).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`),
      );
    return [`setup-${key}-v1`, content.join("\n")];
  }),
);

export function toolSteps(source, doc, data, enabled, snippet) {
  const edits = [];
  if (
    !enabled ||
    /\b(?:pull_request_target|workflow_run|working-directory|self-hosted|secrets|write|deploy|publish|release|id-token|environment|services|container|matrix|continue-on-error|defaults|cache|cache-dependency-path|package-manager-cache)\b/i.test(
      source,
    )
  )
    return edits;
  for (const [id, job] of Object.entries(data.jobs ?? {})) {
    const steps = job?.steps;
    if (
      !Array.isArray(steps) ||
      job.permissions ||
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
    const jobText = JSON.stringify(job);
    const changes = [];
    for (const [name, match, conflict] of rules) {
      if (!enabled[name] || conflict.test(jobText)) continue;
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
      if (spec.number >= 240) break;
      edits.push({ spec, index, content: snippet(spec)[1] });
      changes.push({ i, step: profiles[name] });
    }
    for (const { i, step } of changes.sort((a, b) => b.i - a.i)) steps.splice(i, 0, step);
  }
  return edits;
}
