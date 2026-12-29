import { check } from "./balance.mjs";
import { api } from "./github.mjs";
import { changes } from "./impact.mjs";

// A green run is a candidate, not proof that a workflow was comprehensive.
// Only the user-selected push workflow and an ancestor of this checkout qualify.
export async function greenDiff(
  { auto, branch = "main", repo = process.env.GITHUB_REPOSITORY },
  request,
  diff = changes,
) {
  check(
    /^[\w.-]+\.ya?ml$/u.test(auto) && branch && repo,
    "Expected a trusted push workflow, branch and repository",
  );
  const query = new URLSearchParams({ status: "success", branch, event: "push", per_page: "10" });
  try {
    const get = request ?? api(repo, AbortSignal.timeout(8000));
    const { workflow_runs: runs } = JSON.parse(await get(`workflows/${auto}/runs?${query}`));
    for (const r of runs.slice(0, 10)) {
      if (
        r.event !== "push" ||
        r.head_branch !== branch ||
        r.conclusion !== "success" ||
        r.head_repository?.full_name?.toLowerCase() !== repo.toLowerCase() ||
        !Number.isSafeInteger(r.id) ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(r.head_sha)
      )
        continue;
      const paths = diff(r.head_sha);
      if (Array.isArray(paths)) return { base: r.head_sha, baseRun: r.id, paths };
    }
  } catch {
    // No trusted common reference means a full run.
  }
  return { base: null, baseRun: null, paths: null };
}
