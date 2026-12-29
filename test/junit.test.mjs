import assert from "node:assert/strict";
import test from "node:test";
import { junit } from "../src/junit.mjs";

test("JUnit aggregates files, reports failures, skips ignored cases", () => {
  const xml =
    '<testsuites><testsuite name="a"><testcase file="./x.py" time="1.1"/>' +
    '<testcase file="y.py" time="2"><skipped/></testcase>' +
    '<testcase file="x.py" time="0.003"><failure>oops</failure></testcase>' +
    '<testcase file="a&amp;b.py"><error/></testcase></testsuite></testsuites>';
  assert.deepEqual(junit(xml), {
    costs: { "x.py": 1103, "a&b.py": 0 },
    failed: ["a&b.py", "x.py"],
    count: 4,
  });
  const java = '<testsuite><testcase classname="org.my.Tests" time="0.4"/></testsuite>';
  assert.deepEqual(junit(java, "classname").costs, { "org.my.Tests": 400 });
  assert.throws(() => junit(java));
  for (const bad of [
    "<testsuite/>",
    `<!DOCTYPE testsuite>${xml}`,
    xml.slice(0, -1),
    xml.replace("1.1", "-1"),
  ]) {
    assert.throws(() => junit(bad));
  }
});
