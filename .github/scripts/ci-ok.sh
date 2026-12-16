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
# `ts`, `ts-checks` and `rollback` — the TypeScript suite in shares on Linux,
# macOS and Windows, its type, schema, bundle and dependency checks, and the
# proof that 0.51.2 reads what this code writes
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own) — run
# whenever `test` does: on every platform, Windows included, whatever the event.
#
# `os-adapters` is neither: the TypeScript port's OS-adapter unit tests run on
# Linux alone, on every run, a light pull request into an epic branch
# included (macOS and Windows run the same files inside `ts`), so a skip of it
# is always undecided.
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

main() {
  local pair job result expect failed=0
  local full="${FULL:-}" suite="${SUITE:-}" windows="${WINDOWS:-}" reuse="${REUSE:-}" event="${EVENT:-}"
  local base="${BASE_REF:-}" head="${HEAD_REF:-}" ref="${REF_NAME:-}"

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
  # main's push, the nightly run and a manual dispatch run every platform. A
  # `windows=false` anywhere else is scope's mistake, and the skipped shards
  # would read as decided.
  if [ "$full" = true ] && [ "$reuse" != true ] && [ "$windows" != true ]; then
    case "$event:$ref" in
      pull_request:* | push:epic/*) ;;
      *) _ok_fail "scope skipped the Windows shards on a $event run${ref:+ of $ref}; only a pull request or a push to an epic branch may" ;;
    esac
  fi

  for pair in "$@"; do
    job="${pair%%=*}"
    result="${pair#*=}"
    if [ -z "$job" ] || [ "$job" = "$pair" ]; then
      _ok_fail "malformed result '$pair' (want <job>=<result>)"
    fi

    case "$job" in
      scope | os-adapters) expect=run ;;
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
