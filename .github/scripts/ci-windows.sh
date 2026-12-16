#!/usr/bin/env bash
# ci-windows.sh — whether the Windows test shards run
# (the 2026-11-25 amendments of
# adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour
# and adr-20261110-a-pull-request-runs-the-tests-its-change-reaches). Run by
# the `scope` job of .github/workflows/ci.yml.
#
# Usage: ci-windows.sh <event> [<branch> [<base>]]
#   <event>   github.event_name
#   <branch>  github.ref_name (only a push's branch matters)
#   <base>    the pull request's base commit, in the repository of the current
#             directory; empty or absent when there is none
#
# Prints one line, `windows (...)` or `skip (...)`, and why:
#
#   - skip: a pull request, and a push to `epic/**` (an epic reaches main
#     through a pull request). Ten Windows shares held a pull request for
#     ~45 minutes (#647), and main repeats the whole suite after the merge;
#   - windows: a pull request that changes JIG_VERSION, which is a release: it
#     runs every platform, so that the push to main that merges it reuses the
#     pull request's whole-suite run (ci-reuse.sh wants a Linux, a macOS and a
#     Windows share of that run) instead of running everything again
#     (adr-20261216-a-release-pull-request-runs-every-platform);
#   - windows: everything else — main's push, the nightly run and a manual
#     dispatch run every platform, and `release` tags only on a whole main
#     run. A break only Windows shows is a red main, not a red pull request.
#
# `smoke-windows` is not decided here: it runs on every full scope.
set -eu

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

main() {
  local event="${1:-}" branch="${2:-}" base="${3:-}"
  [ $# -ge 1 ] && [ $# -le 3 ] || { printf 'ci-windows: usage: ci-windows.sh <event> [<branch> [<base>]]\n' >&2; exit 2; }
  case "$event:$branch" in
    pull_request:*)
      if [ -n "$base" ] && release_version_changed "$base"; then
        printf 'windows (a pull request that changes JIG_VERSION runs every platform, so main reuses its run)\n'
      else
        printf 'skip (%s leaves Windows to main, nightly and manual runs)\n' "$event"
      fi
      ;;
    push:epic/*)
      printf 'skip (%s leaves Windows to main, nightly and manual runs)\n' "$event"
      ;;
    *) printf 'windows (%s runs every platform)\n' "$event" ;;
  esac
}

main "$@"
