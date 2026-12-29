// CI Pacer loader. This file and the offline copy are checked in once.
// Change config.json to pin updates. The runtime never rewrites your checkout.
"use strict";
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { join } = require("node:path");
const { gunzipSync } = require("node:zlib");

const pinned = "__CI_PACER_VERSION__";
const checksum = "__CI_PACER_INTEGRITY__";
const repository = "rintify/ci-pacer";
const releases = "https://api.github.com/repositories/1516935644/releases?per_page=20";
const maxBytes = 2097152;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const valid = (version) =>
  typeof version === "string" &&
  /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/u.test(version);
function newer(a, b) {
  if (!valid(a) || !valid(b)) return false;
  const [x, y, z] = a.split(".").map(Number);
  const [i, j, k] = b.split(".").map(Number);
  return x === i && (x !== 0 || y === j) && (y > j || (y === j && z > k));
}
function choose(list, version) {
  let best;
  for (const r of list) {
    if (
      r?.immutable !== true ||
      r.draft !== false ||
      r.prerelease !== false ||
      typeof r.tag_name !== "string" ||
      !r.tag_name.startsWith("v")
    )
      continue;
    const next = r.tag_name.slice(1);
    if (!newer(next, version) || (best && !newer(next, best.version)) || !Array.isArray(r.assets))
      continue;
    const files = r.assets.filter((a) => a?.name === "ci-pacer.mjs");
    if (files.length !== 1) continue;
    const a = files[0];
    const url = `https://github.com/${repository}/releases/download/v${next}/ci-pacer.mjs`;
    if (
      a.state !== "uploaded" ||
      a.browser_download_url !== url ||
      !Number.isInteger(a.size) ||
      a.size < 1 ||
      a.size > maxBytes ||
      !/^sha256:[a-f0-9]{64}$/u.test(a.digest)
    )
      continue;
    best = { version: next, hash: a.digest.slice(7), size: a.size, url };
  }
  return best;
}

function read(path, limit = maxBytes) {
  const s = fs.lstatSync(path);
  if (!s.isFile() || s.size > limit) throw Error("Invalid runtime file");
  return fs.readFileSync(path);
}
function verify(bytes, meta) {
  if (bytes.length > maxBytes || bytes.length !== meta.size || sha(bytes) !== meta.hash)
    throw Error("Runtime checksum mismatch");
  return bytes;
}
async function download(url, signal, request = fetch) {
  for (let i = 0; i < 4; i++) {
    const res = await request(url, {
      signal,
      redirect: "manual",
      headers: { "User-Agent": "ci-pacer-installer" },
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const target = new URL(res.headers.get("location"), url);
      if (
        url === releases ||
        !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(
          target.hostname,
        ) ||
        target.protocol !== "https:" ||
        target.port ||
        target.username ||
        target.password
      )
        throw Error("Unexpected redirect");
      url = target.href;
      continue;
    }
    if (res.status !== 200 || Number(res.headers.get("content-length")) > maxBytes)
      throw Error("Unavailable release");
    const chunks = [];
    let size = 0;
    for await (const part of res.body) {
      size += part.length;
      if (size > maxBytes) throw Error("Oversized release");
      chunks.push(part);
    }
    return Buffer.concat(chunks);
  }
  throw Error("Too many redirects");
}

function cacheRoot(env) {
  const base =
    env.CI_PACER_CACHE_DIR ||
    env.RUNNER_TEMP ||
    env.LOCALAPPDATA ||
    env.XDG_CACHE_HOME ||
    join(homedir(), ".cache");
  return join(base, "ci-pacer", "releases-1516935644");
}
function store(dir, name, data) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, randomUUID());
  fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
  try {
    fs.renameSync(tmp, join(dir, name));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// The API binds each checksum to an immutable release of the original numeric
// repository. Only re-use cached bytes after matching that checksum. A local
// cache may suppress an update check but can never authorize an executable.
async function select({ version, offline, dir, force = false, request, now = Date.now() }) {
  if (offline) return null;
  const stamp = `checked-${version}`;
  if (!force) {
    try {
      const ts = Number(read(join(dir, stamp), 64).toString());
      if (ts > 0 && now >= ts && now - ts < 6 * 3600000) return null;
    } catch {}
  }
  const signal = AbortSignal.timeout(4500);
  const list = JSON.parse((await download(releases, signal, request)).toString("utf8"));
  if (!Array.isArray(list)) throw Error("Invalid releases");
  const meta = choose(list, version);
  if (!meta) {
    try {
      store(dir, stamp, String(now));
    } catch {}
    return null;
  }
  let bytes;
  try {
    bytes = verify(read(join(dir, meta.hash)), meta);
  } catch {
    bytes = verify(await download(meta.url, signal, request), meta);
    try {
      store(dir, meta.hash, bytes);
    } catch {}
  }
  return { version: meta.version, bytes };
}

function execute(bytes, argv) {
  const scratch = fs.mkdtempSync(join(tmpdir(), "ci-pacer-"));
  const entry = join(scratch, "ci-pacer.mjs");
  try {
    fs.writeFileSync(entry, bytes, { flag: "wx", mode: 0o600 });
    const res = spawnSync(process.execPath, [entry, ...argv], {
      stdio: "inherit",
      windowsHide: true,
    });
    return res.status ?? 1;
  } finally {
    fs.rmSync(entry, { force: true });
    fs.rmdirSync(scratch);
  }
}

async function main(env) {
  const argv = process.argv.slice(2);
  const advisory = ["ci", "casru-plan"].includes(argv[0]);
  try {
    let config;
    try {
      config = JSON.parse(
        read(join(__dirname, "config.json"), 65536)
          .toString("utf8")
          .replace(/^\uFEFF/u, ""),
      );
    } catch {
      config = {};
    }
    const known =
      config?.schema === 1 &&
      typeof config.enabled === "boolean" &&
      ["compatible", "pinned"].includes(config.updates);
    if (advisory && (!known || !config.enabled)) return;
    const offline =
      env.CI_PACER_OFFLINE === "1" ||
      !known ||
      config.updates !== "compatible" ||
      ["uninstall", "status", "setup"].includes(argv[0]);
    const probe = argv[0] === "check-update";
    const force = probe || argv[0] === "upgrade";
    let update;
    let unavailable = false;
    try {
      update = await select({ version: pinned, offline, force, dir: cacheRoot(env) });
    } catch {
      unavailable = true;
      console.error("CI Pacer: update unavailable or invalid. Using verified offline copy.");
    }
    const fallback = () => {
      const bytes = gunzipSync(read(join(__dirname, "runtime.gz")), { maxOutputLength: maxBytes });
      if (sha(bytes) !== checksum) throw Error("Offline copy checksum mismatch");
      return bytes;
    };
    if (probe) {
      if (!update) fallback();
      console.log(
        JSON.stringify({
          installed: pinned,
          running: update?.version ?? pinned,
          updates: offline ? "pinned" : "compatible",
          status: !known
            ? "invalid-config"
            : offline
              ? "offline"
              : unavailable
                ? "unavailable"
                : update
                  ? "available"
                  : "current",
        }),
      );
      return;
    }
    const code = execute(update?.bytes ?? fallback(), argv);
    // Never retry a failed test, deploy, or other side-effectful command.
    if (code && advisory) console.error("CI Pacer: advice unavailable. Original checks unchanged.");
    if (!advisory) process.exitCode = code;
  } catch {
    console.error("CI Pacer: runtime unavailable. Reinstall from a trusted release.");
    if (!advisory) process.exitCode = 1;
  }
}
if (require.main === module) main(process.env);
module.exports = { choose, select, download, newer, cacheRoot, execute };
