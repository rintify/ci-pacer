#!/bin/sh
# CI Pacer standalone launcher. The complete bundle is embedded below.
# Node hashes come from the signed SHASUMS256.txt.asc for this release.
ci_pacer_main() (
  set -eu
  umask 077
  unset CDPATH
  fail() { printf '%s\n' "CI Pacer: $*" >&2; exit 1; }
  root=$(pwd -P)
  parent=${TMPDIR:-/tmp}
  case "$parent" in /*) ;; *) fail 'Use an absolute TMPDIR.' ;; esac
  parent=$(cd "$parent" && pwd -P)
  case "$parent/" in "$root/"*) fail 'Choose TMPDIR outside the checkout.' ;; esac
  tmp=$(mktemp -d "$parent/ci-pacer.XXXXXXXXXX")
  trap 'case "$tmp" in "$parent"/ci-pacer.??????????) rm -rf -- "$tmp" ;; esac' EXIT
  trap 'exit 1' HUP INT TERM
  digest() {
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum < "$1" | cut -d ' ' -f 1
    elif command -v shasum >/dev/null 2>&1; then
      shasum -a 256 < "$1" | cut -d ' ' -f 1
    else
      fail 'A SHA-256 utility is required.'
    fi
  }
  # standalone: bundle
  case "$(uname -s)" in Darwin) flag=-D ;; *) flag=-d ;; esac
  base64 "$flag" >"$tmp/cli.gz" <<'PACER_END'
__PACER_ARCHIVE__
PACER_END
  gzip -dc "$tmp/cli.gz" >"$tmp/ci-pacer.mjs"
  [ "$(digest "$tmp/ci-pacer.mjs")" = "__PACER_DIGEST__" ] || fail 'Bundle integrity check failed.'
  # shared: runtime
  node=$(command -v node 2>/dev/null || :)
  case "$node" in "$root/"*|*'/../'*|*'/./'*) node= ;; /*) ;; *) node= ;; esac
  if [ -n "$node" ]; then
    case "$(cd "$(dirname "$node")" && pwd -P)/" in "$root/"*) node= ;; esac
  fi
  if [ -z "$node" ] || ! "$node" -e 'var x=process.versions.node.split(".");process.exit(+x[0]>22||(+x[0]===22&&+x[1]>=14)?0:1)' >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    version=v24.24.0
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64) platform=linux-x64; sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
      Linux-aarch64|Linux-arm64) platform=linux-arm64; sha=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
      Darwin-x86_64) platform=darwin-x64; sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
      Darwin-arm64) platform=darwin-arm64; sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
      *) fail 'Use Node.js 22.14 or later and npm on this platform.' ;;
    esac
    for libc in /lib/ld-musl-*.so.1; do
      [ ! -e "$libc" ] || fail 'Supply the native Node.js 22.14+ and npm on musl.'
    done
    name=node-$version-$platform.tar.gz
    cache=${CI_PACER_CACHE_DIR:-${RUNNER_TEMP:-${XDG_CACHE_HOME:-${HOME:-}/.cache}}}/ci-pacer/node-v1
    case "$cache/" in "$root/"*|/.cache/*) cache="$tmp/cache" ;; /*) ;; *) cache="$tmp/cache" ;; esac
    if [ -f "$cache/$name" ] && [ ! -L "$cache/$name" ]; then
      cp "$cache/$name" "$tmp/node.tar.gz"
    else
      [ "${CI_PACER_OFFLINE:-0}" != 1 ] || fail 'Node.js archive is unavailable offline.'
      attempt=1
      while :; do
        if curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 12 --max-time 150 --max-filesize 83886080 "https://nodejs.org/dist/$version/$name" -o "$tmp/node.tar.gz"; then
          break
        else
          code=$?
        fi
        case "$code" in 5|6|7|18|52|55|56) ;; *) exit "$code" ;; esac
        [ "$attempt" -lt 3 ] || exit "$code"
        sleep "$((2 * attempt))"
        attempt=$((attempt + 1))
      done
    fi
    [ "$(digest "$tmp/node.tar.gz")" = "$sha" ] || fail 'Node.js archive integrity check failed.'
    if [ ! -e "$cache/$name" ] && mkdir -p "$cache" && [ ! -L "$cache" ]; then
      if stash=$(mktemp "$cache/.node.XXXXXXXXXX"); then
        (cp "$tmp/node.tar.gz" "$stash" && mv -f "$stash" "$cache/$name") || rm -f "$stash"
      fi
    fi
    tar -xzf "$tmp/node.tar.gz" -C "$tmp"
    bin="$tmp/node-$version-$platform/bin"
    PATH=$bin:$PATH
    export PATH
    node=$bin/node
  fi
  # standalone: execute
  case "${1:-}" in ""|--dry-run|--pinned|--dir|--observe-only) set -- setup "$@" ;; esac
  "$node" "$tmp/ci-pacer.mjs" "$@"
)
ci_pacer_main "$@"
