import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import loader from "../src/setup/bootstrap.cjs";

const { choose, select, download } = loader;
const bytes = Buffer.from("fixture");
const hash = createHash("sha256").update(bytes).digest("hex");
const metadata = (version, patch = {}, asset = {}) => ({
  immutable: true,
  draft: false,
  prerelease: false,
  tag_name: `v${version}`,
  ...patch,
  assets: [
    {
      name: "ci-pacer.mjs",
      state: "uploaded",
      digest: `sha256:${hash}`,
      size: bytes.length,
      browser_download_url: `https://github.com/rintify/ci-pacer/releases/download/v${version}/ci-pacer.mjs`,
      ...asset,
    },
  ],
});
const cache = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pacer-update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("only stable, immutable, newer compatible releases of this repository qualify", () => {
  const good = metadata("1.12.0");
  assert.equal(choose([metadata("1.9.0"), good, metadata("2.0.0")], "1.1.9").version, "1.12.0");
  assert.equal(choose([metadata("0.2.3"), metadata("0.3.0")], "0.2.2").version, "0.2.3");
  for (const input of [
    metadata("2.0.0"),
    metadata("1.0.0"),
    metadata("0.99.1"),
    metadata("1.02.0"),
    metadata("1.2.3-beta.1"),
    metadata("1.1.0", { draft: true }),
    metadata("1.1.0", { prerelease: true }),
    metadata("1.1.0", { immutable: false }),
    metadata("1.1.0", {}, { size: 3 * 1024 * 1024 }),
    metadata("1.1.0", {}, { state: "uploading" }),
    metadata("1.1.0", {}, { browser_download_url: "https://example.org/release" }),
    metadata("1.1.0", {}, { digest: "invalid" }),
    { ...good, assets: [...good.assets, ...good.assets] },
  ])
    assert.equal(choose([input], "1.0.0"), undefined);
});

test("updates verify both remote and cached bytes, never forward credentials, and keep fallback read-only", async (t) => {
  const dir = cache(t);
  const calls = [];
  const request = async (url, opts) => {
    assert.equal(opts.redirect, "manual");
    assert.deepEqual(Object.keys(opts.headers), ["User-Agent"]);
    calls.push(url);
    if (url.startsWith("https://api.github.com/repositories/1516935644/"))
      return Response.json([metadata("1.1.0")]);
    if (url.startsWith("https://github.com/rintify/ci-pacer/"))
      return new Response(null, {
        status: 302,
        headers: { location: "https://release-assets.githubusercontent.com/assets/42" },
      });
    return new Response(bytes);
  };
  const opts = { version: "1.0.0", dir, request };
  assert.equal((await select(opts)).version, "1.1.0");
  assert.equal(calls.length, 3);
  assert.deepEqual((await select(opts)).bytes, bytes);
  assert.equal(calls.length, 4);
  writeFileSync(join(dir, hash), "changed");
  assert.deepEqual((await select(opts)).bytes, bytes);
  assert.equal(calls.length, 7);
  writeFileSync(join(dir, hash), "changed");
  await assert.rejects(
    select({
      ...opts,
      request: async (url, init) =>
        url.startsWith("https://api.") ? request(url, init) : new Response("changed"),
    }),
    /checksum/,
  );
});
test("offline and cooldown paths avoid network, explicit checks bypass the cooldown", async (t) => {
  let requests = 0;
  const options = {
    version: "1.0.0",
    dir: cache(t),
    request: async () => {
      requests++;
      return Response.json([metadata("1.0.0")]);
    },
  };
  assert.equal(await select({ ...options, offline: true }), null);
  assert.equal(requests, 0);
  assert.equal(await select(options), null);
  assert.equal(await select(options), null);
  assert.equal(requests, 1);
  assert.equal(await select({ ...options, force: true }), null);
  assert.equal(requests, 2);
});
test("unavailable, oversized, malformed or redirected responses are rejected", async (t) => {
  const signal = AbortSignal.timeout(1000);
  await assert.rejects(
    download("https://github.com/test", signal, async () =>
      Response.redirect("https://example.test/file"),
    ),
    /redirect/,
  );
  await assert.rejects(
    download("https://github.com/test", signal, async () => new Response(null, { status: 503 })),
    /Unavailable/,
  );
  await assert.rejects(
    download("https://github.com/test", signal, async () => new Response(new Uint8Array(2097153))),
    /Oversized/,
  );
  await assert.rejects(
    select({ version: "1.0.0", dir: cache(t), request: async () => Response.json({}) }),
    /Invalid releases/,
  );
});

test("installed loader switches engines without editing settings or repeating failed commands", (t) => {
  const dir = cache(t);
  const put = (file, contents) => writeFileSync(join(dir, file), contents);
  const sha = (v) => createHash("sha256").update(v).digest("hex");
  const bundled = "console.log('offline');";
  const fresh = "console.log('updated'); if(process.argv.includes('fail'))process.exitCode=27;";
  const settings = '{"schema":1,"updates":"compatible","enabled":true,"custom":404}';
  const source = readFileSync(new URL("../src/setup/bootstrap.cjs", import.meta.url), "utf8")
    .replace("__CI_PACER_VERSION__", "1.0.0")
    .replace("__CI_PACER_INTEGRITY__", sha(bundled));
  const release = metadata("1.1.0", {}, { digest: `sha256:${sha(fresh)}`, size: fresh.length });
  put("run.cjs", source);
  put("runtime.gz", gzipSync(bundled));
  put("config.json", settings);
  put(
    "mock.cjs",
    `global.fetch=async url=>{
    if (url.startsWith("https://api.github.com/"))return Response.json([${JSON.stringify(release)}]);
    return new Response(process.env.INVALID ? "invalid" : ${JSON.stringify(fresh)});
  };`,
  );
  const run = (args, extra = {}) =>
    spawnSync(process.execPath, ["--require", "./mock.cjs", "run.cjs", ...args], {
      cwd: dir,
      windowsHide: true,
      encoding: "utf8",
      env: {
        ...process.env,
        CI_PACER_CACHE_DIR: join(dir, "updates"),
        CI_PACER_OFFLINE: "0",
        INVALID: "",
        ...extra,
      },
    });
  assert.equal(run(["--version"]).stdout.trim(), "updated");
  const failure = run(["fail"]);
  assert.equal(failure.status, 27);
  assert.equal(failure.stdout.trim(), "updated");
  assert.equal(run(["--version"], { CI_PACER_OFFLINE: "1" }).stdout.trim(), "offline");
  assert.equal(run(["uninstall"]).stdout.trim(), "offline");
  assert.equal(run(["status"]).stdout.trim(), "offline");
  const bad = { INVALID: "1", CI_PACER_CACHE_DIR: join(dir, "bad") };
  assert.equal(run(["--version"], bad).stdout.trim(), "offline");
  assert.equal(JSON.parse(run(["check-update"], bad).stdout).status, "unavailable");
  assert.equal(JSON.parse(run(["check-update"]).stdout).status, "available");
  assert.equal(readFileSync(join(dir, "run.cjs"), "utf8"), source);
  assert.equal(readFileSync(join(dir, "config.json"), "utf8"), settings);
  put("config.json", settings.replace("compatible", "pinned"));
  assert.equal(run(["--version"]).stdout.trim(), "offline");
  for (const setting of [settings.replace("true", "false"), "{}", "null", "{bad"]) {
    put("config.json", setting);
    const result = run(["ci"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
  }
  put("config.json", settings);
  put("runtime.gz", gzipSync("console.log('untrusted')"));
  const rejected = run(["--version"], { CI_PACER_OFFLINE: "1" });
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, "");
});
