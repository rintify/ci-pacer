import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const [path, ...rest] = process.argv.slice(2);
assert.ok(path && !rest.length, "Usage: node rust-libtest.mjs <trusted compiled test binary>");
function listing(...args) {
  const text = execFileSync(resolve(path), ["--list", "--format", "terse", ...args], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  return text
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(.+): test$/u);
      assert.ok(m && !/^[-@]/u.test(m[1]), "Unsupported libtest output or benchmark entry");
      return m[1];
    });
}
const ids = listing();
assert.ok(ids.length && new Set(ids).size === ids.length, "Expected unique tests");
assert.equal(listing("--ignored").length, 0, "Handle ignored tests with a separate policy");
console.log(JSON.stringify(ids.sort()));
