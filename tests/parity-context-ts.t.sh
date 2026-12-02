# Tests that the TypeScript port of `jig context` (next/ts, task pilot-context-ts) gives the same
# answer as the bash jig for every recorded `jig context` call, by the parity check
# (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests are next/ts/test/,
# run by tests/next-ts.t.sh (`npm run check`).
#
# Every test takes its own recording, because tests run in parallel subshells: the bash tests that
# call `jig context` run under `JIG_RECORD` (a nested tests/run.sh of this release copy, one job),
# then the recorded `context` calls are replayed on the port. A recording is machine-local (it
# carries this machine's paths) and takes minutes, so it is kept in tests/parity/recordings under a
# key of the bash sources it ran and of the recorder, and recorded anew only when the key changes
# (adr-20261130-parity-recordings-are-kept-per-machine-by-a-key, tests/lib/parity-cache.sh). The
# bash tests are split into shares so the jobs of a run carry them side by side: a replay costs a
# few seconds per call, and one test holding all of them would take a quarter of an hour on its own.
# A share is every fifth test of tests/context.t.sh, by its place in the file, so a test added
# there lands in a share without this file changing; the tests of other files that call
# `jig context` are a share of their own, listed below.
#
# The port runs from the checkout's sources (`$ROOT/scripts/jig-next-ts`), not from the world's
# release copy: the copy is built from the files git lists, which leave out next/ts/node_modules,
# and the port needs its dependencies. The sources are this working tree's, as the copy's are, and
# nothing `jig context` prints names the framework's directory.
#
# The recording is taken in the C locale. Several of bash's sorts in scripts/lib/context.sh carry no
# `LC_ALL=C` and follow the caller's locale (`en_US.UTF-8` puts `features/x.md` before `GLOSSARY.md`);
# the ports sort by bytes in every locale, as the spec decides ("sorting is byte order"). In the C
# locale both orders are the same, so the recorded order proves the rest of the call; the locale's
# order is a difference of the ports that tests/parity/intended.tsv does not count.
#
# Intended differences are in tests/parity/intended.tsv (port `ts`, or `*` for both ports), each
# with its reason. Node 22.18 or later is needed, as for tests/next-ts.t.sh: without it these fail.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The tests outside tests/context.t.sh that call `jig context`. tests/queue.t.sh left the checkout
# with the port of `jig queue` (task port-queue-read), and its one test here with it.
_PCT_OTHERS="checkout::test_checkout_taken_record_is_written_by_a_command_that_works_the_task
knowledge::test_new_adr_proposed_is_listed_checked_and_promoted_to_accepted
knowledge::test_new_feature_proposed_not_resolved_by_context_until_accepted
knowledge::test_rejected_document_does_not_resolve_via_context
knowledge::test_check_fails_when_two_stubs_link_the_same_source
knowledge::test_new_copy_passes_knowledge_check_with_domains
knowledge::test_new_copy_not_resolved_by_context_until_accepted
spec::test_spec_is_not_knowledge
status::test_status_omits_review_stale_when_the_receipt_is_current
status::test_status_queue_without_a_queue_shows_no_place
task::test_task_pause_if_requested_shows_why_the_cancel_was_refused
task::test_task_actions_of_an_invalid_git_level_agree_with_their_commands
task::test_parked_tasks_start_no_process_per_ready_task
task::test_context_starts_no_process_per_document_it_does_not_select
task::test_context_starts_no_process_for_the_source_of_a_stub"

# The tests whose calls a Windows replay does not rebuild yet: they plant or resolve a directory link,
# which jig makes there as an NTFS junction (jig_link_dir). The replay makes such links the same way
# (tests/lib/parity.sh, _world_finish), but on windows-latest that failed in its first run (run
# 46463885022: "could not make the directory link", and the slow restore's `ln -s` refused), so they are
# left out of the list `_pct_check` records and replays on Windows only; the shares keep the same
# composition on every system.
_PCT_UNREPLAYABLE_ON_WINDOWS="context::test_context_a_worktree_resolves_links_from_the_main_checkout
context::test_context_writers_refuse_a_planted_tasks_link"

# The number of shares tests/context.t.sh is split into.
_PCT_SHARES=5

# _pct_share <k> — the tests of share <k> (0-based) of tests/context.t.sh, one `context::<test>`
# per line: every test whose place in the file, counted from 0, leaves <k> divided by the shares.
_pct_share() {
  _pct_context_tests | awk -v k="$1" -v n="$_PCT_SHARES" '(NR - 1) % n == k { print "context::" $0 }'
}

# _pct_context_tests — the tests of tests/context.t.sh in file order.
_pct_context_tests() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_HOME/tests/context.t.sh"
}

# _pct_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of this
# release copy. Returns 0 only for a complete, clean run: a recording with a failing test is used
# by the run that took it, so the port is still judged, but never kept.
# The baseline the tests of `jig knowledge` named in the shares are taken from.
_PCT_KNOWLEDGE_BASELINE="v0.51.2:tests/knowledge.t.sh"

_pct_record() {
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
    # tests/knowledge.t.sh left the checkout with the port of `jig knowledge` (task port-owntree-users): its tests are
    # recorded from the copy at the baseline tag v0.51.2, put back into a private copy of the release copy.
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
    git -C "$(_nts_root)" cat-file blob "$_PCT_KNOWLEDGE_BASELINE" > "$own/src/tests/knowledge.t.sh" 2>/dev/null || exit 1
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

# _pct_check <name> <tests, one per line> — take the recording of those tests (kept under <name>),
# replay their `jig context` calls on the TypeScript port; every compared call must be equal or
# intended, with at least one compared. On Windows the tests of _PCT_UNREPLAYABLE_ON_WINDOWS are
# left out of the list first.
# _pct_report_diffs <report-dir> — the first lines of each view that differs, for the failure
# message: a difference seen only on a CI machine can then be read without that machine.
_pct_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

_pct_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      list=$(printf '%s\n' "$list" | grep -vxF "$_PCT_UNREPLAYABLE_ON_WINDOWS" || true)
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
  blob=$(git -C "$root" rev-parse "$_PCT_KNOWLEDGE_BASELINE" 2>/dev/null) || fail "cannot read $_PCT_KNOWLEDGE_BASELINE (is the tag fetched?)"
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pct_record "$name" "$tmproot" "$list"
  # A recorded test that fails is the bash suite's own business, not the port's: its calls up to
  # the failure are recorded all the same. A recording that did not happen is a failure.
  assert_file "$PCACHE_DIR/FORMAT"
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command context \
    --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  # A kept recording replays on the very paths it was recorded on, every run: a replay killed half
  # way leaves debris on them (parity.sh says `path taken`), and every later replay of that entry
  # fails on it. Only that is cured by recording again, on fresh paths, before anything is judged;
  # any other error is judged as it is.
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pct_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command context \
      --port "$root/scripts/jig-next-ts" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report"
  fi
  # The test library has no cleanup hook: an unkept recording and the lock go before the
  # assertions can fail.
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pct_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_context_matches_the_recordings_of_context_share_1() {
  _pct_check context-share-1 "$(_pct_share 0)"
}

test_ts_context_matches_the_recordings_of_context_share_2() {
  _pct_check context-share-2 "$(_pct_share 1)"
}

test_ts_context_matches_the_recordings_of_context_share_3() {
  _pct_check context-share-3 "$(_pct_share 2)"
}

test_ts_context_matches_the_recordings_of_context_share_4() {
  _pct_check context-share-4 "$(_pct_share 3)"
}

test_ts_context_matches_the_recordings_of_context_share_5() {
  _pct_check context-share-5 "$(_pct_share 4)"
}

test_ts_context_matches_the_recordings_of_other_files_that_call_it() {
  _pct_check context-others "$_PCT_OTHERS"
}

# The shares cover every test of tests/context.t.sh, each exactly once.
test_ts_context_shares_cover_every_context_test_once() {
  local all shares k
  all=$(grep -c '^test_[A-Za-z0-9_]*()' "$JIG_HOME/tests/context.t.sh")
  shares=""
  k=0
  while [ "$k" -lt "$_PCT_SHARES" ]; do
    shares="$shares$(_pct_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
}
