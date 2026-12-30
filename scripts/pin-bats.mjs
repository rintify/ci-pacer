// Maintainer-only. Pin npm integrity, the GitHub asset digest and extracted bytes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { unpackTar } from "modern-tar";

const digest = (data) => createHash("sha256").update(data).digest("hex");
export async function pinBats() {
  async function get(url, download = false) {
    const res = await fetch(url, {
      redirect: download ? "follow" : "error",
      signal: AbortSignal.timeout(45000),
    });
    assert(res.ok, `${url} ${res.status}`);
    return download ? Buffer.from(await res.arrayBuffer()) : res.json();
  }
  const version = "1.13.0";
  const { dist } = await get(`https://registry.npmjs.org/bats/${version}`);
  assert.equal(dist.tarball, `https://registry.npmjs.org/bats/-/bats-${version}.tgz`);
  const bytes = await get(dist.tarball, true);
  assert.equal(dist.integrity, `sha512-${createHash("sha512").update(bytes).digest("base64")}`);
  const bats = {
    version,
    url: dist.tarball,
    archive: true,
    size: bytes.length,
    sha256: digest(bytes),
  };
  const rush = { version: "0.11.1", platforms: {} };
  const repo = "shenwei356/rush";
  const { assets } = await get(
    `https://api.github.com/repos/${repo}/releases/tags/v${rush.version}`,
  );
  for (const os of ["linux", "darwin"]) {
    for (const arch of ["amd64", "arm64"]) {
      const filename = `rush_${os}_${arch}.tar.gz`;
      const asset = assets.find((a) => a.name === filename);
      const url = `https://github.com/${repo}/releases/download/v${rush.version}/${filename}`;
      assert.equal(asset.browser_download_url, url);
      const data = await get(url, true);
      assert.equal(asset.size, data.length);
      assert.equal(asset.digest, `sha256:${digest(data)}`);
      const files = await unpackTar(gunzipSync(data, { maxOutputLength: 32 * 1024 * 1024 }));
      assert.equal(files.length, 1);
      assert.equal(files[0].header.name, "rush");
      rush.platforms[`${os}-${arch === "amd64" ? "x64" : arch}`] = {
        url,
        size: data.length,
        sha256: digest(data),
        path: "rush",
        binary: digest(files[0].data),
      };
    }
  }
  return { bats, rush };
}
if (process.argv[2] === "--write-bats") {
  const path = new URL("../src/engines/tools.json", import.meta.url);
  const pins = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, `${JSON.stringify({ ...pins, ...(await pinBats()) }, null, 2)}\n`);
}
