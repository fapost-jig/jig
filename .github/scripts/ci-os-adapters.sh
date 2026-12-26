#!/usr/bin/env bash
# ci-os-adapters.sh — which platforms the `os-adapters` job (the unit tests of
# the TypeScript port's OS layer, `npm run test:os`) runs on
# (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os, its
# amendment "`os-adapters` runs on macOS and Windows where the OS layer can differ"). Run by the `scope` job of .github/workflows/ci.yml;
# the `os-adapters` job takes its matrix from the `matrix_os_adapters` output
# and `ci-ok` holds `os_adapters_platforms` to the rule below.
#
# Usage: ci-os-adapters.sh <event> <windows> <macos> [<base>]
#   <event>    github.event_name
#   <windows>  scope's `windows` output: 'true' on a pull request exactly when
#              it changes JIG_VERSION (a release), see ci-windows.sh
#   <macos>    scope's `macos` output: 'false' when the run asks for no macOS
#              runner (ci-macos.sh); macOS is then left out of the answer `all`
#   <base>     the pull request's base commit, in the repository of the current
#              directory (a sha); empty or absent when there is none
#
# The rule: Linux runs on every run. macOS and Windows run on every run too,
# except a pull request that is not a release and leaves the OS layer alone:
# there `ts` runs on Linux alone (ci-ts-matrix.sh). The paths are the owner's
# choice of what a pull request must touch to change what `test:os` finds on
# macOS or Windows; the few files outside them that the tests load (helpers.ts,
# core/exec.ts and what the adapters import) are left to main and the nightly
# run, an accepted risk (adr-20261130).
# "Leaves the OS layer alone" is, against <base>, none of the paths in
# _oa_touches below changed and the `os-adapters` job block of ci.yml identical
# at <base> and at HEAD. A push (main or an epic branch), the nightly run, a
# manual dispatch and a release pull request run all three OSes. Anything that
# cannot be told (no base, git failing, no job block) is the answer `all`.
#
# Prints two lines for $GITHUB_OUTPUT, and one line of why on stderr:
#   os_adapters_platforms=<linux|linux-windows|all>
#   matrix_os_adapters={"os":["ubuntu-latest",...]}
# ci-ok.sh holds a second copy of _oa_touches, on purpose;
# tests/ci-ok.t.sh holds the two lists to the same answer.
set -eu
set -o pipefail

OA_WORKFLOW=".github/workflows/ci.yml"
OA_JOB="os-adapters"

# _oa_touches <path> — whether a changed path belongs to the OS layer: its
# adapters (next/ts/src/core/os), their tests, architecture.test.ts (part of
# `npm run test:os`), the package files that decide what `npm ci` installs, and
# this script. A path git still prints in C quotes (one holding a quote, a
# backslash or a control character; core.quotePath=false keeps the rest as
# named) cannot be told apart, and counts as touching the layer.
_oa_touches() {
  case "$1" in
    \"*) return 0 ;;
    next/ts/src/core/os/* | next/ts/test/os/* | next/ts/test/architecture.test.ts | \
      next/ts/package.json | next/ts/package-lock.json | .github/scripts/ci-os-adapters.sh) return 0 ;;
  esac
  return 1
}

# _oa_block — the `os-adapters` job of a workflow on stdin: from its `  os-adapters:`
# line to the line before the next job key or a top-level line. A comment at the
# jobs' indent is held back until the next line says whose it is: the job's when
# the job goes on after it, the next job's when a job key follows. It reads to the
# end, never stopping early: `git show` writes into it under pipefail.
_oa_block() {
  awk -v job="  $OA_JOB:" '
    $0 == job && !seen { f = 1; seen = 1; print; next }
    !f { next }
    /^  [a-z]/ || /^[^ ]/ { f = 0; next }
    /^  #/ { held = held $0 "\n"; next }
    { if (held != "") { printf "%s", held; held = "" } print }
  '
}

# _oa_linux_alone <event> <windows> <base> — status 0 when `os-adapters` may run on
# Linux alone; sets OA_WHY to the reason either way.
_oa_linux_alone() {
  local event="$1" windows="$2" base="$3" changed path old new
  if [ "$event" != pull_request ]; then
    OA_WHY="$event runs every platform"
    return 1
  fi
  if [ "$windows" = true ]; then
    OA_WHY="a release pull request runs every platform"
    return 1
  fi
  if [ -z "$base" ]; then
    OA_WHY="the pull request's base is unknown"
    return 1
  fi
  if ! changed=$(git -c core.quotePath=false diff --no-renames --name-only "$base" HEAD 2>/dev/null); then
    OA_WHY="git cannot tell what the pull request changes since $base"
    return 1
  fi
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    if _oa_touches "$path"; then
      OA_WHY="the pull request changes $path"
      return 1
    fi
  done <<EOT
$changed
EOT
  if ! old=$(git show "$base:$OA_WORKFLOW" 2>/dev/null | _oa_block) || ! new=$(git show "HEAD:$OA_WORKFLOW" 2>/dev/null | _oa_block); then
    OA_WHY="git cannot read $OA_WORKFLOW at $base or at HEAD"
    return 1
  fi
  if [ -z "$new" ] || [ "$old" != "$new" ]; then
    OA_WHY="the pull request changes the $OA_JOB job of $OA_WORKFLOW"
    return 1
  fi
  OA_WHY="the pull request leaves the OS layer alone"
  return 0
}

main() {
  local event windows macos base=""
  if [ $# -lt 3 ] || [ $# -gt 4 ]; then
    printf 'ci-os-adapters: usage: ci-os-adapters.sh <event> <windows> <macos> [<base>]\n' >&2
    exit 2
  fi
  event="$1"
  windows="$2"
  macos="$3"
  base="${4:-}"
  OA_WHY=""
  if _oa_linux_alone "$event" "$windows" "$base"; then
    printf 'ci-os-adapters: linux (%s)\n' "$OA_WHY" >&2
    printf 'os_adapters_platforms=linux\n'
    printf 'matrix_os_adapters={"os":["ubuntu-latest"]}\n'
  elif [ "$macos" = false ]; then
    printf 'ci-os-adapters: linux-windows (%s; this run asks for no macOS runner)\n' "$OA_WHY" >&2
    printf 'os_adapters_platforms=linux-windows\n'
    printf 'matrix_os_adapters={"os":["ubuntu-latest","windows-latest"]}\n'
  else
    printf 'ci-os-adapters: all (%s)\n' "$OA_WHY" >&2
    printf 'os_adapters_platforms=all\n'
    printf 'matrix_os_adapters={"os":["ubuntu-latest","macos-latest","windows-latest"]}\n'
  fi
}

main "$@"
