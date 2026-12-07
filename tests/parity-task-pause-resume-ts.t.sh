# Tests that the TypeScript port of `jig task pause` and `jig task resume` (next/ts/src/core/task/pause.ts, task
# port-task-lifecycle-rest) — their text form: `--reason`, `--stash`, `--if-requested --stage`, `--revision`, the stash a
# resume applies, its conflicts, the overlap with the base and a parked task taken back for a fix — gives the same answer
# as the bash jig for every recorded call, by the parity check (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from tests/task.t.sh as it is at the baseline tag v0.51.2 (the bash oracle), put back into a private
# copy of the release copy for the recording. The tests selected are those named after the two subcommands, but the ones
# about `--json`; every call of them is replayed (`--argv`), their scenes' included.
#
# The replayed tests left tests/task.t.sh; it keeps the unreplayable ones and the kept ones (_PTP_KEPT says why).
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
_PTP_TAG="v0.51.2"
_PTP_FILES="task"

# The selected tests the replay cannot hold to the port: one `<file>::<test>` per line, each group behind a comment line
# that says why.
_PTP_UNREPLAYABLE="
# A stub jig on PATH stands in for the nested jig queue cancel bash starts and makes it fail after it landed; the port
# takes the request out in its own process, so no stub reaches it.
task::test_task_pause_by_hand_honours_a_cancel_that_landed_but_failed
task::test_task_pause_if_requested_honours_a_cancel_that_landed_but_failed
"

# The selected tests that stay in their file after the replay, though the replay holds every call it compares: one
# `<file>::<test>` per line, each group behind a comment line that says why.
_PTP_KEPT="
# The replay of jig context records it from the live file (tests/parity-context-ts.t.sh, _PCT_OTHERS).
task::test_task_pause_if_requested_shows_why_the_cancel_was_refused
"


# Every call of a replayed test, as the parity check's `--argv` matches the call's arguments joined by single spaces: a
# test leaves its file only when all its calls replay, its scene's calls of `jig task new`, `set`, `queue`, `init`, ...
# included. All but `jig spec epic` and `jig spec ship`, which are not ported (`port-spec-epic-ship`); the tests that
# call them are kept. ERE has no lookahead, so the prefixes are spelled out.
_PTP_ARGV='^([^s]|s[^p]|sp[^e]|spe[^c]|spec[^ ]|spec [^es]|spec e[^p]|spec s[^h])'

# The selected tests: named after the two subcommands, but those about `--json`.
_PTP_NAMED='^test_task_(pause|resume)_'
_PTP_NOT='json'

# The number of shares the selected tests are dealt into.
_PTP_SHARES=2

# _ptp_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_ptp_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PTP_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _ptp_names <file> — the selected tests of a test file, one name per line, in file order.
_ptp_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1" \
    | grep -E "$_PTP_NAMED" | grep -vE "$_PTP_NOT" || true
}

# _ptp_all — every selected test, one `<file>::<test>` per line, in the order of _PTP_FILES and then of each file.
_ptp_all() {
  local f
  for f in $_PTP_FILES; do
    _ptp_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PTP_TAG:tests/$f.t.sh (is the tag fetched?)"
    _ptp_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _ptp_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_ptp_share() {
  _ptp_all | awk -v k="$1" -v n="$_PTP_SHARES" '(NR - 1) % n == k { print }'
}

# _ptp_list <text> — the `<file>::<test>` lines of a list such as _PTP_UNREPLAYABLE.
_ptp_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _ptp_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_ptp_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_ptp_list "$_PTP_UNREPLAYABLE") | sed '/^$/d' || true
}

# _ptp_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_ptp_record() {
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
    for f in $_PTP_FILES; do
      _ptp_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _ptp_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_ptp_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _ptp_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test may cut PATH down to a few tools). The release copy, not this
# checkout: `jig status` and the status page count what `jig upgrade` would install from the framework the port runs
# from, and only the release copy is at its release tag, as it was for bash. The copy is built from the files git
# lists, which leave out next/ts/node_modules, and a write of a task's state needs its schema's dependency: the
# wrapper links the checkout's installed dependencies into the copy, which is outside every compared tree.
_ptp_port() {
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

# _ptp_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_ptp_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv "$_PTP_ARGV" \
    --port "$(_ptp_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _ptp_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of the ported writes on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_ptp_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_ptp_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PTP_FILES; do
    b=$(git -C "$root" rev-parse "$_PTP_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PTP_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptp_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _ptp_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _ptp_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _ptp_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_ptp_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_task_pause_resume_matches_the_recordings_of_share_1() {
  _ptp_check task-pause-resume-share-1 "$(_ptp_share 0)"
}

test_ts_task_pause_resume_matches_the_recordings_of_share_2() {
  _ptp_check task-pause-resume-share-2 "$(_ptp_share 1)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones and the kept ones.
test_ts_task_pause_resume_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_ptp_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 25 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PTP_SHARES" ]; do
    shares="$shares$(_ptp_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_ptp_list "$_PTP_UNREPLAYABLE")" "$(_ptp_list "$_PTP_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PTP_FILES; do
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
$(_ptp_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
