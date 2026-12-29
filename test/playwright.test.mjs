import assert from "node:assert/strict";
import test from "node:test";
import { filters, parseList } from "../src/playwright.mjs";

const log = [
  "2026-12-29T10:00:00.1270000Z Running 3 tests using 1 worker",
  "2026-12-29T10:00:31.1270000Z    ✓ 1 [ui] › foo/a.spec.ts:2:1 › one (1s)",
  "2026-12-29T10:00:42.1270000Z    ✓ 2 [ui] › foo/a.spec.ts:3:1 › two (1000ms)",
  "2026-12-29T10:00:54.1270000Z    ✓ 3 [ui] › foo/b.spec.ts:5:1 › three (2s)",
  "2026-12-29T10:00:55.1270000Z    3 passed (55s)",
].join("\n");

test("estimate hidden setup, aggregate at file granularity, reject incomplete runs", () => {
  assert.deepEqual(parseList(log), {
    project: "ui",
    count: 3,
    workers: 1,
    elapsedMs: 55000,
    setupMs: 20000,
    costs: { "foo/a.spec.ts": 22000, "foo/b.spec.ts": 12000 },
  });
  for (const bad of [
    log.slice(0, -10),
    log.replace("✓ 2", "✓ 1"),
    log.replace("✓", "×"),
    `${log}\n${log}`,
  ]) {
    assert.throws(() => parseList(bad));
  }
});
test("literal Playwright path filters, one complement, no collisions", () => {
  const names = ["features/[ab]+(1).spec.ts", "features/A.foo.spec.js", "features/abc.spec.js"];
  const patterns = filters(names.map((id) => ({ items: [id] }))).map((p) => new RegExp(p, "i"));
  for (const prefix of ["/tmp/", "C:\\source\\"]) {
    for (const [i, id] of [...names, "features/unknown.spec.ts"].entries()) {
      const path = prefix + (prefix.startsWith("C:") ? id.replaceAll("/", "\\") : id);
      assert.deepEqual(
        patterns.map((re) => re.test(path)),
        [i === 0, i === 1, i >= 2],
      );
    }
  }
  for (const items of [["a", "b/a"], ["Foo", "foo"], ["../a"], ["a", "a"]])
    assert.throws(() => filters([{ items }]));
});
