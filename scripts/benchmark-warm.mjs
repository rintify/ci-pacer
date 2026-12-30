import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

assert.equal(process.env.MODE, "current-warm");
assert.match(process.env.SUITE, /^(?:ui-[123]\/3|integration-[12]\/2)$/);
const output = ["type=cacheonly"];
const target = { web: { context: ".", target: "web", args: { COVERAGE: "1" }, output } };
if (process.env.SUITE === "ui-2/3" || process.env.SUITE.startsWith("integration-"))
  target.search = { context: "infra/opensearch", output };
const started = Date.now();
const child = spawnSync(
  "docker",
  [
    "buildx",
    "bake",
    "--builder",
    "default",
    "--file",
    "-",
    "--progress",
    "plain",
    ...Object.keys(target),
  ],
  {
    input: JSON.stringify({ target }),
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 240000,
    windowsHide: true,
  },
);
console.log("BuildKit warmup", child.status ?? "unavailable", Date.now() - started);
