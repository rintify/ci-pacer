// Playwright custom reporter. Use a different file per job and project.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";

export default class Reporter {
  constructor({ outputFile, project } = {}) {
    this.outputFile = outputFile ?? process.env.CI_PACER_TIMINGS ?? ".ci-pacer/playwright.json";
    this.project = project;
    this.cases = new Map();
  }
  onTestEnd(test, result) {
    if (this.project && test.parent.project()?.name !== this.project) return;
    if (result.status !== "passed") return;
    const file = relative(process.cwd(), test.location.file).replaceAll("\\", "/");
    this.cases.set(test.id, { file, ms: result.duration });
  }
  onEnd(result) {
    // An empty file supersedes stale timings even on failure.
    const costs = new Map();
    if (result.status === "passed")
      for (const { file, ms } of this.cases.values()) {
        costs.set(file, (costs.get(file) ?? 0) + ms);
      }
    mkdirSync(dirname(this.outputFile), { recursive: true });
    writeFileSync(this.outputFile, `${JSON.stringify(Object.fromEntries(costs), null, 2)}\n`);
  }
}
