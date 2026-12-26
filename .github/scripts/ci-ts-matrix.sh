#!/usr/bin/env bash
# ci-ts-matrix.sh — which platforms the `ts` job (the whole TypeScript suite)
# runs on, and in which shares
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own and its
# amendments "a pull request runs `ts` on Linux alone" and "a push to main
# leaves macOS to the daily run"). Run by the
# `scope` job of .github/workflows/ci.yml; the `ts` job takes its matrix from
# the `matrix_ts` output and `ci-ok` holds `ts_platforms` to the rule below.
#
# Usage: ci-ts-matrix.sh <event> <windows> <macos>
#   <event>    github.event_name
#   <windows>  scope's `windows` output: 'true' on a pull request exactly when
#              it changes JIG_VERSION (a release), see ci-windows.sh
#   <macos>    scope's `macos` output: 'false' when the run asks for no macOS
#              runner, see ci-macos.sh, which holds the rule
#
# The rule: a pull request that is not a release runs `ts` on Linux alone (the
# OS adapters, the one part of the TypeScript port that differs by platform,
# run on macOS and Windows too, in the `os-adapters` job, when the pull request
# touches them: ci-os-adapters.sh, and the test files it adds or changes, in the
# `ts-other-os` job: ci-ts-other-os.sh). Every other run — a push, the scheduled
# run, a manual dispatch of any kind, and a release pull request, which the
# push to main reuses — runs it on macOS, Windows and Linux, without macOS
# when <macos> is 'false'.
#
# Prints two lines for $GITHUB_OUTPUT, and one line of why on stderr:
#   ts_platforms=<linux|linux-windows|all>
#   matrix_ts={"include":[{"os":"macos-latest","shard":"1/2"},...]}
# The entries are in this order: macOS first (its runners are the scarcest, so
# its shares never queue behind Windows), then Windows, then Linux (plentiful
# runners and the shortest shares, which take the slots the first to finish
# free). The shares of a platform are 1/n .. n/n with one n.
set -eu
set -o pipefail

CT_MACOS_SHARES=2
CT_WINDOWS_SHARES=6
CT_LINUX_SHARES=2

# _ct_entries <os> <n> — the entries of one platform, comma-separated.
_ct_entries() {
  local os="$1" n="$2" i out=""
  i=1
  while [ "$i" -le "$n" ]; do
    out="$out${out:+,}{\"os\":\"$os\",\"shard\":\"$i/$n\"}"
    i=$((i + 1))
  done
  printf '%s' "$out"
}

main() {
  local event windows macos platforms entries
  if [ $# -ne 3 ]; then
    printf 'ci-ts-matrix: usage: ci-ts-matrix.sh <event> <windows> <macos>\n' >&2
    exit 2
  fi
  event="$1"
  windows="$2"
  macos="$3"
  if [ "$event" = pull_request ] && [ "$windows" != true ]; then
    platforms=linux
    entries=$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")
    printf 'ci-ts-matrix: linux (a pull request that is not a release runs the TypeScript suite on Linux alone)\n' >&2
  elif [ "$macos" = false ]; then
    platforms=linux-windows
    entries="$(_ct_entries windows-latest "$CT_WINDOWS_SHARES"),$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")"
    printf 'ci-ts-matrix: linux-windows (this run asks for no macOS runner)\n' >&2
  else
    platforms=all
    entries="$(_ct_entries macos-latest "$CT_MACOS_SHARES"),$(_ct_entries windows-latest "$CT_WINDOWS_SHARES"),$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")"
    printf 'ci-ts-matrix: all (%s runs the TypeScript suite on every platform)\n' "$event" >&2
  fi
  printf 'ts_platforms=%s\n' "$platforms"
  printf 'matrix_ts={"include":[%s]}\n' "$entries"
}

main "$@"
