import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

const ids = readdirSync("test", { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
  .map((entry) => `test/${entry.name}`)
  .sort();
mkdirSync(".ci-pacer", { recursive: true });
writeFileSync(".ci-pacer/tests.json", JSON.stringify(ids));
