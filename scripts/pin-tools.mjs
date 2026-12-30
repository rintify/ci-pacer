import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { unpackTar } from "modern-tar";
import { pinBats } from "./pin-bats.mjs";

// Maintainer command only. Review the lock diff before publishing a release.
// Clients never retrieve metadata to decide which binaries to trust.
const tools = {};
const digest = (data, algorithm = "sha256") =>
  createHash(algorithm)
    .update(data)
    .digest(algorithm === "sha512" ? "base64" : "hex");
async function get(url, json = true) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Error(`${res.status} ${url}`);
  return json ? res.json() : Buffer.from(await res.arrayBuffer());
}
for (const [engine, module, version, alias] of [
  ["moon", "@moonrepo/cli", "2.6.10"],
  ["turbo", "turbo", "2.11.18"],
  ["turbo", "turbo", "2.11.17", "turbo@2.11.17"],
]) {
  const registry = "https://registry.npmjs.org/";
  const parent = await get(`${registry}${module}/${version}`);
  const platforms = {};
  for (const [name, pin] of Object.entries(parent.optionalDependencies).sort()) {
    if (version !== pin) throw Error(`Unexpected version for ${name}`);
    const { dist, cpu, os } = await get(`${registry}${name}/${version}`);
    if (!dist.tarball.startsWith(registry)) throw Error("Unexpected URL");
    const target = `${os.includes("linux") ? "linux" : os[0]}-${cpu[0]}${name.endsWith("-musl") ? "-musl" : ""}`;
    const suffix = `/${engine === "moon" ? "" : "bin/"}${engine}${os[0] === "win32" ? ".exe" : ""}`;
    const data = await get(dist.tarball, false);
    if (`sha512-${digest(data, "sha512")}` !== dist.integrity) throw Error("Invalid npm integrity");
    const content = (
      await unpackTar(gunzipSync(data, { maxOutputLength: 200 * 1024 * 1024 }))
    ).find((e) => e.header.name.endsWith(suffix));
    if (!content?.data || platforms[target])
      throw Error(`Unexpected platform or archive for ${name}: ${target}`);
    platforms[target] = {
      url: dist.tarball,
      size: data.length,
      sha256: digest(data),
      path: content.header.name,
      binary: digest(content.data),
    };
    console.log(engine, target);
  }
  tools[alias ?? engine] = { version, platforms };
}
for (const [name, version] of [
  ["pytest-xdist", "3.8.0"],
  ["execnet", "2.1.1"],
]) {
  const pypi = await get(`https://pypi.org/pypi/${name}/${version}/json`);
  const wheel = pypi.urls.find((f) => f.filename.endsWith("-py3-none-any.whl"));
  if (!wheel?.url.startsWith("https://files.pythonhosted.org/") || wheel.yanked)
    throw Error("Expected portable wheel");
  const {
    url,
    size,
    digests: { sha256 },
  } = wheel;
  if (digest(await get(url, false)) !== sha256) throw Error("Invalid wheel hash");
  tools[name] = { version, url, size, sha256 };
  console.log(name, version);
}
Object.assign(tools, await pinBats());
writeFileSync(
  new URL("../src/engines/tools.json", import.meta.url),
  `${JSON.stringify(tools, null, 2)}\n`,
);
