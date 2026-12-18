# Tests for `.github/scripts/ci-rerun.sh` and the shape of `.github/workflows/ci-rerun.yml`
# (task ci-main-flaky-red).
# shellcheck shell=bash
#
# No network: `gh` is a stub on PATH that logs every call to gh.log and answers
# from files the test writes (all in $PWD):
#   run.txt       what the run's --jq filter prints: `<head sha> <head branch>`
#   branch.txt    the branch's tip commit; branch.404 makes that call fail as a
#                 branch the repository does not have does (a fork's), branch.fail
#                 as any other error does
#   jobs.txt      what the jobs' --jq filter prints, one job a line:
#                 `<id> TAB <conclusion> TAB <steps> TAB <runner name>`
#   jobs.json     instead of jobs.txt: the API's own answer, which the stub runs
#                 the script's real filter over with jq (tests that need it skip
#                 where jq is missing)
#   ann-<id>.txt  the messages of job <id>'s annotations
#   run.fail, jobs.fail, ann.fail, rerun.fail  make that call fail
# Helpers are prefixed cr_. tests/red-main.t.sh stubs the same calls for red-main's
# question to this script (its rr-* files): a change to what ci-rerun.sh asks
# GitHub, or to its --jq filters, changes both stubs.

CR_SHA=0123456789abcdef0123456789abcdef01234567
CR_NEWER=fedcba9876543210fedcba9876543210fedcba98
CR_NEVER="The job was not acquired by Runner of type hosted even after multiple attempts"

# cr_gh — the stub.
cr_gh() {
  local dir="$PWD"
  mkdir -p stub-bin
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
d="$dir"
printf '%s\n' "\$*" >> "\$d/gh.log"
filter=""
prev=""
for a in "\$@"; do
  if [ "\$prev" = --jq ]; then filter="\$a"; fi
  prev="\$a"
done
case "\$1 \$2" in
  "run rerun")
    if [ -f "\$d/rerun.fail" ]; then exit 1; fi
    exit 0
    ;;
  "api repos/{owner}/{repo}/actions/runs/"*"/jobs")
    if [ -f "\$d/jobs.fail" ]; then exit 1; fi
    if [ -f "\$d/jobs.json" ]; then jq -r "\$filter" "\$d/jobs.json"; exit \$?; fi
    if [ -f "\$d/jobs.txt" ]; then cat "\$d/jobs.txt"; fi
    exit 0
    ;;
  "api repos/{owner}/{repo}/actions/runs/"*)
    if [ -f "\$d/run.fail" ]; then exit 1; fi
    cat "\$d/run.txt"
    exit 0
    ;;
  "api repos/{owner}/{repo}/branches/"*)
    if [ -f "\$d/branch.404" ]; then echo 'gh: Branch not found (HTTP 404)' >&2; exit 1; fi
    if [ -f "\$d/branch.fail" ]; then echo 'gh: Server Error (HTTP 502)' >&2; exit 1; fi
    cat "\$d/branch.txt"
    exit 0
    ;;
  "api repos/{owner}/{repo}/check-runs/"*)
    if [ -f "\$d/ann.fail" ]; then exit 1; fi
    id=\${2#repos/\{owner\}/\{repo\}/check-runs/}
    id=\${id%%/*}
    if [ -f "\$d/ann-\$id.txt" ]; then cat "\$d/ann-\$id.txt"; fi
    exit 0
    ;;
esac
exit 1
STUB
  chmod +x stub-bin/gh
  : > gh.log
  printf '%s main\n' "$CR_SHA" > run.txt
  printf '%s\n' "$CR_SHA" > branch.txt
}

# cr_job <id> <conclusion> <steps> <runner> — one line of jobs.txt.
cr_job() {
  printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >> jobs.txt
}

# cr_never <id> — a job GitHub never gave a runner, with the annotation that says so.
cr_never() {
  cr_job "$1" cancelled 0 ""
  printf '%s\n' "$CR_NEVER" > "ann-$1.txt"
}

# cr_run [--apply] <attempt> <conclusion> — the script, for run 42, with the stub first on PATH.
cr_run() {
  local apply=""
  if [ "${1:-}" = --apply ]; then
    apply=--apply
    shift
  fi
  run env PATH="$PWD/stub-bin:$PATH" GH_REPO=example/example \
    "$JIG_HOME/.github/scripts/ci-rerun.sh" ${apply:+"$apply"} 42 "$1" "$2"
}

# cr_reruns — how many times the stub was asked to re-run.
cr_reruns() {
  grep -c '^run rerun' gh.log || true
}

# --- the run that is re-run --------------------------------------------------------

test_ci_rerun_says_yes_to_a_run_whose_only_failures_never_got_a_runner() {
  cr_gh
  cr_never 11
  cr_never 12
  cr_run 1 failure
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "2 job(s) never got a runner"
  assert_contains "$OUT" "will be re-run"
  assert_eq 0 "$(cr_reruns)" "without --apply nothing is re-run"
  assert_file_contains gh.log "check-runs/11/annotations"
  assert_file_contains gh.log "check-runs/12/annotations"
}

test_ci_rerun_with_apply_re_runs_the_failed_jobs_once() {
  cr_gh
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 0 "$RC" "$OUT"
  assert_eq 1 "$(cr_reruns)"
  assert_file_contains gh.log "run rerun 42 --failed"
}

# What the script reads, and from whom: the run's own record, its branch's tip, the jobs.
test_ci_rerun_asks_the_run_the_branch_and_the_jobs() {
  cr_gh
  cr_never 11
  cr_run 1 failure
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains gh.log "api repos/{owner}/{repo}/actions/runs/42 --jq"
  assert_file_contains gh.log "api repos/{owner}/{repo}/branches/main --jq"
  assert_file_contains gh.log "api repos/{owner}/{repo}/actions/runs/42/attempts/1/jobs --paginate"
}

# A branch name with a slash (an epic, a task branch) is asked as it is.
test_ci_rerun_asks_for_a_branch_with_a_slash() {
  cr_gh
  printf '%s task/some-task\n' "$CR_SHA" > run.txt
  cr_never 11
  cr_run 1 failure
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains gh.log "branches/task/some-task"
}

# --- runs that are not ---------------------------------------------------------------

# A job that ran a step and failed is the code's verdict: re-running would hide it.
test_ci_rerun_does_not_re_run_a_job_that_failed_with_steps() {
  cr_gh
  cr_job 11 failure 5 "GitHub Actions 7"
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "job 11 (failure) ran: 5 step(s)"
  assert_eq 0 "$(cr_reruns)"
}

test_ci_rerun_does_not_re_run_a_job_cancelled_after_it_started() {
  cr_gh
  cr_job 11 cancelled 4 "GitHub Actions 7"
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "job 11 (cancelled) ran"
  assert_eq 0 "$(cr_reruns)"
}

# One real failure beside the never-started jobs: the run stays red, whatever else is re-runnable.
test_ci_rerun_does_not_re_run_when_a_real_failure_stands_beside_a_never_started_job() {
  cr_gh
  cr_never 11
  cr_job 12 failure 2 "GitHub Actions 8"
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_eq 0 "$(cr_reruns)"
}

# A cancelled job with no step and no runner, but no GitHub annotation: a person cancelled it, or
# something else did, and it is not for this script to say it was the capacity.
test_ci_rerun_needs_the_annotation_that_says_github_never_took_the_job() {
  cr_gh
  cr_job 11 cancelled 0 ""
  printf 'Canceling since a higher priority waiting request for ci-main exists\n' > ann-11.txt
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "no runner annotation"
  assert_eq 0 "$(cr_reruns)"
}

test_ci_rerun_does_not_re_run_a_job_that_has_a_runner_name() {
  cr_gh
  cr_job 11 cancelled 0 "GitHub Actions 7"
  printf '%s\n' "$CR_NEVER" > ann-11.txt
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_eq 0 "$(cr_reruns)"
}

# Nothing to re-run is not a re-run: `gh run rerun --failed` over a run with no failed job is an error.
test_ci_rerun_does_not_re_run_a_run_with_no_job_to_re_run() {
  cr_gh
  : > jobs.txt
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "no job of the run is one that never got a runner"
  assert_eq 0 "$(cr_reruns)"
}

# A run a newer push cancelled is `cancelled`, never red: the stub is not even asked.
test_ci_rerun_does_not_re_run_a_cancelled_run() {
  cr_gh
  cr_never 11
  cr_run --apply 1 cancelled
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "not failure"
  assert_eq 0 "$(wc -c < gh.log | tr -d ' ')" "GitHub was asked about a run that was cancelled"
}

test_ci_rerun_does_not_re_run_a_run_that_succeeded() {
  cr_gh
  cr_run --apply 1 success
  assert_eq 1 "$RC" "$OUT"
  assert_eq 0 "$(cr_reruns)"
}

# One automatic re-run: attempt 2 is a failure for a person, and red-main says so.
test_ci_rerun_does_not_re_run_a_second_attempt() {
  cr_gh
  cr_never 11
  cr_run --apply 2 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "attempt 2"
  assert_eq 0 "$(wc -c < gh.log | tr -d ' ')" "GitHub was asked about a run past the limit"
  cr_run --apply 3 failure
  assert_eq 1 "$RC" "$OUT"
}

# A re-run restarts `release` with the rest: only a commit that is still the tip of its branch.
test_ci_rerun_does_not_re_run_a_commit_its_branch_has_moved_past() {
  cr_gh
  printf '%s\n' "$CR_NEWER" > branch.txt
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "main has moved on"
  assert_eq 0 "$(cr_reruns)"
}

# A fork's branch is not in this repository: its API answers 404.
test_ci_rerun_does_not_re_run_a_branch_it_cannot_read() {
  cr_gh
  : > branch.404
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "branch 'main' is not this repository's"
  assert_eq 0 "$(cr_reruns)"
}

# Any other failure to read the branch is a question GitHub did not answer, not a fork.
test_ci_rerun_re_runs_nothing_when_the_branch_cannot_be_read() {
  cr_gh
  : > branch.fail
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "cannot read branch 'main' of run 42"
  assert_eq 0 "$(cr_reruns)"
}

# --- when GitHub cannot be asked ---------------------------------------------------

test_ci_rerun_re_runs_nothing_when_the_run_cannot_be_read() {
  cr_gh
  : > run.fail
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "cannot read the commit and branch of run 42"
  assert_eq 0 "$(cr_reruns)"
}

test_ci_rerun_re_runs_nothing_when_the_jobs_cannot_be_read() {
  cr_gh
  : > jobs.fail
  cr_run --apply 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "cannot read the jobs of run 42, attempt 1"
  assert_eq 0 "$(cr_reruns)"
}

test_ci_rerun_re_runs_nothing_when_the_annotations_cannot_be_read() {
  cr_gh
  : > ann.fail
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "cannot read the annotations of job 11"
  assert_eq 0 "$(cr_reruns)"
}

test_ci_rerun_reports_a_re_run_that_gh_refused() {
  cr_gh
  : > rerun.fail
  cr_never 11
  cr_run --apply 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "cannot re-run run 42"
  assert_eq 1 "$(cr_reruns)"
}

test_ci_rerun_refuses_wrong_arguments() {
  cr_gh
  run env PATH="$PWD/stub-bin:$PATH" "$JIG_HOME/.github/scripts/ci-rerun.sh" 42 1
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "usage: ci-rerun.sh [--apply] <run-id> <attempt> <conclusion>"
  run env PATH="$PWD/stub-bin:$PATH" "$JIG_HOME/.github/scripts/ci-rerun.sh" abc 1 failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "the run id is not a number: abc"
  run env PATH="$PWD/stub-bin:$PATH" "$JIG_HOME/.github/scripts/ci-rerun.sh" 42 x failure
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "the attempt is not a number: x"
  assert_eq 0 "$(wc -c < gh.log | tr -d ' ')"
}

# --- the jobs filter, on the API's own shape ------------------------------------------

# Only a job that is done and did not succeed counts, and `ci-ok` never does: a job still running
# (red-main, in the very run it asks about), a success, a skip and a neutral end are not failures,
# and `ci-ok` fails whenever anything else did.
test_ci_rerun_filter_counts_only_finished_failures_and_not_ci_ok() {
  command -v jq >/dev/null 2>&1 || skip "jq is not installed"
  cr_gh
  cat > jobs.json <<'EOF'
{"jobs": [
  {"id": 11, "name": "ts macos 1/2", "status": "completed", "conclusion": "cancelled", "runner_name": null, "steps": []},
  {"id": 12, "name": "ubuntu 1/2", "status": "completed", "conclusion": "success", "runner_name": "GitHub Actions 3", "steps": [{"name": "a"}]},
  {"id": 13, "name": "release", "status": "completed", "conclusion": "skipped", "runner_name": null, "steps": []},
  {"id": 14, "name": "red-main", "status": "in_progress", "conclusion": null, "runner_name": "GitHub Actions 4", "steps": [{"name": "a"}]},
  {"id": 15, "name": "ci-ok", "status": "completed", "conclusion": "failure", "runner_name": "GitHub Actions 5", "steps": [{"name": "a"}]},
  {"id": 16, "name": "changelog", "status": "completed", "conclusion": "neutral", "runner_name": "GitHub Actions 6", "steps": [{"name": "a"}]}
]}
EOF
  printf '%s\n' "$CR_NEVER" > ann-11.txt
  cr_run --apply 1 failure
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "1 job(s) never got a runner"
  assert_eq 1 "$(cr_reruns)"
  assert_not_contains "$(cat gh.log)" "check-runs/12/"
  assert_not_contains "$(cat gh.log)" "check-runs/15/"

  # The same run with a job that failed after it started: not re-run, whatever else it holds.
  cr_gh
  sed -i.bak 's/"id": 16, "name": "changelog", "status": "completed", "conclusion": "neutral"/"id": 16, "name": "changelog", "status": "completed", "conclusion": "failure"/' jobs.json
  printf '%s\n' "$CR_NEVER" > ann-11.txt
  cr_run --apply 1 failure
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "job 16 (failure) ran"
  assert_eq 0 "$(cr_reruns)"
}

# cr_expression_in_run <workflow> — succeeds when a `${{ }}` stands in a `run:` step's script, where
# a value of the event would be pasted into the shell text.
cr_expression_in_run() {
  # shellcheck disable=SC2016 # the text `${{` itself is what is looked for
  local needle='${{' line in_run=0
  while IFS= read -r line; do
    case "$line" in
      *"run: |"*) in_run=1; continue ;;
      *"run: "*) in_run=1 ;;
    esac
    if [ "$in_run" -eq 1 ]; then
      case "$line" in *"$needle"*) return 0 ;; esac
    fi
  done < "$1"
  return 1
}

# --- the workflow --------------------------------------------------------------------

# The shape the behaviour rests on: it runs when `ci` completes, may re-run and may read
# annotations, and nothing else; it calls the script with --apply; and a value of the event
# reaches the script's text only through the environment, never pasted into it.
test_ci_rerun_workflow_has_the_shape_it_needs() {
  local wf="$JIG_HOME/.github/workflows/ci-rerun.yml"
  assert_file_contains "$wf" "workflow_run:"
  # Not assert_file_contains: it greps, and `[ci]` is a pattern there.
  assert_contains "$(cat "$wf")" "workflows: [ci]"
  assert_contains "$(cat "$wf")" "types: [completed]"
  assert_file_contains "$wf" "actions: write"
  assert_file_contains "$wf" "checks: read"
  assert_file_contains "$wf" "contents: read"
  assert_file_contains "$wf" ".github/scripts/ci-rerun.sh --apply"
  assert_file_contains "$wf" "if: github.event.workflow_run.conclusion == 'failure'"
  # Nothing but the run step may carry an expression into a command: `${{ }}` sits on `KEY: ...`
  # lines (env, `if:`), never inside `run:`.
  if cr_expression_in_run "$wf"; then fail "an expression is pasted into a run: step of $wf"; fi
  # The detector sees what it must: a planted workflow with one in its script, and one without.
  # shellcheck disable=SC2016 # `${{` is the text under test
  printf 'jobs:\n  j:\n    steps:\n      - env:\n          X: ${{ github.sha }}\n        run: |\n          echo "$X"\n' > clean.yml
  # shellcheck disable=SC2016 # `${{` is the text under test
  printf 'jobs:\n  j:\n    steps:\n      - run: |\n          echo ${{ github.sha }}\n' > planted.yml
  # shellcheck disable=SC2016 # `${{` is the text under test
  printf 'jobs:\n  j:\n    steps:\n      - run: echo ${{ github.sha }}\n' > planted-inline.yml
  if cr_expression_in_run clean.yml; then fail "the detector reports an expression in an env value"; fi
  cr_expression_in_run planted.yml || fail "the detector misses an expression in a run block"
  cr_expression_in_run planted-inline.yml || fail "the detector misses an expression in a one-line run"
  # No write to the repository beyond the re-run: no `contents: write`, no `pull-requests`, no `issues`.
  assert_not_contains "$(cat "$wf")" "contents: write"
  assert_not_contains "$(cat "$wf")" "issues:"
}
