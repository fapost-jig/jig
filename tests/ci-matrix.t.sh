# Tests for `.github/scripts/ci-matrix.sh`
# (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches): how many
# shares each platform's test job runs in. shellcheck shell=bash
#
# Every test builds a small tests/ directory of its own and runs the script
# there, as the `scope` job runs it in the root of the checkout. Helpers are
# prefixed cm_.

# cm_suite <n> — tests/a.t.sh with <n> tests and tests/b.t.sh with one.
cm_suite() {
  local i=1
  mkdir -p tests durations
  : > tests/a.t.sh
  while [ "$i" -le "$1" ]; do
    printf 'test_a_%s() { :; }\n' "$i" >> tests/a.t.sh
    i=$((i + 1))
  done
  printf 'test_b_one() {\n  :\n}\nfunction test_b_two {\n  :\n}\n' > tests/b.t.sh
}

cm_run() {
  run "$JIG_HOME/.github/scripts/ci-matrix.sh" "$@"
}

# cm_count <os> — how many shares OUT gives <os> (ubuntu-latest, macos-latest
# or windows).
cm_count() {
  local line
  case "$1" in
    windows)
      line=$(printf '%s\n' "$OUT" | sed -n 's/^matrix_windows=//p')
      printf '%s\n' "$line" | tr ',' '\n' | grep -c '/'
      ;;
    *)
      line=$(printf '%s\n' "$OUT" | sed -n 's/^matrix_unix=//p')
      printf '%s\n' "$line" | tr '}' '\n' | grep -c "\"os\":\"$1\""
      ;;
  esac
}

test_ci_matrix_a_small_selection_gets_one_share_each() {
  cm_suite 3
  printf 'b::\n' > filters
  cm_run selected filters durations
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'matrix_unix={"include":[{"os":"ubuntu-latest","shard":"1/1"},{"os":"macos-latest","shard":"1/1"}]}'
  assert_contains "$OUT" 'matrix_windows={"shard":["1/1"]}'
  assert_contains "$OUT" "linux: 2 tests (0 timed)"
}

test_ci_matrix_the_whole_suite_reaches_each_platform_ceiling() {
  cm_suite 4000
  cm_run all /dev/null durations
  assert_eq 0 "$RC"
  assert_eq 4 "$(cm_count ubuntu-latest)"
  assert_eq 1 "$(cm_count macos-latest)"
  assert_eq 3 "$(cm_count windows)"
}

test_ci_matrix_shares_are_numbered_one_to_n_with_one_n() {
  cm_suite 4000
  cm_run all /dev/null durations
  assert_contains "$OUT" '{"os":"ubuntu-latest","shard":"1/4"},{"os":"ubuntu-latest","shard":"2/4"},{"os":"ubuntu-latest","shard":"3/4"},{"os":"ubuntu-latest","shard":"4/4"}'
  assert_contains "$OUT" '"1/3","2/3","3/3"'
}

test_ci_matrix_the_durations_table_decides_the_count() {
  cm_suite 20
  printf 'a::\n' > filters
  # 20 tests of 300 s on Linux: 6000 s at 4 workers is 1500 s, five shares
  # of 360 s capped at four. A table in the report form, with garbage rows.
  : > durations/linux.tsv
  i=1
  while [ "$i" -le 20 ]; do
    printf '0\t300\ta::test_a_%s\n' "$i" >> durations/linux.tsv
    i=$((i + 1))
  done
  printf 'garbage\nx\tnot-a-number\ta::test_a_1\n' >> durations/linux.tsv
  cm_run selected filters durations
  assert_eq 0 "$RC"
  assert_eq 4 "$(cm_count ubuntu-latest)"
  assert_contains "$OUT" "linux: 20 tests (20 timed)"
  # macOS has no table: 20 tests at the average are one share.
  assert_eq 1 "$(cm_count macos-latest)"
}

test_ci_matrix_refuses_what_it_cannot_plan() {
  cm_suite 3
  cm_run selected /nonexistent durations
  assert_eq 2 "$RC"
  # A selection it cannot read tests for is one share each, not a refusal:
  # tests/run.sh decides what the filters select.
  printf 'nothing-matches::\n' > filters
  cm_run selected filters durations
  assert_eq 0 "$RC"
  assert_contains "$OUT" "one share each"
  assert_contains "$OUT" 'matrix_windows={"shard":["1/1"]}'
  cm_run partial filters durations
  assert_eq 2 "$RC"
  cm_run all /dev/null
  assert_eq 2 "$RC"
  cm_run all /dev/null durations pull_request true true extra
  assert_eq 2 "$RC"
}

# The 2026-11-25 amendment of adr-20261110: a pull request that runs the whole
# suite runs it on Linux alone; selected tests, and every other event, keep
# macOS.
test_ci_matrix_a_pull_request_runs_the_whole_suite_on_linux_only() {
  cm_suite 4000
  cm_run all /dev/null durations pull_request
  assert_eq 0 "$RC"
  assert_eq 4 "$(cm_count ubuntu-latest)"
  assert_eq 0 "$(cm_count macos-latest)"
  assert_contains "$OUT" 'matrix_unix={"include":[{"os":"ubuntu-latest","shard":"1/4"}'
  assert_not_contains "$OUT" macos-latest
  # Windows is not this script's to drop: the list is still printed.
  assert_eq 3 "$(cm_count windows)"
}

# A pull request that runs every platform is a release, and the push to main
# that merges it reuses its run only when the run has a macOS share.
test_ci_matrix_a_pull_request_that_runs_every_platform_keeps_macos() {
  cm_suite 4000
  cm_run all /dev/null durations pull_request true
  assert_eq 0 "$RC"
  assert_eq 4 "$(cm_count ubuntu-latest)"
  assert_eq 1 "$(cm_count macos-latest)"
  assert_eq 3 "$(cm_count windows)"
  cm_run all /dev/null durations pull_request false
  assert_eq 0 "$RC"
  assert_eq 0 "$(cm_count macos-latest)"
  assert_not_contains "$OUT" macos-latest
}

# On Intel: GitHub had no arm64 macOS runner for hours, and the share was
# cancelled unstarted (amendment of 2026-12-22 to adr-20261217).
test_ci_matrix_a_pull_request_runs_selected_tests_on_an_intel_mac() {
  cm_suite 3
  printf 'b::\n' > filters
  cm_run selected filters durations pull_request
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'matrix_unix={"include":[{"os":"ubuntu-latest","shard":"1/1"},{"os":"macos-15-intel","shard":"1/1"}]}'
  cm_run selected filters durations pull_request false
  assert_eq 0 "$RC"
  assert_eq 1 "$(cm_count macos-15-intel)"
  assert_eq 0 "$(cm_count macos-latest)"
}

# ci-reuse.sh counts a macOS share by the name macos-latest, and main is where
# the suite runs on arm64.
test_ci_matrix_a_release_and_every_other_event_keep_the_arm64_mac() {
  local ev
  cm_suite 3
  printf 'b::\n' > filters
  cm_run selected filters durations pull_request true
  assert_eq 0 "$RC"
  assert_eq 1 "$(cm_count macos-latest)"
  for ev in push schedule workflow_dispatch; do
    cm_run selected filters durations "$ev"
    assert_eq 0 "$RC"
    assert_eq 1 "$(cm_count macos-latest)"
    assert_eq 0 "$(cm_count macos-15-intel)"
  done
}

test_ci_matrix_other_events_keep_macos_for_the_whole_suite() {
  local ev
  cm_suite 4000
  for ev in push schedule workflow_dispatch; do
    cm_run all /dev/null durations "$ev"
    assert_eq 0 "$RC"
    assert_eq 1 "$(cm_count macos-latest)"
  done
}

test_ci_matrix_reads_test_names_as_the_runner_discovers_them() {
  cm_suite 2
  cm_run all /dev/null durations
  # Two in a.t.sh and both forms in b.t.sh.
  assert_contains "$OUT" "linux: 4 tests"
}

# Which run asks for macOS is ci-macos.sh's answer; Linux and Windows keep their shares.
test_ci_matrix_a_run_that_asks_for_no_macos_has_no_macos_share() {
  local args with
  cm_suite 3
  printf 'b::\n' > filters
  for args in "selected filters durations pull_request false" "all /dev/null durations push true"; do
    # shellcheck disable=SC2086 # words on purpose
    cm_run $args true
    with="$(cm_count ubuntu-latest) $(cm_count windows)"
    assert_contains "$OUT" '"os":"macos-' "$args"
    # shellcheck disable=SC2086
    cm_run $args false
    assert_eq 0 "$RC" "$args: $OUT"
    case "$OUT" in *'"os":"macos-'*) fail "$args: a macOS share is still there: $OUT" ;; esac
    assert_eq "$with" "$(cm_count ubuntu-latest) $(cm_count windows)" "$args"
  done
}
