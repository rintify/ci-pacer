import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { check } from "./balance.mjs";
import { matrixJob, observation } from "./history.mjs";

const execute = promisify(execFile);
export function api(repo, signal) {
  check(/^[\w.-]+\/[\w.-]+$/u.test(repo) && !repo.includes(".."), "Invalid repository");
  return async (path) => {
    const { stdout } = await execute(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        `repos/${repo}/actions/${path}`,
        "--allow-escape-sequences",
      ],
      { signal, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
    );
    return stdout;
  };
}

export async function recent(
  request,
  { workflow = "pr.yml", branch = "main", limit = 3, match = matrixJob, accept = () => true } = {},
) {
  check(
    /^[\w.-]+\.ya?ml$/u.test(workflow) && Number.isInteger(limit) && limit >= 1 && limit <= 10,
    "Invalid workflow or history limit",
  );
  const q = new URLSearchParams({ per_page: "20", event: "push", branch, status: "success" });
  const { workflow_runs: runs } = JSON.parse(await request(`workflows/${workflow}/runs?${q}`));
  const history = [];
  for (const run of runs.slice(0, 10)) {
    if (
      run.event !== "push" ||
      run.head_branch !== branch ||
      run.conclusion !== "success" ||
      !Number.isSafeInteger(run.id)
    )
      continue;
    const { jobs } = JSON.parse(await request(`runs/${run.id}/jobs?per_page=100`));
    const selected = jobs.filter((j) => match(j.name));
    if (
      !selected.length ||
      selected.length > 16 ||
      !selected.every((j) => Number.isSafeInteger(j.id))
    )
      continue;
    try {
      const entry = await observation(selected, (id) => request(`jobs/${id}/logs`), match);
      if (accept(entry)) history.push(entry);
    } catch (error) {
      if (error.name === "AbortError") throw error;
      // Expired logs and partial runs are not evidence about current timings.
    }
    if (history.length === limit) break;
  }
  return history;
}
