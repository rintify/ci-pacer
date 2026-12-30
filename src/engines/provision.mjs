import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { unpackTar } from "modern-tar";
import { check } from "../balance.mjs";
import updater from "../setup/bootstrap.cjs";
import { installNx, nxVersion } from "./npm.mjs";
import tools from "./tools.json" with { type: "json" };

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const versions = Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, v.version]));
versions.nx = nxVersion;
export function platformKey(name, platform = process.platform, arch = process.arch) {
  const musl =
    platform === "linux" &&
    name === "moon" &&
    !process.report.getReport().header.glibcVersionRuntime;
  return `${platform}-${arch}${musl ? "-musl" : ""}`;
}
function external(root, path) {
  const r = relative(root, path);
  check(
    isAbsolute(r) || r === ".." || r.startsWith(`..${sep}`),
    "Choose a CI_PACER_CACHE_DIR outside the checkout",
  );
}
export function privateDir(root, env = process.env) {
  const base = resolve(dirname(updater.cacheRoot(env)), "tools-v1");
  external(root, base);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const actual = realpathSync(base);
  external(root, actual);
  const info = lstatSync(actual);
  check(
    info.isDirectory() &&
      (process.platform === "win32" || (info.uid === process.getuid() && !(info.mode & 0o022))),
    "Unsafe engine cache",
  );
  return actual;
}
// Hash the file on every use, including offline runs. Never execute an unsigned
// local tool or invoke npm, pip, install scripts or repository package hooks.
export function valid(path, expected) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  check(info.isFile() && info.nlink === 1 && info.size <= 200 * 1024 * 1024, "Unsafe engine file");
  const hash = createHash("sha256");
  const buf = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, "r");
  try {
    for (let size = readSync(fd, buf); size; size = readSync(fd, buf))
      hash.update(buf.subarray(0, size));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex") === expected;
}
async function download(pin, transport) {
  const signal = AbortSignal.timeout(45000);
  const github = pin.url.startsWith("https://github.com/shenwei356/rush/releases/download/");
  let res = await transport(pin.url, { redirect: github ? "manual" : "error", signal });
  if (github && res.status === 302) {
    const url = new URL(res.headers.get("location"));
    check(
      url.origin === "https://release-assets.githubusercontent.com" &&
        !url.username &&
        !url.password,
      "Unexpected engine mirror",
    );
    await res.body?.cancel();
    res = await transport(url.href, { redirect: "error", signal });
  }
  check(res.ok && res.body, "Engine download failed");
  const content = Buffer.allocUnsafe(pin.size);
  let offset = 0;
  for await (const chunk of res.body) {
    check(offset + chunk.length <= pin.size, "Oversized engine");
    content.set(chunk, offset);
    offset += chunk.length;
  }
  check(
    offset === pin.size && digest(content) === pin.sha256,
    "Engine download failed integrity check",
  );
  return content;
}
export async function provision(root, name, { env = process.env, transport = fetch } = {}) {
  if (name === "nx") return installNx(privateDir(root, env), platformKey("moon"), env);
  check(Object.hasOwn(tools, name), "Unknown engine");
  const tool = tools[name];
  const pin = tool.platforms ? tool.platforms[platformKey(name)] : tool;
  check(pin, `Unsupported ${name} platform`);
  const id = pin.binary ?? pin.sha256;
  const suffix = pin.binary
    ? process.platform === "win32"
      ? ".exe"
      : ""
    : pin.archive
      ? ".tgz"
      : ".whl";
  const path = join(privateDir(root, env), `${name}-${tool.version}-${id}${suffix}`);
  const result = { name, version: tool.version, path };
  if (valid(path, id)) return { ...result, state: "cached" };
  check(env.CI_PACER_OFFLINE !== "1", "Engine is not available offline");
  let bytes = await download(pin, transport);
  if (pin.binary) {
    const files = await unpackTar(gunzipSync(bytes, { maxOutputLength: 200 * 1024 * 1024 }));
    bytes = files.find((entry) => entry.header.name === pin.path)?.data;
    check(bytes && digest(bytes) === id, "Extracted engine failed integrity check");
  }
  const tmp = join(dirname(path), randomUUID());
  writeFileSync(tmp, bytes, { flag: "wx", mode: pin.binary ? 0o700 : 0o600 });
  try {
    try {
      renameSync(tmp, path);
    } catch (error) {
      if (!valid(path, id)) throw error;
    }
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
  return { ...result, state: "installed" };
}
export const requirements = (names) => [
  ...new Set(
    names.flatMap((name) =>
      name === "pytest-xdist" ? [name, "execnet"] : name === "bats" ? [name, "rush"] : [name],
    ),
  ),
];
export async function prepare(root, names, options = {}) {
  return Promise.all(
    requirements(names).map(async (name) => {
      const version = versions[name];
      if (options.dryRun) return { name, version, state: "planned" };
      try {
        const { state } = await provision(root, name, options);
        return { name, version, state };
      } catch (error) {
        return { name, version, state: "deferred", reason: error.message };
      }
    }),
  );
}
