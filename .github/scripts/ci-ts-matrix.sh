#!/usr/bin/env bash
# ci-ts-matrix.sh — which platforms the `ts` job (the whole TypeScript suite)
# runs on, and in which shares
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own and its
# amendments "a pull request runs `ts` on Linux alone" and "a push to main
# leaves macOS to the daily run"). Run by the
# `scope` job of .github/workflows/ci.yml; the `ts` job takes its matrix from
# the `matrix_ts` output and `ci-ok` holds `ts_platforms` to the rule below.
#
# Usage: ci-ts-matrix.sh <event> <windows> <branch>
#   <event>    github.event_name
#   <windows>  scope's `windows` output: 'true' on a pull request exactly when
#              it changes JIG_VERSION (a release), see ci-windows.sh
#   <branch>   github.ref_name (only a push's branch matters)
#
# The rule: a pull request that is not a release runs `ts` on Linux alone (the
# OS adapters, the one part of the TypeScript port that differs by platform,
# run on macOS and Windows too, in the `os-adapters` job, when the pull request
# touches them: ci-os-adapters.sh, and the test files it adds or changes, in the
# `ts-other-os` job: ci-ts-other-os.sh). A push to main runs it on Windows and
# Linux: GitHub gives the account about five macOS runners at once, three runs
# of main in a row were red only because no runner came within 15 minutes, and
# the scheduled run tests the whole suite on macOS once a day. Every other run
# — a push to an epic branch, the scheduled run, a manual dispatch of any kind,
# and a release pull request, which the push to main reuses — runs it on
# macOS, Windows and Linux.
#
# A push to main keeps macOS in three cases, and whenever one cannot be told:
#
#   - the version it declares has no release tag on origin: `release` tags only
#     a run of every platform. The tag is asked for, not whether this push
#     changes the version: after a red release push the next one releases;
#   - a `red-main` issue is open: what mends main may be a mend for macOS, and
#     a push that runs the whole of both suites closes the issue (red-main.sh);
#   - the last green scheduled run is CT_DAILY_HOURS old: the daily run is what
#     this rule leans on, and it can fail to come (GitHub drops scheduled runs
#     under load, and keeps one run pending per concurrency group, so a push
#     that comes while it waits for another takes its place). Nothing reports
#     a run that never ran, so every push does its work until one is green.
#
# Prints two lines for $GITHUB_OUTPUT, and one line of why on stderr:
#   ts_platforms=<linux|linux-windows|all>
#   matrix_ts={"include":[{"os":"macos-latest","shard":"1/2"},...]}
# The entries are in this order: macOS first (its runners are the scarcest, so
# its shares never queue behind Windows), then Windows, then Linux (plentiful
# runners and the shortest shares, which take the slots the first to finish
# free). The shares of a platform are 1/n .. n/n with one n.
#
# Environment: GITHUB_REPOSITORY (owner/name; set by Actions) and GH_TOKEN for
# `gh`; the current directory is the checkout.
set -eu
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

CT_MACOS_SHARES=2
CT_WINDOWS_SHARES=6
CT_LINUX_SHARES=2
# A day between two daily runs, and half a day for a late one (it came 6 to 7.5
# hours after its time on the ten days before this was written).
CT_DAILY_HOURS=36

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

# _ct_macos_why — why a push to main needs macOS, one line; status 1, printing
# nothing, when it does not.
_ct_macos_why() {
  local tags red hours
  if ! release_declared_version .; then
    printf 'the declared version cannot be read: %s\n' "$RELEASE_VERSION_WHY"
    return 0
  fi
  # release_existing_tag takes a version it cannot read for a released one.
  if ! jig_release_version "v$RELEASE_VERSION" >/dev/null; then
    printf 'version %s is not major.minor.patch\n' "$RELEASE_VERSION"
    return 0
  fi
  if ! tags=$(GIT_TERMINAL_PROMPT=0 git ls-remote --tags origin 2>/dev/null); then
    printf 'the release tags of origin cannot be read\n'
    return 0
  fi
  if ! release_existing_tag "$RELEASE_VERSION" "$tags" >/dev/null; then
    printf 'version %s is not released yet\n' "$RELEASE_VERSION"
    return 0
  fi
  if ! red=$(gh issue list -R "${GITHUB_REPOSITORY:-}" --label red-main --state open --limit 1 \
    --json number --jq '.[0].number // empty' 2>/dev/null); then
    printf 'the red-main issue cannot be asked for\n'
    return 0
  fi
  if [ -n "$red" ]; then
    printf 'red-main issue #%s is open\n' "$red"
    return 0
  fi
  hours=$(gh api -X GET "repos/${GITHUB_REPOSITORY:-}/actions/workflows/ci.yml/runs" \
    -f branch=main -f event=schedule -f status=success -f per_page=1 \
    --jq '.workflow_runs[0].created_at // empty | (now - fromdateiso8601) / 3600 | floor' 2>/dev/null) || hours=""
  case "$hours" in
    '' | *[!0-9]*)
      printf 'the last green daily run cannot be read\n'
      return 0
      ;;
  esac
  if [ "$hours" -ge "$CT_DAILY_HOURS" ]; then
    printf 'the last green daily run started %s hours ago\n' "$hours"
    return 0
  fi
  return 1
}

main() {
  local event windows branch platforms entries why=""
  if [ $# -ne 3 ]; then
    printf 'ci-ts-matrix: usage: ci-ts-matrix.sh <event> <windows> <branch>\n' >&2
    exit 2
  fi
  event="$1"
  windows="$2"
  branch="$3"
  if [ "$event" = pull_request ] && [ "$windows" != true ]; then
    platforms=linux
    entries=$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")
    printf 'ci-ts-matrix: linux (a pull request that is not a release runs the TypeScript suite on Linux alone)\n' >&2
  elif [ "$event:$branch" = push:main ] && ! why=$(_ct_macos_why); then
    platforms=linux-windows
    entries="$(_ct_entries windows-latest "$CT_WINDOWS_SHARES"),$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")"
    printf 'ci-ts-matrix: linux-windows (a push to main leaves the TypeScript suite on macOS to the daily run)\n' >&2
  else
    platforms=all
    entries="$(_ct_entries macos-latest "$CT_MACOS_SHARES"),$(_ct_entries windows-latest "$CT_WINDOWS_SHARES"),$(_ct_entries ubuntu-latest "$CT_LINUX_SHARES")"
    printf 'ci-ts-matrix: all (%s runs the TypeScript suite on every platform%s)\n' "$event" "${why:+: $why}" >&2
  fi
  printf 'ts_platforms=%s\n' "$platforms"
  printf 'matrix_ts={"include":[%s]}\n' "$entries"
}

main "$@"
