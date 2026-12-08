# Tests that the TypeScript port of `jig upgrade` (next/ts/src/core/install/upgrade.ts and upgrade-land.ts, tasks port-upgrade
# and port-upgrade-rest) gives the
# same answer as the bash jig for every recorded `jig upgrade` call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md). The port's own in-process tests are next/ts/test/upgrade*.test.ts, run by tests/next-ts.t.sh
# (`npm run check`).
#
# The calls come from the bash tests of `jig upgrade`, which left the checkout with the port: they are taken from
# tests/upgrade.t.sh as it is at the baseline tag v0.51.2 (the bash oracle), put back into a private copy of the release
# copy for the recording, as tests/parity-init-ts.t.sh does for `jig init`. Only the calls of `jig upgrade` are replayed
# (`--argv`): a test that runs `jig status`, `jig verify` or `jig init` around it keeps those in bash.
# tests/upgrade.t.sh keeps the tests a replay cannot hold to the port (_PUT_UNREPLAYABLE) and the tests of what the port
# does not do yet (_PUT_NOT_PORTED).
#
# The shares are fixed by the baseline's test list, in file order, dealt out round by round; a test left out of the
# replay stays in its share for the recording, so that naming one more moves no other share's key.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig upgrade` are taken from.
_PUT_BASELINE="v0.51.2:tests/upgrade.t.sh"

# The tests the replay cannot hold to the port, kept in tests/upgrade.t.sh: one name per line, each group behind a
# comment line that says why.
_PUT_UNREPLAYABLE="
# A plain \`jig upgrade\` (no --from) run by a project's installed copy: its source is the recorded or the global
# framework, while a port run from the checkout reads the checkout it belongs to (as for \`jig init\`).
test_init_from_the_global_jig_records_global_and_upgrade_reads_it
test_upgrade_does_not_fall_back_to_an_older_global_for_unreleased_code
test_upgrade_does_not_fall_back_to_an_older_global_jig
test_upgrade_does_not_read_a_recorded_global_that_is_older
test_upgrade_dry_run_says_nothing_about_config_keys
test_upgrade_json_reports_nothing_to_do_and_refuses_an_argument_as_usage
test_upgrade_missing_from_falls_back_to_manifest_source
test_upgrade_names_config_keys_the_project_file_does_not_mention
test_upgrade_reads_from_the_global_jig_when_the_recorded_source_is_not_here
test_upgrade_says_nothing_about_config_keys_when_the_file_mentions_them_all
test_upgrade_still_dies_without_from_when_source_root_gone
test_upgrade_without_any_source_names_where_it_looked_not_the_foreign_path
# A stub \`ln\` that copies on PATH stands in for Git Bash: the port makes its links through the file system, not \`ln\`.
test_upgrade_link_mode_refuses_when_only_copying_links_are_available
# The newly installed dispatcher answers the self-check in bash; the port runs no bash, so it checks the install itself.
test_upgrade_copy_mode_replaces_the_running_dispatcher_without_running_its_tail
test_upgrade_names_what_is_still_not_installed
# The hand-off goes to another program: bash execs the source's (or the global jig's) bash dispatcher, patched to print
# NEW-DISPATCHER; the port starts that jig's own port launcher, which the patch never reaches. The port's hand-off is
# held by next/ts/test/upgrade-handoff.test.ts.
test_upgrade_hands_itself_to_newer_code
test_upgrade_land_is_handed_to_a_newer_global_jig
# No call of \`jig upgrade\` of its own is recorded: these ask bash's upgrade_pending through \`jig status\` and \`jig
# doctor\`, or run upgrade where the recorder does not see it; that bash code stays until status and doctor are ported.
test_upgrade_a_terminal_reader_does_not_blind_the_pending_check
test_upgrade_in_a_bare_repositorys_worktree_does_not_name_a_main_checkout
test_upgrade_pending_is_unknown_for_an_unreleased_source
# A busy record held by the test's own shell, whose pid is gone when the call is replayed.
test_upgrade_stops_while_verify_runs_in_this_checkout
test_upgrade_does_not_move_a_base_under_a_running_verify
test_upgrade_refuses_while_a_write_holds_the_lock
# The source's own bash upgrade.sh is patched to stage one more file: the port's self-check runs the port, not the
# source's bash, so the patch never reaches it.
test_upgrade_a_terminal_reader_still_hears_what_is_not_installed
"

# The tests of what the port does not do yet, kept in tests/upgrade.t.sh with the bash code they test: one name per
# line, each group behind a comment line that names it.
_PUT_NOT_PORTED="
"

# The number of shares the tests are dealt into.
_PUT_SHARES=16

# _put_baseline <file> — write the baseline's tests/upgrade.t.sh to <file>, from the checkout's git.
_put_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PUT_BASELINE" > "$1" 2> /dev/null
}

# _put_names <file> — the tests of a tests/upgrade.t.sh, one name per line, in file order.
_put_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1"
}

# _put_unreplayable — the tests left out of the replay, unreplayable or not ported, one name per line.
_put_unreplayable() {
  printf '%s\n%s\n' "$_PUT_UNREPLAYABLE" "$_PUT_NOT_PORTED" | sed -e '/^$/d' -e '/^#/d'
}

# _put_share <k> — the tests of share <k> (0-based), one `upgrade::<test>` per line, the unreplayable ones included.
_put_share() {
  _put_baseline "$JIG_TEST_TMP/upgrade.t.sh" || fail "cannot read $_PUT_BASELINE (is the tag fetched?)"
  _put_names "$JIG_TEST_TMP/upgrade.t.sh" \
    | awk -v k="$1" -v n="$_PUT_SHARES" '(NR - 1) % n == k { print "upgrade::" $0 }'
}

# _put_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_put_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_put_unreplayable | sed 's/^/upgrade::/') | sed '/^$/d' || true
}

# _put_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/upgrade.t.sh put back. Returns 0 only for a complete, clean run.
_put_record() {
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
    _put_baseline "$own/src/tests/upgrade.t.sh" || exit 1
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

# _put_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_put_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _put_port <root> — the program the replay runs: a wrapper that starts the launcher with this Node, by full path.
_put_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  printf '#!/bin/sh\nexec %q %q "$@"\n' "$(command -v node)" "$1/scripts/jig-next-ts" > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _put_parity <root> <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT
# and RC.
_put_parity() {
  local root="$1" intended="$2" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$3
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^upgrade( |$)' \
    --port "$(_put_port "$root")" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _put_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig upgrade` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended, with at
# least one compared.
_put_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_put_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PUT_BASELINE" 2> /dev/null) || fail "cannot read $_PUT_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _put_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _put_parity "$root" "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _put_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _put_parity "$root" "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_put_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_1() {
  _put_check upgrade-share-1 "$(_put_share 0)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_2() {
  _put_check upgrade-share-2 "$(_put_share 1)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_3() {
  _put_check upgrade-share-3 "$(_put_share 2)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_4() {
  _put_check upgrade-share-4 "$(_put_share 3)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_5() {
  _put_check upgrade-share-5 "$(_put_share 4)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_6() {
  _put_check upgrade-share-6 "$(_put_share 5)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_7() {
  _put_check upgrade-share-7 "$(_put_share 6)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_8() {
  _put_check upgrade-share-8 "$(_put_share 7)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_9() {
  _put_check upgrade-share-9 "$(_put_share 8)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_10() {
  _put_check upgrade-share-10 "$(_put_share 9)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_11() {
  _put_check upgrade-share-11 "$(_put_share 10)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_12() {
  _put_check upgrade-share-12 "$(_put_share 11)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_13() {
  _put_check upgrade-share-13 "$(_put_share 12)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_14() {
  _put_check upgrade-share-14 "$(_put_share 13)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_15() {
  _put_check upgrade-share-15 "$(_put_share 14)"
}

test_ts_upgrade_matches_the_recordings_of_upgrade_share_16() {
  _put_check upgrade-share-16 "$(_put_share 15)"
}

# Every test of the baseline is in exactly one share; tests/upgrade.t.sh keeps the tests left out of the replay and no other test of
# the baseline.
test_ts_upgrade_shares_cover_every_test_once() {
  local all shares k kept left
  _put_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PUT_BASELINE"
  all=$(_put_names "$JIG_TEST_TMP/all.t.sh" | sort)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 150 ] || fail "only $(printf '%s\n' "$all" | wc -l) tests found in $_PUT_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PUT_SHARES" ]; do
    shares="$shares$(_put_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sed 's/^upgrade:://' | sort)"
  kept=$(_put_unreplayable | sort)
  left=$(_put_names "$JIG_HOME/tests/upgrade.t.sh" | grep -xF -f <(printf '%s\n' "$all") | sort || true)
  assert_eq "$kept" "$left" "tests/upgrade.t.sh holds a test a share replays, or lost one left out of the replay"
}
