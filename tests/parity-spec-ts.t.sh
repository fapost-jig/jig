# Tests that the TypeScript port of `jig spec` (next/ts, tasks port-spec and port-spec-rest) gives the same answer as the
# bash jig for every recorded call of the subcommands it ports — new, resume, list, read, draft (port-spec) and plan,
# stop, done, link, close (port-spec-rest) — and of the dispatcher's own (help, a missing or unknown subcommand), by the
# parity check (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests are
# next/ts/test/spec-*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of those subcommands, which left tests/spec.t.sh with the port: they are taken from
# that file as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback
# baseline"; neither that file nor scripts/lib/spec.sh changed on the epic). A recording runs in a private copy of the
# release copy with that file put back, so a machine whose kept recording is gone can take it again. Those tests call
# other subcommands too (`spec epic`, `spec item`, ...) to set a scene: only the calls of the ported ones are replayed
# (`--argv`). tests/spec.t.sh keeps the tests of the subcommands still bash's alone. The two ports have each their own
# set of shares (_PSP_* and _PSP_*_REST), so that the recordings of the first stay as they were taken.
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

# The calls replayed, by their arguments joined (parity.sh --argv): the ported subcommands, and the dispatcher's own
# words (`jig spec` alone, help, an unknown subcommand).
_PSP_ARGV='^spec( (new|resume|list|read|draft|plan|stop|done|link|close|help|-h|--help|frobnicate)( |$)|$)'

# The tests outside tests/spec.t.sh that call a ported subcommand: a sample of the reports that read `spec list`, the
# drafts, and the writes' own reads.
_PSP_OTHERS="status::test_status_shows_epic_branch_missing
status::test_status_does_not_name_a_checkmark_the_base_already_holds
status::test_status_page_reads_the_phases_of_an_open_epic_from_its_branch
status::test_status_a_dropped_draft_is_no_longer_counted
status::test_status_in_a_worktree_counts_the_main_checkouts_drafts
json::test_json_revision_rises_with_every_jig_write_and_not_with_a_read
writes::test_writes_a_refusal_leaves_no_branch_for_a_later_spec_new
writes::test_writes_reads_ask_no_network
upgrade::test_upgrade_installs_spec_templates_for_a_pre_spec_install_copy_mode"

# The tests outside tests/spec.t.sh that call a subcommand of the second port: a wave run's `spec plan` among a
# worktree's tasks.
_PSP_OTHERS_REST="task::test_task_executor_wave_keeps_diffs_and_receipts_separate_after_first_merge"

# The number of shares the baseline's ported tests are split into, and the second port's.
_PSP_SHARES=6
_PSP_SHARES_REST=4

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
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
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

# _psp_parity <root> <intended> — the parity check of the kept recording, its output and status in OUT and RC.
# `spec resume` commits a merge. The recorded bash committed as the runner's identity, which tests/run.sh exports
# (GIT_AUTHOR_* and GIT_COMMITTER_*) and the recording, holding only the test's own environment, leaves out; a replay
# without it asks git for an identity a CI runner does not have. The port gets the runner's.
_psp_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PSP_ARGV" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}"
}

# _psp_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# the ported subcommands on the TypeScript port; every compared call must be equal or intended, with at least one
# compared.
_psp_check() {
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
  blob=$(git -C "$root" rev-parse "$_PSP_BASELINE" 2>/dev/null) || fail "cannot read $_PSP_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psp_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _psp_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psp_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _psp_parity "$root" "$intended"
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
  left=$(_psp_names "$JIG_HOME/tests/spec.t.sh" "$_PSP_PORTED|$_PSP_PORTED_REST" | sort)
  kept=$(printf '%s\n%s\n' "$_PSP_UNREPLAYABLE" "$_PSP_UNREPLAYABLE_REST" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "tests/spec.t.sh holds a test of a ported subcommand that a share replays, or lost an unreplayable one"
}
