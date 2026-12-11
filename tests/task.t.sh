# What of `jig task` (scripts/lib/task.sh, common.sh) is tested in bash. The command itself is the
# TypeScript port's (next/ts/src/core/task/): its bash tests left this file with the port, whose own
# tests are next/ts/test/task-*.test.ts (tasks bash-tests-to-ts, -2, -3). What stays are two library
# functions of the bash fallback, which leave with the bash libraries (task delete-bash): the UTC
# helpers of common.sh and the state reader's snapshot of task.sh.
# shellcheck shell=bash

task_setup() {
  fixture_jig_repo
}

test_jig_utc_from_epoch_and_file_mtime() {
  task_setup
  # Expanded by the inner bash, not here.
  # shellcheck disable=SC2016
  local lib='. "$JIG_HOME/scripts/lib/common.sh"; '
  run bash -c "$lib"'jig_utc_from_epoch 0; jig_utc_from_epoch 1577934245'
  assert_eq 0 "$RC"
  assert_eq "$(printf '1970-01-01T00:00:00Z\n2020-01-02T03:04:05Z')" "$OUT"
  run bash -c "$lib"'jig_utc_from_epoch ""'
  assert_eq 1 "$RC"
  run bash -c "$lib"'jig_utc_from_epoch 12a'
  assert_eq 1 "$RC"
  # GNU's `-r` reads a file: a file named after the seconds must not win.
  TZ=UTC touch -t 200001010000.00 1577934245
  run bash -c "$lib"'jig_utc_from_epoch 1577934245'
  assert_eq '2020-01-02T03:04:05Z' "$OUT"
  printf x > f
  TZ=UTC touch -t 202001020304.05 f
  run bash -c "$lib"'jig_file_mtime f'
  assert_eq 0 "$RC"
  assert_eq 1577934245 "$OUT"
  run bash -c "$lib"'jig_file_mtime no-such-file'
  assert_eq 1 "$RC"
}

# _ts_lib <script>: runs <script> in a shell that sourced the bash libraries of a task, in the project.
_ts_lib() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"; . "$JIG_LIB/task.sh"
    JIG_PROJECT=$(pwd -P)
    eval "$1"
  ' _ "$1"
}

test_task_state_snapshot_sees_a_write_made_after_it_was_loaded() {
  task_setup
  fixture_task snap "" active "class:T1"
  local got
  # shellcheck disable=SC2016 # the script expands in _ts_lib's shell
  got=$(_ts_lib '
    dir="$JIG_PROJECT/.ai/workspace/tasks/snap"
    jig_read_snapshot_begin
    task_state_var v snap status; printf "%s\n" "$v"
    _task_rewrite_state "$dir" status ready
    task_state_var v snap status; printf "%s\n" "$v"
    _task_rewrite_state_remove "$dir" class
    task_state_var v snap class; printf "[%s] %s\n" "$v" "$_JIG_TS_FOUND"
    jig_read_snapshot_end
    task_state_get snap status
  ')
  assert_eq "$(printf 'active\nready\n[] 0\nready')" "$got"
}
