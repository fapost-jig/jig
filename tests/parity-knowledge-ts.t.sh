# Tests that the TypeScript port of `jig knowledge` (next/ts, task port-knowledge-read) gives the same
# answer as the bash jig for every recorded call of a ported subcommand, by the parity check
# (tests/lib/parity.sh, conventions/parity.md), as tests/parity-context-ts.t.sh does for `jig context`:
# the bash tests run under `JIG_RECORD` (a nested tests/run.sh of this release copy, one job, in the C
# locale), the recording is kept under a key of the bash sources (tests/lib/parity-cache.sh), and the
# selected calls are replayed on the port from the checkout's sources (`$ROOT/scripts/jig-next-ts`).
#
# The reads of `jig knowledge` are ported, `--json` forms included (task port-knowledge), and the two
# writes that are one frontmatter line, `summary` and `stages`; the writes that decide, create or retire
# documents are not yet. The calls replayed are those `_PKT_ARGV` matches, and the tests recorded are
# those that make such a call. A share is every fourth of those tests of tests/knowledge.t.sh, by their
# place in the file; the tests of other files that make one are a share of their own, listed below. A
# subcommand ported later widens `_PKT_ARGV` and `_PKT_SOURCE_RE`.
#
# Intended differences are in tests/parity/intended.tsv (port `ts`, or `*`), each with its reason.
# Node 22.18 or later is needed, as for tests/next-ts.t.sh: without it these fail.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The ported calls, matched against a call's arguments joined by spaces (parity.sh --argv): every read
# and `summary` and `stages` in any form, `paths` as the report (not `paths add|remove`).
_PKT_ARGV='^knowledge (check|stale|summary|stages|proposed|inventory|changed|sources|read|adr-convention)( |$)|^knowledge paths( --(task|files)( |$)|$)'

# A line of test source that names a ported subcommand (_pkt_knowledge_tests); `_kmj <sub>` is
# tests/knowledge.t.sh's call of `jig knowledge <sub> --json`.
_PKT_SOURCE_RE='knowledge (check|stale|summary|stages|proposed|inventory|changed|sources|read|adr-convention|paths)|_kmj (proposed|sources|read)'

# The tests outside tests/knowledge.t.sh that make a ported call.
_PKT_OTHERS="checkout::test_checkout_only_orienting_commands_print_the_notice
checkout::test_checkout_unmatched_argument_does_not_name_a_working_record
json::test_json_revision_rises_with_every_jig_write_and_not_with_a_read
measure::test_measure_stale_counts_unaffected_by_a_trailing_changed_sources_count
spec::test_spec_is_not_knowledge
status::test_status_proposal_count_matches_knowledge_proposed_listing
dispatcher::test_locale_guard_tells_the_forms_apart
task::test_task_autopilot_report_lists_a_changed_linked_source
task::test_task_autopilot_report_marks_a_changed_decision_record
task::test_status_starts_no_process_per_knowledge_document"

# Windows replays every test here: none plants a directory link.
_PKT_UNREPLAYABLE_ON_WINDOWS=""

# Tests no recording can replay anywhere, left out of their share: the recorder keeps no blob of a file
# the test made unreadable (chmod 000), so the replay cannot rebuild the world the call ran in.
_PKT_UNREPLAYABLE="knowledge::test_read_json_gives_a_null_source_for_an_unreadable_file"

# The number of shares the tests of tests/knowledge.t.sh are split into.
_PKT_SHARES=4

# _pkt_knowledge_tests — the tests of tests/knowledge.t.sh, in file order, whose body has a line (not a
# comment) that names a ported subcommand.
_pkt_knowledge_tests() {
  awk -v re="$_PKT_SOURCE_RE" '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); next }
    /^[A-Za-z_][A-Za-z0-9_]*\(\)/ { name = ""; next }
    name != "" && $0 !~ /^[[:space:]]*#/ && $0 ~ re && !(name in seen) { seen[name] = 1; print name }
  ' "$JIG_HOME/tests/knowledge.t.sh"
}

# _pkt_share <k> — the tests of share <k> (0-based), one `knowledge::<test>` per line.
_pkt_share() {
  _pkt_knowledge_tests | awk -v k="$1" -v n="$_PKT_SHARES" '(NR - 1) % n == k { print "knowledge::" $0 }'
}


# _pkt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of this
# release copy. Returns 0 only for a complete, clean run: a recording with a failing test is used
# by the run that took it, so the port is still judged, but never kept.
_pkt_record() {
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

# _pkt_check <name> <tests, one per line> — take the recording of those tests (kept under <name>),
# replay their ported `jig knowledge` calls (_PKT_ARGV) on the TypeScript port; every compared call must be equal or
# intended, with at least one compared. The tests of _PKT_UNREPLAYABLE, and on Windows those of
# _PKT_UNREPLAYABLE_ON_WINDOWS, are left out of the list first.
# _pkt_report_diffs <report-dir> — the first lines of each view that differs, for the failure
# message: a difference seen only on a CI machine can then be read without that machine.
_pkt_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

_pkt_check() {
  local name="$1" list="$2" root key recdir node tmproot intended
  intended="$JIG_HOME/tests/parity/intended.tsv"
  list=$(printf '%s\n' "$list" | grep -vxF "$_PKT_UNREPLAYABLE" || true)
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      list=$(printf '%s\n' "$list" | grep -vxF "$_PKT_UNREPLAYABLE_ON_WINDOWS" || true)
      # The differences only Git Bash makes, beside the common ones (tests/parity/intended-windows.tsv).
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  # The differences only GNU Awk makes bash print (tests/parity/intended-gawk.tsv): Linux and Git Bash.
  if awk --version 2>/dev/null | grep -q 'GNU Awk'; then
    cat "$intended" "$JIG_HOME/tests/parity/intended-gawk.tsv" > "$JIG_TEST_TMP/intended-gawk.tsv"
    intended="$JIG_TEST_TMP/intended-gawk.tsv"
  fi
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
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pkt_record "$name" "$tmproot" "$list"
  # A recorded test that fails is the bash suite's own business, not the port's: its calls up to
  # the failure are recorded all the same. A recording that did not happen is a failure.
  assert_file "$PCACHE_DIR/FORMAT"
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command knowledge --argv "$_PKT_ARGV" \
    --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  # A kept recording replays on the very paths it was recorded on, every run: a replay killed half
  # way leaves debris on them (parity.sh says `path taken`), and every later replay of that entry
  # fails on it. Only that is cured by recording again, on fresh paths, before anything is judged;
  # any other error is judged as it is.
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pkt_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command knowledge --argv "$_PKT_ARGV" \
      --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  fi
  # The test library has no cleanup hook: an unkept recording and the lock go before the
  # assertions can fail.
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pkt_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_knowledge_matches_the_recordings_of_knowledge_share_1() {
  _pkt_check knowledge-share-1 "$(_pkt_share 0)"
}

test_ts_knowledge_matches_the_recordings_of_knowledge_share_2() {
  _pkt_check knowledge-share-2 "$(_pkt_share 1)"
}

test_ts_knowledge_matches_the_recordings_of_knowledge_share_3() {
  _pkt_check knowledge-share-3 "$(_pkt_share 2)"
}

test_ts_knowledge_matches_the_recordings_of_knowledge_share_4() {
  _pkt_check knowledge-share-4 "$(_pkt_share 3)"
}

test_ts_knowledge_matches_the_recordings_of_other_files_that_call_it() {
  _pkt_check knowledge-others "$_PKT_OTHERS"
}

# The shares cover every selected test of tests/knowledge.t.sh, each exactly once.
test_ts_knowledge_shares_cover_every_selected_knowledge_test_once() {
  local all shares k
  all=$(_pkt_knowledge_tests | wc -l | tr -d ' ')
  [ "$all" -gt 0 ] || fail "no test of tests/knowledge.t.sh was selected"
  shares=""
  k=0
  while [ "$k" -lt "$_PKT_SHARES" ]; do
    shares="$shares$(_pkt_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
}
