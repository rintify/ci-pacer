import { stripVTControlCharacters } from "node:util";
import { check, median, validId } from "./balance.mjs";

// Read a single complete Playwright list run. Never retain test titles.
export function parseList(log) {
  const tests = [];
  let start, count, workers, end, project;
  for (const raw of log.split(/\r?\n/)) {
    const match = stripVTControlCharacters(raw).match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(.*)$/u);
    if (!match) continue;
    const time = Date.parse(match[1]);
    const text = match[2];
    const header = text.match(/^Running (\d+) tests? using (\d+) workers?$/u);
    if (header) {
      check(start === undefined, "Multiple Playwright runs in one log");
      start = time;
      count = Number(header[1]);
      workers = Number(header[2]);
      continue;
    }
    if (start === undefined) continue;
    const test = text.match(
      /^✓\s+(\d+)\s+\[([^\]]+)\] › (.+?):\d+:\d+ › .* \(([\d.]+)(ms|s|m|h)\)$/u,
    );
    if (test) {
      const [, number, name, id, value, unit] = test;
      project ??= name;
      check(
        project === name && time >= (tests.at(-1)?.time ?? start),
        "Mixed projects or unordered log",
      );
      const ms = Number(value) * { ms: 1, s: 1000, m: 60000, h: 3600000 }[unit];
      check(Number.isFinite(ms), "Invalid duration");
      tests.push({ id: validId(id.replaceAll("\\", "/")), number: Number(number), time, ms });
    }
    const passed = text.match(/^(\d+) passed \(/u);
    if (passed && Number(passed[1]) === count) end = time;
  }
  check(
    count &&
      workers > 0 &&
      workers <= count &&
      tests.length === count &&
      end >= tests.at(-1).time &&
      new Set(tests.map((t) => t.number)).size === count &&
      tests.every((t) => t.number >= 1 && t.number <= count),
    "Incomplete Playwright list log",
  );

  // Estimate fixture overhead from throughput after the first wave of workers.
  const gaps = tests.slice(workers).map((t, i) => Math.max(0, t.time - tests[i].time - t.ms));
  const extra = gaps.length ? median(gaps) : 0;
  const setup = Math.max(
    0,
    Math.min(...tests.slice(0, workers).map((t) => t.time - start - t.ms)) - extra,
  );
  const workMs = Math.max(1, tests.at(-1).time - start - setup);
  const rawSum = tests.reduce((n, t) => n + t.ms + extra, 0);
  const byFile = new Map();
  for (const t of tests) {
    const weight = rawSum ? (t.ms + extra) / rawSum : 1 / count;
    byFile.set(t.id, (byFile.get(t.id) ?? 0) + weight * workMs);
  }
  const costs = Object.fromEntries([...byFile].map(([id, n]) => [id, Math.max(1, Math.round(n))]));
  return { project, count, workers, costs, elapsedMs: end - start, setupMs: Math.round(setup) };
}

export function regexEscape(text) {
  return text.replace(/[.*+?^{}$()|[\]\\]/gu, "\\$&");
}

// The last lane also owns specs that appeared after the timing snapshot.
export function filters(lanes) {
  const paths = lanes.flatMap((l) => l.items);
  for (const id of paths) {
    validId(id);
    check(
      !id.startsWith("/") &&
        !id.includes("\\") &&
        !id.split("/").some((p) => !p || p === "." || p === ".."),
      "Expected a relative POSIX test path",
    );
  }
  check(
    paths.length && new Set(paths).size === paths.length && lanes.every((l) => l.items.length),
    "Invalid partition",
  );
  const keys = new Set(paths.map((id) => id.toLowerCase()));
  check(
    keys.size === paths.length &&
      paths.every((p) => {
        const parts = p.toLowerCase().split("/");
        return parts.every((_, i) => !i || !keys.has(parts.slice(i).join("/")));
      }),
    "Ambiguous test paths",
  );
  const sep = "[/\\\\]";
  const pattern = (ids) =>
    `${sep}(?:${ids.map((id) => id.split("/").map(regexEscape).join(sep)).join("|")})$`;
  const named = lanes.slice(0, -1);
  return [
    ...named.map((l) => pattern(l.items)),
    named.length ? `^(?!.*${pattern(named.flatMap((l) => l.items))}).*` : ".*",
  ];
}
