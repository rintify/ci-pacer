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
