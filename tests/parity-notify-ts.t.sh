# Tests that the TypeScript port of `jig notify` (next/ts, task port-small-commands) gives the same answer as the bash
# jig for every recorded call of it, and of `jig spec stop` where a phase run's stop reaches Telegram, by the parity check
# (tests/lib/parity.sh, conventions/parity.md). The port's own in-process tests are next/ts/test/notify.test.ts, run by
# tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig notify` and of a phase run's stop, which left tests/notify.t.sh with the
# port: they are taken from that file as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash
# oracle is the rollback baseline"). A recording runs in a private copy of the release copy with that file put back.
# Those tests call other commands too (`jig task`, `jig config`, `jig status`) to set a scene: only the calls of
# `jig notify` and `jig spec stop` are replayed (`--argv`). tests/notify.t.sh keeps the tests of the autopilot's
# messages, the waiting session's hook and `jig status`, which are still bash's, and the unreplayable ones below.
#
# Everything else is as in tests/parity-spec-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the checkout's sources, and
# judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig notify` are taken from.
_PNT_BASELINE="v0.51.2:tests/notify.t.sh"

# The tests of the baseline's tests/notify.t.sh that are `jig notify`'s and a phase run's stop's: by name.
_PNT_PORTED='^test_notify_(test_|setup_|usage_and_unknown_subcommands$|a_phase_runs_|an_unattended_phase_runs_)'

# The ported tests a replay cannot hold to the port, kept in tests/notify.t.sh and in no share. The stub curl of a test
# that reaches it lives beside the test's directory, outside what the recorder keeps, so a replay would find the real
# curl and reach Telegram. A phase run's stop that
# sends hands the send to a detached sender, whose files appear after the call returned, whenever it ends: the recorded
# tree and the replayed one race it (the port's tests cover the send). `notify test` with no curl runs under a PATH
# without node, where the port cannot start. And the setup tests that answer its questions run the bash library under
# `bash -c` with a terminal stood in for, which no recording holds (the port's tests answer them through its terminal).
_PNT_UNREPLAYABLE="test_notify_test_sends_one_message_through_the_autopilot_path
test_notify_test_prints_telegrams_answer_and_fails
test_notify_test_masks_the_token_in_curls_complaint
test_notify_test_names_what_still_holds_messages_back
test_notify_a_phase_runs_stop_names_the_spec_the_phase_and_the_need
test_notify_an_unattended_phase_runs_stop_asks_for_nothing
test_notify_a_phase_runs_failed_send_shows_in_status_by_spec
test_notify_test_says_curl_is_missing
test_notify_setup_writes_both_keys_and_sends_the_test
test_notify_setup_leaves_the_token_readable_by_its_owner_only
test_notify_setup_keeps_what_is_set_on_enter
test_notify_setup_writes_nothing_for_a_wrong_token_or_chat_id
test_notify_setup_keeps_the_settings_when_the_test_fails
test_notify_setup_refuses_a_local_file_git_does_not_ignore
test_notify_setup_gives_up_when_nobody_types"

# The calls replayed, by their arguments joined (parity.sh --argv): `jig notify` with its words, and `jig spec stop`.
_PNT_ARGV='^(notify|spec stop)( |$)'

# The number of shares the baseline's ported tests are split into.
_PNT_SHARES=2

# _pnt_baseline <file> — write the baseline's tests/notify.t.sh to <file>, from the checkout's git.
_pnt_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PNT_BASELINE" > "$1" 2>/dev/null
}

# _pnt_names <file> — the ported tests of a tests/notify.t.sh, one name per line, in file order.
_pnt_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" | grep -E "$_PNT_PORTED" || true
}

# _pnt_share <k> — the tests of share <k> (0-based), one `notify::<test>` per line: every ported test whose place among
# them, counted from 0, leaves <k> divided by the shares.
_pnt_share() {
  _pnt_baseline "$JIG_TEST_TMP/notify.t.sh" || fail "cannot read $_PNT_BASELINE (is the tag fetched?)"
  _pnt_names "$JIG_TEST_TMP/notify.t.sh" | grep -vxF "$_PNT_UNREPLAYABLE" \
    | awk -v k="$1" -v n="$_PNT_SHARES" '(NR - 1) % n == k { print "notify::" $0 }'
}

# _pnt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/notify.t.sh put back. Returns 0 only for a complete, clean run.
_pnt_record() {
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
    _pnt_baseline "$own/src/tests/notify.t.sh" || exit 1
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

# _pnt_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pnt_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pnt_parity <root> <intended> — the parity check of the kept recording, its output and status in OUT and RC.
_pnt_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PNT_ARGV" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report"
}

# _pnt_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig notify` and `jig spec stop` on the TypeScript port; every compared call must be equal or intended, with at least one compared.
_pnt_check() {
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
  blob=$(git -C "$root" rev-parse "$_PNT_BASELINE" 2>/dev/null) || fail "cannot read $_PNT_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pnt_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pnt_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pnt_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pnt_parity "$root" "$intended"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pnt_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_notify_matches_the_recordings_of_notify_share_1() {
  _pnt_check notify-share-1 "$(_pnt_share 0)"
}

test_ts_notify_matches_the_recordings_of_notify_share_2() {
  _pnt_check notify-share-2 "$(_pnt_share 1)"
}

# Every ported test of the baseline is in exactly one share but the unreplayable ones; tests/notify.t.sh keeps those and no
# other test of `jig notify`.
test_ts_notify_shares_cover_every_ported_test_once() {
  local all shares k left kept
  _pnt_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PNT_BASELINE"
  all=$(_pnt_names "$JIG_TEST_TMP/all.t.sh" | grep -cvxF "$_PNT_UNREPLAYABLE")
  [ "$all" -gt 5 ] || fail "only $all tests of $_PNT_PORTED found in $_PNT_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PNT_SHARES" ]; do
    shares="$shares$(_pnt_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
  left=$(_pnt_names "$JIG_HOME/tests/notify.t.sh" | sort)
  kept=$(printf '%s\n' "$_PNT_UNREPLAYABLE" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "tests/notify.t.sh holds a test of jig notify that a share replays, or lost an unreplayable one"
}
