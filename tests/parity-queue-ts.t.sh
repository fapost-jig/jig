# Tests that the TypeScript port of `jig queue` (next/ts, task port-queue-read) gives the same answer
# as the bash jig for every recorded `jig queue` call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md). The port's own in-process tests are next/ts/test/queue-*.test.ts, run by
# tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig queue`, which left the checkout with the port: they are
# taken from tests/queue.t.sh as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE
# "The bash oracle is the rollback baseline"; the file did not change on the epic, and
# scripts/lib/queue.sh only in a comment). A recording runs in a private copy of the release copy
# with that file put back, so a machine whose kept recording is gone can take it again. The tests of
# other files that call `jig queue list` or `jig queue next` are a share of their own, listed below;
# their other `jig queue` calls (writes that set a test up) are replayed too. Every subcommand is
# replayed, writes included; the port does not redraw the status page after a write (an intended
# difference until `status` is ported).
#
# Everything else is as in tests/parity-context-ts.t.sh: each share is recorded once per key and
# kept (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the
# checkout's sources, and judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig queue` are taken from.
_PQT_BASELINE="v0.51.2:tests/queue.t.sh"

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

# The number of shares the baseline's tests are split into.
_PQT_SHARES=4

# _pqt_baseline <file> — write the baseline's tests/queue.t.sh to <file>, from the checkout's git.
_pqt_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PQT_BASELINE" > "$1" 2>/dev/null
}

# _pqt_share <k> — the tests of share <k> (0-based) of the baseline's tests/queue.t.sh, one
# `queue::<test>` per line: every test whose place in the file, counted from 0, leaves <k> divided
# by the shares.
_pqt_share() {
  _pqt_baseline "$JIG_TEST_TMP/queue.t.sh" || fail "cannot read $_PQT_BASELINE (is the tag fetched?)"
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_TEST_TMP/queue.t.sh" \
    | awk -v k="$1" -v n="$_PQT_SHARES" '(NR - 1) % n == k { print "queue::" $0 }'
}

# _pqt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested
# run of a private copy of this release copy with the baseline's tests/queue.t.sh put back. Returns 0
# only for a complete, clean run, as tests/parity-context-ts.t.sh `_pct_record` does.
_pqt_record() {
  local name="$1" tmproot="$2" list="$3" dir="$4" t args=() rc=0 own
  while IFS= read -r t; do
    if [ -n "$t" ]; then args+=("$t"); fi
  done <<EOT
$list
EOT
  own=$(mktemp -d "$tmproot/jig-parity.$name.XXXXXX") || return 1
  (
    export TMPDIR="$own"
    unset JIG_RECORD JIG_RECORD_DIR JIG_RECORD_TEST JIG_RECORD_ROOT JIG_RECORD_BASE_ENV \
      JIG_RECORDING JIG_RECORDER JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_REPORT JIG_TEST_DURATIONS
    # The copy keeps the release copy's git (tests/run.sh builds its own release copy from the files
    # git lists, an untracked one included) and its symlinks.
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
    _pqt_baseline "$own/src/tests/queue.t.sh" || exit 1
    cd "$own/src" || exit 1
    export LC_ALL=C
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" "$own/src/tests/run.sh" "${args[@]}"
  ) > "$JIG_TEST_TMP/record.log" 2>&1 || rc=$?
  case "$own" in
    "$tmproot"/jig-parity."$name".*) rm -rf "$own" ;;
  esac
  [ "$rc" -eq 0 ] && grep -q ' 0 failed, .* 0 not completed$' "$JIG_TEST_TMP/record.log" \
    && ! grep -q '^0 passed,' "$JIG_TEST_TMP/record.log"
}

# _pqt_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pqt_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pqt_parity — the parity check of the kept recording, its output and status in OUT and RC.
_pqt_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command queue \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report"
}

# _pqt_check <name> <tests, one per line> — take the recording of those tests (kept under <name>),
# replay their `jig queue` calls on the TypeScript port; every compared call must be equal or
# intended, with at least one compared.
_pqt_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PQT_BASELINE" 2>/dev/null) || fail "cannot read $_PQT_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pqt_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pqt_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pqt_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pqt_parity "$root" "$intended"
  fi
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

# The shares cover every test of the baseline's tests/queue.t.sh, each exactly once.
test_ts_queue_shares_cover_every_queue_test_once() {
  local all shares k
  _pqt_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PQT_BASELINE"
  all=$(grep -c '^test_[A-Za-z0-9_]*()' "$JIG_TEST_TMP/all.t.sh")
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

# The bash tests of `jig queue` left the checkout: a test file that came back would be recorded by
# no share.
test_ts_queue_bash_tests_are_gone_from_the_checkout() {
  assert_no_file "$JIG_HOME/tests/queue.t.sh"
}
