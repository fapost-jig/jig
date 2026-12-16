# Tests for `.github/scripts/ci-ok.sh`, the verdict of the `ci-ok` job.
# shellcheck shell=bash
#
# The verdict must tell a skip that `scope` decided from a skip nobody decided:
# a job that had to run and came back `skipped` fails, a job that had no
# reason to run may be skipped. Both halves are tested, since a rule that only
# fails would refuse every light change.

# co_run <full> <windows> <event> <base-ref> <head-ref> <job=result>... — run
# the script the way the `ci-ok` job does. CO_REUSE, when set, is scope's
# `reuse` output; CO_SUITE, when set, is its `suite` (else all or none, as
# `full` says).
co_run() {
  local full="$1" windows="$2" event="$3" base="$4" head="$5"
  shift 5
  # `os-adapters` runs on every event; unless a test sets it, it succeeded. The
  # TypeScript jobs (`ts`, `ts-checks`, `rollback`) run with `test`: unless a
  # test names them, they ended as `test` did (CO_TS, when set, overrides).
  if [ $# -gt 0 ]; then
    case " $* " in *" os-adapters="*) ;; *) set -- "$@" "os-adapters=${CO_OSA:-success}" ;; esac
    local tsres=skipped pair job
    for pair in "$@"; do
      case "$pair" in test=*) tsres=${pair#test=} ;; esac
    done
    tsres=${CO_TS:-$tsres}
    for job in ts ts-checks rollback; do
      case " $* " in *" $job="*) ;; *) set -- "$@" "$job=$tsres" ;; esac
    done
  fi
  local suite="${CO_SUITE:-}"
  if [ -z "$suite" ]; then
    if [ "$full" = true ]; then suite=all; else suite=none; fi
  fi
  run env FULL="$full" SUITE="$suite" WINDOWS="$windows" REUSE="${CO_REUSE:-}" EVENT="$event" \
    BASE_REF="$base" HEAD_REF="$head" \
    REF_NAME="${CO_REF:-}" "$JIG_HOME/.github/scripts/ci-ok.sh" "$@"
}

# A full push: everything but `knowledge`, `changelog` and `epic-pr` ran.
co_full_push() {
  co_run true true push "" "" \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
}

test_ci_ok_passes_a_full_run_where_every_required_job_succeeded() {
  co_full_push
  assert_eq 0 "$RC" "$OUT"
}

# The case the old verdict could not see: `test` is required by a full scope.
test_ci_ok_fails_when_a_required_job_is_skipped() {
  co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC" "a skipped test job must not read as a pass"
  assert_contains "$OUT" "'test' was skipped"
}

# co_res <skipped-job> <job> — the result a job gets when <skipped-job> is the
# one that came back skipped.
co_res() {
  if [ "$1" = "$2" ]; then echo skipped; else echo success; fi
}

test_ci_ok_fails_when_each_required_job_is_skipped_in_turn() {
  local job
  for job in test test-windows smoke-windows ts ts-checks rollback; do
    co_run true true push "" "" \
      scope=success knowledge=skipped "test=$(co_res "$job" test)" \
      "test-windows=$(co_res "$job" test-windows)" \
      "smoke-windows=$(co_res "$job" smoke-windows)" \
      "ts=$(co_res "$job" ts)" "ts-checks=$(co_res "$job" ts-checks)" \
      "rollback=$(co_res "$job" rollback)" \
      changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$job skipped on a full push"
    assert_contains "$OUT" "'$job' was skipped"
  done
}

# The other side: a light scope skips the suite and that is the design.
test_ci_ok_passes_a_light_pull_request_with_the_suite_skipped() {
  co_run false false pull_request main docs-branch \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_fails_a_light_scope_where_knowledge_was_skipped() {
  co_run false false pull_request main docs-branch \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'knowledge' was skipped"
}

# Windows shards are decided by `scope` too: a pull request that touches
# nothing platform-specific skips them, and smoke-windows still has to run.
test_ci_ok_passes_a_full_pull_request_that_skips_the_windows_shards() {
  co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_fails_when_the_windows_shards_are_skipped_but_scope_asked_for_them() {
  co_run true true pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'test-windows' was skipped"
}

test_ci_ok_requires_the_changelog_check_on_a_pull_request_only() {
  co_run true true pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'changelog' was skipped"
}

test_ci_ok_requires_the_epic_gate_for_a_pull_request_from_an_epic_branch() {
  co_run true true pull_request main epic/some-feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'epic-pr' was skipped"
  co_run true true pull_request main epic/some-feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=success
  assert_eq 0 "$RC" "$OUT"
  # The finish branch `jig spec ship` cuts from the epic is gated the same way.
  co_run true true pull_request main finish/some-feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'epic-pr' was skipped"
  # Into another branch than main the gate has no reason to run.
  co_run true true pull_request epic/some-feature task/x \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_fails_on_a_failed_or_cancelled_job_wherever_it_is() {
  local result
  for result in failure cancelled; do
    co_run false false pull_request main docs-branch \
      scope=success knowledge="$result" test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=success epic-pr=skipped
    assert_eq 1 "$RC" "knowledge $result"
    # A job that was not required to run does not get to fail either.
    co_run false false pull_request main docs-branch \
      scope=success knowledge=success test="$result" test-windows=skipped \
      smoke-windows=skipped changelog=success epic-pr=skipped
    assert_eq 1 "$RC" "test $result"
  done
}

# A push whose tree a pull request's run already tested (scope's `reuse`):
# the suite's jobs skip by decision, and the run passes on to `release`.
test_ci_ok_passes_a_reused_push_with_the_suite_skipped() {
  CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  # Reuse lets the suite skip; it does not make a run that happened wrong.
  CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  # Without reuse the same skips are undecided.
  CO_REUSE=false co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'test' was skipped"
}

# Reuse is asked on a full push only; a 'true' anywhere else would skip a
# suite nothing tested, so the verdict refuses it outright.
test_ci_ok_refuses_reuse_outside_a_full_push() {
  CO_REUSE=true co_run true true pull_request main feature \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "only a full push may"
  CO_REUSE=true co_run true true schedule "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "only a full push may"
  CO_REUSE=true co_run false false push "" "" \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "only a full push may"
}

test_ci_ok_fails_when_scope_itself_did_not_succeed() {
  co_run "" "" push "" "" scope=failure knowledge=skipped test=skipped \
    test-windows=skipped smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "scope ended as 'failure'"
}

test_ci_ok_fails_when_scope_published_no_answer() {
  co_run "" "" push "" "" scope=success knowledge=skipped test=skipped \
    test-windows=skipped smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC" "an empty 'full' must not read as light"
}

test_ci_ok_fails_with_no_results_or_an_unknown_job() {
  co_run true true push "" ""
  assert_eq 1 "$RC"
  co_run true true push "" "" scope=success surprise=success
  assert_eq 1 "$RC"
  assert_contains "$OUT" "unknown job 'surprise'"
}

# The workflow side: every job `ci-ok` waits for is also handed to the script,
# so a job added to `needs` cannot slip past the verdict unchecked.
test_ci_ok_workflow_passes_every_needed_job_to_the_script() {
  local file="$JIG_HOME/.github/workflows/ci.yml" needs job
  needs=$(awk '/^  ci-ok:/{f=1} f && /^    needs:/{print; exit}' "$file" |
    sed 's/.*\[\(.*\)\].*/\1/' | tr ',' '\n' | tr -d ' ')
  [ -n "$needs" ] || fail "no needs list for ci-ok in $file"
  for job in $needs; do
    # shellcheck disable=SC2016 # a workflow expression, matched literally
    grep -qF "\"$job=\${{ needs.$job.result }}\"" "$file" ||
      fail "ci-ok waits for '$job' but does not pass its result to ci-ok.sh"
  done
}

# The expectations in ci-ok.sh are a second copy of each job's `if:`. This
# holds the copy against the original: change a condition in ci.yml and this
# fails until ci-ok.sh and its tests are taught the new one.
test_ci_ok_expectations_match_the_conditions_in_the_workflow() {
  local file="$JIG_HOME/.github/workflows/ci.yml" flat
  flat=$(tr -s ' \n' ' ' < "$file")
  # shellcheck disable=SC2016 # workflow expressions, matched literally
  {
    grep -qF "knowledge: needs: scope if: needs.scope.outputs.full != 'true'" <<< "$flat" ||
      fail "the condition of knowledge changed; update ci-ok.sh"
    grep -qF "name: \${{ matrix.os }} \${{ matrix.shard }} (\${{ needs.scope.outputs.suite }}) needs: scope if: needs.scope.outputs.full == 'true' && needs.scope.outputs.reuse != 'true' runs-on:" <<< "$flat" ||
      fail "the condition of test changed; update ci-ok.sh"
    grep -qF "if: >- needs.scope.outputs.full == 'true' && needs.scope.outputs.windows == 'true' && needs.scope.outputs.reuse != 'true' runs-on: windows-latest" <<< "$flat" ||
      fail "the condition of test-windows changed; update ci-ok.sh"
    grep -qF "name: windows-latest smoke (install.ps1) needs: scope if: needs.scope.outputs.full == 'true' && needs.scope.outputs.reuse != 'true' runs-on:" <<< "$flat" ||
      fail "the condition of smoke-windows changed; update ci-ok.sh"
    grep -qF "name: ts \${{ matrix.os }} \${{ matrix.shard }} needs: scope if: needs.scope.outputs.full == 'true' && needs.scope.outputs.reuse != 'true' runs-on:" <<< "$flat" ||
      fail "the condition of ts changed; update ci-ok.sh"
    grep -qF "ts-checks: needs: scope if: needs.scope.outputs.full == 'true' && needs.scope.outputs.reuse != 'true' runs-on:" <<< "$flat" ||
      fail "the condition of ts-checks changed; update ci-ok.sh"
    grep -qF "name: rollback (\${{ matrix.os }}) needs: scope if: needs.scope.outputs.full == 'true' && needs.scope.outputs.reuse != 'true' runs-on:" <<< "$flat" ||
      fail "the condition of rollback changed; update ci-ok.sh"
    grep -qF "changelog: if: github.event_name == 'pull_request'" <<< "$flat" ||
      fail "the condition of changelog changed; update ci-ok.sh"
    grep -qF "&& github.event_name == 'pull_request' && github.base_ref == 'main' && (startsWith(github.head_ref, 'epic/') || startsWith(github.head_ref, 'finish/'))" <<< "$flat" ||
      fail "the condition of epic-pr changed; update ci-ok.sh"
  }
}

# A run of the tests the change reaches needs the same jobs as a run of the
# whole suite (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches).
test_ci_ok_passes_a_selected_run_like_a_full_one() {
  CO_SUITE=selected co_full_push
  assert_eq 0 "$RC" "$OUT"
  CO_SUITE=selected co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
}

test_ci_ok_fails_when_the_suite_does_not_fit_the_scope() {
  CO_SUITE=none co_full_push
  assert_eq 1 "$RC"
  assert_contains "$OUT" "does not fit full=true"
  CO_SUITE=selected co_run false false pull_request main x \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC"
}

# A push to an epic branch skips the Windows shards like a pull request does
# (ci-windows.sh),
# so scope may say windows=false there. The verdict follows scope's answer, not
# the event: the shards are then decided-skipped and the run passes, and when
# scope asked for them a skip is still a failure.
test_ci_ok_passes_an_epic_push_that_skips_the_windows_shards() {
  CO_REF=epic/profile-layers co_run true false push "" "" \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_fails_an_epic_push_whose_windows_shards_were_asked_for_and_skipped() {
  CO_REF=epic/profile-layers co_run true true push "" "" \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "'test-windows' was skipped"
}

# The second line of defence: scope's `windows` answer alone must not excuse
# the shards where nothing may decide them away. Main's push, the nightly run
# and a dispatch run every platform, so `windows=false` there is refused even
# though test-windows ended skipped.
test_ci_ok_refuses_windows_decided_away_outside_a_pull_request_and_an_epic_push() {
  local ev ref
  for pair in push:main push:feature schedule:main workflow_dispatch:main; do
    ev=${pair%%:*}
    ref=${pair#*:}
    CO_REF=$ref co_run true false "$ev" "" "" \
      scope=success knowledge=skipped test=success test-windows=skipped \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair: $OUT"
    assert_contains "$OUT" "only a pull request or a push to an epic branch may"
  done
}

# A pull request into a base ci-untested-base.sh lists is light with the suite
# skipped, and that is a decided skip (ci-ok.sh reads only the scope).
test_ci_ok_passes_a_light_pull_request_into_an_untested_base() {
  co_run false false pull_request epic/stack-migration task/some-step \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

# `os-adapters` is never decided away: a skip is undecided, on a full push and
# on a light pull request into an epic branch alike.
test_ci_ok_fails_when_the_os_adapter_tests_were_skipped() {
  CO_OSA=skipped co_full_push
  assert_eq 1 "$RC" "a skipped os-adapters job must not read as a pass"
  assert_contains "$OUT" "'os-adapters' was skipped"
  CO_OSA=skipped co_run false false pull_request epic/stack-migration task/some-step \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "skipped on a light pull request into the epic"
  assert_contains "$OUT" "'os-adapters' was skipped"
}

test_ci_ok_fails_when_the_os_adapter_tests_failed() {
  CO_OSA=failure co_full_push
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "'os-adapters' ended as 'failure'"
}

test_ci_ok_passes_a_light_epic_pull_request_where_the_os_adapter_tests_ran() {
  co_run false false pull_request epic/stack-migration task/some-step \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped os-adapters=success
  assert_eq 0 "$RC" "$OUT"
}

# The TypeScript suite proves Windows (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own): a full
# run that leaves the bash shards off Windows still needs every `ts` share, Windows ones included, the checks and
# the rollback proof; a light run skips all three.
test_ci_ok_requires_the_typescript_jobs_whenever_the_suite_runs() {
  CO_TS=skipped co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "skipped TypeScript jobs on a full pull request must not read as a pass"
  assert_contains "$OUT" "'ts' was skipped"
  assert_contains "$OUT" "'ts-checks' was skipped"
  assert_contains "$OUT" "'rollback' was skipped"
  co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped ts=success ts-checks=success rollback=success
  assert_eq 0 "$RC" "$OUT"
  co_run false false pull_request epic/stack-migration task/some-step \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped ts=skipped ts-checks=skipped rollback=skipped
  assert_eq 0 "$RC" "$OUT"
  CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped ts=skipped ts-checks=skipped rollback=skipped
  assert_eq 0 "$RC" "a reused push skips the TypeScript jobs with the suite: $OUT"
}

test_ci_ok_fails_when_a_typescript_job_failed() {
  local job
  for job in ts ts-checks rollback; do
    co_run true true push "" "" \
      scope=success knowledge=skipped test=success test-windows=success \
      smoke-windows=success changelog=skipped epic-pr=skipped "$job=failure"
    assert_eq 1 "$RC" "$job failed"
    assert_contains "$OUT" "'$job' ended as 'failure'"
  done
}
