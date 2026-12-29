import { parser } from "sax";
import { check, validId } from "./balance.mjs";

// JUnit XML dialects differ by runner; require an explicit key, never merge ambiguous basenames.
export function junit(xml, key = "file", { strict = false, identities = false } = {}) {
  const ids = [];
  check(["file", "classname", "name"].includes(key), "Expected JUnit file, classname or name");
  check(
    typeof xml === "string" && xml.length <= 64 * 1024 * 1024,
    "Invalid or oversized JUnit report",
  );
  const p = parser(true, { strictEntities: true });
  const times = new Map();
  const failed = new Set();
  const stack = [];
  const expected = [];
  let current,
    roots = 0,
    count = 0;
  p.ondoctype = () => {
    throw Error("DOCTYPE not supported");
  };
  p.onsgmldeclaration = () => {
    throw Error("SGML not supported");
  };
  p.onopentag = ({ name, attributes: a }) => {
    check(stack.length < 128, "Too deeply nested");
    if (!stack.length)
      check(++roots === 1 && ["testsuites", "testsuite"].includes(name), "Expected JUnit root");
    if (strict) {
      if (name === "testsuites" || name === "testsuite") {
        for (const field of ["errors", "failures", "skipped", "disabled"]) {
          check(
            a[field] === undefined || /^0+$/u.test(a[field]),
            "JUnit reports failures or skipped cases",
          );
        }
        check(a.tests === undefined || /^\d+$/u.test(a.tests), "Invalid JUnit case count");
        expected.push(a.tests === undefined ? null : count + Number(a.tests));
      }
      check(!["error", "failure", "skipped"].includes(name), "JUnit has failed or skipped cases");
      if (name === "testcase")
        check(a.status !== "notrun" && a.result !== "suppressed", "Unexecuted JUnit case");
    }
    if (name === "testcase") {
      check(!current && stack.at(-1) === "testsuite", "Unexpected testcase");
      if (identities) ids.push(JSON.stringify([a.classname ?? "", validId(a.name)]));
      const id = validId(a[key]).replaceAll("\\", "/").replace(/^\.\//u, "");
      const value = a.time ?? "0";
      check(
        value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0,
        "Invalid JUnit time",
      );
      current = { id: validId(id), ms: Math.round(Number(value) * 1000), skip: false };
      count++;
    }
    if (current && (name === "error" || name === "failure")) failed.add(current.id);
    if (current && name === "skipped") current.skip = true;
    stack.push(name);
  };
  p.onclosetag = (name) => {
    check(stack.pop() === name, "Malformed JUnit");
    if (strict && (name === "testsuite" || name === "testsuites")) {
      const n = expected.pop();
      check(n === null || n === count, "JUnit case count differs from suite declaration");
    }
    if (name === "testcase") {
      const { id, ms, skip } = current;
      if (!skip) times.set(id, (times.get(id) ?? 0) + ms);
      current = undefined;
    }
  };
  p.write(xml).close();
  check(count && !stack.length, "No JUnit test cases");
  return {
    costs: Object.fromEntries(times),
    failed: [...failed].sort(),
    count,
    ...(identities ? { ids: ids.sort() } : {}),
  };
}
