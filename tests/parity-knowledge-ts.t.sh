# Tests that the TypeScript port of `jig knowledge` (next/ts, tasks port-knowledge-read, port-knowledge,
# port-knowledge-writes and port-owntree-users) gives the same answer as the bash jig for every recorded call of it, by
# the parity check (tests/lib/parity.sh, conventions/parity.md), as tests/parity-context-ts.t.sh does for `jig context`:
# the bash tests run under `JIG_RECORD` (a nested tests/run.sh of a private copy of this release copy, one job, in the C
# locale), the recording is kept under a key of the bash sources (tests/lib/parity-cache.sh), and the
# selected calls are replayed on the port from the checkout's sources (`$ROOT/scripts/jig-next-ts`).
#
# Every subcommand is ported: the reads, `--json` forms included, the writes to the working tree, and the decisions
# committed in Jig's own tree (`decide`, and `accept|reject|reviewed` with `--json` or `--revision`: _km_decide_main,
# lib/owntree.sh). The tests of tests/knowledge.t.sh left the checkout with the port: they are taken from that file as
# it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback baseline"; neither
# that file nor scripts/lib/knowledge.sh changed on the epic), put back into a private copy of the release copy, so a
# machine whose kept recording is gone can take it again. They are recorded in shares by their place in the file, and
# the tests of other files that make a call of `jig knowledge` are listed below as shares of their own. The port does
# not redraw the status page after a write (an intended difference until `status` is ported).
#
# Intended differences are in tests/parity/intended.tsv (port `ts`, or `*`), each with its reason.
# Node 22.18 or later is needed, as for tests/next-ts.t.sh: without it these fail.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig knowledge` are taken from.
_PKT_BASELINE="v0.51.2:tests/knowledge.t.sh"

# The calls replayed, matched against a call's arguments joined by spaces (parity.sh --argv): every subcommand.
_PKT_ARGV="^knowledge (check|stale|summary|stages|proposed|inventory|changed|sources|read|adr-convention|paths|new|supersede|accept|reject|reviewed|decide)( |\$)"

# The tests outside tests/knowledge.t.sh that read knowledge.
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

# The tests outside tests/knowledge.t.sh that write knowledge in the working tree (`jig knowledge new`,
# `accept`, `reject`, `reviewed`, `paths add`), directly or through a helper of their file. Five more do, and
# are left out: tests/parity/intended.tsv holds `*` rows for every call of theirs (bash's leaked temporary files
# of `context resolve`), which a replay of their `knowledge` calls alone would find stale.
_PKT_OTHER_WRITES="context::test_context_acknowledge_accepts_the_source_of_an_accepted_stub
context::test_context_acknowledge_refuses_a_linked_source_swapped_for_a_symlink
context::test_context_acknowledge_refuses_the_source_of_a_still_proposed_stub
context::test_context_pending_tracks_the_source_editing_the_source_reopens_it_editing_the_stub_metadata_does_not
context::test_context_resolve_accepted_linked_team_adr_without_domains_is_in_the_catalog
context::test_context_resolve_adr_stub_without_paths_is_catalog_only
context::test_context_resolve_all_lets_ids_select_a_still_proposed_source_stub_to_its_source
context::test_context_resolve_all_resolves_a_still_proposed_source_stub_in_the_catalog
context::test_context_resolve_catalog_shows_missing_source
context::test_context_resolve_does_not_die_when_an_unselected_stub_source_is_missing
context::test_context_resolve_follows_a_source_under_a_directory_symlinked_inside_the_repository
context::test_context_resolve_ids_selects_an_accepted_source_stub_to_its_source
context::test_context_resolve_never_lists_a_proposed_source_stub
context::test_context_resolve_required_via_paths_shows_source_with_linked_by
context::test_context_resolve_requires_closure_pulls_in_a_stub_by_its_source
context::test_context_resolve_resolves_a_hand_edited_active_source_stub_to_its_source
context::test_context_stateless_all_resolves_a_proposed_stub_to_its_source
context::test_context_stateless_dies_when_a_matched_stub_source_is_missing
context::test_context_stateless_format_paths_shows_the_source_path
context::test_context_stateless_resolves_an_active_source_stub_to_its_source_in_matched
context::test_sdd_stage_excludes_proposed_and_rejected
measure::test_measure_counts_knowledge_documents
measure::test_measure_counts_proposals_awaiting_decision
measure::test_measure_counts_unreviewed_knowledge
status::test_status_reports_proposal_count
status::test_status_omits_sources_changed_line_when_nothing_changed
status::test_status_reports_sources_changed_count
task::test_task_autopilot_report_has_no_linked_sources_block_without_an_edit
task::test_task_autopilot_report_leaves_out_a_source_a_human_approved
task::test_task_autopilot_report_lists_a_deleted_linked_source_without_a_size
task::test_task_autopilot_report_reads_linked_sources_in_the_task_worktree
task::test_task_autopilot_report_says_when_linked_sources_were_not_checked"

# The tests of tests/writes.t.sh that commit a knowledge decision in Jig's own tree: the writer path of
# core/owntree (a linked worktree, a submodule, a person's commit on the decisions branch) under `knowledge accept`.
_PKT_OWNTREE_WRITES="writes::test_writes_from_a_linked_worktree_share_the_clones_tree_and_records
writes::test_writes_work_in_a_submodule
writes::test_writes_refuse_a_persons_commit_on_the_knowledge_branch_too"

# Windows replays every test here: none plants a directory link.
_PKT_UNREPLAYABLE_ON_WINDOWS=""

# Tests no recording can replay anywhere, left out of their share: the recorder keeps no blob of a file
# the test made unreadable (chmod 000), and no hard link (it rebuilds the two names as two files), so the
# replay cannot rebuild the world the call ran in. With tests/knowledge.t.sh gone they are held in-process:
# next/ts/test/knowledge-sources.test.ts ("read --json gives a null source for a file it cannot read") and
# next/ts/test/knowledge-writes.test.ts ("new --copy: a hard link is refused and nothing is written").
_PKT_UNREPLAYABLE="knowledge::test_read_json_gives_a_null_source_for_an_unreadable_file
knowledge::test_new_copy_rejects_a_hard_link"

# The number of shares the tests of tests/knowledge.t.sh are split into.
_PKT_SHARES=6

# _pkt_baseline <file> — write the baseline's tests/knowledge.t.sh to <file>, from the checkout's git.
_pkt_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PKT_BASELINE" > "$1" 2>/dev/null
}

# _pkt_knowledge_tests — every test of the baseline's tests/knowledge.t.sh, in file order: nearly each makes a call of
# `jig knowledge`, most through `jig knowledge new` in its setup.
_pkt_knowledge_tests() {
  _pkt_baseline "$JIG_TEST_TMP/knowledge.t.sh" || fail "cannot read $_PKT_BASELINE (is the tag fetched?)"
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); if (!(name in seen)) { seen[name] = 1; print name } }' \
    "$JIG_TEST_TMP/knowledge.t.sh"
}

# _pkt_share <k> — the tests of share <k> (0-based), one `knowledge::<test>` per line.
_pkt_share() {
  _pkt_knowledge_tests | awk -v k="$1" -v n="$_PKT_SHARES" '(NR - 1) % n == k { print "knowledge::" $0 }'
}


# _pkt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/knowledge.t.sh put back. Returns 0 only for a complete, clean run: a recording with a failing test is used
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
    pcache_copy_tree "$JIG_HOME" "$own/src" || exit 1
    _pkt_baseline "$own/src/tests/knowledge.t.sh" || exit 1
    # The tests of other commands' files it records that left the checkout with their own port (doctor, measure: task
    # port-doctor-measure) are put back from the baseline too.
    for f in doctor measure; do
      git -C "$(_nts_root)" cat-file blob "v0.51.2:tests/$f.t.sh" > "$own/src/tests/$f.t.sh" 2> /dev/null || exit 1
    done
    cd "$own/src" || exit 1
    # The C locale, where bash's sorts and the port's agree (see the header).
    export LC_ALL=C
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" "$own/src/tests/run.sh" "${args[@]}"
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
  local name="$1" list="$2" root key recdir node tmproot intended blob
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
  blob=$(git -C "$root" rev-parse "$_PKT_BASELINE" 2>/dev/null) || fail "cannot read $_PKT_BASELINE (is the tag fetched?)"
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pkt_record "$name" "$tmproot" "$list"
  # A recorded test that fails is the bash suite's own business, not the port's: its calls up to
  # the failure are recorded all the same. A recording that did not happen is a failure.
  assert_file "$PCACHE_DIR/FORMAT"
  # The port runs from the world's release copy, not this checkout: a write's recount of the status page asks what
  # `jig upgrade` would install from the framework it runs from, and only the release copy is at its release tag, as the
  # installed copy's recorded source was for bash.
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command knowledge --argv "$_PKT_ARGV" \
    --port '<JIG_HOME>/scripts/jig-next-ts' --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}"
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
      --port '<JIG_HOME>/scripts/jig-next-ts' --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}"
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

test_ts_knowledge_matches_the_recordings_of_knowledge_share_5() {
  _pkt_check knowledge-share-5 "$(_pkt_share 4)"
}

test_ts_knowledge_matches_the_recordings_of_knowledge_share_6() {
  _pkt_check knowledge-share-6 "$(_pkt_share 5)"
}

test_ts_knowledge_matches_the_recordings_of_other_files_that_call_it() {
  _pkt_check knowledge-others "$_PKT_OTHERS"
}

test_ts_knowledge_matches_the_recordings_of_other_files_that_write_it() {
  _pkt_check knowledge-other-writes "$_PKT_OTHER_WRITES"
}

test_ts_knowledge_matches_the_recordings_of_writes_in_its_own_tree() {
  _pkt_check knowledge-owntree-writes "$_PKT_OWNTREE_WRITES"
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
