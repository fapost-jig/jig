# Tests for `.github/scripts/ci-ok.sh`, the verdict of the `ci-ok` job.
# shellcheck shell=bash
#
# The verdict must tell a skip that `scope` decided from a skip nobody decided:
# a job that had to run and came back `skipped` fails, a job that had no
# reason to run may be skipped. Both halves are tested, since a rule that only
# fails would refuse every light change.

# _co_exec <name=value>... <command> — env in the directory CO_DIR (default: here), where the script
# diffs the checkout.
_co_exec() {
  cd "${CO_DIR:-.}" || exit 1
  exec env "$@"
}

# co_run <full> <windows> <event> <base-ref> <head-ref> <job=result>... — run
# the script the way the `ci-ok` job does. CO_REUSE, when set, is scope's
# `reuse` output; CO_SUITE, when set, is its `suite` (else all or none, as
# `full` says); CO_TSP is its `ts_platforms` output and CO_OAP its
# `os_adapters_platforms` (both default `all`; an empty value is a missing answer); CO_TOO and CO_TOO_TESTS are
# its `ts_other_os` and `ts_other_os_tests` (default `none` and empty; CO_TOO_RES is the result of the
# `ts-other-os` job, default success); CO_MAC is its `macos` (default `true`) and CO_UNIX the shares of the shell suite
# (default one on Linux, and one on macOS when CO_MAC is `true`). A test of the `linux` answer on a pull request runs in a repository of its own
# (co_pr_repo), the checkout the job diffs. So does every full pull request that is not a release, whose
# test files ci-ok diffs too: unless a test names a repository (CO_DIR), it gets one that changes one file that
# is no test file, so that `none` is the right answer there.
co_run() {
  local full="$1" windows="$2" event="$3" base="$4" head="$5"
  shift 5
  # `os-adapters` runs on every event; unless a test sets it, it succeeded. The
  # TypeScript jobs (`ts`, `ts-checks`, `rollback`) run with `test`: unless a
  # test names them, they ended as `test` did (CO_TS, when set, overrides).
  if [ $# -gt 0 ]; then
    case " $* " in *" os-adapters="*) ;; *) set -- "$@" "os-adapters=${CO_OSA:-success}" ;; esac
    case " $* " in *" ts-other-os="*) ;; *) set -- "$@" "ts-other-os=${CO_TOO_RES:-success}" ;; esac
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
  local own_dir="${CO_DIR:-}"
  if [ -z "$own_dir" ] && [ "$full" = true ] && [ "$windows" != true ] && [ "${CO_REUSE:-}" != true ] && [ "$event" = pull_request ]; then
    if [ ! -d "$PWD/co_default_repo" ]; then co_pr_repo "$PWD/co_default_repo" docs/index.mdx; fi
    CO_DIR="$PWD/co_default_repo"
  fi
  local mac="${CO_MAC-true}" unix='{"include":[{"os":"ubuntu-latest","shard":"1/1"}]}'
  if [ "$mac" = true ]; then unix='{"include":[{"os":"ubuntu-latest","shard":"1/1"},{"os":"macos-latest","shard":"1/1"}]}'; fi
  run _co_exec MACOS="$mac" MATRIX_UNIX="${CO_UNIX-$unix}" FULL="$full" SUITE="$suite" WINDOWS="$windows" REUSE="${CO_REUSE:-}" EVENT="$event" \
    TS_PLATFORMS="${CO_TSP-all}" OS_ADAPTERS_PLATFORMS="${CO_OAP-all}" \
    TS_OTHER_OS="${CO_TOO-none}" TS_OTHER_OS_TESTS="${CO_TOO_TESTS:-}" \
    BASE_REF="$base" HEAD_REF="$head" \
    REF_NAME="${CO_REF:-}" "$JIG_HOME/.github/scripts/ci-ok.sh" "$@"
  CO_DIR="$own_dir"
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
    grep -qF "name: ts-other-os (\${{ matrix.os }}) needs: scope runs-on:" <<< "$flat" ||
      fail "ts-other-os gained an if: or lost its place after name and needs; ci-ok.sh expects it to run on every run"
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

# The TypeScript jobs run whenever the suite does (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own):
# a full run that leaves the bash shards off Windows still needs every `ts` share scope planned (on a pull request
# that is not a release, the Linux ones alone), the checks and the rollback proof; a light run skips all three.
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

# scope plans the platforms of `ts` (.github/scripts/ci-ts-matrix.sh); a pull request that is not a release gets
# Linux alone, and ci-ok must not let that answer pass anywhere else, or a release would be tagged on a run that
# never saw macOS or Windows (the amendment "a pull request runs `ts` on Linux alone" of
# adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).
test_ci_ok_passes_a_pull_request_that_ran_the_typescript_suite_on_linux_alone() {
  CO_TSP=linux co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_refuses_linux_alone_for_the_typescript_suite_outside_a_pull_request_that_is_not_a_release() {
  local pair ev ref win tw
  for pair in push:main push:epic/x schedule:main workflow_dispatch:main; do
    ev=${pair%%:*}
    ref=${pair#*:}
    # Only an epic push may have the Windows shards decided away, so the others say windows=true
    # and reach the TypeScript rule; an epic push does and reaches it too.
    win=true tw=success
    case "$ref" in epic/*) win=false tw=skipped ;; esac
    CO_TSP=linux CO_REF=$ref co_run true "$win" "$ev" "" "" \
      scope=success knowledge=skipped test=success "test-windows=$tw" \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair: $OUT"
    assert_contains "$OUT" "only a pull request that is not a release may"
  done
  # A release pull request (windows=true) runs every platform.
  CO_TSP=linux co_run true true pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "only a pull request that is not a release may"
}

# Whether a run asks for macOS is one answer (.github/scripts/ci-macos.sh). A pull request that is not a release and a
# push to main may go without; no other run may, the scheduled one, which they lean on, least of all.
test_ci_ok_lets_a_pull_request_and_a_push_to_main_alone_go_without_macos() {
  local pair ev ref win tw
  CO_MAC=false CO_TSP=linux-windows CO_OAP=linux-windows CO_REF=main co_run true true push "" "" \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  CO_MAC=false CO_TSP=linux CO_OAP=linux-windows co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  for pair in push:epic/x schedule:main workflow_dispatch:main; do
    ev=${pair%%:*}
    ref=${pair#*:}
    win=true tw=success
    case "$ref" in epic/*) win=false tw=skipped ;; esac
    CO_MAC=false CO_TSP=linux-windows CO_OAP=linux-windows CO_REF=$ref co_run true "$win" "$ev" "" "" \
      scope=success knowledge=skipped test=success "test-windows=$tw" \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair: $OUT"
    assert_contains "$OUT" "scope asked for no macOS runner on a $ev run"
  done
  # The push that merges a release pull request reuses its run, and tags.
  CO_MAC=false CO_TSP=linux-windows CO_OAP=linux-windows co_run true true pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope asked for no macOS runner on a release pull request"
}

# A job planned against the answer either waits for a runner nobody asked for, or tags a release without macOS.
test_ci_ok_refuses_a_plan_that_disagrees_with_the_macos_answer() {
  local mac tsp oap want
  while read -r mac tsp oap want; do
    CO_MAC=$mac CO_TSP=$tsp CO_OAP=$oap CO_REF=main co_run true true push "" "" \
      scope=success knowledge=skipped test=success test-windows=success \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "macos=$mac, ts on $tsp, os-adapters on $oap: $OUT"
    assert_contains "$OUT" "$want"
  done <<'EOT'
true linux-windows all TypeScript suite on 'linux-windows', but its macOS answer is 'true'
false all linux-windows TypeScript suite on 'all', but its macOS answer is 'false'
true all linux-windows os-adapters on 'linux-windows', but its macOS answer is 'true'
false linux-windows all os-adapters on 'all', but its macOS answer is 'false'
EOT
  CO_UNIX='{"include":[{"os":"ubuntu-latest","shard":"1/1"}]}' co_full_push
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope planned no macOS share of the shell suite"
  CO_UNIX='' co_full_push
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope published no shares of the shell suite"
  CO_UNIX='{"include":[{"os":"ubuntu-latest","shard":"1/1"},{"os":"macos-15-intel","shard":"1/1"}]}' \
    CO_MAC=false CO_TSP=linux CO_OAP=linux-windows co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope planned a macOS share of the shell suite"
  # A pull request's whole suite runs on Linux alone whatever the answer.
  CO_UNIX='{"include":[{"os":"ubuntu-latest","shard":"1/1"}]}' CO_TSP=linux co_run true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_refuses_a_missing_or_unknown_macos_answer_on_every_run() {
  local answer
  for answer in "" garbage; do
    CO_MAC=$answer co_full_push
    assert_eq 1 "$RC" "answer '$answer': $OUT"
    assert_contains "$OUT" "scope published no macOS answer ('$answer')"
    CO_MAC=$answer co_run false false pull_request main feature \
      scope=success knowledge=success test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=success epic-pr=skipped
    assert_eq 1 "$RC" "light, answer '$answer': $OUT"
  done
}

test_ci_ok_refuses_a_missing_or_unknown_typescript_platforms_answer_on_a_full_run() {
  local answer
  for answer in "" garbage; do
    CO_TSP=$answer co_run true true push "" "" \
      scope=success knowledge=skipped test=success test-windows=success \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "answer '$answer': $OUT"
    assert_contains "$OUT" "no TypeScript platforms answer"
  done
  # A light run runs no TypeScript suite: nothing to check.
  CO_TSP='' co_run false false pull_request main feature \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  # So does a reused push.
  CO_TSP='' CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

# co_pr_repo <dir> <path>... — a repository of a pull request's merge checkout: a base commit, and one commit
# on top of it that changes each <path> (none: an empty commit). cwd of the script is the checkout, so
# `git diff HEAD^1 HEAD` is the pull request's change.
co_pr_repo() {
  local dir="$1" path
  shift
  mkdir -p "$dir"
  (cd "$dir" && fixture_repo)
  # The workflow ci-os-adapters.sh compares at the base and at HEAD, the same in both.
  mkdir -p "$dir/.github/workflows"
  printf 'jobs:\n  os-adapters:\n    runs-on: ubuntu-latest\n  ts:\n    runs-on: ubuntu-latest\n' > "$dir/.github/workflows/ci.yml"
  for path in "$@"; do
    mkdir -p "$dir/$(dirname "$path")"
    printf 'one\n' > "$dir/$path"
  done
  (cd "$dir" && git add -A && git commit -q --allow-empty -m "base") || fail "could not commit the base of $dir"
  for path in "$@"; do printf 'two\n' >> "$dir/$path"; done
  (cd "$dir" && git add -A && git commit -q --allow-empty -m "the pull request") || fail "could not commit the pull request in $dir"
}

# co_in <dir> <args...> — co_run with <dir> as the checkout.
co_in() {
  CO_DIR="$1"
  shift
  co_run "$@"
  CO_DIR=
}

# co_oa_pr <dir> — a light pull request's run (os-adapters is the one thing under test) in <dir>.
co_oa_pr() {
  CO_OAP=linux co_in "$1" false false pull_request main feature \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
}

# scope plans `os-adapters` on Linux alone for a pull request that is not a release and leaves the OS layer
# alone (.github/scripts/ci-os-adapters.sh); ci-ok lets that answer through only then, against its own copy
# of the path list.
test_ci_ok_passes_linux_alone_for_os_adapters_on_a_pull_request_that_leaves_the_os_layer_alone() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" docs/index.mdx next/ts/src/cli/main.ts
  co_oa_pr "$repo"
  assert_eq 0 "$RC" "$OUT"
  # A full pull request too, with the TypeScript suite on Linux alone.
  CO_OAP=linux CO_TSP=linux co_in "$repo" true false pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=skipped \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
}

test_ci_ok_refuses_linux_alone_for_os_adapters_when_the_pull_request_changes_the_os_layer() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" docs/index.mdx next/ts/src/core/os/x.ts
  co_oa_pr "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope ran os-adapters on Linux alone, but the pull request changes next/ts/src/core/os/x.ts"
}

test_ci_ok_refuses_linux_alone_for_os_adapters_outside_a_pull_request_that_is_not_a_release() {
  local repo="$PWD/repo" pair ev ref
  co_pr_repo "$repo" docs/index.mdx
  for pair in push:main push:epic/x schedule:main workflow_dispatch:main; do
    ev=${pair%%:*}
    ref=${pair#*:}
    CO_OAP=linux CO_REF=$ref co_in "$repo" false false "$ev" "" "" \
      scope=success knowledge=success test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair: $OUT"
    assert_contains "$OUT" "scope ran os-adapters on Linux alone on a $ev run"
    assert_contains "$OUT" "only a pull request that is not a release may"
  done
  # A release pull request runs every platform.
  CO_OAP=linux co_in "$repo" true true pull_request main feature \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope ran os-adapters on Linux alone on a pull_request run"
}

test_ci_ok_refuses_a_missing_or_unknown_os_adapters_platforms_answer_on_every_run() {
  local answer
  for answer in "" garbage Linux; do
    CO_OAP=$answer co_run true true push "" "" \
      scope=success knowledge=skipped test=success test-windows=success \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "answer '$answer': $OUT"
    assert_contains "$OUT" "scope published no os-adapters platforms answer ('$answer')"
  done
  # A light run and a reused push run it too.
  CO_OAP='' co_run false false pull_request main feature \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  CO_OAP='' CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
}

test_ci_ok_refuses_linux_alone_for_os_adapters_when_it_cannot_tell_what_the_pull_request_changed() {
  local repo="$PWD/repo"
  # One commit and no parent: there is no HEAD^1 to diff against.
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo)
  co_oa_pr "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "cannot tell what the pull request changed"
  # Not even a repository.
  mkdir -p "$PWD/plain"
  export GIT_CEILING_DIRECTORIES="$PWD"
  co_oa_pr "$PWD/plain"
  unset GIT_CEILING_DIRECTORIES
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "cannot tell what the pull request changed"
}

# A failed scope is reported as that, before any answer it did not publish.
test_ci_ok_reports_a_failed_scope_before_its_missing_platform_answers() {
  CO_TSP='' CO_OAP='' co_run true true push "" "" \
    scope=failure knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC"
  assert_contains "$OUT" "scope ended as 'failure'"
}

# ci-os-adapters.sh and ci-ok.sh each hold the list of paths that make `os-adapters` run on every OS: a
# second copy on purpose. A path one takes for the OS layer and the other does not either runs macOS and Windows
# for nothing, or lets a change to the OS layer merge without them. Each sample is run through both.
test_ci_ok_and_ci_os_adapters_agree_on_which_paths_are_the_os_layer() {
  local repo="$PWD/repo" sample verdict_oa verdict_ok n=0
  for sample in next/ts/src/core/os/path.ts next/ts/src/core/os/a/b.ts next/ts/test/os/path.test.ts \
    next/ts/test/architecture.test.ts next/ts/package.json next/ts/package-lock.json .github/scripts/ci-os-adapters.sh \
    next/ts/src/cli/main.ts next/ts/src/core/osx/a.ts next/ts/test/other.test.ts next/ts/tools/package.json \
    package.json docs/index.mdx .github/scripts/ci-ok.sh "next/ts/src/core/os/é.ts"; do
    n=$((n + 1))
    rm -rf "$repo"
    co_pr_repo "$repo" "$sample"
    run bash -c 'cd "$1" && "$2/.github/scripts/ci-os-adapters.sh" pull_request false true "$(git rev-parse HEAD^1)"' _ "$repo" "$JIG_HOME"
    assert_eq 0 "$RC" "$sample: $OUT"
    case "$OUT" in *os_adapters_platforms=linux*) verdict_oa=linux ;; *) verdict_oa=all ;; esac
    co_oa_pr "$repo"
    case "$RC" in 0) verdict_ok=linux ;; *) verdict_ok=all ;; esac
    assert_eq "$verdict_oa" "$verdict_ok" "$sample: ci-os-adapters.sh says $verdict_oa, ci-ok.sh says $verdict_ok"
  done
  assert_eq 15 "$n"
}

# ci-ok's own copy reads every path a move touches, as ci-os-adapters.sh does: a file moved out of the OS
# layer is a change to it (review F3).
test_ci_ok_refuses_linux_alone_for_os_adapters_when_a_file_moves_out_of_the_os_layer() {
  local repo="$PWD/repo"
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo)
  mkdir -p "$repo/next/ts/src/core/os"
  printf 'one\ntwo\nthree\n' > "$repo/next/ts/src/core/os/path.ts"
  (cd "$repo" && git add -A && git commit -q -m "base")
  (cd "$repo" && git mv next/ts/src/core/os/path.ts next/ts/src/core/path.ts && git commit -q -m "the pull request")
  co_oa_pr "$repo"
  assert_eq 1 "$RC" "a move out of the OS layer must not pass on Linux alone: $OUT"
  assert_contains "$OUT" "changes next/ts/src/core/os/path.ts"
}

# ci-ok's own copy reads a path git would quote as it is named, as ci-os-adapters.sh does (review F4).
test_ci_ok_refuses_linux_alone_for_os_adapters_when_a_quoted_path_is_in_the_os_layer() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" "next/ts/src/core/os/é.ts"
  co_oa_pr "$repo"
  assert_eq 1 "$RC" "a non-ASCII path in the OS layer must not pass on Linux alone: $OUT"
  assert_contains "$OUT" "changes next/ts/src/core/os/"
}

# --- ts-other-os: the test files a pull request adds or changes, on macOS and Windows
# (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows; .github/scripts/ci-ts-other-os.sh) ---

# co_tr_pr <answer> <tests> <dir> [<windows>] — a full pull request's run in <dir>, where scope answered <answer> with the
# list <tests> for `ts-other-os`; <windows> true makes it a release.
co_tr_pr() {
  local tw=skipped
  if [ "${4:-false}" = true ]; then tw=success; fi
  CO_TOO="$1" CO_TOO_TESTS="$2" co_in "$3" true "${4:-false}" pull_request main feature \
    scope=success knowledge=skipped test=success "test-windows=$tw" \
    smoke-windows=success changelog=success epic-pr=skipped
}

# ts-other-os has no `if:`: every run has its legs, and a skip of any of them is nobody's decision.
test_ci_ok_requires_ts_other_os_on_every_run_and_fails_when_it_was_skipped_failed_or_cancelled() {
  local res
  for res in skipped failure cancelled; do
    CO_TOO_RES=$res co_full_push
    assert_eq 1 "$RC" "full push, ts-other-os $res: $OUT"
    assert_contains "$OUT" "'ts-other-os'"
    CO_TOO_RES=$res co_run false false pull_request main docs-branch \
      scope=success knowledge=success test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=success epic-pr=skipped
    assert_eq 1 "$RC" "light pull request, ts-other-os $res: $OUT"
    assert_contains "$OUT" "'ts-other-os'"
    CO_TOO_RES=$res CO_REUSE=true co_run true true push "" "" \
      scope=success knowledge=skipped test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "reused push, ts-other-os $res: $OUT"
  done
  assert_contains "$OUT" "'ts-other-os'"
  co_run true true push "" "" \
    scope=success knowledge=skipped test=success test-windows=success \
    smoke-windows=success changelog=skipped epic-pr=skipped ts-other-os=skipped
  assert_contains "$OUT" "'ts-other-os' was skipped, but the scope required it to run"
}

test_ci_ok_passes_a_pull_request_that_changes_test_files_when_scope_planned_them_for_macos_and_windows() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" next/ts/test/b.test.ts next/ts/test/os/a.test.ts next/ts/test/helpers.ts docs/index.mdx
  co_tr_pr macos-windows "test/b.test.ts test/os/a.test.ts" "$repo"
  assert_eq 0 "$RC" "$OUT"
  # Without macOS they run on Windows, and nothing less.
  CO_MAC=false CO_TSP=linux CO_OAP=linux-windows co_tr_pr windows "test/b.test.ts test/os/a.test.ts" "$repo"
  assert_eq 0 "$RC" "$OUT"
  CO_MAC=false CO_TSP=linux CO_OAP=linux-windows co_tr_pr none "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "call for 'windows'"
  # A pull request that changes none of them runs only the stub leg.
  rm -rf "$repo"
  co_pr_repo "$repo" next/ts/test/helpers.ts next/ts/rollback/rollback.test.ts docs/index.mdx
  co_tr_pr none "" "$repo"
  assert_eq 0 "$RC" "$OUT"
}

# The fail-open case: scope says there is nothing to run, and the pull request changes a test file.
test_ci_ok_refuses_none_for_ts_other_os_when_the_pull_request_changes_a_test_file() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" next/ts/test/b.test.ts docs/index.mdx
  co_tr_pr none "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope answered ts-other-os 'none' but the pull request's test files call for 'macos-windows' (test/b.test.ts)"
}

test_ci_ok_refuses_a_ts_other_os_answer_for_a_pull_request_with_no_test_file() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" next/ts/test/helpers.ts docs/index.mdx
  co_tr_pr macos-windows "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "call for 'none'"
  co_tr_pr macos-windows "test/helpers.test.ts" "$repo"
  assert_eq 1 "$RC" "$OUT"
  co_tr_pr none "test/helpers.test.ts" "$repo"
  assert_eq 1 "$RC" "$OUT"
}

test_ci_ok_refuses_a_ts_other_os_list_that_differs_from_the_pull_requests_test_files() {
  local repo="$PWD/repo" tests
  co_pr_repo "$repo" next/ts/test/b.test.ts next/ts/test/os/a.test.ts docs/index.mdx
  for tests in "" "test/b.test.ts" "test/os/a.test.ts test/b.test.ts" "test/b.test.ts test/os/a.test.ts test/c.test.ts" \
    "next/ts/test/b.test.ts next/ts/test/os/a.test.ts" "test/b.test.ts  test/os/a.test.ts" "test/b.test.ts test/os/a.test.ts "; do
    co_tr_pr macos-windows "$tests" "$repo"
    assert_eq 1 "$RC" "list '$tests': $OUT"
    assert_contains "$OUT" "scope listed '$tests' for ts-other-os"
  done
}

# A deleted test file is not run, and a renamed one is run under its new path, as in ci-ts-other-os.sh.
test_ci_ok_counts_a_renamed_test_file_under_its_new_path_and_a_deleted_one_not_at_all() {
  local repo="$PWD/repo"
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo)
  mkdir -p "$repo/next/ts/test"
  printf 'one\ntwo\nthree\n' > "$repo/next/ts/test/old.test.ts"
  printf 'x\n' > "$repo/next/ts/test/gone.test.ts"
  (cd "$repo" && git add -A && git commit -q -m "base")
  (cd "$repo" && git mv next/ts/test/old.test.ts next/ts/test/new.test.ts && git rm -q next/ts/test/gone.test.ts && git commit -q -m "the pull request")
  co_tr_pr macos-windows "test/new.test.ts" "$repo"
  assert_eq 0 "$RC" "$OUT"
  co_tr_pr none "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  # Only the deletion: nothing to run.
  (cd "$repo" && git reset -q --hard HEAD^ && git rm -q next/ts/test/gone.test.ts && git commit -q -m "delete")
  co_tr_pr none "" "$repo"
  assert_eq 0 "$RC" "$OUT"
}

# A light run runs no tests, so a pull request that changes a test file asks for nothing on macOS and Windows; and
# ci-ok does not diff it.
test_ci_ok_passes_none_for_ts_other_os_on_a_light_pull_request_that_changes_a_test_file() {
  local repo="$PWD/repo"
  co_pr_repo "$repo" next/ts/test/b.test.ts
  CO_TOO=none co_in "$repo" false false pull_request main docs-branch \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 0 "$RC" "$OUT"
  CO_TOO=macos-windows CO_TOO_TESTS="test/b.test.ts" co_in "$repo" false false pull_request main docs-branch \
    scope=success knowledge=success test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=success epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "only a full pull request that is not a release may"
}

test_ci_ok_refuses_macos_and_windows_for_ts_other_os_on_a_release_pull_request_and_on_every_other_event() {
  local repo="$PWD/repo" pair ev ref win tw
  co_pr_repo "$repo" next/ts/test/b.test.ts
  # A release pull request runs the whole suite on every platform already.
  co_tr_pr macos-windows "test/b.test.ts" "$repo" true
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "scope asked ts-other-os for 'macos-windows' (test/b.test.ts) on a pull_request run"
  co_tr_pr none "" "$repo" true
  assert_eq 0 "$RC" "$OUT"
  for pair in push:main push:epic/x schedule:main workflow_dispatch:main; do
    ev=${pair%%:*}
    ref=${pair#*:}
    win=true tw=success
    case "$ref" in epic/*) win=false tw=skipped ;; esac
    CO_TOO=macos-windows CO_TOO_TESTS="test/b.test.ts" CO_REF=$ref co_run true "$win" "$ev" "" "" \
      scope=success knowledge=skipped test=success "test-windows=$tw" \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair: $OUT"
    assert_contains "$OUT" "scope asked ts-other-os for"
    # An empty list is no way around it: the answer alone is the platforms.
    CO_TOO=macos-windows CO_REF=$ref co_run true "$win" "$ev" "" "" \
      scope=success knowledge=skipped test=success "test-windows=$tw" \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair, no list: $OUT"
    CO_TOO=none CO_TOO_TESTS="test/b.test.ts" CO_REF=$ref co_run true "$win" "$ev" "" "" \
      scope=success knowledge=skipped test=success "test-windows=$tw" \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "$pair, a list and none: $OUT"
  done
  # A reused push runs only the stub leg, and says none.
  CO_TOO=macos-windows CO_REUSE=true co_run true true push "" "" \
    scope=success knowledge=skipped test=skipped test-windows=skipped \
    smoke-windows=skipped changelog=skipped epic-pr=skipped
  assert_eq 1 "$RC" "$OUT"
}

test_ci_ok_refuses_a_missing_or_unknown_ts_other_os_answer_on_every_run() {
  local answer repo="$PWD/repo"
  co_pr_repo "$repo" docs/index.mdx
  for answer in "" garbage macos Macos-Windows linux; do
    CO_TOO=$answer co_run true true push "" "" \
      scope=success knowledge=skipped test=success test-windows=success \
      smoke-windows=success changelog=skipped epic-pr=skipped
    assert_eq 1 "$RC" "answer '$answer': $OUT"
    assert_contains "$OUT" "scope published no ts-other-os answer ('$answer')"
    CO_TOO=$answer co_run false false pull_request main feature \
      scope=success knowledge=success test=skipped test-windows=skipped \
      smoke-windows=skipped changelog=success epic-pr=skipped
    assert_eq 1 "$RC" "light, answer '$answer': $OUT"
    CO_TOO=$answer co_tr_pr "$answer" "" "$repo"
    assert_eq 1 "$RC" "pull request, answer '$answer': $OUT"
    assert_contains "$OUT" "scope published no ts-other-os answer ('$answer')"
  done
}

test_ci_ok_refuses_a_ts_other_os_answer_it_cannot_check_against_the_pull_requests_diff() {
  local repo="$PWD/repo"
  # One commit and no parent: there is no HEAD^1 to diff against.
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo)
  co_tr_pr none "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "cannot tell what the pull request changed"
}

# A test path git prints in C quotes, or one with a character the job could not pass on, fails here as scope's
# script fails there.
test_ci_ok_refuses_a_test_path_it_cannot_read() {
  local repo="$PWD/repo" name
  for name in "next/ts/test/a b.test.ts" "next/ts/test/é.test.ts" "next/ts/test/it's.test.ts"; do
    rm -rf "$repo"
    co_pr_repo "$repo" "$name"
    co_tr_pr none "" "$repo"
    assert_eq 1 "$RC" "$name: $OUT"
    assert_contains "$OUT" "outside [A-Za-z0-9._/-]"
  done
  skip_unless_control_char_names
  name=$(printf 'next/ts/test/a\tb.test.ts')
  rm -rf "$repo"
  co_pr_repo "$repo" "$name"
  case "$(git -C "$repo" -c core.quotePath=false diff --no-renames --name-only HEAD^ HEAD)" in
    \"*) ;;
    *) skip "git does not print the planted name in C quotes here" ;;
  esac
  co_tr_pr none "" "$repo"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "C quotes"
}

# ci-ts-other-os.sh and ci-ok.sh each hold the rule for which paths are test files: a second copy on purpose.
# A path one runs on macOS and Windows and the other does not either runs a file nobody asked for, or lets a test
# file merge without the other platforms. Each sample is run through both: the script's answer is the one
# ci-ok accepts, and where the script refuses a path ci-ok refuses it too.
test_ci_ok_and_ci_ts_other_os_agree_on_which_paths_are_test_files() {
  local repo="$PWD/repo" sample answer tests n=0
  for sample in next/ts/test/a.test.ts next/ts/test/os/b.test.ts next/ts/test/deep/er/c.test.ts next/ts/test/helpers.ts \
    next/ts/rollback/rollback.test.ts next/ts/src/cli/main.ts docs/index.mdx next/ts/test/a.test.ts.bak next/ts/test/a.test.tsx \
    next/ts/tools/x.test.ts test/a.test.ts next/ts/test/data/x.json "next/ts/test/dir with space/data.txt" \
    "next/ts/test/a b.test.ts" "next/ts/test/é.test.ts"; do
    n=$((n + 1))
    rm -rf "$repo"
    co_pr_repo "$repo" "$sample"
    run bash -c 'cd "$1" && "$2/.github/scripts/ci-ts-other-os.sh" pull_request true false true "$(git rev-parse HEAD^1)"' _ "$repo" "$JIG_HOME"
    case "$RC" in
      0)
        answer=$(printf '%s\n' "$OUT" | sed -n 's/^ts_other_os=//p')
        tests=$(printf '%s\n' "$OUT" | sed -n 's/^ts_other_os_tests=//p')
        co_tr_pr "$answer" "$tests" "$repo"
        assert_eq 0 "$RC" "$sample: ci-ts-other-os.sh says '$answer' ($tests), ci-ok.sh refuses: $OUT"
        ;;
      *)
        co_tr_pr none "" "$repo"
        assert_eq 1 "$RC" "$sample: ci-ts-other-os.sh refuses the path, ci-ok.sh accepts it: $OUT"
        ;;
    esac
  done
  assert_eq 15 "$n"
}
