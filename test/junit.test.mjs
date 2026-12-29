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

test("verification rejects missing, disabled, skipped or failed cases including suite counters", () => {
  const report = (a, body = '<testcase file="x"/>') =>
    `<testsuites tests="1"><testsuite ${a}>${body}</testsuite></testsuites>`;
  const strict = (xml) => junit(xml, "file", { strict: true });
  assert.equal(strict(report('tests="1" errors="0"')).count, 1);
  for (const xml of [
    report('tests="2"'),
    report('failures="1"'),
    report('disabled="1"'),
    report("", '<testcase file="x"><skipped/></testcase>'),
    report("", '<testcase file="x"><failure/></testcase>'),
    report("", '<testcase file="x" status="notrun"/>'),
  ])
    assert.throws(() => strict(xml));
});
