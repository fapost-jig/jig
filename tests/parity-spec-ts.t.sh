# Tests that the TypeScript port of `jig spec` (next/ts, tasks port-spec and port-spec-rest) gives the same answer as the
# bash jig for every recorded call of the subcommands it ports — new, resume, list, read, draft (port-spec), plan,
# stop, done, link, close (port-spec-rest), item, drop, remove (port-owntree-users) and epic, ship
# (port-spec-epic-ship) — and of the dispatcher's own
# (help, a missing or unknown subcommand), by the
# parity check (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests are
# next/ts/test/spec-*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of those subcommands, which left tests/spec.t.sh with the port: they are taken from
# that file as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback
# baseline"; neither that file nor scripts/lib/spec.sh changed on the epic). A recording runs in a private copy of the
# release copy with that file put back, so a machine whose kept recording is gone can take it again. Those tests call
# other subcommands too (`spec epic`, `spec item`, ...) to set a scene: only the calls of the ported ones are replayed
# (`--argv`). tests/spec.t.sh keeps the tests of the subcommands still bash's alone. The ports have each their own set
# of shares (_PSP_*, _PSP_*_REST, _PSP_*_OWNTREE and _PSP_*_TASK, the tests of `item file --new` and `remove
# --abandon-unstarted`, which waited for the port of `jig task new` and `abandon`), so that the recordings of the
# others stay as they were taken.
#
# Everything else is as in tests/parity-config-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the checkout's sources, and
# judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig spec` are taken from.
_PSP_BASELINE="v0.51.2:tests/spec.t.sh"

# The tests of the baseline's tests/spec.t.sh that are the ported subcommands': by name.
_PSP_PORTED='^test_spec_(new|resume|list|read|draft)_|^test_spec_(without_subcommand_fails|unknown_subcommand_fails_naming_it|help_exits_zero|help_subcommand_exits_zero|status_page_new_spec_appears_on_the_page)$'

# The ported tests a replay cannot hold to the port, kept in tests/spec.t.sh and in no share. The recorder takes no
# copy of a file nobody can read (chmod 000), so the replay cannot put it back: a template whose copy must fail, a spec
# the read must fail on. And a call of the project's installed copy, `.ai/scripts/jig` with no framework checkout
# behind it, has a port only in the checkout, whose templates the port finds as bash's framework fallback.
_PSP_UNREPLAYABLE="test_spec_new_dies_when_no_template_is_resolvable
test_spec_new_rolls_back_and_dies_when_a_template_copy_fails
test_spec_read_refuses_a_file_it_cannot_read"

# The tests of the baseline's tests/spec.t.sh that are the second port's: plan, stop, done, link and close.
_PSP_PORTED_REST='^test_spec_(plan|stop|done|link|close)_'

# The tests of the second port that a replay cannot hold to the port, kept in tests/spec.t.sh and in no share (none yet:
# add one only with the reason a replay cannot hold it, as _PSP_UNREPLAYABLE does).
_PSP_UNREPLAYABLE_REST=""

# The tests of the baseline's tests/spec.t.sh that are the third port's: item, drop and remove, the three that write in
# Jig's own tree (item, drop) or take a spec out of the project (remove).
_PSP_PORTED_OWNTREE='^test_spec_(item|drop|remove)_'

# The tests of the third port that a replay cannot hold to the port, kept in tests/spec.t.sh and in no share (none
# since the fourth port: add one only with the reason a replay cannot hold it, as _PSP_UNREPLAYABLE does).
_PSP_UNREPLAYABLE_OWNTREE=""

# The tests of the third port's subcommands that wait for the fourth (port-task-lifecycle): each calls a flag that files
# or abandons a task — `spec item file --new` runs `jig task new`, `spec remove --abandon-unstarted` runs `jig task
# abandon` — or sets its scene for one. They have shares of their own, so that the third port's stay as they were dealt.
_PSP_PORTED_TASK="test_spec_drop_of_a_spec_with_no_roadmap_is_not_an_error
test_spec_remove_abandons_without_switching_branches
test_spec_remove_abandon_unstarted_abandons_a_filed_only_task
test_spec_remove_abandon_unstarted_never_abandons_a_started_task
test_spec_remove_dry_run_reports_the_plan_and_changes_nothing
test_spec_remove_happy_path_reports_and_applies_every_task_state
test_spec_remove_abandon_failure_leaves_the_spec_line_and_is_retryable
test_spec_item_file_new_files_the_task_with_the_revision_of_the_read
test_spec_item_file_new_a_stale_revision_files_nothing
test_spec_item_file_new_refuses_before_it_files_anything
test_spec_item_file_new_an_item_that_names_a_task_files_nothing
test_spec_item_file_new_at_none_refuses_and_files_nothing
test_spec_item_file_new_a_branch_checked_out_files_nothing
test_spec_item_file_new_a_task_that_cannot_be_filed_is_an_answer_and_the_commit_stands
test_spec_item_file_new_a_checkout_that_borrows_its_tasks_files_nothing
test_spec_item_file_new_a_worktree_that_is_not_the_clone_files_nothing"

# The calls replayed, by their arguments joined (parity.sh --argv): the ported subcommands, and the dispatcher's own
# words (`jig spec` alone, help, an unknown subcommand).
_PSP_ARGV="^spec( (new|resume|list|read|draft|plan|stop|done|link|close|item|drop|remove|help|-h|--help|frobnicate)( |\$)|\$)"

# The tests of the baseline's tests/spec.t.sh that are the fifth port's (port-spec-epic-ship): epic and ship, the two
# that cut, push and merge an epic and its spec's branches. Their calls are replayed by an argv of their own
# (_PSP_ARGV_EPIC), so that the shares of the earlier ports, whose tests call `spec epic` to set a scene, stay as they
# were dealt and recorded.
_PSP_PORTED_EPIC='^test_spec_(epic|ship)_'

# The tests of the fifth port that a replay cannot hold to the port, kept in tests/spec.t.sh and in no share (none yet:
# add one only with the reason a replay cannot hold it, as _PSP_UNREPLAYABLE does).
_PSP_UNREPLAYABLE_EPIC=""

# The calls the fifth port's shares replay.
_PSP_ARGV_EPIC='^spec (epic|ship)( |$)'

# The tests outside tests/spec.t.sh that call a ported subcommand: a sample of the reports that read `spec list`, the
# drafts, and the writes' own reads.
_PSP_OTHERS="status::test_status_shows_epic_branch_missing
status::test_status_does_not_name_a_checkmark_the_base_already_holds
status::test_status_page_reads_the_phases_of_an_open_epic_from_its_branch
status::test_status_a_dropped_draft_is_no_longer_counted
status::test_status_in_a_worktree_counts_the_main_checkouts_drafts
json::test_json_revision_rises_with_every_jig_write_and_not_with_a_read
writes::test_writes_a_refusal_leaves_no_branch_for_a_later_spec_new
writes::test_writes_reads_ask_no_network"

# The tests outside tests/spec.t.sh that call a subcommand of the second port: a wave run's `spec plan` among a
# worktree's tasks.
_PSP_OTHERS_REST="task::test_task_executor_wave_keeps_diffs_and_receipts_separate_after_first_merge"

# The tests outside tests/spec.t.sh that call a subcommand of the third port: the actions table's `drop-item` row asks
# what `jig spec drop --json` would answer, and these run the command against the writes that wait for another base.
_PSP_OTHERS_OWNTREE="task::test_task_drop_item_withholds_while_a_write_waits_for_another_base
task::test_task_drop_item_does_not_withhold_a_write_that_landed_in_its_base
task::test_task_drop_item_reads_the_origin_tip_when_it_is_ahead_of_the_local_one"

# The tests of tests/writes.t.sh whose subject is a write in Jig's own tree and whose writer is `spec item add`: the
# branch resolution (a branch only on origin, a merged or closed pull request, a deleted branch, a base that moved), the
# levels, the revision claim and the refusals. The oracle of the writer paths of core/owntree.
_PSP_OTHERS_OWNTREE_WRITES="writes::test_writes_a_branch_only_on_origin_is_cut_at_the_commit_from_its_tip
writes::test_writes_a_change_of_nothing_cuts_no_branch
writes::test_writes_a_checkout_on_the_branch_is_refused_and_not_moved
writes::test_writes_a_stale_revision_is_refused_and_writes_nothing
writes::test_writes_after_a_closed_pull_request_do_not_bring_its_edits_back
writes::test_writes_after_a_fast_forward_leave_the_merged_pull_request_behind
writes::test_writes_after_a_local_branch_was_deleted_recreate_it_from_origin
writes::test_writes_after_a_merge_go_on_the_same_name_from_the_new_base
writes::test_writes_after_a_squash_merge_cut_a_new_name_and_leave_the_old_alone
writes::test_writes_after_a_squash_merge_do_not_take_the_name_of_another_spec
writes::test_writes_after_the_branch_was_deleted_on_origin_cut_a_new_name
writes::test_writes_at_none_are_refused_with_a_code_and_nothing_done
writes::test_writes_at_pr_name_the_github_account_before_the_push
writes::test_writes_claim_the_revision_after_the_tree_is_made
writes::test_writes_diverged_from_origin_is_refused
writes::test_writes_from_a_linked_worktree_share_the_clones_tree_and_records
writes::test_writes_in_a_row_share_one_branch_and_one_pull_request
writes::test_writes_overtaken_at_the_claim_leave_the_branch_where_it_was
writes::test_writes_refuse_a_persons_commit_on_a_branch_whose_pull_request_merged_by_a_merge_commit
writes::test_writes_refuse_a_persons_commit_on_a_branch_whose_pull_request_was_squashed
writes::test_writes_refuse_a_write_that_still_waits_for_another_base
writes::test_writes_refuse_to_strand_edits_never_sent_above_a_closed_pull_request
writes::test_writes_refused_in_validation_leave_the_branch_where_it_was_and_see_the_new_base
writes::test_writes_refused_keep_the_tracking_ref_so_the_next_write_sees_the_same
writes::test_writes_whose_first_push_failed_go_on_top_and_push
writes::test_writes_without_a_revision_are_not_refused_for_a_write_made_meanwhile"

# The number of shares the baseline's ported tests are split into, the second port's and the third's.
_PSP_SHARES=6
_PSP_SHARES_REST=4
_PSP_SHARES_OWNTREE=6
_PSP_SHARES_TASK=2
_PSP_SHARES_EPIC=10

# _psp_baseline <file> — write the baseline's tests/spec.t.sh to <file>, from the checkout's git.
_psp_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PSP_BASELINE" > "$1" 2>/dev/null
}

# _psp_names <file> [<ported regex>] — the ported tests of a tests/spec.t.sh, one name per line, in file order (the first
# port's by default).
_psp_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" | grep -E "${2:-$_PSP_PORTED}" || true
}

# _psp_share <k> [<ported regex> <unreplayable list> <shares>] — the tests of share <k> (0-based), one `spec::<test>` per
# line: every ported test whose place among them, counted from 0, leaves <k> divided by the shares. The first port's
# by default, the second's with _PSP_PORTED_REST, _PSP_UNREPLAYABLE_REST and _PSP_SHARES_REST.
_psp_share() {
  local ported="${2:-$_PSP_PORTED}" unreplayable="${3-$_PSP_UNREPLAYABLE}" shares="${4:-$_PSP_SHARES}"
  _psp_baseline "$JIG_TEST_TMP/spec.t.sh" || fail "cannot read $_PSP_BASELINE (is the tag fetched?)"
  _psp_names "$JIG_TEST_TMP/spec.t.sh" "$ported" | grep -vxF "$unreplayable" \
    | awk -v k="$1" -v n="$shares" '(NR - 1) % n == k { print "spec::" $0 }'
}

# _psp_share_rest <k> — a share of the second port.
_psp_share_rest() {
  _psp_share "$1" "$_PSP_PORTED_REST" "$_PSP_UNREPLAYABLE_REST" "$_PSP_SHARES_REST"
}

# _psp_share_owntree <k> — a share of the third port, but the tests that waited for the fourth.
_psp_share_owntree() {
  _psp_share "$1" "$_PSP_PORTED_OWNTREE" "$_PSP_UNREPLAYABLE_OWNTREE
$_PSP_PORTED_TASK" "$_PSP_SHARES_OWNTREE"
}

# _psp_share_epic <k> — a share of the fifth port.
_psp_share_epic() {
  _psp_share "$1" "$_PSP_PORTED_EPIC" "$_PSP_UNREPLAYABLE_EPIC" "$_PSP_SHARES_EPIC"
}

# _psp_share_task <k> — a share of the tests of the third port's subcommands that waited for the fourth.
_psp_share_task() {
  printf '%s\n' "$_PSP_PORTED_TASK" | awk -v k="$1" -v n="$_PSP_SHARES_TASK" '(NR - 1) % n == k { print "spec::" $0 }'
}

# _psp_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/spec.t.sh put back. Returns 0 only for a complete, clean run.
_psp_record() {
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
    pcache_copy_tree "$JIG_HOME" "$own/src" || exit 1
    _psp_baseline "$own/src/tests/spec.t.sh" || exit 1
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

# _psp_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_psp_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _psp_parity <root> <intended> [<argv>] — the parity check of the kept recording, its output and status in OUT and RC;
# the calls replayed are those <argv> matches (_PSP_ARGV by default).
# `spec resume` commits a merge. The recorded bash committed as the runner's identity, which tests/run.sh exports
# (GIT_AUTHOR_* and GIT_COMMITTER_*) and the recording, holding only the test's own environment, leaves out; a replay
# without it asks git for an identity a CI runner does not have. The port gets the runner's.
_psp_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "${3:-$_PSP_ARGV}" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}"
}

# _psp_check <name> <tests, one per line> [<argv>] — take the recording of those tests (kept under <name>), replay their
# calls of the ported subcommands (those <argv> matches, _PSP_ARGV by default) on the TypeScript port; every compared
# call must be equal or intended, with at least one compared.
_psp_check() {
  local name="$1" list="$2" argv="${3:-$_PSP_ARGV}" root key recdir node tmproot intended blob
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
  blob=$(git -C "$root" rev-parse "$_PSP_BASELINE" 2>/dev/null) || fail "cannot read $_PSP_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psp_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _psp_parity "$root" "$intended" "$argv"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psp_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _psp_parity "$root" "$intended" "$argv"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_psp_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_spec_matches_the_recordings_of_spec_share_1() {
  _psp_check spec-share-1 "$(_psp_share 0)"
}

test_ts_spec_matches_the_recordings_of_spec_share_2() {
  _psp_check spec-share-2 "$(_psp_share 1)"
}

test_ts_spec_matches_the_recordings_of_spec_share_3() {
  _psp_check spec-share-3 "$(_psp_share 2)"
}

test_ts_spec_matches_the_recordings_of_spec_share_4() {
  _psp_check spec-share-4 "$(_psp_share 3)"
}

test_ts_spec_matches_the_recordings_of_spec_share_5() {
  _psp_check spec-share-5 "$(_psp_share 4)"
}

test_ts_spec_matches_the_recordings_of_spec_share_6() {
  _psp_check spec-share-6 "$(_psp_share 5)"
}

test_ts_spec_matches_the_recordings_of_other_files_that_call_it() {
  _psp_check spec-others "$_PSP_OTHERS"
}

test_ts_spec_matches_the_recordings_of_spec_rest_share_1() {
  _psp_check spec-rest-share-1 "$(_psp_share_rest 0)"
}

test_ts_spec_matches_the_recordings_of_spec_rest_share_2() {
  _psp_check spec-rest-share-2 "$(_psp_share_rest 1)"
}

test_ts_spec_matches_the_recordings_of_spec_rest_share_3() {
  _psp_check spec-rest-share-3 "$(_psp_share_rest 2)"
}

test_ts_spec_matches_the_recordings_of_spec_rest_share_4() {
  _psp_check spec-rest-share-4 "$(_psp_share_rest 3)"
}

test_ts_spec_matches_the_recordings_of_other_files_that_call_spec_rest() {
  _psp_check spec-rest-others "$_PSP_OTHERS_REST"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_1() {
  _psp_check spec-owntree-share-1 "$(_psp_share_owntree 0)"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_2() {
  _psp_check spec-owntree-share-2 "$(_psp_share_owntree 1)"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_3() {
  _psp_check spec-owntree-share-3 "$(_psp_share_owntree 2)"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_4() {
  _psp_check spec-owntree-share-4 "$(_psp_share_owntree 3)"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_5() {
  _psp_check spec-owntree-share-5 "$(_psp_share_owntree 4)"
}

test_ts_spec_matches_the_recordings_of_spec_owntree_share_6() {
  _psp_check spec-owntree-share-6 "$(_psp_share_owntree 5)"
}

test_ts_spec_matches_the_recordings_of_spec_task_share_1() {
  _psp_check spec-task-share-1 "$(_psp_share_task 0)"
}

test_ts_spec_matches_the_recordings_of_spec_task_share_2() {
  _psp_check spec-task-share-2 "$(_psp_share_task 1)"
}

test_ts_spec_matches_the_recordings_of_other_files_that_call_spec_owntree() {
  _psp_check spec-owntree-others "$_PSP_OTHERS_OWNTREE"
}

test_ts_spec_matches_the_recordings_of_writes_that_call_spec_owntree() {
  _psp_check spec-owntree-writes "$_PSP_OTHERS_OWNTREE_WRITES"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_1() {
  _psp_check spec-epic-share-1 "$(_psp_share_epic 0)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_2() {
  _psp_check spec-epic-share-2 "$(_psp_share_epic 1)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_3() {
  _psp_check spec-epic-share-3 "$(_psp_share_epic 2)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_4() {
  _psp_check spec-epic-share-4 "$(_psp_share_epic 3)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_5() {
  _psp_check spec-epic-share-5 "$(_psp_share_epic 4)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_6() {
  _psp_check spec-epic-share-6 "$(_psp_share_epic 5)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_7() {
  _psp_check spec-epic-share-7 "$(_psp_share_epic 6)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_8() {
  _psp_check spec-epic-share-8 "$(_psp_share_epic 7)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_9() {
  _psp_check spec-epic-share-9 "$(_psp_share_epic 8)" "$_PSP_ARGV_EPIC"
}

test_ts_spec_matches_the_recordings_of_spec_epic_share_10() {
  _psp_check spec-epic-share-10 "$(_psp_share_epic 9)" "$_PSP_ARGV_EPIC"
}

# _psp_cover <ported regex> <unreplayable list> <shares> <share function> — the shares of one port cover every ported
# test of the baseline but the unreplayable ones, each exactly once; tests/spec.t.sh keeps those and no other test of a
# ported subcommand.
_psp_cover() {
  local ported="$1" unreplayable="$2" count="$3" fn="$4" all shares k
  all=$(_psp_names "$JIG_TEST_TMP/all.t.sh" "$ported" | grep -cvxF "$unreplayable")
  [ "$all" -gt 20 ] || fail "only $all tests of $ported found in $_PSP_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$count" ]; do
    shares="$shares$($fn "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
}

# Every ported test of the baseline, of either port, is in exactly one share but the unreplayable ones; tests/spec.t.sh
# keeps those and no other test of a ported subcommand.
test_ts_spec_shares_cover_every_ported_test_once() {
  local left kept
  _psp_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PSP_BASELINE"
  _psp_cover "$_PSP_PORTED" "$_PSP_UNREPLAYABLE" "$_PSP_SHARES" _psp_share
  _psp_cover "$_PSP_PORTED_REST" "$_PSP_UNREPLAYABLE_REST" "$_PSP_SHARES_REST" _psp_share_rest
  _psp_cover "$_PSP_PORTED_OWNTREE" "$_PSP_UNREPLAYABLE_OWNTREE
$_PSP_PORTED_TASK" "$_PSP_SHARES_OWNTREE" _psp_share_owntree
  _psp_cover "$_PSP_PORTED_EPIC" "$_PSP_UNREPLAYABLE_EPIC" "$_PSP_SHARES_EPIC" _psp_share_epic
  assert_eq "$(printf '%s\n' "$_PSP_PORTED_TASK" | sort)" "$( { _psp_share_task 0; _psp_share_task 1; } | sed 's/^spec:://' | sort)"
  left=$(_psp_names "$JIG_HOME/tests/spec.t.sh" "$_PSP_PORTED|$_PSP_PORTED_REST|$_PSP_PORTED_OWNTREE|$_PSP_PORTED_EPIC" | sort)
  kept=$(printf '%s\n%s\n%s\n%s\n' "$_PSP_UNREPLAYABLE" "$_PSP_UNREPLAYABLE_REST" "$_PSP_UNREPLAYABLE_OWNTREE" "$_PSP_UNREPLAYABLE_EPIC" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "tests/spec.t.sh holds a test of a ported subcommand that a share replays, or lost an unreplayable one"
}
