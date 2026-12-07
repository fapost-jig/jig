# Tests that the TypeScript port of `jig task start` and `jig task merge` (next/ts/src/core/task/start.ts and merge.ts,
# task port-task-start-merge) — `start` in this checkout (the queue's order and `--out-of-order`, the base and the epic of
# the spec a task links to, refreshed from origin, the dirty tree, the busy checkout, the branch, the executor frozen),
# `start --worktree --no-bootstrap` (the worktree, the borrowed workspace, the rollback, a started task moved), and
# `merge` whole and `--partial` — gives the same answer as the bash jig for every recorded call, by the parity check
# (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from tests/task.t.sh and tests/bootstrap.t.sh as they are at the baseline tag v0.51.2 (the bash
# oracle), put back into a private copy of the release copy for the recording. The tests selected are those of
# tests/task.t.sh named after the two subcommands, but the ones about `merge-pr` (`port-task-ship`'s) and `--json`, and
# those of tests/bootstrap.t.sh with a line that calls `task start ... --no-bootstrap`; every call of them is replayed
# (`--argv`), their scenes' included.
#
# The replayed tests left the files; they keep the unreplayable ones and the kept ones (_PTS_KEPT says why).
#
# No replay reaches the network: the recording runs with a PATH that holds no `jig`, and the replay runs under
# GIT_ALLOW_PROTOCOL=file.
#
# The shares are fixed by the selection, in the order of the file, dealt out round by round.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests are taken from, and the files.
_PTS_TAG="v0.51.2"
_PTS_FILES="task bootstrap"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PTS_UNREPLAYABLE="
# A stub ln on PATH that copies stands in for a machine where no directory link can be made; the port makes its links
# with the file system, which no stub on PATH reaches.
task::test_task_start_worktree_refuses_when_only_copying_links_are_available
"

# The selected tests that stay in their file after the replay, though the replay holds every call it compares: one
# `<file>::<test>` per line, each group behind a comment line that says why.
_PTS_KEPT="
# They call jig spec epic, which is not ported (port-spec-epic-ship); their other calls are replayed.
task::test_task_start_cuts_from_the_spec_epic
task::test_task_start_open_epic_branch_missing_everywhere_dies
task::test_task_start_picks_up_a_remote_only_epic_without_manual_fetch
task::test_task_start_spec_with_epic_does_not_note_no_epic
task::test_task_start_unreachable_origin_for_epic_base_warns_and_succeeds
task::test_task_start_worktree_cuts_from_the_spec_epic
"


# Every call of a replayed test, as the parity check's `--argv` matches the call's arguments joined by single spaces: a
# test leaves its file only when all its calls replay, its scene's calls of `jig task new`, `set`, `queue`, `init`, ...
# included. All but `jig spec epic` and `jig spec ship`, which are not ported (`port-spec-epic-ship`); the tests that
# call them are kept. ERE has no lookahead, so the prefixes are spelled out.
_PTS_ARGV='^([^s]|s[^p]|sp[^e]|spe[^c]|spec[^ ]|spec [^es]|spec e[^p]|spec s[^h])'

# The selected tests: named after the two subcommands, but those about `merge-pr` and `--json`.
_PTS_NAMED='^test_task_(start|merge)_'
_PTS_NOT='merge_pr|json'

# The number of shares the selected tests are dealt into.
_PTS_SHARES=4

# _pts_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_pts_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PTS_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _pts_names <file> — the selected tests of a test file, one name per line, in file order: in tests/task.t.sh those
# named after the two subcommands, but those about `merge-pr` and `--json`; in tests/bootstrap.t.sh those with a line
# that calls `jig task start ... --no-bootstrap`, the one form of a new worktree the port makes.
_pts_names() {
  case "$1" in
    */base-bootstrap.t.sh)
      awk '
        /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
        name != "" && /(^|[ \t(])(jig|"\$JIG_BIN") task start .*--no-bootstrap/ && $0 !~ /^[ \t]*#/ { hit[name] = 1 }
        END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
      ' "$1" || true
      ;;
    *)
      awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" \
        | grep -E "$_PTS_NAMED" | grep -vE "$_PTS_NOT" || true
      ;;
  esac
}

# _pts_all — every selected test, one `<file>::<test>` per line, in the order of _PTS_FILES and then of each file.
_pts_all() {
  local f
  for f in $_PTS_FILES; do
    _pts_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PTS_TAG:tests/$f.t.sh (is the tag fetched?)"
    _pts_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _pts_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_pts_share() {
  _pts_all | awk -v k="$1" -v n="$_PTS_SHARES" '(NR - 1) % n == k { print }'
}

# _pts_list <text> — the `<file>::<test>` lines of a list such as _PTS_UNREPLAYABLE.
_pts_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _pts_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pts_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pts_list "$_PTS_UNREPLAYABLE") | sed '/^$/d' || true
}

# _pts_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_pts_record() {
  local name="$1" tmproot="$2" list="$3" dir="$4" t args=() rc=0 own f nojig
  while IFS= read -r t; do
    if [ -n "$t" ]; then args+=("$t"); fi
  done <<EOT
$list
EOT
  nojig=$(path_without_jig)
  own=$(mktemp -d "$tmproot/jig-parity.$name.XXXXXX") || return 1
  (
    export TMPDIR="$own"
    unset JIG_RECORD JIG_RECORD_DIR JIG_RECORD_TEST JIG_RECORD_ROOT JIG_RECORD_BASE_ENV \
      JIG_RECORDING JIG_RECORDER JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_REPORT JIG_TEST_DURATIONS
    pcache_copy_tree "$JIG_HOME" "$own/src" || exit 1
    for f in $_PTS_FILES; do
      _pts_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
    done
    cd "$own/src" || exit 1
    export LC_ALL=C
    # No global jig: one on this machine would be asked of its real origin for the newest release. Only a file:// or
    # local origin may be reached.
    export PATH="$nojig" GIT_ALLOW_PROTOCOL=file
    # SIGPIPE at its default where env can set it (GNU env), as tests/parity-verify-ts.t.sh says why.
    local sig=()
    if env --default-signal=PIPE true 2> /dev/null; then sig=(env --default-signal=PIPE); fi
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" ${sig[@]+"${sig[@]}"} "$own/src/tests/run.sh" "${args[@]}"
  ) > "$JIG_TEST_TMP/record.log" 2>&1 || rc=$?
  case "$own" in
    "$tmproot"/jig-parity."$name".*) rm -rf "$own" ;;
  esac
  [ "$rc" -eq 0 ] && grep -q ' 0 failed, .* 0 not completed$' "$JIG_TEST_TMP/record.log" \
    && ! grep -q '^0 passed,' "$JIG_TEST_TMP/record.log"
}

# _pts_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pts_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pts_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test may cut PATH down to a few tools).
_pts_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    # shellcheck disable=SC2016 # $JIG_HOME is the replayed call's, expanded by the wrapper when it runs
    printf 'exec %q "$JIG_HOME/scripts/jig-next-ts" "$@"\n' "$(command -v node)"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pts_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_pts_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PTS_ARGV" \
    --port "$(_pts_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pts_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of the ported writes on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_pts_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pts_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PTS_FILES; do
    b=$(git -C "$root" rev-parse "$_PTS_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PTS_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pts_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pts_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pts_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pts_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pts_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_start_merge_matches_the_recordings_of_share_1() {
  _pts_check task-start-merge-share-1 "$(_pts_share 0)"
}

test_ts_task_start_merge_matches_the_recordings_of_share_2() {
  _pts_check task-start-merge-share-2 "$(_pts_share 1)"
}

test_ts_task_start_merge_matches_the_recordings_of_share_3() {
  _pts_check task-start-merge-share-3 "$(_pts_share 2)"
}

test_ts_task_start_merge_matches_the_recordings_of_share_4() {
  _pts_check task-start-merge-share-4 "$(_pts_share 3)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones and the kept ones.
test_ts_task_start_merge_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_pts_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 90 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PTS_SHARES" ]; do
    shares="$shares$(_pts_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_pts_list "$_PTS_UNREPLAYABLE")" "$(_pts_list "$_PTS_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PTS_FILES; do
    left=""
    if [ -f "$JIG_HOME/tests/$f.t.sh" ]; then
      left=$(awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_HOME/tests/$f.t.sh")
    fi
    while IFS= read -r t; do
      [ -n "$t" ] || continue
      if printf '%s\n' "$kept" | grep -qxF "$f::$t"; then
        printf '%s\n' "$left" | grep -qxF "$t" || fail "tests/$f.t.sh lost $t, which the replay leaves out"
      else
        printf '%s\n' "$left" | grep -qxF "$t" && fail "tests/$f.t.sh still holds $t, which the replay holds to the port"
      fi
    done <<EOT
$(_pts_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
