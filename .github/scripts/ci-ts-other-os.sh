#!/usr/bin/env bash
# ci-ts-other-os.sh — whether the `ts-other-os` job runs the test files a pull request adds or changes on
# macOS and Windows, and which files
# (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows). Run by the `scope` job of
# .github/workflows/ci.yml; the `ts-other-os` job takes its matrix and its file list from the outputs below,
# and `ci-ok` holds both to the rule.
#
# Why it exists: a pull request that is not a release runs the TypeScript suite on Linux alone
# (ci-ts-matrix.sh), so a test that fails only on Windows or macOS was first run there after the merge, on main
# (#972 merged green and turned main red on Windows). This runs just the test files the pull request itself
# adds or changes on the other two platforms, not the whole suite and not the tests a source change reaches:
# a change to a shared module reaches hundreds of files, and the job would take longer than the Linux suite.
#
# Usage: ci-ts-other-os.sh <event> <full> <windows> <macos> [<base>]
#   <event>    github.event_name
#   <full>     scope's `full` output: 'true' unless the run is light (no suite runs on a light run)
#   <windows>  scope's `windows` output: 'true' on a pull request exactly when it changes JIG_VERSION (a
#              release), see ci-windows.sh; a release runs the whole suite on every platform
#   <macos>    scope's `macos` output: 'false' when the run asks for no macOS runner (ci-macos.sh); the
#              files then run on Windows alone
#   <base>     the pull request's base commit, in the repository of the current directory (a sha); empty or
#              absent when there is none
#
# The rule: only a full pull request that is not a release asks for macOS and Windows, and only when its own
# diff (against <base>, deleted files left out, a rename counted under its new path) holds a path matching
# next/ts/test/*.test.ts. That pattern is the owner's: `*` spans `/`, so next/ts/test/os/x.test.ts counts, while
# next/ts/test/helpers.ts, a source file and next/ts/rollback/rollback.test.ts (which has its own job) do not.
# Every other run, a push, the nightly run, a manual dispatch, a light run and a release pull request, answers
# `none`: macOS and Windows already run the whole suite there, or no suite runs at all.
#
# What cannot be told is an error, never `none`: a pull request without a base, git failing, and a test path
# the job could not hand to a shell word by word (git prints it in C quotes, or its name holds a character
# outside [A-Za-z0-9._/-]) all exit 1 with the reason on stderr and nothing on stdout, so `scope` fails and
# `ci-ok` fails with it. A test file nobody ran on Windows is the failure this exists to stop.
#
# Prints three lines for $GITHUB_OUTPUT, only once the answer is settled, and one line of why on stderr:
#   ts_other_os=<none|windows|macos-windows>
#   ts_other_os_tests=<the files, sorted and space-separated, relative to next/ts; empty for none>
#   matrix_ts_other_os={"os":["macos-latest","windows-latest"]}   ({"os":["windows-latest"]} for windows, or {"os":["ubuntu-latest"]} for none:
#                      the job has no `if:`, so its one Linux leg only says there is nothing to run)
# ci-ok.sh holds a second copy of the path rule, on purpose; tests/ci-ok.t.sh holds the two to the same answer.
set -eu
set -o pipefail

# _to_test <path> — whether a changed path is a test file this job runs.
_to_test() {
  case "$1" in
    next/ts/test/*.test.ts) return 0 ;;
  esac
  return 1
}

# _to_decide <base> — sets TO_LIST (newline-separated, relative to next/ts, sorted) to the test files the
# pull request changes. Status 1 with TO_WHY set when that cannot be told.
_to_decide() {
  local base="$1" changed path list=""
  if [ -z "$base" ]; then
    TO_WHY="the pull request's base is unknown, so its test files cannot be told"
    return 1
  fi
  if ! changed=$(git -c core.quotePath=false diff --no-renames --diff-filter=d --name-only "$base" HEAD 2>/dev/null); then
    TO_WHY="git cannot tell what the pull request changes since $base"
    return 1
  fi
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    case "$path" in
      \"next/ts/test/*)
        TO_WHY="git prints the path $path in C quotes, so it cannot be told whether it is a test file"
        return 1
        ;;
    esac
    _to_test "$path" || continue
    # The letters are spelled out: a range follows the locale's collation in bash 3.2 (macOS), where é falls inside a-z.
    case "$path" in
      *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._/-]*)
        TO_WHY="the test file '$path' has a character outside [A-Za-z0-9._/-] in its name; rename it"
        return 1
        ;;
    esac
    list="$list${list:+
}${path#next/ts/}"
  done <<EOT
$changed
EOT
  TO_LIST=""
  if [ -n "$list" ]; then
    TO_LIST=$(printf '%s\n' "$list" | LC_ALL=C sort)
  fi
  return 0
}

main() {
  local event full windows macos base="" files answer=macos-windows oses='"macos-latest","windows-latest"'
  if [ $# -lt 4 ] || [ $# -gt 5 ]; then
    printf 'ci-ts-other-os: usage: ci-ts-other-os.sh <event> <full> <windows> <macos> [<base>]\n' >&2
    exit 2
  fi
  event="$1"
  full="$2"
  windows="$3"
  macos="$4"
  base="${5:-}"
  TO_WHY=""
  TO_LIST=""

  if [ "$event" != pull_request ]; then
    TO_WHY="$event has no files of its own to run: its platforms are the ones ci-ts-matrix.sh gives the whole suite"
  elif [ "$full" != true ]; then
    TO_WHY="a light run runs no tests"
  elif [ "$windows" = true ]; then
    TO_WHY="a release pull request runs the whole suite on every platform"
  else
    if ! _to_decide "$base"; then
      printf 'ci-ts-other-os: %s\n' "$TO_WHY" >&2
      exit 1
    fi
    if [ -z "$TO_LIST" ]; then
      TO_WHY="the pull request adds or changes no test file"
    fi
  fi

  if [ -z "$TO_LIST" ]; then
    printf 'ci-ts-other-os: none (%s)\n' "$TO_WHY" >&2
    printf 'ts_other_os=none\n'
    printf 'ts_other_os_tests=\n'
    printf 'matrix_ts_other_os={"os":["ubuntu-latest"]}\n'
  else
    files=$(printf '%s\n' "$TO_LIST" | tr '\n' ' ')
    files="${files% }"
    if [ "$macos" = false ]; then
      answer=windows
      oses='"windows-latest"'
    fi
    printf 'ci-ts-other-os: %s (the pull request adds or changes %s)\n' "$answer" "$files" >&2
    printf 'ts_other_os=%s\n' "$answer"
    printf 'ts_other_os_tests=%s\n' "$files"
    printf 'matrix_ts_other_os={"os":[%s]}\n' "$oses"
  fi
}

main "$@"
