# Tests that the TypeScript port of `jig task ship` on the direct flow (next/ts/src/core/task/ship.ts and shipsteps.ts,
# task port-task-ship) — the git level and its key, the completion gates and `hooks.ship`, the branch, the git flow the
# base has, the issue, the absorbed tasks' issues, the hook waivers and the release notes' trailer in the message, the
# staging of tracked changes, the commit, the push, the pull request with its reviewers and draft, the release a change
# that raises the version is, the open findings handed to a triage task, the gates asked again and the merge, and the
# branch let go after it — gives the same answer as the bash jig for every recorded call, by the parity check
# (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from tests/task.t.sh as it is at the baseline tag v0.51.2 (the bash oracle), put back into a private
# copy of the release copy for the recording. The tests selected are those with a line that calls `jig task ship` and
# none that names the staging flow or a landing: those are tests/parity-task-land-ts.t.sh's. A test here may still set
# the staging flow up through a helper of the file. Only the calls of `task ship` are replayed (`--argv`).
#
# Every call of a selected test is replayed, its scene's included, and the replayed tests left tests/task.t.sh; it keeps
# the unreplayable ones and the kept ones (_PSH_KEPT says why).
#
# No replay reaches the network: gh and glab are the tests' stubs, origin is a local bare repository, the recording runs
# with a PATH that holds no `jig`, and the replay runs under GIT_ALLOW_PROTOCOL=file.
#
# The shares are fixed by the selection, in the order of the files, dealt out round by round.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests are taken from, and the files.
_PSH_TAG="v0.51.2"
_PSH_FILES="task"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PSH_UNREPLAYABLE="
# A shipping record names the pid of the recording's test shell, alive while bash read it and gone when the port reads
# it in task list --json (tests/parity-task-list-json-ts.t.sh holds it unreplayable too).
task::test_task_actions_review_and_merge_rows_are_withheld_while_the_agent_is_on_the_task
"

# The selected tests that stay in their file after the replay, though the replay holds every call it compares: one
# `<file>::<test>` per line, each group behind a comment line that says why.
_PSH_KEPT="
# The replay of jig pr reviewers records them from the live file (tests/parity-pr-ts.t.sh, _PPR_REVIEWERS).
task::test_task_ship_and_pr_reviewers_read_a_large_assignable_list
task::test_task_ship_reviewer_and_pr_reviewers_refuse_missing_values
"

# Every call of a replayed test, as the parity check's `--argv` matches the call's arguments joined by single spaces: a
# test leaves its file only when all its calls replay, its scene's calls of `jig task new`, `set`, `queue`, `init`, ...
# included. All but `jig spec epic` and `jig spec ship`, which are not ported (`port-spec-epic-ship`); the tests that
# call them are kept. ERE has no lookahead, so the prefixes are spelled out.
_PSH_ARGV='^([^s]|s[^p]|sp[^e]|spe[^c]|spec[^ ]|spec [^es]|spec e[^p]|spec s[^h])'

# The number of shares the selected tests are dealt into.
_PSH_SHARES=8

# _psh_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_psh_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PSH_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _psh_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that
# calls `jig task ship` (the project's `jig` or the dispatcher by "$JIG_BIN") and no line that names the staging flow
# or a landing.
_psh_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t(])(jig|"\$JIG_BIN") task ship([ \t]|$)/ && $0 !~ /^[ \t]*#/ { hit[name] = 1 }
    name != "" && /staging|land/ { other[name] = 1 }
    END { for (i = 1; i <= n; i++) if ((all[i] in hit) && !(all[i] in other)) print all[i] }
  ' "$1" || true
}

# _psh_all — every selected test, one `<file>::<test>` per line, in the order of _PSH_FILES and then of each file.
_psh_all() {
  local f
  for f in $_PSH_FILES; do
    _psh_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PSH_TAG:tests/$f.t.sh (is the tag fetched?)"
    _psh_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _psh_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_psh_share() {
  _psh_all | awk -v k="$1" -v n="$_PSH_SHARES" '(NR - 1) % n == k { print }'
}

# _psh_list <text> — the `<file>::<test>` lines of a list such as _PSH_UNREPLAYABLE.
_psh_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _psh_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_psh_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_psh_list "$_PSH_UNREPLAYABLE") | sed '/^$/d' || true
}

# _psh_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_psh_record() {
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
    for f in $_PSH_FILES; do
      _psh_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _psh_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_psh_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _psh_port — the program the replay runs: a wrapper that starts the checkout's own launcher with this Node, by full
# path (a test may cut PATH down to a few tools). Not the world's release copy, as tests/parity-context-ts.t.sh says why:
# the port's state writer and the status page it marks load packages the copy, built from the files git lists, leaves
# out (next/ts/node_modules). Nothing `jig task ship` prints names the framework's directory.
_psh_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    printf 'exec %q %q "$@"\n' "$(command -v node)" "$(_nts_root)/scripts/jig-next-ts"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _psh_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_psh_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PSH_ARGV" \
    --port "$(_psh_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _psh_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig task ship` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_psh_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_psh_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PSH_FILES; do
    b=$(git -C "$root" rev-parse "$_PSH_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PSH_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psh_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _psh_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _psh_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _psh_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_psh_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_ship_match_the_recordings_of_share_1() {
  _psh_check task-ship-share-1 "$(_psh_share 0)"
}

test_ts_task_ship_match_the_recordings_of_share_2() {
  _psh_check task-ship-share-2 "$(_psh_share 1)"
}

test_ts_task_ship_match_the_recordings_of_share_3() {
  _psh_check task-ship-share-3 "$(_psh_share 2)"
}

test_ts_task_ship_match_the_recordings_of_share_4() {
  _psh_check task-ship-share-4 "$(_psh_share 3)"
}

test_ts_task_ship_match_the_recordings_of_share_5() {
  _psh_check task-ship-share-5 "$(_psh_share 4)"
}

test_ts_task_ship_match_the_recordings_of_share_6() {
  _psh_check task-ship-share-6 "$(_psh_share 5)"
}

test_ts_task_ship_match_the_recordings_of_share_7() {
  _psh_check task-ship-share-7 "$(_psh_share 6)"
}

test_ts_task_ship_match_the_recordings_of_share_8() {
  _psh_check task-ship-share-8 "$(_psh_share 7)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones and the kept ones.
test_ts_task_ship_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_psh_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 50 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PSH_SHARES" ]; do
    shares="$shares$(_psh_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_psh_list "$_PSH_UNREPLAYABLE")" "$(_psh_list "$_PSH_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PSH_FILES; do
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
$(_psh_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
