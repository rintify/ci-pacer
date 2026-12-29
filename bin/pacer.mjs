#!/usr/bin/env node
import { main } from "../src/cli.mjs";

try {
  await main(process.argv.slice(2));
} catch (error) {
  const message = error?.cmd
    ? "External command failed. Check GitHub CLI, Git and repository permissions."
    : error.message;
  console.error(`ci-pacer: ${String(message).replace(/\p{Cc}/gu, " ")}`);
  process.exitCode ||= error.exitCode || 1;
}
