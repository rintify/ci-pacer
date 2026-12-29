// Install a reviewable, dependency-free snapshot into a *local* checkout. No network or git writes.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "../../src/balance.mjs";

const files = [
  "src/balance.mjs",
  "src/guard.mjs",
  "src/evidence.mjs",
  "src/playwright.mjs",
  "src/history.mjs",
  "src/github.mjs",
  "examples/casru/partition.mjs",
  "examples/casru/prepare.mjs",
  "examples/casru/timings.json",
  "examples/casru/evidence.json",
];

function replaceOnce(text, before, after) {
  check(text.split(before).length === 2, `Unknown CI version at ${before}`);
  return text.replace(before, () => after);
}

export function install(root, apply = false) {
  const ci = join(root, "tools/ci.ts");
  const workflow = join(root, ".github/workflows/pr.yml");
  const dest = join(root, ".github/ci-pacer");
  for (const path of [ci, workflow, dirname(ci), dirname(workflow), join(root, ".github")]) {
    check(!lstatSync(path).isSymbolicLink(), "Unexpected symlink");
  }
  check(!existsSync(dest), "Adapter already installed");
  const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  const copies = files.map((name) => [
    join(dest, name),
    read(new URL(`../../${name}`, import.meta.url)),
  ]);
  let src = read(ci);
  check(!src.includes("CI_PACER"), "CI already modified");
  const hook = [
    'function paced(original: string[], project: "ui" | "integration") {',
    "  const raw = process.env.CI_PACER;",
    '  if (!ci || !raw || (plan && plan[project] !== "all")) return original;',
    '  const pattern = JSON.parse(raw)[process.env.SUITE ?? ""];',
    '  if (typeof pattern !== "string" || !pattern) throw Error("分割の指定が不正です");',
    "  return [pattern];",
    "}",
  ].join("\n");
  src = replaceOnce(src, "if (ui) {", `${hook}\nif (ui) {`);
  for (const name of ["ui", "integration"]) {
    const line = `pnpm("exec", "playwright", "test", "--project=${name}", ...${name});`;
    src = replaceOnce(src, line, line.replace(`...${name}`, `...paced(${name}, "${name}")`));
  }
  let yaml = read(workflow);
  const out = `      suites: \${{ steps.plan.outputs.suites }}`;
  const run = "          node tools/ci.ts\n";
  const env = `          SUITE: \${{ matrix.suite }}\n          SELECTION: \${{ needs.plan.outputs.selection }}`;
  yaml = replaceOnce(yaml, out, `${out}\n      pacer: \${{ steps.plan.outputs.pacer }}`);
  yaml = replaceOnce(
    yaml,
    run,
    `${run}          node .github/ci-pacer/examples/casru/prepare.mjs\n`,
  );
  yaml = replaceOnce(yaml, env, `${env}\n          CI_PACER: \${{ needs.plan.outputs.pacer }}`);
  if (apply) {
    for (const [path, body] of copies) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body, { flag: "wx" });
    }
    writeFileSync(ci, src);
    writeFileSync(workflow, yaml);
  }
  return { ci: src, workflow: yaml };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [path, flag, ...rest] = process.argv.slice(2);
  check(path && (!flag || flag === "--apply") && !rest.length, "install.mjs <checkout> [--apply]");
  install(resolve(path), flag === "--apply");
  console.log(
    flag ? "Installed. Review git diff and .github/ci-pacer/." : "Compatible. Dry run only.",
  );
}
