#!/usr/bin/env bash
# ci-ok.sh — the verdict of the `ci-ok` job in .github/workflows/ci.yml, the
# one check a branch rule requires.
#
# A skipped job is two different things, and the old verdict counted both as a
# pass:
#
#   - decided: the job is conditional and `scope` (or the event) decided this
#     change does not need it. `knowledge` runs only when the scope is light,
#     `test` only when it is full, and so on. That is normal;
#   - undecided: by those same decisions the job should have run and did not —
#     a broken `if`, a runner that never started, a condition someone removed.
#     Nothing was checked, and nobody decided that.
#
# `ts`, `ts-checks` and `rollback` — the TypeScript suite in shares, its type,
# schema, bundle and dependency checks, and the proof that 0.51.2 reads what
# this code writes
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own) — run
# whenever `test` does. `ts` runs its shares on Linux alone on a pull request
# that is not a release, on Linux and Windows on an ordinary push to main, and
# on Linux, macOS and Windows everywhere else
# (.github/scripts/ci-ts-matrix.sh decides, and has tests); a matrix leg that
# was not planned is not a skipped job, it does not exist, so what scope
# planned is checked below (TS_PLATFORMS).
#
# `os-adapters` is neither: the TypeScript port's OS-adapter unit tests run on
# every run, a light pull request into an epic branch included, so a skip of any
# leg is always undecided. Linux always runs; macOS and Windows run too, except
# on a pull request that is not a release and leaves the OS layer alone, where
# `scope` plans Linux alone (.github/scripts/ci-os-adapters.sh decides, and has
# tests): on such a pull request `ts` runs on Linux alone as well, and these
# legs are the only macOS and Windows check of the OS layer, so the answer
# `linux` is checked below (OS_ADAPTERS_PLATFORMS) against the files the pull
# request changed.
#
# `ts-other-os` is like `os-adapters`: the test files a pull request adds or changes, run on macOS and
# Windows (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows), which `ts` does not run
# there on a pull request that is not a release. It has no `if:` either, so a skip of any leg is undecided.
# Where it runs is scope's answer, and what it runs is scope's list (.github/scripts/ci-ts-other-os.sh decides,
# and has tests; one Linux leg only says there is nothing to run). Scope's answer is held below
# (TS_OTHER_OS, TS_OTHER_OS_TESTS) to this script's own list of the test files of the pull request's diff, so
# a scope that planned none for a pull request that changes a test file cannot let it merge unrun on Windows.
#
# Whether any of these jobs has a macOS leg is one answer for the run (MACOS, .github/scripts/ci-macos.sh); wherever
# the text above says macOS it means a run that asks for it.
#
# This script recomputes, from the outputs of `scope` and the event, which
# jobs must have run, and fails when one of them ended as anything but
# `success`. A job that need not have run may be `skipped` (or `success`);
# `failure` and `cancelled` fail either way.
#
# The expectations below mirror the `if:` of each job in ci.yml. They are the
# second copy of those conditions, on purpose: a verdict that read the same
# expression as the job would agree with it when it is wrong.
#
# Input, from the environment (set by the job from `github` and `needs`):
#   FULL      scope's `full` output ('true' or 'false')
#   SUITE     scope's `suite` output: 'all' or 'selected' when FULL is true
#             (the whole suite, or the tests the change reaches; the same jobs
#             run either way), 'none' when it is false
#   WINDOWS   scope's `windows` output
#   TS_PLATFORMS  scope's `ts_platforms` output: 'all', 'linux-windows' or 'linux' (where the
#             `ts` shares run); read on a full run that did not reuse
#   MACOS     scope's `macos` output: 'true' or 'false' (whether the run asks for a macOS runner,
#             ci-macos.sh); read on every run. 'false' passes on a pull request that is not a release and on a
#             push to main alone, and the three answers below and TS_PLATFORMS must agree with it
#   MATRIX_UNIX  scope's `matrix_unix` output (the shares of `test`, ci-matrix.sh); read on a full run that did
#             not reuse, for whether it holds a macOS share
#   OS_ADAPTERS_PLATFORMS  scope's `os_adapters_platforms` output: 'all',
#             'linux-windows' or 'linux' (where `os-adapters` runs); read on every run. `linux`
#             is checked against `git -c core.quotePath=false diff --no-renames --name-only HEAD^1 HEAD` in the
#             current directory, the checkout (a pull request's run checks out
#             the merge of the pull request into its base, whose first parent
#             is the base; the job fetches two commits)
#   TS_OTHER_OS  scope's `ts_other_os` output: 'none', 'windows' or 'macos-windows' (whether `ts-other-os` runs the pull
#             request's test files on macOS and Windows); read on every run. On a full pull request that is
#             not a release it is checked against the test files of
#             `git -c core.quotePath=false diff --no-renames --diff-filter=d --name-only HEAD^1 HEAD`
#             in the current directory (the checkout, as for OS_ADAPTERS_PLATFORMS); anywhere else it must be 'none'
#   TS_OTHER_OS_TESTS  scope's `ts_other_os_tests` output: those files, relative to next/ts, sorted and
#             separated by a space; empty exactly when TS_OTHER_OS is 'none'
#   REUSE     scope's `reuse` output: 'true' when a pull request's run already
#             tested this tree (.github/scripts/ci-reuse.sh) and the suite's
#             jobs skip; only a full push may say so
#   EVENT     github.event_name
#   REF_NAME  github.ref_name (a push's branch)
#   BASE_REF  github.base_ref   (pull requests only)
#   HEAD_REF  github.head_ref   (pull requests only)
# Arguments: one <job>=<result> per job in the `needs` list of ci-ok.
# Exit 0 when every job ended as it should, 1 otherwise.
set -eu
set -o pipefail

_ok_fail() { printf 'ci-ok: %s\n' "$*"; exit 1; }

# _ok_os_layer <path> — whether a changed path belongs to the OS layer, whose
# changes `os-adapters` must run on every OS for. This is the second copy of
# `_oa_touches` in ci-os-adapters.sh, on purpose, as every expectation here is
# of the workflow's; tests/ci-ok.t.sh holds the two lists to the same answer.
# The other half of that script's rule, that the `os-adapters` job block of
# ci.yml is unchanged, is not copied: this list covers the files, the script
# alone covers the job block. A path git still prints in C quotes counts as
# touching the layer, as it does there.
_ok_os_layer() {
  case "$1" in
    \"*) return 0 ;;
    next/ts/src/core/os/* | next/ts/test/os/* | next/ts/test/architecture.test.ts | \
      next/ts/package.json | next/ts/package-lock.json | .github/scripts/ci-os-adapters.sh) return 0 ;;
  esac
  return 1
}

# _ok_pr_test <path> — whether a changed path is a test file `ts-other-os` must run on macOS and Windows. The
# second copy of `_to_test` in ci-ts-other-os.sh, on purpose, as every expectation here is of the workflow's;
# tests/ci-ok.t.sh holds the two lists to the same answer.
_ok_pr_test() {
  case "$1" in
    next/ts/test/*.test.ts) return 0 ;;
  esac
  return 1
}

main() {
  local pair job result expect failed=0
  local full="${FULL:-}" suite="${SUITE:-}" windows="${WINDOWS:-}" reuse="${REUSE:-}" event="${EVENT:-}"
  local ts_platforms="${TS_PLATFORMS:-}" os_platforms="${OS_ADAPTERS_PLATFORMS:-}" changed path
  local base="${BASE_REF:-}" head="${HEAD_REF:-}" ref="${REF_NAME:-}"
  local macos="${MACOS:-}" every other
  local too="${TS_OTHER_OS:-}" too_tests="${TS_OTHER_OS_TESTS:-}" own="" want_answer

  [ $# -gt 0 ] || _ok_fail "no job results were reported"

  # Without scope's answer nothing can be expected, and a scope that did not
  # succeed is itself the failure.
  for pair in "$@"; do
    [ "${pair%%=*}" = scope ] || continue
    [ "${pair#*=}" = success ] || _ok_fail "scope ended as '${pair#*=}'; the scope of the change is unknown"
  done
  case "$full" in true | false) ;; *) _ok_fail "scope published no 'full' answer ('$full')" ;; esac
  # The suite says how much of it the test jobs ran; it must agree with
  # `full`, or the jobs expected below are not the ones scope meant.
  case "$full:$suite" in
    true:all | true:selected | false:none) ;;
    *) _ok_fail "scope's suite '$suite' does not fit full=$full" ;;
  esac
  # Reuse skips the suite, so it is held to the one case scope asks it in: a
  # full push. Anywhere else a 'true' would skip a suite nobody tested.
  if [ "$reuse" = true ] && { [ "$event" != push ] || [ "$full" != true ]; }; then
    _ok_fail "scope reused a tested tree on a $event run with full=$full; only a full push may"
  fi

  # Only a pull request and a push to an epic branch may have the Windows
  # shards decided away (adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour):
  # main's push, the nightly run and a manual dispatch run them. A
  # `windows=false` anywhere else is scope's mistake, and the skipped shards
  # would read as decided.
  if [ "$full" = true ] && [ "$reuse" != true ] && [ "$windows" != true ]; then
    case "$event:$ref" in
      pull_request:* | push:epic/*) ;;
      *) _ok_fail "scope skipped the Windows shards on a $event run${ref:+ of $ref}; only a pull request or a push to an epic branch may" ;;
    esac
  fi

  # Whether the run asked for macOS is one answer for all its jobs (ci-macos.sh). A release is tagged on a
  # push, the scheduled run is what every push without macOS leans on, and a release pull request is reused by
  # the push that merges it: none of them may go without.
  case "$macos" in
    true)
      every=all
      other="macos-windows"
      ;;
    false)
      case "$event:$ref:$windows" in
        pull_request:*:true) _ok_fail "scope asked for no macOS runner on a release pull request" ;;
        pull_request:* | push:main:*) ;;
        *) _ok_fail "scope asked for no macOS runner on a $event run${ref:+ of $ref}; only a pull request that is not a release or a push to main may" ;;
      esac
      every=linux-windows
      other=windows
      ;;
    *) _ok_fail "scope published no macOS answer ('$macos')" ;;
  esac

  # Where the `ts` shares ran is scope's answer too (ci-ts-matrix.sh); Linux
  # alone is the answer of a pull request that is not a release and nowhere
  # else, or a release would be tagged on a run that never saw macOS or Windows.
  # Anywhere else it is every platform the run asked for.
  if [ "$full" = true ] && [ "$reuse" != true ]; then
    case "$ts_platforms" in
      "$every") ;;
      linux)
        if [ "$event" != pull_request ] || [ "$windows" = true ]; then
          _ok_fail "scope ran the TypeScript suite on Linux alone on a $event run${ref:+ of $ref}; only a pull request that is not a release may"
        fi
        ;;
      all | linux-windows) _ok_fail "scope ran the TypeScript suite on '$ts_platforms', but its macOS answer is '$macos'" ;;
      *) _ok_fail "scope published no TypeScript platforms answer ('$ts_platforms')" ;;
    esac
  fi

  # The shell suite's shares agree with it too (ci-matrix.sh): none on macOS when the run asked for none, and one
  # when it did, save on a pull request that is not a release, whose whole suite runs on Linux alone.
  if [ "$full" = true ] && [ "$reuse" != true ]; then
    case "$macos:${MATRIX_UNIX:-}" in
      true:*'"os":"macos-'*) ;;
      false:*'"os":"macos-'*) _ok_fail "scope planned a macOS share of the shell suite, but its macOS answer is 'false'" ;;
      *:*'"os":"ubuntu-'*)
        if [ "$macos" = true ] && { [ "$event" != pull_request ] || [ "$windows" = true ]; }; then
          _ok_fail "scope planned no macOS share of the shell suite, but its macOS answer is 'true'"
        fi
        ;;
      *) _ok_fail "scope published no shares of the shell suite ('${MATRIX_UNIX:-}')" ;;
    esac
  fi

  # Where `os-adapters` ran is scope's answer too (ci-os-adapters.sh), on every
  # run. Linux alone is the answer of a pull request that is not a release and
  # nowhere else, and only when the pull request leaves the OS layer alone: a
  # change to it that reached macOS and Windows on no run would merge unchecked.
  case "$os_platforms" in
    "$every") ;;
    all | linux-windows) _ok_fail "scope ran os-adapters on '$os_platforms', but its macOS answer is '$macos'" ;;
    linux)
      if [ "$event" != pull_request ] || [ "$windows" = true ]; then
        _ok_fail "scope ran os-adapters on Linux alone on a $event run${ref:+ of $ref}; only a pull request that is not a release may"
      fi
      changed=$(git -c core.quotePath=false diff --no-renames --name-only HEAD^1 HEAD 2>/dev/null) || _ok_fail "scope ran os-adapters on Linux alone, but ci-ok cannot tell what the pull request changed (no HEAD^1, or git failed)"
      while IFS= read -r path; do
        [ -n "$path" ] || continue
        if _ok_os_layer "$path"; then
          _ok_fail "scope ran os-adapters on Linux alone, but the pull request changes $path"
        fi
      done <<EOT
$changed
EOT
      ;;
    *) _ok_fail "scope published no os-adapters platforms answer ('$os_platforms')" ;;
  esac

  # What `ts-other-os` ran is scope's answer too (ci-ts-other-os.sh), on every run. Only a full pull request that
  # is not a release asks for macOS and Windows, and then for exactly the test files of its own diff: an answer
  # of `none` for a pull request that changes a test file would merge it without the other platforms, and a
  # list that differs from the diff runs some other files. Everywhere else the answer is `none` and the list empty.
  case "$too" in
    none | windows | macos-windows) ;;
    *) _ok_fail "scope published no ts-other-os answer ('$too')" ;;
  esac
  if [ "$full" = true ] && [ "$reuse" != true ] && [ "$event" = pull_request ] && [ "$windows" != true ]; then
    changed=$(git -c core.quotePath=false diff --no-renames --diff-filter=d --name-only HEAD^1 HEAD 2>/dev/null) || _ok_fail "scope answered ts-other-os, but ci-ok cannot tell what the pull request changed (no HEAD^1, or git failed)"
    while IFS= read -r path; do
      [ -n "$path" ] || continue
      case "$path" in
        \"next/ts/test/*) _ok_fail "git prints the pull request's path $path in C quotes; ci-ok cannot tell whether it is a test file" ;;
      esac
      _ok_pr_test "$path" || continue
      # The letters are spelled out: a range follows the locale's collation in bash 3.2 (macOS), where é falls inside a-z.
      case "$path" in
        *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._/-]*) _ok_fail "the test file '$path' has a character outside [A-Za-z0-9._/-] in its name" ;;
      esac
      own="$own${own:+
}${path#next/ts/}"
    done <<EOT
$changed
EOT
    if [ -n "$own" ]; then
      own=$(printf '%s\n' "$own" | LC_ALL=C sort | tr '\n' ' ')
      own="${own% }"
      want_answer=$other
    else
      want_answer=none
    fi
    if [ "$too" != "$want_answer" ]; then
      _ok_fail "scope answered ts-other-os '$too' but the pull request's test files call for '$want_answer' (${own:-no test file})"
    fi
    if [ "$too_tests" != "$own" ]; then
      _ok_fail "scope listed '$too_tests' for ts-other-os but the pull request's test files are '$own'"
    fi
  else
    if [ "$too" != none ] || [ -n "$too_tests" ]; then
      _ok_fail "scope asked ts-other-os for '$too' ($too_tests) on a $event run${ref:+ of $ref}; only a full pull request that is not a release may"
    fi
  fi

  for pair in "$@"; do
    job="${pair%%=*}"
    result="${pair#*=}"
    if [ -z "$job" ] || [ "$job" = "$pair" ]; then
      _ok_fail "malformed result '$pair' (want <job>=<result>)"
    fi

    case "$job" in
      scope | os-adapters | ts-other-os) expect=run ;;
      knowledge)
        expect=skip
        if [ "$full" != true ]; then expect=run; fi
        ;;
      test | smoke-windows | ts | ts-checks | rollback)
        expect=skip
        if [ "$full" = true ] && [ "$reuse" != true ]; then expect=run; fi
        ;;
      test-windows)
        expect=skip
        if [ "$full" = true ] && [ "$windows" = true ] && [ "$reuse" != true ]; then expect=run; fi
        ;;
      changelog)
        expect=skip
        if [ "$event" = pull_request ]; then expect=run; fi
        ;;
      epic-pr)
        if [ "$event" = pull_request ] && [ "$base" = main ]; then
          case "$head" in epic/* | finish/*) expect=run ;; *) expect=skip ;; esac
        else
          expect=skip
        fi
        ;;
      *) _ok_fail "unknown job '$job': teach .github/scripts/ci-ok.sh what decides whether it runs" ;;
    esac

    case "$expect:$result" in
      run:success) ;;
      run:skipped) echo "ci-ok: '$job' was skipped, but the scope required it to run"; failed=1 ;;
      skip:success | skip:skipped) ;;
      *) echo "ci-ok: '$job' ended as '$result'"; failed=1 ;;
    esac
  done

  [ "$failed" -eq 0 ] || exit 1
  echo "ci-ok: every job that had to run passed"
}

main "$@"
