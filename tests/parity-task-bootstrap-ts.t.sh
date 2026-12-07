# Tests that the TypeScript port of the carry into a task worktree (next/ts/src/core/task/bootstrap.ts, task
# port-task-bootstrap) — `jig task start --worktree` with the carry of the state git does not track (a profile's `carry`,
# `worktree.carry`, `worktree.share` and `--share` mirrored and topped up, `worktree.setup` run bounded), a started task
# moved into a worktree of its own, and `jig task bootstrap` — gives the same answer as the bash jig for every recorded
# call, by the parity check (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from tests/bootstrap.t.sh and tests/task.t.sh as they are at the baseline tag v0.51.2 (the bash oracle),
# put back into a private copy of the release copy for the recording. Every test of tests/bootstrap.t.sh is selected, and
# those of tests/task.t.sh with a line that calls `task start ... --worktree` without `--no-bootstrap`, or `task
# bootstrap`; every call of them is replayed (`--argv`), their scenes' included. The tests of tests/bootstrap.t.sh that
# call the bash library's functions themselves record no call of jig for those, and prove nothing of the port there.
#
# The replayed tests left the files; they keep the unreplayable ones and the kept ones (_PTB_KEPT says why).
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
_PTB_TAG="v0.51.2"
_PTB_FILES="bootstrap task"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PTB_UNREPLAYABLE="
# A stub ln on PATH that copies stands in for a machine where no directory link can be made; the port makes its links
# with the file system, which no stub on PATH reaches.
task::test_task_start_worktree_refuses_when_only_copying_links_are_available
"

# The selected tests that stay in their file after the replay, though the replay holds every call it compares: one
# `<file>::<test>` per line, each group behind a comment line that says why.
_PTB_KEPT="
# They call the bash library's functions themselves (scripts/lib/bootstrap.sh, cfg_list_lines) and record no call of
# jig: they test bash code, which stays until Phase 6, and prove nothing of the port.
bootstrap::test_cfg_list_lines_reads_a_bracketed_list
bootstrap::test_cfg_list_lines_reads_a_bare_scalar
bootstrap::test_cfg_list_lines_strips_quotes
bootstrap::test_cfg_list_lines_does_not_expand_a_glob_shaped_item
bootstrap::test_bootstrap_a_failed_carry_leaves_no_untracked_remains
bootstrap::test_bootstrap_a_failed_carry_leaves_the_destination_free
bootstrap::test_bootstrap_backstop_catches_a_rename_that_really_nested
bootstrap::test_bootstrap_backstop_stands_down_when_inodes_do_not_discriminate
bootstrap::test_bootstrap_backstop_stands_down_when_inodes_follow_the_path
bootstrap::test_bootstrap_discard_does_not_report_a_removal_that_failed
bootstrap::test_bootstrap_discard_removes_its_own_remains_and_nothing_else
bootstrap::test_bootstrap_leaves_a_destination_that_appeared_mid_carry_alone
bootstrap::test_bootstrap_take_back_asks_git_rather_than_its_own_list
bootstrap::test_setup_stop_ends_the_windows_tree_under_git_bash
bootstrap::test_share_links_a_file_entry_only_by_a_symlink
bootstrap::test_share_overlap_is_found_inside_around_and_in_another_case
# They call jig spec epic, which is not ported (port-spec-epic-ship); their other calls are replayed.
task::test_task_start_worktree_cuts_from_the_spec_epic
# The replay of jig knowledge records it from the live file (tests/parity-knowledge-ts.t.sh).
task::test_task_autopilot_report_reads_linked_sources_in_the_task_worktree
# The replay of jig spec records it from the live file (tests/parity-spec-ts.t.sh, _PSP_OTHERS_REST).
task::test_task_executor_wave_keeps_diffs_and_receipts_separate_after_first_merge
"

# Every call of a replayed test, as the parity check's `--argv` matches the call's arguments joined by single spaces: a
# test leaves its file only when all its calls replay, its scene's calls of `jig task new`, `set`, `queue`, `init`, ...
# included. All but `jig spec epic` and `jig spec ship`, which are not ported (`port-spec-epic-ship`); the tests that
# call them are kept. ERE has no lookahead, so the prefixes are spelled out.
_PTB_ARGV='^([^s]|s[^p]|sp[^e]|spe[^c]|spec[^ ]|spec [^es]|spec e[^p]|spec s[^h])'

# The number of shares the selected tests are dealt into.
_PTB_SHARES=4

# _ptb_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_ptb_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PTB_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _ptb_names <file> — the selected tests of a test file, one name per line, in file order: every test of
# tests/bootstrap.t.sh; in tests/task.t.sh those with a line that calls `jig task start ... --worktree` without
# `--no-bootstrap`, or `jig task bootstrap`.
_ptb_names() {
  case "$1" in
    */base-bootstrap.t.sh)
      awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" || true
      ;;
    *)
      awk '
        /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
        name != "" && $0 !~ /^[ \t]*#/ && ((/(^|[ \t(])(jig|"\$JIG_BIN") task start .*--worktree/ && !/--no-bootstrap/) || /(^|[ \t(])(jig|"\$JIG_BIN") task bootstrap/) { hit[name] = 1 }
        END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
      ' "$1" || true
      ;;
  esac
}

# _ptb_all — every selected test, one `<file>::<test>` per line, in the order of _PTB_FILES and then of each file.
_ptb_all() {
  local f
  for f in $_PTB_FILES; do
    _ptb_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PTB_TAG:tests/$f.t.sh (is the tag fetched?)"
    _ptb_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _ptb_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_ptb_share() {
  _ptb_all | awk -v k="$1" -v n="$_PTB_SHARES" '(NR - 1) % n == k { print }'
}

# _ptb_list <text> — the `<file>::<test>` lines of a list such as _PTB_UNREPLAYABLE.
_ptb_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _ptb_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_ptb_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_ptb_list "$_PTB_UNREPLAYABLE") | sed '/^$/d' || true
}

# _ptb_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_ptb_record() {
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
    for f in $_PTB_FILES; do
      _ptb_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _ptb_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_ptb_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _ptb_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test may cut PATH down to a few tools). The release copy, not this
# checkout: `jig status` and the status page count what `jig upgrade` would install from the framework the port runs
# from, and only the release copy is at its release tag, as it was for bash. The copy is built from the files git
# lists, which leave out next/ts/node_modules, and a write of a task's state needs its schema's dependency: the
# wrapper links the checkout's installed dependencies into the copy, which is outside every compared tree.
_ptb_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    # shellcheck disable=SC2016 # $JIG_HOME is the replayed call's, expanded by the wrapper when it runs
    printf '[ -e "$JIG_HOME/next/ts/node_modules" ] || ln -s %q "$JIG_HOME/next/ts/node_modules" 2> /dev/null\n' \
      "$(_nts_root)/next/ts/node_modules"
    # shellcheck disable=SC2016 # as above
    printf 'exec %q "$JIG_HOME/scripts/jig-next-ts" "$@"\n' "$(command -v node)"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _ptb_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_ptb_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PTB_ARGV" \
    --port "$(_ptb_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _ptb_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of the ported writes on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_ptb_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_ptb_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PTB_FILES; do
    b=$(git -C "$root" rev-parse "$_PTB_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PTB_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptb_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _ptb_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptb_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _ptb_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_ptb_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_bootstrap_matches_the_recordings_of_share_1() {
  _ptb_check task-bootstrap-share-1 "$(_ptb_share 0)"
}

test_ts_task_bootstrap_matches_the_recordings_of_share_2() {
  _ptb_check task-bootstrap-share-2 "$(_ptb_share 1)"
}

test_ts_task_bootstrap_matches_the_recordings_of_share_3() {
  _ptb_check task-bootstrap-share-3 "$(_ptb_share 2)"
}

test_ts_task_bootstrap_matches_the_recordings_of_share_4() {
  _ptb_check task-bootstrap-share-4 "$(_ptb_share 3)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones and the kept ones.
test_ts_task_bootstrap_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_ptb_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 100 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PTB_SHARES" ]; do
    shares="$shares$(_ptb_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_ptb_list "$_PTB_UNREPLAYABLE")" "$(_ptb_list "$_PTB_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PTB_FILES; do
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
$(_ptb_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
