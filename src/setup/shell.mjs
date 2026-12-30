import { readFileSync } from "node:fs";
import { check } from "../balance.mjs";
import { analyzeLine, hookId } from "../engines/catalog.mjs";

// Share Node distribution hashes and platform decisions with the one-command
// launcher. This helper starts the checked-in updater. It embeds no package.
export function shellScript(hooks) {
  const template =
    typeof __CI_PACER_SHELL__ !== "undefined"
      ? __CI_PACER_SHELL__
      : readFileSync(new URL("./entry.sh", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const section = (start, end) => {
    const from = template.indexOf(start),
      to = template.indexOf(end);
    check(from >= 0 && to > from, "Missing shell launcher section");
    return template.slice(from, to);
  };
  const fallbacks = new Map();
  for (const { cmd, count } of hooks) {
    check(analyzeLine(cmd) && /^[\w.:/ -]+(?: && [\w.:/ -]+)*$/.test(cmd), "Unexpected fallback");
    const id = hookId(cmd, count);
    check(!fallbacks.has(id) || fallbacks.get(id) === cmd, "Conflicting command IDs");
    fallbacks.set(id, cmd);
  }
  const cases = [...fallbacks]
    .sort()
    .map(([id, cmd]) => `      'boost --id ${id}') ${cmd} ;;`)
    .join("\n");
  return `#!/bin/sh
# CI Pacer managed runner. Only a failed bootstrap can use the original command.
ci_pacer_start() (
  set -eu
  original_mask=$(umask)
  tmp='' parent='' started=0 result=1
  trap '
    result=$?
    trap - EXIT
    case "$tmp" in "$parent"/ci-pacer.??????????) rm -rf -- "$tmp" ;; esac
    if [ "$started" = 0 ]; then
      umask "$original_mask"
      ci_pacer_original "$@" || exit $?
      exit 0
    fi
    exit "$result"
  ' EXIT
  trap 'started=1; exit 1' HUP INT TERM
  # shellcheck disable=SC2329
  ci_pacer_original() {
    case "$*" in
${cases}
      *) echo "CI Pacer: unknown command" >&2; return 1 ;;
    esac
  }
  [ -f .cipacer/run.cjs ] || exit 1
${section("  umask 077", "  trap 'case")}${section("  digest() {", "  # standalone: bundle")}${section("  # shared: runtime", "  # standalone: execute")}  umask "$original_mask"
  started=1
  "$node" .cipacer/run.cjs "$@"
)
ci_pacer_start "$@"
`;
}
