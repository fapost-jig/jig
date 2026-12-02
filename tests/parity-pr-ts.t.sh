# Tests that the TypeScript port of `jig pr` (next/ts, task port-pr) gives the same answer as the bash jig for every
# recorded call of it, by the parity check (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests
# are next/ts/test/pr*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig pr`, which left tests/pr.t.sh with the port: they are taken from that file
# as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback baseline"). A
# recording runs in a private copy of the release copy with that file put back, so a machine whose kept recording is
# gone can take it again. Those tests call other commands too (`jig housekeeping`, git) to set a scene: only the calls
# of `jig pr` are replayed (`--argv`). tests/pr.t.sh keeps the tests of what is not `jig pr` itself: a library function
# of pr.sh, jig_glab_fields and `jig housekeeping`. The tests of `jig pr reviewers` live in tests/task.t.sh, among those
# of `jig task ship --reviewer`, and are not replayed here.
#
# Everything else is as in tests/parity-gh-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the checkout's sources, and
# judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig pr` are taken from.
_PPR_BASELINE="v0.51.2:tests/pr.t.sh"

# The tests of the baseline's tests/pr.t.sh that stay in bash and are in no share: they test a library function of
# bash (the issue-pattern setter of pr.sh, jig_glab_fields of common.sh) or another command (`jig housekeeping`).
_PPR_KEPT='^test_(pr_issue_pattern_setter_registers_its_temp_file_in_the_caller|pr_housekeeping_leaves_a_fetched_pull_request_alone|glab_fields_[a-z_]+)$'

# The ported tests a replay cannot hold to the port, kept in tests/pr.t.sh and in no share (none: add one only with the
# reason a replay cannot hold it).
_PPR_UNREPLAYABLE=""

# The calls replayed, by their arguments joined (parity.sh --argv): `jig pr` and whatever it is given.
_PPR_ARGV='^pr( |$)'

# The number of shares the baseline's ported tests are split into.
_PPR_SHARES=8

# _ppr_baseline <file> — write the baseline's tests/pr.t.sh to <file>, from the checkout's git.
_ppr_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PPR_BASELINE" > "$1" 2>/dev/null
}

# _ppr_names <file> — the ported tests of a tests/pr.t.sh, one name per line, in file order.
_ppr_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" | grep -vE "$_PPR_KEPT" || true
}

# _ppr_share <k> — the tests of share <k> (0-based), one `pr::<test>` per line: every ported test whose place among
# them, counted from 0, leaves <k> divided by the shares.
_ppr_share() {
  _ppr_baseline "$JIG_TEST_TMP/pr.t.sh" || fail "cannot read $_PPR_BASELINE (is the tag fetched?)"
  _ppr_names "$JIG_TEST_TMP/pr.t.sh" | grep -vxF "$_PPR_UNREPLAYABLE" \
    | awk -v k="$1" -v n="$_PPR_SHARES" '(NR - 1) % n == k { print "pr::" $0 }'
}

# _ppr_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/pr.t.sh put back. Returns 0 only for a complete, clean run.
_ppr_record() {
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
    _ppr_baseline "$own/src/tests/pr.t.sh" || exit 1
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

# _ppr_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_ppr_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _ppr_parity <root> <intended> — the parity check of the kept recording, its output and status in OUT and RC.
_ppr_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PPR_ARGV" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report"
}

# _ppr_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig pr` on the TypeScript port; every compared call must be equal or intended, with at least one compared.
_ppr_check() {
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
  blob=$(git -C "$root" rev-parse "$_PPR_BASELINE" 2>/dev/null) || fail "cannot read $_PPR_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ppr_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _ppr_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ppr_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _ppr_parity "$root" "$intended"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_ppr_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_pr_matches_the_recordings_of_pr_share_1() {
  _ppr_check pr-share-1 "$(_ppr_share 0)"
}

test_ts_pr_matches_the_recordings_of_pr_share_2() {
  _ppr_check pr-share-2 "$(_ppr_share 1)"
}

test_ts_pr_matches_the_recordings_of_pr_share_3() {
  _ppr_check pr-share-3 "$(_ppr_share 2)"
}

test_ts_pr_matches_the_recordings_of_pr_share_4() {
  _ppr_check pr-share-4 "$(_ppr_share 3)"
}

test_ts_pr_matches_the_recordings_of_pr_share_5() {
  _ppr_check pr-share-5 "$(_ppr_share 4)"
}

test_ts_pr_matches_the_recordings_of_pr_share_6() {
  _ppr_check pr-share-6 "$(_ppr_share 5)"
}

test_ts_pr_matches_the_recordings_of_pr_share_7() {
  _ppr_check pr-share-7 "$(_ppr_share 6)"
}

test_ts_pr_matches_the_recordings_of_pr_share_8() {
  _ppr_check pr-share-8 "$(_ppr_share 7)"
}

# `jig pr reviewers`: its bash tests are in tests/task.t.sh, among those of `jig task ship --reviewer`, which stays in
# bash; they stay there, recorded from the live file, and only their calls of `jig pr` are replayed.
_PPR_REVIEWERS="task::test_pr_reviewers_lists_recent_reviewers_then_everyone
task::test_pr_reviewers_reads_gitlab
task::test_task_ship_and_pr_reviewers_read_a_large_assignable_list
task::test_task_ship_reviewer_and_pr_reviewers_refuse_missing_values
task::test_pr_reviewers_without_a_forge_is_forge_unavailable"

test_ts_pr_reviewers_matches_the_recordings_of_task_tests() {
  _ppr_check pr-reviewers "$_PPR_REVIEWERS"
}

# Every ported test of the baseline is in exactly one share but the unreplayable ones; tests/pr.t.sh keeps those and no
# other test of `jig pr`.
test_ts_pr_shares_cover_every_ported_test_once() {
  local all shares k left kept
  _ppr_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PPR_BASELINE"
  all=$(_ppr_names "$JIG_TEST_TMP/all.t.sh" | grep -cvxF "$_PPR_UNREPLAYABLE")
  [ "$all" -gt 60 ] || fail "only $all tests found in $_PPR_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PPR_SHARES" ]; do
    shares="$shares$(_ppr_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
  left=$(_ppr_names "$JIG_HOME/tests/pr.t.sh" | sort)
  kept=$(printf '%s\n' "$_PPR_UNREPLAYABLE" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "tests/pr.t.sh holds a test of jig pr that a share replays, or lost an unreplayable one"
}
