#!/usr/bin/env bash
# ci-macos.sh — whether a run of `ci` asks GitHub for a macOS runner
# (adr-20261226-ordinary-runs-ask-for-no-macos-runner). Run once by the `scope`
# job of .github/workflows/ci.yml, which hands the answer to the four scripts
# that plan a macOS job (ci-ts-matrix.sh, ci-matrix.sh, ci-os-adapters.sh,
# ci-ts-other-os.sh); `ci-ok` holds them to it.
#
# Why it exists: GitHub cancels a job no hosted runner took within 15 minutes,
# and it runs short of macOS runners for hours. Seven red runs of main on
# 2026-12-24 to 26 failed on such jobs alone; no test of ours had failed.
#
# Usage: ci-macos.sh <event> <windows> <branch>
#   <event>    github.event_name
#   <windows>  scope's `windows` output: 'true' on a pull request exactly when
#              it changes JIG_VERSION (a release), see ci-windows.sh
#   <branch>   github.ref_name (only a push's branch matters)
#
# The rule while CI_MACOS_PAUSED is 1: a pull request that is not a release and
# a push to main ask for none. A push to main does ask when the version it
# declares has no release tag on origin, or that cannot be told: `release` tags
# only a run of every platform. The tag is asked for, not whether this push
# changes the version: after a red release push the next one releases. Every
# other run — the scheduled one, a manual dispatch, a push to an epic branch, a
# release pull request — asks.
#
# At 0 a pull request asks again, and a push to main asks in two more cases, or
# when one of them cannot be told. Both are left out of the pause because they
# hold in the very shortage it is for: the daily run gets no runner, and then
# every push would ask for one, get none and keep main red.
#
#   - a `red-main` issue is open: what mends main may be a mend for macOS, and
#     a push that runs the whole of both suites closes the issue (red-main.sh);
#   - the last green scheduled run is CI_MACOS_DAILY_HOURS old: GitHub drops
#     scheduled runs under load, and nothing reports a run that never ran.
#
# `true` means macOS may be asked for: each script still applies its own rule
# (a pull request runs `ts` on Linux alone, say).
#
# Prints one line for $GITHUB_OUTPUT, `macos=<true|false>`, and one line of why
# on stderr.
#
# Environment: GITHUB_REPOSITORY (owner/name; set by Actions) and GH_TOKEN for
# `gh`; the current directory is the checkout.
set -eu
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

# 1 while GitHub is short of macOS runners. The ADR says when it goes to 1, and back.
CI_MACOS_PAUSED=0
# A day between two daily runs, and half a day for a late one (it came 6 to 7.5
# hours after its time on the ten days before this was written).
CI_MACOS_DAILY_HOURS=36

# _cma_push_why — why a push to main needs macOS, one line; status 1, printing
# nothing, when it does not.
_cma_push_why() {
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
  [ "$CI_MACOS_PAUSED" != 1 ] || return 1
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
  if [ "$hours" -ge "$CI_MACOS_DAILY_HOURS" ]; then
    printf 'the last green daily run started %s hours ago\n' "$hours"
    return 0
  fi
  return 1
}

main() {
  local event windows branch answer=true why
  if [ $# -ne 3 ]; then
    printf 'ci-macos: usage: ci-macos.sh <event> <windows> <branch>\n' >&2
    exit 2
  fi
  event="$1"
  windows="$2"
  branch="$3"
  if [ "$event" = pull_request ]; then
    if [ "$windows" = true ]; then
      why="a release pull request runs every platform"
    elif [ "$CI_MACOS_PAUSED" = 1 ]; then
      answer=false
      why="macOS is paused on a pull request that is not a release"
    else
      why="a pull request runs its own macOS jobs"
    fi
  elif [ "$event:$branch" = push:main ]; then
    if ! why=$(_cma_push_why); then
      answer=false
      why="a push to main leaves macOS to the daily run"
    fi
  else
    why="$event runs every platform"
  fi
  printf 'ci-macos: %s (%s)\n' "$answer" "$why" >&2
  printf 'macos=%s\n' "$answer"
}

main "$@"
