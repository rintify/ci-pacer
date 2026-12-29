// CI Pacer policy library. Pure decisions, no network access or package imports.
// This snapshot is reviewed with the caller because it can affect required checks.
type Job = {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
};
type Run = {
  id: number;
  run_number: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
  display_title: string;
  run_started_at: string;
};
type Pull = {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string;
  base: { ref: string };
  head: { sha: string };
};
type Merge = {
  sha: string;
  base: string;
  tree: string;
  branch: string;
  parents: string[];
  attempt: string;
};
export function githubPolicy(cfg: {
  workflow: string;
  gate: string;
  branch: string;
  emptyEdit: string;
  marker: string;
}) {
  const reusable = (identity: string, jobs: Job[]) => {
    const matching = jobs.filter(({ name }) => name === cfg.gate);
    const gate = matching[0];
    return (
      matching.length === 1 &&
      gate?.conclusion === "success" &&
      gate.steps?.some((step) => step.conclusion === "success" && step.name === identity) === true
    );
  };
  function previousSuccess(
    number: number,
    sha: string,
    identity: string,
    api: (path: string) => unknown,
    confirmed?: (id: number) => void,
  ) {
    try {
      const page = api(
        `workflows/${cfg.workflow}/runs?event=pull_request&head_sha=${sha}&per_page=100`,
      ) as { workflow_runs: Run[]; total_count: number };
      if (!Array.isArray(page.workflow_runs) || page.total_count !== page.workflow_runs.length)
        return false;
      const history = page.workflow_runs.filter((r) => r.run_number < number);
      const time = (r: Run) => Date.parse(r.run_started_at);
      if (
        history.some(
          (r) =>
            r.status !== "completed" ||
            r.head_sha !== sha ||
            !Number.isFinite(time(r)) ||
            !Number.isSafeInteger(r.run_attempt) ||
            r.run_attempt < 1,
        )
      )
        return false;
      history.sort((x, y) => time(y) - time(x) || y.run_number - x.run_number);
      for (const [i, row] of history.entries()) {
        const older = history[i + 1];
        if (
          older &&
          older.run_started_at === row.run_started_at &&
          Math.max(row.run_attempt, older.run_attempt) > 1
        )
          return false;
        const cancelled =
          row.conclusion === "cancelled" &&
          row.display_title === cfg.emptyEdit &&
          row.run_attempt === 1;
        if (!cancelled && row.conclusion !== "success") return false;
        const result = api(`runs/${row.id}/attempts/${row.run_attempt}/jobs`) as {
          jobs: Job[];
          total_count: number;
        };
        if (!Array.isArray(result.jobs) || result.total_count !== result.jobs.length) return false;
        if (cancelled && result.total_count === 0) continue;
        if (cancelled || !reusable(identity, result.jobs)) return false;
        confirmed?.(row.id);
        return true;
      }
    } catch {
      console.warn("CI Pacer: unable to verify the prior run. Rechecking.");
    }
    return false;
  }
  function mainSelection(
    m: Merge,
    pulls: () => Pull[],
    passed: (id: string, head: string) => boolean,
  ): "all" | "same" | "diff" {
    const valid = (s: string) => /^[0-9a-f]{40}$/.test(s);
    if (
      m.branch !== `refs/heads/${cfg.branch}` ||
      m.parents.length !== 1 ||
      m.parents[0] !== m.base ||
      ![m.base, m.tree, m.sha].every(valid)
    )
      return "all";
    if (m.attempt === "1") {
      try {
        const merged = pulls().filter(
          (p) => p.base.ref === cfg.branch && p.merged_at && p.merge_commit_sha === m.sha,
        );
        const p = merged[0];
        if (merged.length === 1 && p && Number.isSafeInteger(p.number) && valid(p.head.sha)) {
          const identity = [cfg.marker, p.number, m.base, p.head.sha, m.tree].join(" ");
          if (passed(identity, p.head.sha)) return "same";
        }
      } catch {
        console.warn("CI Pacer: unable to verify the merge. Checking changes.");
      }
    }
    return "diff";
  }
  return { reusable, previousSuccess, mainSelection };
}
export function editOnly(action: string, baseChanged: boolean, attempt?: string) {
  return !baseChanged && attempt === "1" && action === "edited";
}

export function closure(start: Iterable<string>, next: (file: string) => Iterable<string>) {
  const paths = new Set(start);
  for (const path of paths) for (const child of next(path)) paths.add(child);
  return paths;
}
export function reverseImpact(
  graph: Map<string, string[]>,
  changed: string[],
  isTest: (name: string) => boolean,
) {
  const parents = new Map<string, Set<string>>();
  for (const [module, imports] of graph) {
    for (const dependency of imports) {
      if (!parents.has(dependency)) parents.set(dependency, new Set());
      parents.get(dependency)?.add(module);
    }
  }
  const reached = Array.from(closure(changed, (key) => parents.get(key) ?? []));
  return { reached, tools: reached.filter(isTest).sort() };
}
export function consumers(
  changed: Set<string>,
  packages: { dir: string; name: string; uses: string[] }[],
  supported: (dir: string) => boolean,
) {
  const roots = new Set(changed);
  for (const dir of roots) {
    const name = packages.find((p) => p.dir === dir)?.name;
    if (!name || !supported(dir)) return;
    for (const p of packages) if (p.uses.includes(name)) roots.add(p.dir);
  }
  return roots;
}
export function changedInputs(
  files: string[],
  unsafe: boolean,
  isDocument: (file: string) => boolean,
) {
  if (unsafe || files.length === 0) return "all";
  const code = files.filter((file) => !isDocument(file));
  return code.length ? code : "docs";
}

export function lanes(groups: Record<string, (string | null)[]>, standalone: string[]) {
  const names = new Map<string, { group: string; pattern: string }>();
  for (const [group, patterns] of Object.entries(groups)) {
    const reserved = patterns.filter((p): p is string => p !== null);
    if (!reserved.length || patterns.length !== reserved.length + 1)
      throw Error("Expected one default lane");
    const match = reserved.length === 1 ? reserved[0] : `(?:${reserved.join("|")})`;
    patterns.forEach((value, i) => {
      const pattern = value ?? `^(?!.*${match}).*`;
      new RegExp(pattern);
      names.set(`${group}-${i + 1}/${patterns.length}`, { group, pattern });
    });
  }
  function lane(name: string | undefined) {
    const entry = name === undefined ? undefined : names.get(name);
    if (name !== undefined && !entry && !standalone.includes(name)) throw Error("Unknown CI lane");
    return entry;
  }
  function targets(
    scope: "all" | string[],
    name: string | undefined,
    translate: (source: string) => string,
  ) {
    const entry = lane(name);
    if (scope === "all") return entry ? [entry.pattern] : [];
    const pattern = entry && new RegExp(entry.pattern);
    return scope
      .map(translate)
      .filter((path) => !pattern || pattern.test(path))
      .map((path) => `${path.replaceAll(".", "\\.")}$`);
  }
  function active(group: string, scope: "all" | string[], translate: (source: string) => string) {
    const jobs = Array.from(names.keys()).filter((name) => lane(name)?.group === group);
    if (!jobs.length) throw Error("Unknown lane group");
    if (scope === "all") return jobs;
    const selected = new Set<string>();
    for (const path of scope) {
      const matches = jobs.filter((name) => targets([path], name, translate).length > 0);
      if (matches.length !== 1) throw Error("Missing or duplicated lane assignment");
      for (const name of matches) selected.add(name);
    }
    return jobs.filter((name) => selected.has(name));
  }
  return { lane, targets, active };
}
export function allSucceeded(expected: string[], jobs: unknown[], prefix: string) {
  const remaining = new Set(expected);
  if (remaining.size !== expected.length) return false;
  for (const job of jobs) {
    if (
      !job ||
      typeof job !== "object" ||
      !("name" in job) ||
      typeof job.name !== "string" ||
      !job.name.startsWith(prefix)
    )
      continue;
    if (!remaining.delete(job.name) || !("conclusion" in job) || job.conclusion !== "success")
      return false;
  }
  return !remaining.size;
}

type Command = (program: string, ...args: string[]) => string;
export function historyIndex(run: Command, ignorable: (paths: string[]) => boolean, limit = 12) {
  const git = (...args: string[]) => run("git", ...args);
  const paths = (...refs: string[]) =>
    git("diff", "--name-only", "--no-renames", "-z", ...refs)
      .split("\0")
      .filter(Boolean);
  function baseline(head: string) {
    let sha = head;
    for (let i = 0; i < limit; i++) {
      const parent = git("show", "-s", "--format=%P", sha);
      if (!/^[a-f0-9]{40}$/.test(parent)) break;
      const fields = git("diff", "--no-renames", "--name-status", "-z", parent, sha)
        .split("\0")
        .filter(Boolean);
      const changed: string[] = [];
      for (let k = 0; k < fields.length; k += 2) {
        const path = fields[k + 1];
        if (!path || !["A", "M"].includes(fields[k] ?? "")) return sha;
        changed.push(path);
      }
      if (!ignorable(changed)) break;
      sha = parent;
    }
    return sha;
  }
  function range(base: string, head: string) {
    const files = paths(base, head);
    const unsafe = !!git("diff", "--name-only", "--no-renames", "--diff-filter=D", base, head);
    return { files, unsafe };
  }
  function diverged(
    base: string,
    head: string,
    commits: { parents: unknown[]; removed: unknown[] }[],
  ) {
    return (
      commits.some((c) => c.parents.length !== 1 || c.removed.length > 0) ||
      git("merge-base", base, head) !== base
    );
  }
  return { baseline, range, paths, diverged };
}

export function jobGate(
  plan: string | undefined,
  ref: string | undefined,
  full: boolean,
  jobs: Job[],
  prefix: string,
  validate: (jobs: Job[]) => boolean,
) {
  return (
    plan === "success" &&
    (ref !== "tag" || full) &&
    validate(
      jobs.map((job) => ({
        ...job,
        name: job.name.startsWith(prefix) ? job.name.slice(prefix.length) : job.name,
      })),
    )
  );
}

export function publishPlan<T>(
  selection: T,
  active: string[],
  universe: string[],
  records: boolean,
) {
  if (new Set(active).size !== active.length || active.some((name) => !universe.includes(name)))
    throw Error("Invalid CI plan");
  const skipped = universe.filter((name) => !active.includes(name));
  return {
    skipped,
    output: `selection=${JSON.stringify(selection)}\nsuites=${JSON.stringify(active)}\nrecords=${records}\n`,
  };
}

export function coveragePolicy(
  event: string | undefined,
  ref: string | undefined,
  measured: boolean,
  complete: boolean,
) {
  const pull = event === "pull_request";
  const records = measured && complete && (pull || (event === "push" && ref === "branch"));
  return { records, coverage: records || (pull && measured) };
}

export function filterScope(
  scope: "all" | string[],
  select: (scope: "all" | string[]) => string[],
) {
  const paths = select(scope);
  return scope === "all" || paths.length ? paths : undefined;
}

export function missingRecords(expected: string[], files: string[], key: (job: string) => string) {
  const present = new Set(files);
  return expected.filter((job) => !present.has(key(job)));
}

export type Span = [start: number, end: number, features: string[]];
export type CoverageIndex = {
  features: string[];
  incomplete: string[];
  files: Record<string, { hash: string; loaded: string[]; functions: Span[] }>;
};
const union = (items: string[]) => Array.from(new Set(items)).sort();
export function combineRecords(parts: CoverageIndex[]): CoverageIndex {
  const files: CoverageIndex["files"] = Object.create(null);
  const modules = new Map<string, CoverageIndex["files"][string][]>();
  for (const part of parts)
    for (const [id, value] of Object.entries(part.files)) {
      if (!modules.has(id)) modules.set(id, []);
      modules.get(id)?.push(value);
    }
  for (const [id, versions] of modules) {
    const first = versions[0];
    if (!first || versions.some((v) => v.hash !== first.hash)) continue;
    const spans = new Map<string, Span>();
    for (const version of versions)
      for (const [start, end, names] of version.functions) {
        const key = `${start}:${end}`;
        spans.set(key, [start, end, union((spans.get(key)?.[2] ?? []).concat(names))]);
      }
    files[id] = {
      hash: first.hash,
      loaded: union(versions.flatMap((v) => v.loaded)),
      functions: [...spans.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    };
  }
  return {
    features: union(parts.flatMap((v) => v.features)),
    incomplete: union(parts.flatMap((v) => v.incomplete)),
    files,
  };
}

export function hitTests(
  spans: Span[],
  from: number,
  removed: number,
  declared: (start: number) => boolean,
  defaults: string[],
) {
  const last = from + (removed || 2) - 1;
  let narrowest: Span | undefined;
  for (const span of spans) {
    const [a, b] = span;
    const margin = removed && !declared(a) ? 1 : 0;
    if (a + margin > from || last > b - margin) continue;
    if (!narrowest || b - a < narrowest[1] - narrowest[0]) narrowest = span;
  }
  return narrowest?.[2] ?? defaults;
}

export type Scope = string[] | "all";
export type Plan = {
  check: string[] | null;
  tools: Scope;
  bdd: boolean;
  ui: Scope;
  integration: Scope;
  verify: boolean;
  coverage: boolean;
};
export type Selection = Plan | "all" | "docs" | "same" | "direct";
type Files = (file: string) => string | undefined;
type Index = {
  users: Map<string, Set<string>>;
  imports: Map<string, string[]>;
  typed: Set<string>;
};
type Usage = { used: Map<string, Set<string>>; unresolved: string[] };
type Runtime<C> = { records: CoverageIndex; change: (file: string) => C };
type ImpactConfig<C> = {
  explain?: (path: string, features?: string[]) => void;
  files: () => string[];
  read: Files;
  scan: (files: string[]) => Index;
  hooks: (path: string, source: string) => boolean;
  steps: (files: string[]) => Usage;
  tags: (text: string) => Set<string>;
  document: RegExp;
  common: RegExp;
  traced: RegExp;
  planner: string[];
  unsafe: Set<string>;
  manual: () => Set<string>;
  verify: Set<string>;
  test: RegExp;
  spec: RegExp;
  shared: string;
  direct: RegExp;
  isolated: RegExp;
  prepare: (file: string, base: Files) => boolean;
  root: (file: string) => string | undefined;
  known: RegExp;
  workspace: () => { dir: string; name: string; uses: string[] }[];
  web: Set<string>;
  app: RegExp;
  unit: RegExp;
  featureSource: RegExp;
  featureDirectory: RegExp;
  reach: (records: CoverageIndex, file: string, change: C) => string[] | string;
};
function memo<T>(get: () => T) {
  let value: T | undefined;
  return () => (value ??= get());
}
// A checkout supplies paths and language bindings. Each index is built lazily once.
export function createImpact<C>(cfg: ImpactConfig<C>) {
  const files = memo(cfg.files);
  const index = memo(() => cfg.scan(files()));
  const usage = memo(() => cfg.steps(files()));
  const planners = memo(() => closure(cfg.planner, (f) => index().imports.get(f) ?? []));
  const manual = memo(cfg.manual);
  const dependents = (paths: string[]) => closure(paths, (p) => index().users.get(p) ?? []);
  const tests = (graph: Index["imports"], paths: string[]) =>
    reverseImpact(graph, paths, (p) => cfg.test.test(p));
  function loaders(tracked: string[], paths: string[], imports = cfg.scan(tracked).imports) {
    const { tools, reached } = tests(imports, paths);
    const { used } = cfg.steps(tracked);
    return {
      tools,
      features: reached.flatMap((p) => [...(used.get(p) ?? [])]),
      screens: reached.some((p) => cfg.featureSource.test(p)),
    };
  }
  function trace(path: string) {
    if (planners().has(path)) return;
    const { users, typed } = index();
    const { used, unresolved } = usage();
    let verify = false,
      known = !users.has(path) && typed.has(path);
    const features = new Set<string>();
    for (const file of dependents([path])) {
      if (
        cfg.unsafe.has(file) ||
        (cfg.featureDirectory.test(file) && cfg.hooks(file, cfg.read(file) ?? ""))
      )
        return;
      verify ||= cfg.verify.has(file);
      known ||=
        verify ||
        cfg.test.test(file) ||
        manual().has(file) ||
        cfg.direct.test(file) ||
        cfg.common.test(file);
      if (cfg.spec.test(file)) features.add(file);
      else if (file === cfg.shared) {
        for (const spec of files()) if (cfg.spec.test(spec)) features.add(spec);
      } else {
        const matches = used.get(file);
        if (matches?.size) for (const spec of [...matches, ...unresolved]) features.add(spec);
      }
    }
    return known || features.size ? { features, verify } : undefined;
  }
  function impact(
    paths: string[],
    unsafe = false,
    base: Files = () => undefined,
    input?: Runtime<C> | (() => Runtime<C> | undefined),
  ): "docs" | "all" | Plan {
    const changes = changedInputs(paths, unsafe, (p) => cfg.document.test(p));
    if (typeof changes === "string") return changes;
    if (changes.every((p) => cfg.isolated.test(p) && !index().users.has(p)))
      return {
        check: [],
        tools: changes,
        bdd: false,
        ui: [],
        integration: [],
        verify: false,
        coverage: false,
      };
    const unit = new Set<string>(),
      sources = new Map<string, string>(),
      ui = new Set<string>(),
      integration = new Set<string>();
    let full = false,
      verify = false;
    function add(feature: string) {
      const tags = cfg.tags(cfg.read(feature) ?? "");
      if (tags.has("ui")) ui.add(feature);
      if (tags.has("integration")) integration.add(feature);
      return tags.size > 0;
    }
    for (const path of changes) {
      const root = cfg.root(path);
      if (root) {
        if (!cfg.known.test(root)) return "all";
        if (cfg.unit.test(path) && !index().users.has(path)) unit.add(root);
        else sources.set(path, root);
        continue;
      }
      full = true;
      if (cfg.common.test(path) || cfg.prepare(path, base)) continue;
      const result = cfg.traced.test(path) ? trace(path) : undefined;
      if (!result) {
        cfg.explain?.(path);
        return "all";
      }
      cfg.explain?.(path, [...result.features]);
      verify ||= result.verify;
      for (const feature of result.features) if (!add(feature)) return "all";
    }
    const roots = consumers(new Set(sources.values()), sources.size ? cfg.workspace() : [], (p) =>
      cfg.known.test(p),
    );
    if (!roots || (roots.size && ![...roots].some((p) => cfg.app.test(p)))) return "all";
    const server = [...roots].some((p) => !cfg.web.has(p));
    const changed = [...sources.keys()];
    const data = server ? (typeof input === "function" ? input() : input) : undefined;
    let whole = server && !data;
    const hit = new Set<string>();
    if (data)
      for (const [file, dir] of sources) {
        if (cfg.web.has(dir)) continue;
        const matches = cfg.reach(data.records, file, data.change(file));
        if (typeof matches === "string") {
          whole = true;
          break;
        }
        for (const test of matches) hit.add(test);
      }
    let tools: Scope = full ? "all" : [];
    let screens = [...sources.values()].some((dir) => cfg.web.has(dir));
    if (data && !whole) {
      const loaded = loaders(files(), changed, index().imports);
      if (!full) tools = loaded.tools;
      screens ||= loaded.screens;
      const known = new Set(data.records.features);
      for (const path of files()) if (cfg.spec.test(path) && !known.has(path)) hit.add(path);
      for (const path of [...hit, ...loaded.features]) if (!add(path)) return "all";
    } else if (!full && changed.length) tools = tests(index().imports, changed).tools;
    return {
      tools,
      check: full ? null : union([...roots, ...unit]),
      bdd:
        server ||
        (roots.size > 0 && [...dependents(changed)].some((p) => cfg.featureDirectory.test(p))),
      ui: whole || screens || (roots.size && !server) ? "all" : [...ui].sort(),
      integration: whole ? "all" : [...integration].sort(),
      verify: verify || server,
      coverage: server,
    };
  }
  return { impact, loaders };
}

export function validation(cfg: {
  groups: { ui: (string | null)[]; integration: (string | null)[] };
  check: string;
  verify: string;
  prefix: string;
  suffix: string;
  translate: (file: string) => string;
  workspace: RegExp;
  tool: RegExp;
  feature: RegExp;
}) {
  const { check, verify, translate } = cfg;
  const route = lanes(cfg.groups, [check, verify, "integration"]);
  function suite(name: string | undefined) {
    const lane = route.lane(name);
    return {
      check: name === undefined || name === check,
      verify: name === undefined || name === verify,
      ui: name === undefined || lane?.group === "ui",
      integration: name === undefined || name === "integration" || lane?.group === "integration",
      shard: lane ? [lane.pattern] : [],
    };
  }
  function planned(value: Selection) {
    if (typeof value === "string" && value !== "all") return [];
    const plan = value === "all" ? undefined : value;
    return [
      check,
      ...route.active("ui", plan?.ui ?? "all", translate),
      ...route.active("integration", plan?.integration ?? "all", translate),
      ...(!plan || plan.verify ? [verify] : []),
    ];
  }
  const targets = (scope: Scope, name: string | undefined) => route.targets(scope, name, translate);
  function work(value: Selection, name: string | undefined) {
    const run = suite(name);
    const plan = typeof value === "object" ? value : undefined;
    const files = (key: "ui" | "integration") =>
      run[key] ? filterScope(plan?.[key] ?? "all", (scope) => targets(scope, name)) : undefined;
    return {
      check: run.check,
      ui: files("ui"),
      integration: files("integration"),
      verify: run.verify && (!plan || plan.verify),
    };
  }
  const measured = (v: Selection) => v === "all" || (typeof v === "object" && v.coverage);
  function recording(v: Selection, event?: string, ref?: string) {
    return coveragePolicy(
      event,
      ref,
      measured(v),
      v === "all" || (typeof v === "object" && v.ui === "all" && v.integration === "all"),
    );
  }
  function complete(value: Selection, jobs: unknown[]) {
    return allSucceeded(
      planned(value).map((name) => cfg.prefix + name + cfg.suffix),
      jobs,
      cfg.prefix,
    );
  }
  function parseSelection(raw: string): Selection {
    const value = JSON.parse(raw);
    if (["docs", "same", "direct", "all"].includes(value)) return value;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid CI plan");
    const { check: roots, tools, bdd, ui, integration, verify, coverage, ...extra } = value;
    const list = (a: unknown, re: RegExp) =>
      Array.isArray(a) && a.every((p) => typeof p === "string" && re.test(p));
    if (
      Object.keys(extra).length ||
      !(roots === null ? tools === "all" : list(roots, cfg.workspace) && list(tools, cfg.tool)) ||
      ![ui, integration].every((s) => s === "all" || list(s, cfg.feature)) ||
      ![bdd, verify, coverage].every((b) => typeof b === "boolean")
    )
      throw Error("Invalid CI plan");
    return value;
  }
  return { suite, targets, work, planned, measured, recording, complete, parseSelection };
}

export function proofs(
  run: Command,
  policy: Pick<ReturnType<typeof githubPolicy>, "mainSelection" | "previousSuccess">,
  branch: string,
  marker: string,
  number: number,
) {
  const git = (...args: string[]) => run("git", ...args);
  const api = (repository: string, path: string) =>
    JSON.parse(run("gh", "api", `repos/${repository}/${path}`));
  function check(repository: string, head: string, key: string, confirm?: (id: number) => void) {
    return policy.previousSuccess(
      number,
      head,
      key,
      (path) => api(repository, `actions/${path}`),
      confirm,
    );
  }
  function merged(
    repository: string,
    before: string,
    after: string,
    attempt: string,
    confirm?: (id: number) => void,
  ) {
    const parents = git("show", "-s", "--format=%P", after).split(" ");
    const tree = git("rev-parse", `${after}^{tree}`);
    return policy.mainSelection(
      { branch, base: before, sha: after, attempt, parents, tree },
      () => api(repository, `commits/${after}/pulls`),
      (key, head) => check(repository, head, key, confirm),
    );
  }
  function passed(repository: string, pr: number, base: string, sha: string) {
    const key = [marker, pr, base, sha, git("rev-parse", "HEAD^{tree}")].join(" ");
    return check(repository, sha, key);
  }
  function load<T>(repository: string, origin: string, fetch: (id?: number) => T | undefined) {
    let source: number | undefined;
    merged(repository, git("show", "-s", "--format=%P", origin), origin, "1", (id) => {
      source = id;
    });
    return (source && fetch(source)) || fetch();
  }
  return { merged, passed, load };
}

export function runChecks(
  plan: Plan | undefined,
  steps: {
    installed: (dir: string) => boolean;
    full: () => void;
    tools: (files: string[]) => void;
    projects: (dirs: string[], tests: string[], bdd: boolean) => void;
    scenarios: () => void;
  },
) {
  const roots = plan?.check;
  if (!plan || !roots || roots.some((p) => !steps.installed(p))) {
    steps.full();
    steps.scenarios();
    return;
  }
  if (!roots.length) {
    if (plan.tools === "all" || !plan.tools.length) throw Error("Missing tool tests");
    steps.tools(plan.tools);
  } else steps.projects(roots, plan.tools === "all" ? [] : plan.tools, plan.bdd);
  if (plan.bdd) steps.scenarios();
}
export function selectChange(
  paths: string[],
  unsafe: boolean,
  classify: (files: string[]) => { direct: string[]; rest: string[] },
  collect: (direct: string[]) => void,
  decide: (files: string[]) => Selection,
  check: () => void,
): Selection {
  const { direct, rest } = classify(paths);
  collect(direct);
  if (unsafe || !paths.length) return "all";
  const selection = rest.length ? decide(rest) : "docs";
  if (selection !== "docs") return selection;
  check();
  return direct.length ? "direct" : "docs";
}

type Point = [number, number, boolean];
// Binary search the last mapping at or before a generated location.
export function offsetIndex(starts: number[], offset: number) {
  let lo = 0,
    hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if ((starts[mid] ?? Infinity) <= offset) lo = mid;
    else hi = mid;
  }
  return lo;
}
// Different compilers can place markers at different columns. Never carry a
// marker across a line boundary or pool columns across compiled forms.
export function coverageLookup(forms: Point[][]) {
  const indices = forms.map((points) => {
    const byLine = new Map<number, Point[]>();
    for (const point of points) {
      const line = point[0];
      if (!byLine.has(line)) byLine.set(line, []);
      byLine.get(line)?.push(point);
    }
    const index = new Map<number, { columns: number[]; points: Point[] }>();
    for (const [line, row] of byLine) {
      row.sort((a, b) => a[1] - b[1]);
      index.set(line, { columns: row.map((p) => p[1]), points: row });
    }
    return index;
  });
  return (line: number, column: number) =>
    indices.some((index) => {
      const row = index.get(line);
      if (!row || column < (row.columns[0] ?? Infinity)) return false;
      return row.points[offsetIndex(row.columns, column)]?.[2] === true;
    });
}
export function changedLines(diff: string, allow: (path: string) => boolean) {
  const result = new Map<string, Set<number>>();
  let lines: Set<number> | undefined;
  for (const row of diff.split("\n")) {
    if (row.startsWith("diff --git ")) lines = undefined;
    if (row.startsWith("+++ ")) {
      const path = row.startsWith("+++ b/") ? row.slice(6) : "";
      lines = path && allow(path) ? new Set() : undefined;
      if (lines) result.set(path, lines);
    }
    const span = lines && /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (span && lines)
      for (let i = 0; i < Number(span[2] ?? 1); i++) lines.add(Number(span[1]) + i);
  }
  return result;
}
type Observation = {
  phase: string;
  kind: string;
  run: {
    databaseId: number;
    attempt: number;
    event: string;
    headSha: string;
    createdAt: string;
    conclusion: string;
    jobs: { name: string; conclusion: string; startedAt: string; completedAt: string }[];
  };
  pr?: { number: number; headRefOid: string; createdAt: string; mergedAt: string | null } | null;
};
function distribution(values: number[]) {
  const n = values.length;
  if (!n) return [0, null, null];
  const sorted = values.sort((a, b) => a - b);
  return [
    n,
    ((sorted[(n - 1) >> 1] ?? 0) + (sorted[n >> 1] ?? 0)) / 2,
    sorted[Math.ceil(0.95 * n) - 1],
  ];
}
export function timingReport(gate: string, pushKind: string) {
  const seconds = (s: string) => {
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) throw Error("Invalid time");
    return ms / 1000;
  };
  return (rows: Observation[]) => {
    const attempts = new Map<number, number>();
    const failures = new Map<string, Map<number, number>>();
    const signature = (r: Observation["run"]) => JSON.stringify([r.event, r.headSha]);
    const seen = new Set<string>();
    for (const { run, phase, kind } of rows) {
      const { databaseId: id, attempt } = run;
      const key = `${id}/${attempt}`;
      if (
        !Number.isSafeInteger(id) ||
        !Number.isSafeInteger(attempt) ||
        attempt < 1 ||
        seen.has(key) ||
        !run.headSha ||
        !phase ||
        !kind
      )
        throw Error("Duplicate or incomplete sample");
      seen.add(key);
      if (run.conclusion !== "failure") continue;
      attempts.set(id, Math.min(attempt, attempts.get(id) ?? Infinity));
      const ref = signature(run);
      if (!failures.has(ref)) failures.set(ref, new Map());
      const byRun = failures.get(ref);
      byRun?.set(id, Math.min(seconds(run.createdAt), byRun.get(id) ?? Infinity));
    }
    const earliest = new Map(
      [...failures].map(([key, items]) => [
        key,
        [...items].sort((a, b) => a[1] - b[1]).slice(0, 2),
      ]),
    );
    const excluded: number[] = [],
      recovered: number[] = [],
      merged = new Set<number>();
    const groups = new Map<
      string,
      {
        phase: string;
        kind: string;
        elapsed: number[];
        queue: number[];
        runner: number[];
        merge: number[];
      }
    >();
    for (const { run, pr, phase, kind } of rows) {
      const id = run.databaseId;
      if (
        run.conclusion === "success" &&
        ((attempts.get(id) ?? Infinity) < run.attempt ||
          earliest
            .get(signature(run))
            ?.some(([other, t]) => other !== id && t < seconds(run.createdAt)))
      )
        recovered.push(id);
      if (run.conclusion !== "success" || run.attempt !== 1) {
        excluded.push(id);
        continue;
      }
      if (run.event !== (kind === pushKind ? "push" : "pull_request"))
        throw Error("Unexpected event");
      const jobs = run.jobs.filter((j) => j.conclusion !== "skipped");
      const gates = jobs.filter((j) => j.name === gate);
      const required = gates[0];
      if (gates.length !== 1 || required?.conclusion !== "success")
        throw Error("Missing required check");
      const key = JSON.stringify([phase, kind]);
      if (!groups.has(key))
        groups.set(key, { phase, kind, elapsed: [], queue: [], runner: [], merge: [] });
      const group = groups.get(key);
      if (!group) throw Error("Missing group");
      const start = seconds(run.createdAt);
      let first = Infinity,
        work = 0;
      for (const job of jobs) {
        const at = seconds(job.startedAt),
          end = seconds(job.completedAt);
        if (end < at) throw Error("Negative job duration");
        first = Math.min(first, at);
        work += end - at;
      }
      group.elapsed.push(seconds(required.completedAt) - start);
      group.runner.push(work);
      group.queue.push(first - start);
      if (
        kind !== pushKind &&
        pr?.mergedAt &&
        pr.headRefOid === run.headSha &&
        !merged.has(pr.number)
      ) {
        merged.add(pr.number);
        group.merge.push(seconds(pr.mergedAt) - seconds(pr.createdAt));
      }
    }
    return {
      groups: Array.from(groups.values(), (g) => ({
        phase: g.phase,
        kind: g.kind,
        elapsed: distribution(g.elapsed),
        queue: distribution(g.queue),
        runner: distribution(g.runner),
        merge: distribution(g.merge),
      })),
      excluded,
      recovered,
    };
  };
}
