import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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
