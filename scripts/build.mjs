import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const sax = JSON.parse(readFileSync("node_modules/sax/package.json", "utf8"));
const notice =
  "/*! Includes sax " +
  sax.version +
  " by Isaac Z. Schlueter and contributors. " +
  "Blue Oak Model License 1.0.0 https://blueoakcouncil.org/license/1.0.0 */";
const outfile = "dist/ci-pacer.mjs";
await build({
  entryPoints: ["bin/pacer.mjs"],
  bundle: true,
  outfile,
  platform: "node",
  target: "node22.14",
  format: "esm",
  banner: { js: notice },
  legalComments: "inline",
  charset: "utf8",
});
const sum = createHash("sha256").update(readFileSync(outfile)).digest("hex");
writeFileSync(`${outfile}.sha256`, `${sum}  ci-pacer.mjs\n`);
console.log(sum, outfile);
