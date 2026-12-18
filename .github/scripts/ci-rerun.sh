#!/usr/bin/env bash
# ci-rerun.sh — decides whether a failed `ci` run is re-run, for the `ci-rerun`
# workflow (.github/workflows/ci-rerun.yml) and for the `red-main` job, which asks
# the same question so that it stays silent about a run that will be re-run.
#
# Why it exists: GitHub cancels a job its hosted runners never took — "The job
# was not acquired by Runner of type hosted even after multiple attempts", with a
# notice about capacity constraints on macOS arm64 — fifteen minutes after it was
# queued. Twenty-six macOS jobs of eighty `ci` runs on 2026-12-16 and 17 ended
# so: no runner, no step, nothing of ours run. `ci-ok` fails on such a job, as it
# must (.ai/knowledge/conventions/ci-gating.md: a runner that never started looks
# identical to a skip nobody decided), and main stayed red until a person re-ran
# the failed jobs by hand. This script does that one thing, and only that one.
#
# Usage: ci-rerun.sh [--apply] <run-id> <attempt> <conclusion>
#   run-id      the `ci` run
#   attempt     its run_attempt (1 for a run a push, a pull request or the
#               schedule started)
#   conclusion  the run's conclusion
# Exit status:
#   0  the run is to be re-run; with --apply it has been (`gh run rerun --failed`,
#      which re-runs the failed jobs and the jobs that needed them)
#   1  it is not; one line on stdout says why
#   2  GitHub could not be asked, or the arguments are wrong: nothing is re-run
#
# A run is re-run only when all of these hold, and a run in doubt is not:
#   - its conclusion is `failure`: a run a newer push cancelled is `cancelled`
#     and was never red;
#   - it is on its first attempt: one automatic re-run, no more. A re-run made
#     with the workflow token may raise no new `workflow_run` event, so nothing
#     here rests on a chain of them, and a second attempt that fails the same
#     way is a failure for a person to read (red-main reports it);
#   - the run's commit is still the tip of its branch. A re-run restarts the
#     whole run's tail, `release` included, and a re-run of a commit main has
#     moved past could tag a release over a newer one. A branch the repository
#     does not have (404: a fork's) is not re-run either; any other failure to
#     read the branch is exit 2;
#   - every job of that attempt (`runs/<id>/attempts/<attempt>/jobs`: a person
#     may have re-run the run by hand since) that did not succeed, `ci-ok` apart (it only gathers the rest),
#     is one that never got a runner: cancelled, with no step, no runner name and
#     the annotation "was not acquired by Runner". A job that ran a step and
#     failed, or was cancelled after it started, is code or a timeout of ours,
#     and re-running would hide it. At least one such job must exist: a run with
#     nothing to re-run is not re-run. A job still running, or one that
#     succeeded, was skipped or ended neutral, does not count against it.
#
# The token needs `actions: write` (to re-run) and `checks: read` (the
# annotations) on the repository; GH_REPO names it as `gh` reads it.
set -eu
set -o pipefail

# One automatic re-run: a re-run only from attempt 1.
CR_MAX_ATTEMPTS=2

_cr_say() { printf 'ci-rerun: %s\n' "$*"; }
_cr_no() { _cr_say "not re-running: $*"; exit 1; }
_cr_unknown() { printf 'ci-rerun: %s\n' "$*" >&2; exit 2; }

main() {
  local apply=0 run attempt conclusion
  if [ "${1:-}" = --apply ]; then
    apply=1
    shift
  fi
  [ $# -eq 3 ] || _cr_unknown "usage: ci-rerun.sh [--apply] <run-id> <attempt> <conclusion>"
  run="$1"
  attempt="$2"
  conclusion="$3"
  case "$run" in '' | *[!0-9]*) _cr_unknown "the run id is not a number: $run" ;; esac
  case "$attempt" in '' | *[!0-9]*) _cr_unknown "the attempt is not a number: $attempt" ;; esac

  [ "$conclusion" = failure ] || _cr_no "the run's conclusion is '$conclusion', not failure"
  [ "$attempt" -lt "$CR_MAX_ATTEMPTS" ] \
    || _cr_no "attempt $attempt is the last one the workflow re-runs automatically"

  local head_sha head_branch tip
  # A branch name has no space, so one line splits cleanly.
  read -r head_sha head_branch < <(gh api "repos/{owner}/{repo}/actions/runs/$run" \
    --jq '[.head_sha, .head_branch] | join(" ")' 2>/dev/null | tr -d '\r') || true
  if [ -z "${head_sha:-}" ] || [ -z "${head_branch:-}" ]; then
    _cr_unknown "cannot read the commit and branch of run $run"
  fi
  # A branch the repository does not have (a fork's) answers 404, and a run on it is not ours to
  # re-run. Any other failure to read it is a question GitHub did not answer, not a no.
  local err rc=0
  err=$(mktemp) || _cr_unknown "cannot make a temporary file"
  tip=$(gh api "repos/{owner}/{repo}/branches/$head_branch" --jq '.commit.sha' 2>"$err" | tr -d '\r') || rc=$?
  if [ "$rc" -ne 0 ]; then
    if grep -q "HTTP 404" "$err"; then
      rm -f "$err"
      _cr_no "branch '$head_branch' is not this repository's (a fork's?)"
    fi
    rm -f "$err"
    _cr_unknown "cannot read branch '$head_branch' of run $run"
  fi
  rm -f "$err"
  [ -n "$tip" ] || _cr_unknown "cannot read branch '$head_branch' of run $run"
  [ "$tip" = "$head_sha" ] \
    || _cr_no "$head_branch has moved on: the run is of ${head_sha:0:12}, the branch is at ${tip:0:12}"

  local jobs
  # The jobs of the attempt judged: a person may have re-run the run by hand since, and the run's own
  # `jobs` answers for its latest attempt.
  jobs=$(gh api "repos/{owner}/{repo}/actions/runs/$run/attempts/$attempt/jobs" --paginate --jq \
    '.jobs[] | select(.status == "completed") | select(.name != "ci-ok")
      | select(.conclusion == "failure" or .conclusion == "cancelled" or .conclusion == "timed_out" or .conclusion == "startup_failure")
      | [.id, .conclusion, (.steps | length), (.runner_name // "")] | @tsv' 2>/dev/null | tr -d '\r') \
    || _cr_unknown "cannot read the jobs of run $run, attempt $attempt"

  local tab=$'\t' id jconclusion steps runner notes found=0
  while IFS="$tab" read -r id jconclusion steps runner; do
    [ -n "$id" ] || continue
    if [ "$jconclusion" != cancelled ] || [ "$steps" != 0 ] || [ -n "$runner" ]; then
      _cr_no "job $id ($jconclusion) ran: $steps step(s)${runner:+, on $runner}"
    fi
    notes=$(gh api "repos/{owner}/{repo}/check-runs/$id/annotations" --paginate --jq '.[].message' 2>/dev/null | tr -d '\r') \
      || _cr_unknown "cannot read the annotations of job $id"
    case "$notes" in
      *"was not acquired by Runner"*) found=$((found + 1)) ;;
      *) _cr_no "job $id was cancelled before it ran, but no runner annotation says GitHub never took it" ;;
    esac
  done <<EOF
$jobs
EOF
  [ "$found" -gt 0 ] || _cr_no "no job of the run is one that never got a runner"

  if [ "$apply" -eq 1 ]; then
    gh run rerun "$run" --failed >/dev/null || _cr_unknown "cannot re-run run $run"
    _cr_say "run $run, attempt $attempt: $found job(s) never got a runner; the failed jobs are re-run"
  else
    _cr_say "run $run, attempt $attempt: $found job(s) never got a runner; the failed jobs will be re-run"
  fi
  return 0
}

main "$@"
