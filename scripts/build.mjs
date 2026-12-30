import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { portableGzip } from "../src/compress.mjs";

const sax = JSON.parse(readFileSync("node_modules/sax/package.json", "utf8"));
const yamlLicense = readFileSync("node_modules/yaml/LICENSE", "utf8")
  .trim()
  .replaceAll("\r\n", "\n");
const tarLicense = readFileSync("node_modules/modern-tar/LICENSE", "utf8")
  .trim()
  .replaceAll("\r\n", "\n");
const dockerLicenses = [
  "dockerfile-ast",
  "vscode-languageserver-textdocument",
  "vscode-languageserver-types",
]
  .map((name) => {
    const license = readFileSync(`node_modules/${name}/License.txt`, "utf8")
      .trim()
      .replaceAll("\r\n", "\n");
    return `/*! Includes ${name} (MIT)\n${license}\n*/\n`;
  })
  .join("");
const notice =
  dockerLicenses +
  `/*! Includes modern-tar (MIT)\n${tarLicense}\n*/\n` +
  "/*! Includes sax " +
  sax.version +
  " by Isaac Z. Schlueter and contributors. " +
  "Blue Oak Model License 1.0.0 https://blueoakcouncil.org/license/1.0.0 */\n" +
  `/*! Includes yaml (ISC)\n${yamlLicense}\n*/`;
const outfile = "dist/ci-pacer.mjs";
await build({
  entryPoints: ["bin/pacer.mjs"],
  bundle: true,
  outfile,
  platform: "node",
  target: "node22.14",
  format: "esm",
  // The Node build of yaml is CommonJS and references built-in process and buffer.
  banner: {
    js: `${notice}\nimport { createRequire as makeRequire } from "node:module"; const require = makeRequire(import.meta.url);`,
  },
  legalComments: "inline",
  charset: "utf8",
  define: {
    __CI_PACER_SHELL__: JSON.stringify(
      readFileSync("src/setup/entry.sh", "utf8").replaceAll("\r\n", "\n"),
    ),
    __CI_PACER_PYTHON__: JSON.stringify(
      readFileSync("src/setup/py-run.py", "utf8").replaceAll("\r\n", "\n"),
    ),
    __PACER_POLICY__: JSON.stringify(
      readFileSync("src/policy.ts", "utf8").replaceAll("\r\n", "\n"),
    ),
    __CI_PACER_BOOTSTRAP__: JSON.stringify(
      readFileSync("src/setup/bootstrap.cjs", "utf8").replaceAll("\r\n", "\n"),
    ),
  },
});
const sum = createHash("sha256").update(readFileSync(outfile)).digest("hex");
writeFileSync(`${outfile}.sha256`, `${sum}  ci-pacer.mjs\n`);
console.log(sum, outfile);
const python = "dist/ci-pacer.py";
const payload = portableGzip(readFileSync(outfile)).toString("base64");
const launcher = readFileSync("src/setup/launcher.py", "utf8")
  .replaceAll("\r\n", "\n")
  .replace("__PACER_DIGEST__", sum)
  .replace("__PACER_ARCHIVE__", payload);
writeFileSync(python, launcher);
const pythonSum = createHash("sha256").update(launcher).digest("hex");
writeFileSync(`${python}.sha256`, `${pythonSum}  ci-pacer.py\n`);
console.log(pythonSum, python);
for (const suffix of ["sh", "ps1"]) {
  const file = `dist/ci-pacer.${suffix}`;
  const source = readFileSync(`src/setup/entry.${suffix}`, "utf8")
    .replaceAll("\r\n", "\n")
    .replace("__PACER_DIGEST__", sum)
    .replace("__PACER_ARCHIVE__", payload.match(/.{1,76}/g).join("\n"));
  writeFileSync(file, source, { mode: 0o755 });
  const hash = createHash("sha256").update(source).digest("hex");
  writeFileSync(`${file}.sha256`, `${hash}  ci-pacer.${suffix}\n`);
  console.log(hash, file);
}
