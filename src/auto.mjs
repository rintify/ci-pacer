import { createHash } from "node:crypto";
import { arch, availableParallelism, platform } from "node:os";
import { check, learn } from "./balance.mjs";
import { api } from "./github.mjs";

const runner = [platform(), arch(), availableParallelism()].join("/");
const fingerprint = (id) => createHash("sha256").update(`${runner}\0${id}`).digest("hex");
const marker = "CI_PACER_TIME_V1";

// Log only timings, identified by hashes. Hashing is not a confidentiality boundary.
export function emit(times, write = console.error) {
  for (const [id, ms] of Object.entries(learn([times])))
    write([marker, fingerprint(id), ms].join(" "));
}

export function decode(log, ids) {
  const known = new Map(ids.map((id) => [fingerprint(id), id]));
  const samples = new Map();
  for (const line of log.split(/\r?\n/u)) {
    const m = line.match(
      /^(?:\d{4}-\d\d-\d\dT[\d:.]+Z\s+)?CI_PACER_TIME_V1 ([\da-f]{64}) (\d{1,8})$/u,
    );
    if (!m || !known.has(m[1])) continue;
    const ms = Number(m[2]);
    if (ms > 0 && ms <= 86400000) samples.set(known.get(m[1]), ms);
  }
  return Object.fromEntries(samples);
}

export async function automatic(
  ids,
  { auto, job, branch = "main", repo = process.env.GITHUB_REPOSITORY },
  request,
) {
  check(
    /^[\w.-]+\.ya?ml$/u.test(auto) && job && repo,
    "--auto requires a workflow filename, --job and a repository",
  );
  const query = new URLSearchParams({ event: "push", branch, status: "success", per_page: "3" });
  const samples = [];
  try {
    const signal = AbortSignal.timeout(8000);
    const get = request ?? api(repo, signal);
    const runs = JSON.parse(await get(`workflows/${auto}/runs?${query}`)).workflow_runs;
    let remaining = 16;
    for (const r of runs.slice(0, 3)) {
      if (signal.aborted || !remaining) break;
      if (
        r?.event !== "push" ||
        r.head_branch !== branch ||
        r.conclusion !== "success" ||
        !Number.isSafeInteger(r.id)
      )
        continue;
      const { jobs } = JSON.parse(await get(`runs/${r.id}/jobs?per_page=100`));
      const selected = jobs.filter(
        (j) =>
          j.conclusion === "success" &&
          Number.isSafeInteger(j.id) &&
          (j.name === job || j.name.startsWith(`${job} (`)),
      );
      if (!selected.length || selected.length > remaining) continue;
      remaining -= selected.length;
      const round = [];
      for (let i = 0; i < selected.length && !signal.aborted; i += 4) {
        const group = selected.slice(i, i + 4);
        const batch = await Promise.allSettled(
          group.map(async (j) => decode(await get(`jobs/${j.id}/logs`), ids)),
        );
        for (const result of batch) if (result.status === "fulfilled") round.push(result.value);
      }
      if (round.length) samples.push(learn(round));
    }
  } catch {
    // A timeout on older history must not throw away more recent measurements.
  }
  return learn(samples);
}
