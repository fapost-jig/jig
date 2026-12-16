# shellcheck shell=bash
# Tests for `.github/scripts/ci-untested-base.sh`: which pull requests run no
# test suite because their base branch is tested another way.

cub_run() {
  run "$JIG_HOME/.github/scripts/ci-untested-base.sh" "$@"
}

# cub_run_listing <list> <args...> — as cub_run, with the untested bases
# replaced by <list> (the built-in list is empty today).
cub_run_listing() {
  local list="$1"
  shift
  CI_UNTESTED_BASES="$list" cub_run "$@"
}

test_ci_untested_base_a_pull_request_into_a_listed_base_skips() {
  cub_run_listing epic/x-migration pull_request epic/x-migration
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (pull requests into epic/x-migration run no tests"
}

test_ci_untested_base_the_built_in_list_is_empty_so_the_old_migration_epic_is_tested() {
  cub_run pull_request epic/stack-migration
  assert_eq 0 "$RC"
  assert_contains "$OUT" "test (pull_request into epic/stack-migration runs what its scope needs)"
}

test_ci_untested_base_an_empty_list_never_matches() {
  cub_run_listing "" pull_request main
  assert_contains "$OUT" "test (pull_request into main"
  cub_run_listing "" pull_request ""
  assert_contains "$OUT" "test (pull_request into - runs"
}

test_ci_untested_base_a_pull_request_into_main_is_tested() {
  cub_run pull_request main
  assert_eq 0 "$RC"
  assert_contains "$OUT" "test (pull_request into main runs what its scope needs)"
}

test_ci_untested_base_another_epic_is_tested() {
  cub_run pull_request epic/x
  assert_contains "$OUT" "test (pull_request into epic/x"
}

test_ci_untested_base_names_are_compared_whole() {
  cub_run_listing epic/x-migration pull_request epic/x-migration-2
  assert_contains "$OUT" "test (pull_request into epic/x-migration-2"
  cub_run_listing epic/x-migration pull_request epic/x
  assert_contains "$OUT" "test (pull_request into epic/x "
  cub_run_listing epic/x-migration pull_request epic/x-migration/sub
  assert_contains "$OUT" "test (pull_request into epic/x-migration/sub"
}

test_ci_untested_base_other_events_are_tested_whatever_the_base() {
  local event
  for event in push workflow_dispatch schedule; do
    cub_run_listing epic/x-migration "$event" epic/x-migration
    assert_eq 0 "$RC"
    assert_contains "$OUT" "test ($event into epic/x-migration runs what its scope needs)"
  done
  cub_run workflow_dispatch
  assert_contains "$OUT" "test (workflow_dispatch into - runs"
}

test_ci_untested_base_refuses_a_call_without_an_event() {
  cub_run
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
}
