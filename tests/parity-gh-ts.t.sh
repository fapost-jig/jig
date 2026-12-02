# Tests that the TypeScript port of `jig gh` (next/ts, task port-small-commands) gives the same answer as the bash jig
# for every recorded call of it, by the parity check (tests/lib/parity.sh, conventions/parity.md). The port's own
# in-process tests are next/ts/test/gh.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig gh`, which left tests/gh.t.sh with the port: they are taken from that file as
# it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback baseline"; neither
# that file nor scripts/lib/gh.sh changed on the epic). A recording runs in a private copy of the release copy with that
# file put back, so a machine whose kept recording is gone can take it again. Those tests call other commands too
# (`jig config set`, `jig status`, `jig help`) to set a scene: only the calls of `jig gh` are replayed (`--argv`).
# tests/gh.t.sh keeps the tests of what is not `jig gh` itself: the shell guards, `jig status`, the library functions
# the other commands call (jig_net's deadline, the stored token) and `jig_git_origin`.
#
# Everything else is as in tests/parity-spec-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the checkout's sources, and
# judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig gh` are taken from.
_PGH_BASELINE="v0.51.2:tests/gh.t.sh"

# The tests of the baseline's tests/gh.t.sh that are `jig gh`'s: by name.
_PGH_PORTED='^test_gh_(config_account_|detects_|several_may_push_|no_account_|one_account_|a_token_in_the_environment_|a_github_token_|an_enterprise_|a_memory_|a_remembered_|a_new_github_|a_ghe_com_|reads_host_|an_origin_that_|a_token_is_never_|a_refusal_prints_|returns_gh_|keeps_arguments_|a_task_worktree_|a_worktree_that_)'

# The ported tests a replay cannot hold to the port, kept in tests/gh.t.sh and in no share (none: add one only with the
# reason a replay cannot hold it).
_PGH_UNREPLAYABLE=""

# The calls replayed, by their arguments joined (parity.sh --argv): `jig gh` and whatever it is given.
_PGH_ARGV='^gh( |$)'

# The number of shares the baseline's ported tests are split into.
_PGH_SHARES=4

# _pgh_baseline <file> — write the baseline's tests/gh.t.sh to <file>, from the checkout's git.
_pgh_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PGH_BASELINE" > "$1" 2>/dev/null
}

# _pgh_names <file> — the ported tests of a tests/gh.t.sh, one name per line, in file order.
_pgh_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" | grep -E "$_PGH_PORTED" || true
}

# _pgh_share <k> — the tests of share <k> (0-based), one `gh::<test>` per line: every ported test whose place among
# them, counted from 0, leaves <k> divided by the shares.
_pgh_share() {
  _pgh_baseline "$JIG_TEST_TMP/gh.t.sh" || fail "cannot read $_PGH_BASELINE (is the tag fetched?)"
  _pgh_names "$JIG_TEST_TMP/gh.t.sh" | grep -vxF "$_PGH_UNREPLAYABLE" \
    | awk -v k="$1" -v n="$_PGH_SHARES" '(NR - 1) % n == k { print "gh::" $0 }'
}

# _pgh_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/gh.t.sh put back. Returns 0 only for a complete, clean run.
_pgh_record() {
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
    _pgh_baseline "$own/src/tests/gh.t.sh" || exit 1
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

# _pgh_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pgh_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pgh_parity <root> <intended> — the parity check of the kept recording, its output and status in OUT and RC.
_pgh_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PGH_ARGV" \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report"
}

# _pgh_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig gh` on the TypeScript port; every compared call must be equal or intended, with at least one compared.
_pgh_check() {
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
  blob=$(git -C "$root" rev-parse "$_PGH_BASELINE" 2>/dev/null) || fail "cannot read $_PGH_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pgh_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pgh_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pgh_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pgh_parity "$root" "$intended"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pgh_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_gh_matches_the_recordings_of_gh_share_1() {
  _pgh_check gh-share-1 "$(_pgh_share 0)"
}

test_ts_gh_matches_the_recordings_of_gh_share_2() {
  _pgh_check gh-share-2 "$(_pgh_share 1)"
}

test_ts_gh_matches_the_recordings_of_gh_share_3() {
  _pgh_check gh-share-3 "$(_pgh_share 2)"
}

test_ts_gh_matches_the_recordings_of_gh_share_4() {
  _pgh_check gh-share-4 "$(_pgh_share 3)"
}

# Every ported test of the baseline is in exactly one share but the unreplayable ones; tests/gh.t.sh keeps those and no
# other test of `jig gh`.
test_ts_gh_shares_cover_every_ported_test_once() {
  local all shares k left kept
  _pgh_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PGH_BASELINE"
  all=$(_pgh_names "$JIG_TEST_TMP/all.t.sh" | grep -cvxF "$_PGH_UNREPLAYABLE")
  [ "$all" -gt 20 ] || fail "only $all tests of $_PGH_PORTED found in $_PGH_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PGH_SHARES" ]; do
    shares="$shares$(_pgh_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
  left=$(_pgh_names "$JIG_HOME/tests/gh.t.sh" | sort)
  kept=$(printf '%s\n' "$_PGH_UNREPLAYABLE" | sed '/^$/d' | sort)
  assert_eq "$kept" "$left" "tests/gh.t.sh holds a test of jig gh that a share replays, or lost an unreplayable one"
}
