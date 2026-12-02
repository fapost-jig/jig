# Tests that the TypeScript port of the writes in Jig's own tree (next/ts/src/core/owntree, task port-owntree) gives the
# same answer as the bash jig for every recorded call of the two commands built on it — `jig writes` (list, ship) and
# `jig refresh` — by the parity check (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests are
# next/ts/test/owntree-*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of those commands, which left the checkout with the port: they are taken from
# tests/writes.t.sh and tests/refresh.t.sh as they are at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The
# bash oracle is the rollback baseline"; scripts/lib/owntree.sh, writes.sh and refresh.sh changed on the epic only in
# comments). A recording runs in a private copy of the release copy with both files put back, so a machine whose kept
# recording is gone can take it again. Those tests call the writers too (`spec item`, `knowledge accept`, ...) to set a
# scene: only the calls of `writes` and `refresh` are replayed (`--argv`). The writers are bash's until port-owntree-users,
# and tests/writes.t.sh keeps the tests whose subject is a write rather than these commands; the ones of them that call
# `jig writes` or `jig refresh` are replayed too, as a share of their own. tests/refresh.t.sh keeps the tests of the two
# readers `jig status` shares with refresh (jig_origin_fetched_at, jig_origin_counts), which call no command.
#
# Everything else is as in tests/parity-spec-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the checkout's sources, and
# judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baselines the bash tests are taken from.
_PWR_BASELINE_WRITES="v0.51.2:tests/writes.t.sh"
_PWR_BASELINE_REFRESH="v0.51.2:tests/refresh.t.sh"
# The tests of `jig spec item` left tests/spec.t.sh with its port (task port-owntree-users): the one of them listed among
# the others below is recorded from this copy, put back with the two above.
_PWR_BASELINE_SPEC="v0.51.2:tests/spec.t.sh"

# The tests of the baseline's tests/writes.t.sh whose subject is `jig writes` or `jig refresh`: by name.
_PWR_PORTED_WRITES='^test_writes_(ship|list)_|^test_refresh_'

# The tests of the baseline's tests/refresh.t.sh whose subject is `jig refresh`: by name.
_PWR_PORTED_REFRESH='^test_refresh_'

# The ported tests a replay cannot hold to the port, kept in tests/writes.t.sh and in no share. Both hold the lock as
# "another write" whose pid is the test's own shell: alive while the test runs, gone when the recording is replayed, so a
# replay takes the lock back where the recorded call found it held — bash as much as the port.
_PWR_UNREPLAYABLE="test_refresh_leaves_a_write_while_another_write_holds_the_lock
test_writes_ship_leaves_the_record_to_a_write_that_holds_the_lock_after_the_merge"

# The calls replayed, by their arguments joined (parity.sh --argv).
_PWR_ARGV='^(writes|refresh)( |$)'

# The tests that call `jig writes` or `jig refresh` and stay where they are: the writes' own tests in tests/writes.t.sh,
# recorded from the baseline's copy like the rest, and two in other files (the spec one from the baseline's spec.t.sh).
_PWR_OTHERS="writes::test_writes_a_failed_push_is_an_answer_and_writes_ship_carries_it_on
writes::test_writes_a_person_on_a_branch_of_that_name_is_not_a_write_that_waits
writes::test_writes_a_refused_commit_leaves_an_earlier_edit_waiting
writes::test_writes_a_refused_commit_leaves_nothing_waiting
writes::test_writes_a_stalled_origin_costs_the_write_its_push_not_the_lock
writes::test_writes_after_a_squash_merge_cut_a_new_name_and_leave_the_old_alone
writes::test_writes_at_merge_do_not_wait_for_ci_and_say_how_to_merge
writes::test_writes_from_a_linked_worktree_share_the_clones_tree_and_records
writes::test_writes_keep_what_a_merged_pull_request_did_not_hold
writes::test_writes_know_origin_held_a_branch_it_dropped_after_a_prune_and_a_failed_push
writes::test_writes_leave_out_what_a_person_has_not_pushed_on_their_base
writes::test_writes_on_a_base_origin_does_not_have_commit_here_and_ship_refuses_to_send_them
writes::test_writes_reads_ask_no_network
writes::test_writes_refuse_a_persons_commit_whatever_number_of_branches_origin_has
writes::test_writes_refuse_a_write_that_still_waits_for_another_base
writes::test_writes_refuse_to_strand_edits_never_sent_above_a_branch_origin_dropped
writes::test_writes_refuse_to_strand_edits_never_sent_above_a_closed_pull_request
writes::test_writes_say_pushed_only_when_origin_holds_the_tip_after_a_failed_push
writes::test_writes_say_pushed_only_when_origin_holds_the_tip_at_a_lower_level
spec::test_spec_item_a_move_that_changes_nothing_commits_nothing
status::test_status_json_origin_behind_raises_an_item_that_names_the_command"

# The number of shares each baseline's ported tests are split into, and the others'.
_PWR_SHARES_WRITES=5
_PWR_SHARES_REFRESH=4
_PWR_SHARES_OTHERS=3

# _pwr_baseline <spec> <file> — write the baseline <spec> (`<tag>:<path>`) to <file>, from the checkout's git.
_pwr_baseline() {
  git -C "$(_nts_root)" cat-file blob "$1" > "$2" 2>/dev/null
}

# _pwr_names <file> <ported regex> — the ported tests of a test file, one name per line, in file order.
_pwr_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" | grep -E "$2" || true
}

# _pwr_split <k> <shares> — the lines of stdin whose place, counted from 0, leaves <k> divided by <shares>.
_pwr_split() {
  awk -v k="$1" -v n="$2" '(NR - 1) % n == k { print }'
}

# _pwr_share_writes <k> — the tests of share <k> (0-based) of tests/writes.t.sh's ported ones, `writes::<test>` per line.
_pwr_share_writes() {
  _pwr_baseline "$_PWR_BASELINE_WRITES" "$JIG_TEST_TMP/writes.t.sh" || fail "cannot read $_PWR_BASELINE_WRITES (is the tag fetched?)"
  _pwr_names "$JIG_TEST_TMP/writes.t.sh" "$_PWR_PORTED_WRITES" | grep -vxF -e "$_PWR_UNREPLAYABLE" \
    | _pwr_split "$1" "$_PWR_SHARES_WRITES" | sed 's/^/writes::/'
}

# _pwr_share_refresh <k> — the same for tests/refresh.t.sh, `refresh::<test>` per line.
_pwr_share_refresh() {
  _pwr_baseline "$_PWR_BASELINE_REFRESH" "$JIG_TEST_TMP/refresh.t.sh" || fail "cannot read $_PWR_BASELINE_REFRESH (is the tag fetched?)"
  _pwr_names "$JIG_TEST_TMP/refresh.t.sh" "$_PWR_PORTED_REFRESH" | grep -vxF -e "$_PWR_UNREPLAYABLE" \
    | _pwr_split "$1" "$_PWR_SHARES_REFRESH" | sed 's/^/refresh::/'
}

# _pwr_share_others <k> — share <k> of the others.
_pwr_share_others() {
  printf '%s\n' "$_PWR_OTHERS" | _pwr_split "$1" "$_PWR_SHARES_OTHERS"
}

# _pwr_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baselines' test files put back. Returns 0 only for a complete, clean run.
_pwr_record() {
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
    _pwr_baseline "$_PWR_BASELINE_WRITES" "$own/src/tests/writes.t.sh" || exit 1
    _pwr_baseline "$_PWR_BASELINE_REFRESH" "$own/src/tests/refresh.t.sh" || exit 1
    _pwr_baseline "$_PWR_BASELINE_SPEC" "$own/src/tests/spec.t.sh" || exit 1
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

# _pwr_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pwr_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pwr_parity <root> <intended> — the parity check of the kept recording, its output and status in OUT and RC. `writes
# ship` cuts a branch again and `refresh` fast-forwards, as the runner's identity, which tests/run.sh exports and the
# recording leaves out; the port gets the runner's, as in tests/parity-spec-ts.t.sh.
_pwr_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PWR_ARGV" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}"
}

# _pwr_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `writes` and `refresh` on the TypeScript port; every compared call must be equal or intended, with at least one
# compared.
_pwr_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blobs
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
  blobs=$(git -C "$root" rev-parse "$_PWR_BASELINE_WRITES" "$_PWR_BASELINE_REFRESH" 2>/dev/null | tr '\n' ' ') \
    || fail "cannot read the baselines (is the tag fetched?)"
  # The spec baseline is a line of the key only of a share that records a test of it.
  case "$list" in
    spec::* | *"
spec::"*)
      blobs="$blobs$(git -C "$root" rev-parse "$_PWR_BASELINE_SPEC" 2>/dev/null)" || fail "cannot read $_PWR_BASELINE_SPEC" ;;
  esac
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baselines' test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blobs")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pwr_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pwr_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pwr_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pwr_parity "$root" "$intended"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pwr_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_writes_matches_the_recordings_of_writes_share_1() {
  _pwr_check writes-share-1 "$(_pwr_share_writes 0)"
}

test_ts_writes_matches_the_recordings_of_writes_share_2() {
  _pwr_check writes-share-2 "$(_pwr_share_writes 1)"
}

test_ts_writes_matches_the_recordings_of_writes_share_3() {
  _pwr_check writes-share-3 "$(_pwr_share_writes 2)"
}

test_ts_writes_matches_the_recordings_of_writes_share_4() {
  _pwr_check writes-share-4 "$(_pwr_share_writes 3)"
}

test_ts_writes_matches_the_recordings_of_writes_share_5() {
  _pwr_check writes-share-5 "$(_pwr_share_writes 4)"
}

test_ts_refresh_matches_the_recordings_of_refresh_share_1() {
  _pwr_check refresh-share-1 "$(_pwr_share_refresh 0)"
}

test_ts_refresh_matches_the_recordings_of_refresh_share_2() {
  _pwr_check refresh-share-2 "$(_pwr_share_refresh 1)"
}

test_ts_refresh_matches_the_recordings_of_refresh_share_3() {
  _pwr_check refresh-share-3 "$(_pwr_share_refresh 2)"
}

test_ts_refresh_matches_the_recordings_of_refresh_share_4() {
  _pwr_check refresh-share-4 "$(_pwr_share_refresh 3)"
}

test_ts_writes_matches_the_recordings_of_other_tests_share_1() {
  _pwr_check writes-others-1 "$(_pwr_share_others 0)"
}

test_ts_writes_matches_the_recordings_of_other_tests_share_2() {
  _pwr_check writes-others-2 "$(_pwr_share_others 1)"
}

test_ts_writes_matches_the_recordings_of_other_tests_share_3() {
  _pwr_check writes-others-3 "$(_pwr_share_others 2)"
}

# Every ported test of both baselines is in exactly one share but the unreplayable ones; tests/writes.t.sh and
# tests/refresh.t.sh keep those and no other test whose subject is `writes` or `refresh`, and every other replayed test
# is still where the list says.
test_ts_writes_shares_cover_every_ported_test_once() {
  local all shares k left kept t
  _pwr_baseline "$_PWR_BASELINE_WRITES" "$JIG_TEST_TMP/w.t.sh" || fail "cannot read $_PWR_BASELINE_WRITES"
  _pwr_baseline "$_PWR_BASELINE_REFRESH" "$JIG_TEST_TMP/r.t.sh" || fail "cannot read $_PWR_BASELINE_REFRESH"
  all=$( { _pwr_names "$JIG_TEST_TMP/w.t.sh" "$_PWR_PORTED_WRITES" | grep -vxF -e "$_PWR_UNREPLAYABLE" | sed 's/^/writes::/'
    _pwr_names "$JIG_TEST_TMP/r.t.sh" "$_PWR_PORTED_REFRESH" | grep -vxF -e "$_PWR_UNREPLAYABLE" | sed 's/^/refresh::/'; } | sort)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 40 ] || fail "only $(printf '%s\n' "$all" | wc -l) ported tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PWR_SHARES_WRITES" ]; do
    shares="$shares$(_pwr_share_writes "$k")
"
    k=$((k + 1))
  done
  k=0
  while [ "$k" -lt "$_PWR_SHARES_REFRESH" ]; do
    shares="$shares$(_pwr_share_refresh "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  left=$( { _pwr_names "$JIG_HOME/tests/writes.t.sh" "$_PWR_PORTED_WRITES"
    _pwr_names "$JIG_HOME/tests/refresh.t.sh" "$_PWR_PORTED_REFRESH"; } | sort)
  kept=$(printf '%s\n' "$_PWR_UNREPLAYABLE" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "a test file holds a test of writes or refresh that a share replays, or lost an unreplayable one"
  _pwr_baseline "$_PWR_BASELINE_SPEC" "$JIG_TEST_TMP/spec.t.sh" || fail "cannot read $_PWR_BASELINE_SPEC"
  while IFS= read -r t; do
    if [ "${t%%::*}" = spec ]; then
      grep -q "^${t#*::}()" "$JIG_TEST_TMP/spec.t.sh" || fail "$t is listed among the others but is not in $_PWR_BASELINE_SPEC"
      continue
    fi
    grep -q "^${t#*::}()" "$JIG_HOME/tests/${t%%::*}.t.sh" || fail "$t is listed among the others but is not in tests/${t%%::*}.t.sh"
  done <<EOT
$_PWR_OTHERS
EOT
}
