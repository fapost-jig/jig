# Tests that the TypeScript port of `jig task ship` into the staging branch and of `jig task land`
# (next/ts/src/core/task/ship.ts, land.ts and core/git/carries.ts, task port-task-ship-staging) — the flow and the staging
# branch fetched fresh, the clean-branch rule, an open pull request into another branch, the pull request into the staging
# branch, the landing by git.staging_review with the merge on the forge or the direct merge in a temporary tree, its
# conflict stop, `--resolved`, `--abort` and the pushes retried, and a person's landing with `--by human`, `--revision`
# and `--json` — gives the same answer as the bash jig for every recorded call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md).
#
# The calls come from tests/task.t.sh as it is at the baseline tag v0.51.2 (the bash oracle), put back into a private
# copy of the release copy for the recording. The tests selected are those with a line that calls `jig task ship` or
# `jig task land` and a line that names the staging flow or a landing: the ones tests/parity-task-ship-ts.t.sh leaves
# out. Only the calls of `task ship` and `task land` are replayed (`--argv`).
#
# Every selected test stays in its file: `jig task` is ported in part, and each of them sets its scene with commands
# still bash's. They leave the file with the command.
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
_PTL_TAG="v0.51.2"
_PTL_FILES="task"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PTL_UNREPLAYABLE="
"

# The ported calls, as the parity check's `--argv` matches the call's arguments joined by single spaces.
_PTL_ARGV='^task (ship|land)( |$)'

# The number of shares the selected tests are dealt into.
_PTL_SHARES=10

# _ptl_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_ptl_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PTL_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _ptl_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that
# calls `jig task ship` or `jig task land` (the project's `jig` or the dispatcher by "$JIG_BIN") and a line that names
# the staging flow or a landing.
_ptl_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t(])(jig|"\$JIG_BIN") task (ship|land)([ \t]|$)/ && $0 !~ /^[ \t]*#/ { hit[name] = 1 }
    name != "" && /staging|land/ { other[name] = 1 }
    END { for (i = 1; i <= n; i++) if ((all[i] in hit) && (all[i] in other)) print all[i] }
  ' "$1" || true
}

# _ptl_all — every selected test, one `<file>::<test>` per line, in the order of _PTL_FILES and then of each file.
_ptl_all() {
  local f
  for f in $_PTL_FILES; do
    _ptl_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PTL_TAG:tests/$f.t.sh (is the tag fetched?)"
    _ptl_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _ptl_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_ptl_share() {
  _ptl_all | awk -v k="$1" -v n="$_PTL_SHARES" '(NR - 1) % n == k { print }'
}

# _ptl_list <text> — the `<file>::<test>` lines of a list such as _PTL_UNREPLAYABLE.
_ptl_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _ptl_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_ptl_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_ptl_list "$_PTL_UNREPLAYABLE") | sed '/^$/d' || true
}

# _ptl_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_ptl_record() {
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
    for f in $_PTL_FILES; do
      _ptl_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _ptl_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_ptl_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _ptl_port — the program the replay runs: a wrapper that starts the checkout's own launcher with this Node, by full
# path (a test may cut PATH down to a few tools). Not the world's release copy, as tests/parity-context-ts.t.sh says why:
# the port's state writer and the status page it marks load packages the copy, built from the files git lists, leaves
# out (next/ts/node_modules). Nothing `jig task ship` or `jig task land` prints names the framework's directory.
_ptl_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    printf 'exec %q %q "$@"\n' "$(command -v node)" "$(_nts_root)/scripts/jig-next-ts"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _ptl_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_ptl_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PTL_ARGV" \
    --port "$(_ptl_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _ptl_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig task ship` and `jig task land` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_ptl_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_ptl_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PTL_FILES; do
    b=$(git -C "$root" rev-parse "$_PTL_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PTL_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptl_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _ptl_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptl_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _ptl_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_ptl_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_land_match_the_recordings_of_share_1() {
  _ptl_check task-land-share-1 "$(_ptl_share 0)"
}

test_ts_task_land_match_the_recordings_of_share_2() {
  _ptl_check task-land-share-2 "$(_ptl_share 1)"
}

test_ts_task_land_match_the_recordings_of_share_3() {
  _ptl_check task-land-share-3 "$(_ptl_share 2)"
}

test_ts_task_land_match_the_recordings_of_share_4() {
  _ptl_check task-land-share-4 "$(_ptl_share 3)"
}

test_ts_task_land_match_the_recordings_of_share_5() {
  _ptl_check task-land-share-5 "$(_ptl_share 4)"
}

test_ts_task_land_match_the_recordings_of_share_6() {
  _ptl_check task-land-share-6 "$(_ptl_share 5)"
}

test_ts_task_land_match_the_recordings_of_share_7() {
  _ptl_check task-land-share-7 "$(_ptl_share 6)"
}

test_ts_task_land_match_the_recordings_of_share_8() {
  _ptl_check task-land-share-8 "$(_ptl_share 7)"
}

test_ts_task_land_match_the_recordings_of_share_9() {
  _ptl_check task-land-share-9 "$(_ptl_share 8)"
}

test_ts_task_land_match_the_recordings_of_share_10() {
  _ptl_check task-land-share-10 "$(_ptl_share 9)"
}

# Every selected test is in exactly one share, the unreplayable ones are selected tests, and each file still holds
# every one of its selected tests: none left it, since `jig task` is ported in part.
test_ts_task_land_shares_cover_every_selected_test_once() {
  local all shares k t f left
  all=$(_ptl_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 100 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PTL_SHARES" ]; do
    shares="$shares$(_ptl_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is unreplayable but not a selected test"
  done <<EOT
$(_ptl_list "$_PTL_UNREPLAYABLE")
EOT
  for f in $_PTL_FILES; do
    left=$(awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_HOME/tests/$f.t.sh")
    while IFS= read -r t; do
      [ -n "$t" ] || continue
      printf '%s\n' "$left" | grep -qxF "$t" || fail "tests/$f.t.sh lost $t, which stays until jig task is ported whole"
    done <<EOT
$(_ptl_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
