# Tests that the TypeScript port of `jig status` (next/ts/src/core/status, task port-status) gives the same answer as the
# bash jig for every recorded `jig status` call, by the parity check (tests/lib/parity.sh, conventions/parity.md). The
# port's own in-process tests are next/ts/test/status*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig status`, which left the checkout with the port: they are taken from
# tests/status.t.sh as it is at the baseline tag v0.51.2 (the bash oracle), put back into a private copy of the release
# copy for the recording, as tests/parity-upgrade-ts.t.sh does for `jig upgrade`. Only the calls of `jig status` are
# replayed (`--argv`): the task, spec and queue commands a test runs around it stay bash. tests/status.t.sh keeps the
# tests a replay cannot hold to the port (_PST_UNREPLAYABLE) and the tests of what the port does not draw yet
# (_PST_NOT_PORTED): the port refuses those worlds by name.
#
# The shares are fixed by the baseline's test list, in file order, dealt out round by round; a test left out of the
# replay stays in its share for the recording, so that naming one more moves no other share's key.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig status` are taken from.
_PST_BASELINE="v0.51.2:tests/status.t.sh"

# The tests the replay cannot hold to the port, kept in tests/status.t.sh: one name per line, each group behind a
# comment line that says why.
_PST_UNREPLAYABLE="
# The framework the port runs from is the release copy, where bash ran the project's installed copy, which is no framework:
# what jig upgrade would install, and where the adapters are, are read from another source than the test planted.
test_status_link_mode_reports_pending_after_skill_added_to_source
test_status_omits_pending_when_source_root_unknown
test_status_reports_pending_after_skill_added_to_source
"

# The tests of what the port does not draw yet, kept in tests/status.t.sh with the bash code they test: one name per
# line, each group behind a comment line that names it.
_PST_NOT_PORTED="
# The staging flow: the flow line, parked tasks, the staging drift.
test_status_a_merged_promotion_is_not_waiting_on_staging
test_status_a_terminal_shows_the_staging_flow_with_the_tasks
test_status_counts_staging_work_no_live_task_owns
test_status_lists_parked_tasks_on_their_own_line
test_status_names_a_colleagues_task_waiting_on_staging
test_status_names_a_promotion_that_conflicts_with_the_base
test_status_names_a_task_waiting_on_staging_with_no_promotion
test_status_names_no_one_elses_staging_work
test_status_names_the_staging_flow_and_where_each_task_stands
test_status_reads_what_ci_landed_on_staging
test_status_says_when_the_staging_flow_cannot_be_read
test_status_with_only_parked_tasks_does_not_say_there_are_none
# The housekeeping log and its flags (hklog.sh): the lines and cards a housekeeping run leaves.
test_status_a_pipe_gets_the_report_byte_for_byte_as_before
test_status_a_terminal_colours_the_sections
test_status_a_terminal_reads_in_sections
test_status_asks_nothing_about_a_bad_id_on_the_pull_request_path_either
test_status_asks_nothing_about_an_id_the_log_should_not_hold
test_status_asks_you_to_close_the_pull_request_of_a_task_you_abandoned
test_status_card_for_an_archived_task_that_merged_says_to_unarchive_first
test_status_does_not_take_one_task_id_for_another_it_begins_with
test_status_drops_the_open_pull_request_of_a_task_closed_since_the_run
test_status_forgets_a_closed_pull_request_flag_once_the_task_is_abandoned
test_status_forgets_a_consolidation_card_for_an_archived_abandoned_or_absorbed_task
test_status_forgets_a_consolidation_flag_the_task_state_disproves
test_status_forgets_a_worktree_flag_once_that_worktree_is_gone
test_status_html_summary_flags_what_needs_attention
test_status_json_and_the_page_name_the_same_items
test_status_keeps_a_flag_it_has_no_way_to_check
test_status_page_links_a_pull_request_jig_opened_and_one_housekeeping_saw
test_status_page_says_when_pull_request_data_is_stale
test_status_page_shows_what_housekeeping_left_for_a_person
test_status_reads_a_kept_worktree_path_that_holds_spaces
test_status_reports_tasks_needing_consolidation
test_status_silent_about_consolidation_when_nothing_is_flagged
test_status_still_borrows_what_only_the_forge_knows
test_status_treats_an_archived_task_as_answered_for_a_closed_pull_request_but_not_for_consolidation
# The terminal form of the report (output.sh): the port prints the plain form a pipe gets.
test_status_a_terminal_colours_a_lower_class_dim_and_a_deviation_yellow
test_status_a_terminal_counts_a_changed_section_as_fine
test_status_a_terminal_draws_only_groups_that_have_rows
test_status_a_terminal_draws_the_groups_tree_in_utf8_and_colour
test_status_a_terminal_draws_utf8_marks_only_in_a_utf8_locale
test_status_a_terminal_folds_related_settings_into_one_row
test_status_a_terminal_groups_tasks_by_epic_and_spec
test_status_a_terminal_groups_without_a_count_or_a_guess
test_status_a_terminal_keeps_a_pause_reason_whole
test_status_a_terminal_lists_a_waived_hook_as_a_detail_of_its_task
test_status_a_terminal_lists_drafts_beside_the_specs_not_as_something_to_do
test_status_a_terminal_on_an_uninitialised_project_says_what_to_run
test_status_a_terminal_puts_an_invalid_agent_git_first
test_status_a_terminal_says_nothing_needs_you_when_nothing_does
test_status_a_terminal_says_who_holds_head
test_status_a_terminal_shows_the_activity_folded
test_status_a_terminal_still_refreshes_the_pages_counts
test_status_a_terminal_wraps_a_long_settings_row
test_status_has_no_advice_line_without_a_queue_file
test_status_queue_terminal_shows_the_place_as_notes
test_status_terminal_shows_the_advice_among_the_tasks_and_not_under_needs
test_status_text_shows_a_task_started_ahead_of_the_queue
# Autopilot runs: the task line's marker, the waiting block, the stage, the stopped cards, the phase run.
test_status_a_terminal_labels_a_marked_run_by_its_id_and_marker
test_status_a_terminal_shows_the_waiting_runs_as_one_item_with_details
test_status_an_answered_run_with_blocking_findings_is_still_a_need
test_status_has_no_waiting_block_when_no_run_waits
test_status_html_shows_the_autopilot_state_the_text_report_shows
test_status_marks_autopilot_on_for_a_running_task
test_status_marks_autopilot_stopped_for_a_stopped_run
test_status_omits_autopilot_marker_when_the_run_is_done
test_status_page_a_handed_over_run_stops_waiting_and_its_gate_does_not
test_status_page_gathers_a_phases_stops_into_one_card
test_status_page_has_no_phase_run_section_without_one
test_status_page_links_the_pull_request_of_a_phase_runs_stopped_task
test_status_page_links_the_pull_request_of_a_task_whose_autopilot_stopped
test_status_page_orders_running_tasks_and_folds_paused_ones
test_status_page_sends_a_phase_runs_question_to_the_coordinator
test_status_page_shows_a_phase_run_with_its_waves_and_slots
test_status_page_shows_a_stopped_run_first_with_its_reason
test_status_page_shows_the_stage_and_repairs_of_a_running_autopilot
test_status_page_still_renders_a_stopped_run_with_its_item_data
test_status_reflects_a_real_autopilot_run_through_start_and_stop
test_status_waiting_block_header_has_no_by_human_when_no_run_is_unattended
test_status_waiting_block_lists_stopped_runs_with_their_question_oldest_first
test_status_waiting_block_marks_a_phase_task_and_a_run_at_its_repair_limit
test_status_waiting_block_says_run_for_one_and_leaves_out_an_answered_run
# Review receipts (task_receipt_check).
test_status_does_not_resolve_knowledge_for_the_receipt
test_status_html_shows_findings_lines_and_every_receipt_state
test_status_marks_review_stale_for_a_task_with_a_stale_receipt
test_status_omits_review_stale_when_the_receipt_is_current
test_status_page_says_not_checked_where_it_did_not_look_at_the_knowledge
# jig status --json.
test_status_json_a_stop_at_the_gate_in_an_unattended_run_or_a_phase_is_unchanged
test_status_json_a_stopped_run_of_a_task_without_a_gate_keeps_its_stop_item
test_status_json_an_attended_stop_after_a_resume_in_the_design_stage_is_the_gate_item
test_status_json_an_attended_stop_after_a_resume_past_the_gate_keeps_its_own_card
test_status_json_an_attended_stop_after_the_gate_keeps_its_own_card
test_status_json_an_attended_stop_at_the_gate_is_the_gate_item
test_status_json_an_attended_stop_in_the_design_stage_is_the_gate_item_after_a_change
test_status_json_asks_nothing_of_a_task_parked_for_the_signal
test_status_json_autopilot_stopped_carries_the_question_and_the_stop_time
test_status_json_carries_the_staging_drift
test_status_json_gate_items_carry_the_questions_and_the_last_answer
test_status_json_has_no_gate_item_for_an_answered_gate_and_asks_again_after_a_rewrite
test_status_json_has_no_item_for_an_answered_run
test_status_json_holds_upgrade_available_back_while_an_upgrade_waits
test_status_json_in_a_worktree_reads_the_main_checkout
test_status_json_in_an_uninitialised_project_is_an_envelope
test_status_json_is_unchanged_by_the_queue
test_status_json_leaves_the_text_report_unchanged
test_status_json_measures_a_project_with_unreleased_code_by_its_release_number
test_status_json_names_a_project_behind_this_machines_jig
test_status_json_names_a_task_started_ahead_of_the_queue
test_status_json_names_the_review_a_parked_pull_request_waits_for
test_status_json_never_reaches_the_network_and_writes_nothing
test_status_json_offers_a_newer_upgrade_beside_an_old_waiting_one
test_status_json_offers_no_upgrade_to_an_unreleased_global
test_status_json_origin_behind_raises_an_item_that_names_the_command
test_status_json_origin_counts_what_the_base_has_that_origin_lacks
test_status_json_origin_fetched_at_ignores_an_empty_fetch_head
test_status_json_origin_in_step_says_so_and_raises_no_item
test_status_json_origin_is_as_of_the_last_fetch_and_reads_offline
test_status_json_origin_without_an_origin_has_no_counts
test_status_json_outside_git_is_an_envelope
test_status_json_pins_an_item_with_every_field
test_status_json_pull_request_items_carry_the_cache_and_the_actions
test_status_json_reports_a_refusal_as_an_envelope
test_status_json_says_upgrade_on_base_for_a_branch_behind_its_base
test_status_json_says_when_nothing_needs_you
test_status_land_todo_names_no_by_human_command_while_the_agent_is_on_it
test_status_names_a_merged_upgrade_not_brought_here
test_status_names_an_upgrade_pull_request_that_returns_to_the_release
test_status_names_an_upgrade_pull_request_waiting_for_its_merge
test_status_phase_stop_names_the_unattended_runs_for_by_human
test_status_todo_names_no_by_human_command_for_a_hidden_row
test_status_upgrade_pull_request_items_read_only_the_newest_into_the_base
test_status_upgrade_waiting_is_quiet_once_the_base_has_its_version
test_status_was_open_todo_names_no_by_human_command_while_the_agent_is_on_it
# The gate hook lines (jig_gate_hook_problems).
test_status_names_a_gate_hook_path_that_does_not_exist
# A T3/T4 design at its gate, on the page.
test_status_page_and_text_say_a_gate_is_answered
test_status_page_puts_a_stopped_run_before_a_design_at_its_gate
test_status_page_shows_a_design_waiting_at_its_gate_until_it_is_approved
# Pull request cards, read from the forge cache.
test_status_page_escapes_the_new_values_people_wrote
# jig status --open: the port starts no browser.
test_status_page_open_from_git_bash_goes_through_cmd_start
test_status_page_open_uses_the_systems_opener
test_status_page_open_without_a_browser_still_writes_the_page
# The git-step card of a finished task.
test_status_page_shows_a_finished_task_waiting_for_the_readers_git_step
"

# The tests the replay holds to the port that stay in tests/status.t.sh all the same: the parity tests of other ports
# (tests/parity-context-ts.t.sh, parity-queue-ts, parity-spec-ts, parity-knowledge-ts) record them from that file.
_PST_KEPT_FOR_OTHERS="
test_status_a_dropped_draft_is_no_longer_counted
test_status_does_not_name_a_checkmark_the_base_already_holds
test_status_in_a_worktree_counts_the_main_checkouts_drafts
test_status_omits_sources_changed_line_when_nothing_changed
test_status_page_reads_the_phases_of_an_open_epic_from_its_branch
test_status_prints_the_queue_advice_when_a_queue_exists
test_status_proposal_count_matches_knowledge_proposed_listing
test_status_queue_without_a_queue_shows_no_place
test_status_reports_proposal_count
test_status_reports_sources_changed_count
test_status_shows_epic_branch_missing
"

# The number of shares the tests are dealt into.
_PST_SHARES=16

# _pst_baseline <file> — write the baseline's tests/status.t.sh to <file>, from the checkout's git.
_pst_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PST_BASELINE" > "$1" 2> /dev/null
}

# _pst_names <file> — the tests of a tests/status.t.sh, one name per line, in file order.
_pst_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1"
}

# _pst_unreplayable — the tests left out of the replay, unreplayable or not ported, one name per line.
_pst_unreplayable() {
  printf '%s\n%s\n' "$_PST_UNREPLAYABLE" "$_PST_NOT_PORTED" | sed -e '/^$/d' -e '/^#/d'
}

# _pst_share <k> — the tests of share <k> (0-based), one `status::<test>` per line, the unreplayable ones included.
_pst_share() {
  _pst_baseline "$JIG_TEST_TMP/status.t.sh" || fail "cannot read $_PST_BASELINE (is the tag fetched?)"
  _pst_names "$JIG_TEST_TMP/status.t.sh" \
    | awk -v k="$1" -v n="$_PST_SHARES" '(NR - 1) % n == k { print "status::" $0 }'
}

# _pst_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pst_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pst_unreplayable | sed 's/^/status::/') | sed '/^$/d' || true
}

# _pst_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/status.t.sh put back. Returns 0 only for a complete, clean run.
_pst_record() {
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
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
    _pst_baseline "$own/src/tests/status.t.sh" || exit 1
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

# _pst_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pst_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pst_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path. The release copy, not this checkout: `jig status` counts what `jig upgrade`
# would install from the framework it runs from, and only the release copy is at its release tag, as it was for bash.
_pst_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  # shellcheck disable=SC2016 # $JIG_HOME is the replayed call's, expanded by the wrapper when it runs
  printf '#!/bin/sh\nexec %q "$JIG_HOME/scripts/jig-next-ts" "$@"\n' "$(command -v node)" > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pst_parity <root> <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT
# and RC.
_pst_parity() {
  local root="$1" intended="$2" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$3
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^status( |$)' \
    --port "$(_pst_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pst_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig status` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended, with at
# least one compared.
_pst_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pst_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PST_BASELINE" 2> /dev/null) || fail "cannot read $_PST_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pst_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pst_parity "$root" "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pst_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pst_parity "$root" "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pst_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_status_matches_the_recordings_of_status_share_1() {
  _pst_check status-share-1 "$(_pst_share 0)"
}

test_ts_status_matches_the_recordings_of_status_share_2() {
  _pst_check status-share-2 "$(_pst_share 1)"
}

test_ts_status_matches_the_recordings_of_status_share_3() {
  _pst_check status-share-3 "$(_pst_share 2)"
}

test_ts_status_matches_the_recordings_of_status_share_4() {
  _pst_check status-share-4 "$(_pst_share 3)"
}

test_ts_status_matches_the_recordings_of_status_share_5() {
  _pst_check status-share-5 "$(_pst_share 4)"
}

test_ts_status_matches_the_recordings_of_status_share_6() {
  _pst_check status-share-6 "$(_pst_share 5)"
}

test_ts_status_matches_the_recordings_of_status_share_7() {
  _pst_check status-share-7 "$(_pst_share 6)"
}

test_ts_status_matches_the_recordings_of_status_share_8() {
  _pst_check status-share-8 "$(_pst_share 7)"
}

test_ts_status_matches_the_recordings_of_status_share_9() {
  _pst_check status-share-9 "$(_pst_share 8)"
}

test_ts_status_matches_the_recordings_of_status_share_10() {
  _pst_check status-share-10 "$(_pst_share 9)"
}

test_ts_status_matches_the_recordings_of_status_share_11() {
  _pst_check status-share-11 "$(_pst_share 10)"
}

test_ts_status_matches_the_recordings_of_status_share_12() {
  _pst_check status-share-12 "$(_pst_share 11)"
}

test_ts_status_matches_the_recordings_of_status_share_13() {
  _pst_check status-share-13 "$(_pst_share 12)"
}

test_ts_status_matches_the_recordings_of_status_share_14() {
  _pst_check status-share-14 "$(_pst_share 13)"
}

test_ts_status_matches_the_recordings_of_status_share_15() {
  _pst_check status-share-15 "$(_pst_share 14)"
}

test_ts_status_matches_the_recordings_of_status_share_16() {
  _pst_check status-share-16 "$(_pst_share 15)"
}

# Every test of the baseline is in exactly one share; tests/status.t.sh keeps the tests left out of the replay and no other test of
# the baseline.
test_ts_status_shares_cover_every_test_once() {
  local all shares k kept left
  _pst_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PST_BASELINE"
  all=$(_pst_names "$JIG_TEST_TMP/all.t.sh" | sort)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 150 ] || fail "only $(printf '%s\n' "$all" | wc -l) tests found in $_PST_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PST_SHARES" ]; do
    shares="$shares$(_pst_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sed 's/^status:://' | sort)"
  kept=$(printf '%s\n%s\n' "$(_pst_unreplayable)" "$_PST_KEPT_FOR_OTHERS" | sed '/^$/d' | sort)
  left=$(_pst_names "$JIG_HOME/tests/status.t.sh" | grep -xF -f <(printf '%s\n' "$all") | sort || true)
  assert_eq "$kept" "$left" "tests/status.t.sh holds a test a share replays, or lost one left out of the replay"
}
