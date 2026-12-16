#!/usr/bin/env bash
# ci-untested-base.sh — whether a pull request's base branch is one whose pull
# requests run no test suite. Run by the `scope` job of .github/workflows/ci.yml.
#
# Usage: ci-untested-base.sh <event> [<base_ref>]
#   <event>     github.event_name
#   <base_ref>  github.base_ref (only a pull request has one)
#
# Prints one line, `skip (...)` or `test (...)`, and why:
#
#   - skip: a pull request whose base is exactly a name in UNTESTED_BASES. Those
#     branches' work is tested locally and by a manual dispatch, so CI runs the
#     knowledge check only (the scope is `light`);
#   - test: everything else — other bases, and every event but a pull request.
#     A pull request from an epic into main has base `main` and stays full.
#
# The list is empty today: no branch is untested. To add one, put its name on
# a line of UNTESTED_BASES below. CI_UNTESTED_BASES, when set (even to
# empty), replaces the list; it exists for the tests and the workflow never
# sets it.
#
# The names are compared whole: `epic/x-2` is not `epic/x`. Nothing is read
# from a pull request's own content.
set -eu
set -o pipefail

# Branches whose pull requests run no tests, one per line. Empty today.
UNTESTED_BASES=''
UNTESTED_BASES="${CI_UNTESTED_BASES-$UNTESTED_BASES}"

main() {
  local event="${1:-}" base="${2:-}" name
  if [ $# -lt 1 ] || [ $# -gt 2 ]; then
    printf 'ci-untested-base: usage: ci-untested-base.sh <event> [<base_ref>]\n' >&2
    exit 2
  fi
  if [ "$event" = pull_request ] && [ -n "$base" ]; then
    while IFS= read -r name; do
      if [ -n "$name" ] && [ "$name" = "$base" ]; then
        printf 'skip (pull requests into %s run no tests: that branch'\''s work is tested locally and by a manual dispatch)\n' "$base"
        return 0
      fi
    done <<EOT
$UNTESTED_BASES
EOT
  fi
  printf 'test (%s into %s runs what its scope needs)\n' "$event" "${base:--}"
}

main "$@"
