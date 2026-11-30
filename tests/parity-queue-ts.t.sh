# Tests that the TypeScript port of `jig queue` (next/ts, task port-queue-read) gives the same answer as
# the bash jig for every recorded `jig queue` call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md), as tests/parity-context-ts.t.sh does for `jig context`: the bash tests that
# call `jig queue` run under `JIG_RECORD` (a nested tests/run.sh of this release copy, one job, in the C
# locale), the recording is kept under a key of the bash sources (tests/lib/parity-cache.sh), and the
# recorded `queue` calls are replayed on the port from the checkout's sources
# (`$ROOT/scripts/jig-next-ts`). Every subcommand is replayed: reads and writes alike.
#
# A share is every fourth test of tests/queue.t.sh, by its place in the file; the tests of other files
# that call `jig queue list` or `jig queue next` are a share of their own, listed below. Their other
# `jig queue` calls (writes that set a test up) are replayed too.
#
# Intended differences are in tests/parity/intended.tsv (port `ts`, or `*`), each with its reason; the
# port does not redraw the status page after a write. Node 22.18 or later is needed.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The tests outside tests/queue.t.sh that call `jig queue list` or `jig queue next`.
_PQT_OTHERS="checkout::test_checkout_close_with_revision_from_a_session_lands_and_takes_nothing
checkout::test_checkout_gate_with_revision_from_a_session_lands_and_takes_nothing
checkout::test_checkout_taken_record_folds_tabs_and_line_breaks_in_the_command
checkout::test_checkout_session_end_releases_the_task_it_took
clock::test_clock_a_json_read_refuses_a_malformed_jig_now_in_its_envelope
clock::test_clock_a_json_read_prints_the_pinned_time
json::test_json_revision_rises_with_every_jig_write_and_not_with_a_read
status::test_status_prints_the_queue_advice_when_a_queue_exists
task::test_queue_next_starts_no_process_per_task_outside_the_queue
task::test_task_gate_answer_on_an_attended_stopped_run_answers_the_stop
task::test_task_gate_approval_on_an_attended_stopped_run_answers_the_stop"

# No test of the queue plants or resolves a directory link, so every one replays on Windows too.
_PQT_UNREPLAYABLE_ON_WINDOWS=""

# The number of shares tests/queue.t.sh is split into.
_PQT_SHARES=4

# _pqt_share <k> — the tests of share <k> (0-based) of tests/queue.t.sh, one `queue::<test>` per line.
_pqt_share() {
  _pqt_queue_tests | awk -v k="$1" -v n="$_PQT_SHARES" '(NR - 1) % n == k { print "queue::" $0 }'
}

# _pqt_queue_tests — the tests of tests/queue.t.sh in file order.
_pqt_queue_tests() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_HOME/tests/queue.t.sh"
}

# _pqt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of this
# release copy. Returns 0 only for a complete, clean run: a recording with a failing test is used
# by the run that took it, so the port is still judged, but never kept.
_pqt_record() {
  local name="$1" tmproot="$2" list="$3" dir="$4" t args=() rc=0 own
  while IFS= read -r t; do
    if [ -n "$t" ]; then args+=("$t"); fi
  done <<EOT
$list
EOT
  # The nested run's temporary directory is this recording's own, straight under the machine's temp
  # directory, not the one beside this test's: shares of one outer run would otherwise sit under
  # that run's results directory, which is gone once it ends. A warm replay rebuilds the recorded
  # paths from the topmost missing directory and removes what it made; shares replayed side by side
  # would make and remove that shared directory under each other's worlds.
  own=$(mktemp -d "$tmproot/jig-parity.$name.XXXXXX") || return 1
  (
    export TMPDIR="$own"
    # The outer run's share, skip list, report and durations are CI's for the outer suite
    # (tests/parity-ports.t.sh clears them the same way): a share of 3/4 would leave this nested
    # run a quarter of its tests, or none.
    unset JIG_RECORD JIG_RECORD_DIR JIG_RECORD_TEST JIG_RECORD_ROOT JIG_RECORD_BASE_ENV \
      JIG_RECORDING JIG_RECORDER JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_REPORT JIG_TEST_DURATIONS
    cd "$JIG_HOME" || exit 1
    # The C locale, where bash's sorts and the port's agree (see the header).
    export LC_ALL=C
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" "$JIG_HOME/tests/run.sh" "${args[@]}"
  ) > "$JIG_TEST_TMP/record.log" 2>&1 || rc=$?
  case "$own" in
    "$tmproot"/jig-parity."$name".*) rm -rf "$own" ;;
  esac
  # The runner's own verdict, and its summary line: a run that selected nothing exits 0 too.
  [ "$rc" -eq 0 ] && grep -q ' 0 failed, .* 0 not completed$' "$JIG_TEST_TMP/record.log" \
    && ! grep -q '^0 passed,' "$JIG_TEST_TMP/record.log"
}

# _pqt_check <name> <tests, one per line> — take the recording of those tests (kept under <name>),
# replay their `jig queue` calls on the TypeScript port; every compared call must be equal or
# intended, with at least one compared. On Windows the tests of _PQT_UNREPLAYABLE_ON_WINDOWS are
# left out of the list first.
# _pqt_report_diffs <report-dir> — the first lines of each view that differs, for the failure
# message: a difference seen only on a CI machine can then be read without that machine.
_pqt_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

_pqt_check() {
  local name="$1" list="$2" root key recdir node tmproot intended
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      list=$(printf '%s\n' "$list" | grep -vxF "$_PQT_UNREPLAYABLE_ON_WINDOWS" || true)
      # The differences only Git Bash makes, beside the common ones (tests/parity/intended-windows.tsv).
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  # Before any replay (conventions/parity.md): the replay's HOME is the recorded test's directory.
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  # Recorded paths hang off the machine's temp directory: JIG_TEST_TMP is
  # <tmp>/jig-test-results.XXXXXX/test.XXXXXX. The replay reuses the recorded environment, so the
  # key names the port's runtime too.
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pqt_record "$name" "$tmproot" "$list"
  # A recorded test that fails is the bash suite's own business, not the port's: its calls up to
  # the failure are recorded all the same. A recording that did not happen is a failure.
  assert_file "$PCACHE_DIR/FORMAT"
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command queue \
    --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  # A kept recording replays on the very paths it was recorded on, every run: a replay killed half
  # way leaves debris on them (parity.sh says `path taken`), and every later replay of that entry
  # fails on it. Only that is cured by recording again, on fresh paths, before anything is judged;
  # any other error is judged as it is.
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pqt_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command queue \
      --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  fi
  # The test library has no cleanup hook: an unkept recording and the lock go before the
  # assertions can fail.
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pqt_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_queue_matches_the_recordings_of_queue_share_1() {
  _pqt_check queue-share-1 "$(_pqt_share 0)"
}

test_ts_queue_matches_the_recordings_of_queue_share_2() {
  _pqt_check queue-share-2 "$(_pqt_share 1)"
}

test_ts_queue_matches_the_recordings_of_queue_share_3() {
  _pqt_check queue-share-3 "$(_pqt_share 2)"
}

test_ts_queue_matches_the_recordings_of_queue_share_4() {
  _pqt_check queue-share-4 "$(_pqt_share 3)"
}

test_ts_queue_matches_the_recordings_of_other_files_that_call_it() {
  _pqt_check queue-others "$_PQT_OTHERS"
}

# The shares cover every test of tests/queue.t.sh, each exactly once.
test_ts_queue_shares_cover_every_queue_test_once() {
  local all shares k
  all=$(grep -c '^test_[A-Za-z0-9_]*()' "$JIG_HOME/tests/queue.t.sh")
  shares=""
  k=0
  while [ "$k" -lt "$_PQT_SHARES" ]; do
    shares="$shares$(_pqt_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
}
