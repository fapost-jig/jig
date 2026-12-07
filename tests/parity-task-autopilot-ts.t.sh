# Tests that the TypeScript port of `jig task autopilot` (next/ts/src/core/task/autopilot.ts, task port-task-autopilot) —
# start, stage, repair, stop, approve, decide, answer, resume, handover, end and report — gives the same answer as the
# bash jig for every recorded call, by the parity check (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from tests/task.t.sh, and from tests/status.t.sh and tests/json.t.sh (their own shares, since the
# status page a call redraws is ported: task port-status-rest), as they are at the baseline tag v0.51.2 (the bash
# oracle), put back into a private copy of the release copy for the recording. The tests selected are those with a line
# that calls `jig task autopilot`; only those calls are replayed (`--argv`). The Telegram message a run sends is detached and outlives the call, so no
# replay holds it: the port's own tests do (next/ts/test/notify-autopilot.test.ts).
#
# A selected test leaves its file once a replay holds every call of it, its scene's included: those of
# tests/parity-task-{ship,start-merge,pause-resume,bootstrap}-ts.t.sh took theirs out; the rest stay for now, and the
# unreplayable ones stay.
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

# The baseline tag the bash tests are taken from, and the files: tests/task.t.sh, then the files whose calls have shares
# of their own.
_PTA_TAG="v0.51.2"
_PTA_FILES="task"
_PTA_STATUS_FILES="status json"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PTA_UNREPLAYABLE="
"

# The ported calls, as the parity check's `--argv` matches the call's arguments joined by single spaces.
_PTA_ARGV='^task autopilot( .*)?$'

# The number of shares the selected tests are dealt into: of tests/task.t.sh, and of the status and json files.
_PTA_SHARES=4
_PTA_STATUS_SHARES=3

# _pta_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_pta_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PTA_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _pta_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that calls
# `jig task autopilot` (the project's `jig` or the dispatcher by "$JIG_BIN").
_pta_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t(])(jig|"\$JIG_BIN") task autopilot([ \t"]|$)/ && $0 !~ /^[ \t]*#/ { hit[name] = 1 }
    END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
  ' "$1" || true
}

# _pta_all [<files>] — every selected test, one `<file>::<test>` per line, in the order of the files (_PTA_FILES by
# default) and then of each file.
_pta_all() {
  local f
  for f in ${1:-$_PTA_FILES}; do
    _pta_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PTA_TAG:tests/$f.t.sh (is the tag fetched?)"
    _pta_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _pta_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_pta_share() {
  _pta_all | awk -v k="$1" -v n="$_PTA_SHARES" '(NR - 1) % n == k { print }'
}

# _pta_status_share <k> — the tests of share <k> (0-based) of the status and json files.
_pta_status_share() {
  _pta_all "$_PTA_STATUS_FILES" | awk -v k="$1" -v n="$_PTA_STATUS_SHARES" '(NR - 1) % n == k { print }'
}

# _pta_list <text> — the `<file>::<test>` lines of a list such as _PTA_UNREPLAYABLE.
_pta_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _pta_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pta_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pta_list "$_PTA_UNREPLAYABLE") | sed '/^$/d' || true
}

# _pta_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_pta_record() {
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
    for f in $_PTA_FILES $_PTA_STATUS_FILES; do
      _pta_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _pta_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pta_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pta_port — the program the replay runs: a wrapper that starts the launcher of the checkout's sources with this Node,
# by full path (a test may cut PATH down to a few tools). Not the world's release copy, as tests/parity-context-ts.t.sh
# says why: the copy leaves out next/ts/node_modules, and a write of a task's state needs its schema's dependency.
_pta_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    printf 'exec %q %q "$@"\n' "$(command -v node)" "$(_nts_root)/scripts/jig-next-ts"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pta_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_pta_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PTA_ARGV" \
    --port "$(_pta_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pta_check <name> <tests, one per line> [<files>] — take the recording of those tests (kept under <name>), replay their calls
# of `jig task autopilot` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_pta_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pta_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in ${3:-$_PTA_FILES}; do
    b=$(git -C "$root" rev-parse "$_PTA_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PTA_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pta_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pta_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pta_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pta_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pta_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_autopilot_matches_the_recordings_of_share_1() {
  _pta_check task-autopilot-share-1 "$(_pta_share 0)"
}

test_ts_task_autopilot_matches_the_recordings_of_share_2() {
  _pta_check task-autopilot-share-2 "$(_pta_share 1)"
}

test_ts_task_autopilot_matches_the_recordings_of_share_3() {
  _pta_check task-autopilot-share-3 "$(_pta_share 2)"
}

test_ts_task_autopilot_matches_the_recordings_of_share_4() {
  _pta_check task-autopilot-share-4 "$(_pta_share 3)"
}

test_ts_task_autopilot_matches_the_recordings_of_status_share_1() {
  _pta_check task-autopilot-status-share-1 "$(_pta_status_share 0)" "$_PTA_STATUS_FILES"
}

test_ts_task_autopilot_matches_the_recordings_of_status_share_2() {
  _pta_check task-autopilot-status-share-2 "$(_pta_status_share 1)" "$_PTA_STATUS_FILES"
}

test_ts_task_autopilot_matches_the_recordings_of_status_share_3() {
  _pta_check task-autopilot-status-share-3 "$(_pta_status_share 2)" "$_PTA_STATUS_FILES"
}

# Every selected test is in exactly one share, the unreplayable ones are selected tests, and each file still holds
# its unreplayable ones. A replayed test may have left its file: the replays of ship, start-merge, pause-resume and
# bootstrap hold every call of the tests they took out of it.
test_ts_task_autopilot_shares_cover_every_selected_test_once() {
  local all shares k t left
  all=$(_pta_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 50 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PTA_SHARES" ]; do
    shares="$shares$(_pta_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is unreplayable but not a selected test"
  done <<EOT
$(_pta_list "$_PTA_UNREPLAYABLE")
EOT
  left=$(awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_HOME/tests/task.t.sh")
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$left" | grep -qxF "$t" || fail "tests/task.t.sh lost $t, which the replay leaves out"
  done <<EOT
$(_pta_list "$_PTA_UNREPLAYABLE" | sed -n "s/^task:://p")
EOT
  return 0
}
