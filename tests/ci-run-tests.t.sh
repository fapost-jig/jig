# Tests for `.github/scripts/ci-run-tests.sh`, the Tests step of the test jobs
# (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches): it hands
# tests/run.sh the plan's filters and this platform's durations, and asks for
# the report. shellcheck shell=bash
#
# tests/run.sh is a stub here that prints its arguments and the variables it
# was given; each test works in its own directory as the job works in the
# checkout.

crt_setup() {
  mkdir -p tests temp/plan/durations
  cat > tests/run.sh <<'STUB'
#!/usr/bin/env bash
printf 'args:%s\n' "$*"
printf 'durations:%s\n' "${JIG_TEST_DURATIONS:-}"
printf 'report:%s\n' "${JIG_TEST_REPORT:-}"
printf 'shard:%s\n' "${JIG_TEST_SHARD:-}"
printf 'skip:%s\n' "${JIG_TEST_SKIP:-}"
exit "${STUB_RC:-0}"
STUB
  chmod +x tests/run.sh
}

# JIG_TEST_DURATIONS is emptied on the way in: a CI job that runs this file
# was itself handed its platform's table, and the script under test would
# pass that one on where the test's own plan holds none.
crt_run() {
  run env RUNNER_TEMP="$PWD/temp" RUNNER_OS="${CRT_OS:-Linux}" SUITE="$1" \
    JIG_TEST_SHARD=2/3 JIG_TEST_DURATIONS= JIG_TEST_SKIP="${CRT_SKIP:-}" "$JIG_HOME/.github/scripts/ci-run-tests.sh"
}

# crt_skip — the JIG_TEST_SKIP the stub was given.
crt_skip() {
  printf '%s\n' "$OUT" | sed -n 's/^skip://p'
}

test_ci_run_tests_runs_the_whole_suite_with_this_platforms_durations() {
  crt_setup
  printf '0\t3\ta::test_x\n' > temp/plan/durations/macos.tsv
  CRT_OS=macOS crt_run all
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "args:
"
  assert_contains "$OUT" "durations:$PWD/temp/plan/durations/macos.tsv"
  assert_contains "$OUT" "report:$PWD/temp/report/report.tsv"
  assert_contains "$OUT" "shard:2/3"
  assert_dir temp/report
}

test_ci_run_tests_passes_the_selected_filters() {
  crt_setup
  printf 'task::\nqueue::test_q\n\n' > temp/plan/filters
  crt_run selected
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "args:task:: queue::test_q"
  # No table for Linux: the runner divides by round-robin.
  assert_contains "$OUT" "durations:
"
}

test_ci_run_tests_skips_every_parity_file_on_windows_only() {
  crt_setup
  : > tests/parity-land-ts.t.sh
  : > tests/parity-init-ts.t.sh
  : > tests/parity-ports.t.sh
  : > tests/land.t.sh
  printf 'parity-land-ts::\nland::\n' > temp/plan/filters
  CRT_OS=Windows CRT_SKIP=repo-knowledge::test_k crt_run selected
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "args:parity-land-ts:: land::"
  assert_eq "repo-knowledge::test_k,parity-init-ts::,parity-land-ts::" "$(crt_skip)" "$OUT"
  CRT_OS=Windows crt_run all
  assert_eq "parity-init-ts::,parity-land-ts::" "$(crt_skip)" "$OUT"
  CRT_OS=Linux crt_run all
  assert_eq "" "$(crt_skip)" "$OUT"
  CRT_OS=macOS CRT_SKIP=x::test_y crt_run all
  assert_eq "x::test_y" "$(crt_skip)" "$OUT"
}

test_ci_run_tests_refuses_a_selection_without_filters() {
  crt_setup
  crt_run selected
  assert_eq 2 "$RC"
  assert_contains "$OUT" "a selected suite without filters"
  printf '\n\n' > temp/plan/filters
  crt_run selected
  assert_eq 2 "$RC"
  crt_run partial
  assert_eq 2 "$RC"
}

test_ci_run_tests_exits_as_the_runner_exits() {
  crt_setup
  STUB_RC=3 crt_run all
  assert_eq 3 "$RC"
}
