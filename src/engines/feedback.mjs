import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, availableParallelism, platform } from "node:os";
import { join } from "node:path";
import { median } from "../balance.mjs";
import { api } from "../github.mjs";
import { sum } from "../setup/files.mjs";
import { githubOrigin } from "../setup/starter.mjs";
import { privateDir, versions } from "./provision.mjs";

const stepKey = (file, job, step) => JSON.stringify([file, job, step]);
export function observationKey(file, job, command, label) {
  return stepKey(file, job, label ?? `Run ${command}`);
}

// Use Git's own default-branch record. This covers master, trunk and
// repository-specific names without a remote update or another API call.
export function historyBranch(root) {
  try {
    const ref = execFileSync("git", ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      timeout: 1000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const branch = ref.match(/^refs\/remotes\/origin\/([^\\\p{Cc}]{1,255})$/u)?.[1];
    if (branch) return branch;
  } catch {}
  return "main";
}

// No credentials, redirects or third-party endpoints in the public fallback.
// A missing CLI must not turn off historical decisions for public projects.
export function historyReader(repo, signal, command = api(repo, signal), request = fetch) {
  let unavailable = false;
  return async (path) => {
    if (!unavailable) {
      try {
        return await command(path);
      } catch (e) {
        if (
          signal.aborted ||
          !(e.code === "ENOENT" || e.code === 4 || /gh auth login/.test(e.stderr ?? ""))
        )
          throw e;
        unavailable = true;
      }
    }
    if (
      !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
      repo.includes("..") ||
      repo.split("/").includes(".") ||
      !/^(?:workflows\/[\w.-]+\.ya?ml\/runs|runs\/\d+\/jobs)\?[^#]*$/.test(path)
    )
      throw Error("Invalid history path");
    const response = await request(`https://api.github.com/repos/${repo}/actions/${path}`, {
      signal,
      redirect: "error",
      headers: { "User-Agent": "ci-pacer-history", Accept: "application/vnd.github+json" },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error("Public history unavailable");
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.byteLength;
      if (total > 8 * 1024 * 1024) throw Error("History response too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  };
}

// Step durations are estimates with one-second resolution. Ignore ambiguous
// names and failed runs. No log contents or project code are queried here.
export async function sampleSteps(file, get, branch = "main") {
  const workflow = file.split("/").at(-1);
  if (!/^[\w.-]+\.ya?ml$/.test(workflow)) return [];
  const query = new URLSearchParams({ branch, status: "success", event: "push", per_page: "3" });
  const runs = JSON.parse(await get(`workflows/${workflow}/runs?${query}`)).workflow_runs;
  const samples = new Map();
  for (const run of runs.slice(0, 3)) {
    if (
      run.event !== "push" ||
      run.head_branch !== branch ||
      run.conclusion !== "success" ||
      !Number.isSafeInteger(run.id)
    )
      continue;
    const jobs = JSON.parse(await get(`runs/${run.id}/jobs?per_page=100`)).jobs;
    const round = new Map();
    for (const job of jobs)
      for (const step of job.steps ?? []) {
        if (
          job.conclusion !== "success" ||
          step.conclusion !== "success" ||
          typeof step.name !== "string" ||
          !step.name ||
          step.name.length > 256
        )
          continue;
        const key = stepKey(file, job.name, step.name);
        const ms = Date.parse(step.completed_at) - Date.parse(step.started_at);
        round.set(key, !round.has(key) && ms >= 0 && ms < 86400000 ? ms : null);
      }
    for (const [key, ms] of round)
      if (ms !== null) {
        if (!samples.has(key)) samples.set(key, []);
        samples.get(key).push(ms);
      }
  }
  return [...samples]
    .filter(([, times]) => times.length >= 2)
    .map(([key, times]) => [key, { count: times.length, medianMs: median(times) }]);
}

export async function historicalSteps(root, detected, env = process.env) {
  if (env.CI_PACER_OFFLINE === "1" || env.CI_PACER_HISTORY === "0" || env.CI) return new Map();
  const repo = githubOrigin(root);
  const files = detected.ci.filter(
    (item) =>
      item.provider === "github" &&
      item.eligible &&
      (item.dockerTest || item.parallel?.some((p) => p.enabled)),
  );
  if (!repo || !files.length) return new Map();
  const abort = AbortSignal.timeout(4500);
  try {
    const get = historyReader(repo, abort);
    const branch = historyBranch(root);
    const groups = await Promise.all(
      files.slice(0, 3).map((item) => sampleSteps(item.file, get, branch).catch(() => [])),
    );
    return new Map(groups.flat());
  } catch {
    return new Map();
  }
}

// One observation per real invocation. Alternate only on short commands where
// startup cost is material. A slow baseline is never run speculatively for a
// long accelerated job. The original command stays available for every choice.
export function chooseMode(history) {
  const a = history.filter((x) => x.mode === "parallel").map((x) => x.ms);
  const b = history.filter((x) => x.mode === "original").map((x) => x.ms);
  if (!a.length) return "parallel";
  if (median(a) > 15000 && !b.length) return "parallel";
  if (b.length < 2) return "original";
  if (a.length < 2) return "parallel";
  const compared = median(a) <= median(b) * 0.9;
  // Recheck after a substantial shift, not on every successful build.
  const recent = history.slice(-6);
  if (recent.length === 6 && recent.every((x) => x.mode === recent[0].mode)) {
    const last = median(recent.slice(-3).map((x) => x.ms));
    const previous = median(recent.slice(0, 3).map((x) => x.ms));
    if (last >= 2 * previous && last >= 2500)
      return recent[0].mode === "original" ? "parallel" : "original";
  }
  return compared ? "parallel" : "original";
}

export function feedback(root, id, engine, env = process.env) {
  try {
    const dir = privateDir(root, env);
    const key = sum(
      JSON.stringify([
        env.GITHUB_REPOSITORY || root,
        id,
        versions[engine],
        platform(),
        arch(),
        availableParallelism(),
        env.GITHUB_JOB,
        env.CI_JOB_NAME,
        env.CIRCLE_JOB,
      ]),
    );
    const file = join(dir, `speed-${key}.json`);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1 || info.size > 16384)) return;
    const history =
      info && Date.now() - info.mtimeMs < 14 * 86400000
        ? JSON.parse(readFileSync(file, "utf8"))
        : [];
    if (
      !Array.isArray(history) ||
      history.length > 32 ||
      !history.every(
        (x) =>
          ["parallel", "original"].includes(x?.mode) &&
          Number.isInteger(x.ms) &&
          x.ms >= 1 &&
          x.ms <= 86400000,
      )
    )
      return;
    const mode = chooseMode(history);
    return {
      mode,
      samples: history.length,
      record(ms) {
        const tmp = join(dir, randomUUID());
        try {
          const next = [...history, { mode, ms }];
          // Retain comparison samples even when the winner is stable.
          const keep = new Set(
            ["original", "parallel"].flatMap((m) => next.filter((x) => x.mode === m).slice(-8)),
          );
          writeFileSync(tmp, JSON.stringify(next.filter((x) => keep.has(x))), {
            flag: "wx",
            mode: 0o600,
          });
          renameSync(tmp, file);
        } catch {
        } finally {
          try {
            rmSync(tmp, { force: true });
          } catch {}
        }
      },
    };
  } catch {
    return undefined;
  }
}
