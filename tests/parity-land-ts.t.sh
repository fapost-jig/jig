# Tests that the TypeScript ports of `jig staging ack` and `jig task pr-status` (next/ts/src/core/staging/ack.ts,
# core/prdo, task port-land) give the same answer as the bash jig for every recorded call, by the parity check
# (tests/lib/parity.sh, conventions/parity.md).
#
# The calls come from the bash tests as they are at the baseline tag v0.51.2 (the bash oracle): tests/staging.t.sh,
# tests/prdo.t.sh, and the tests of tests/status.t.sh that call `jig staging`. Each is put back into a private copy of
# the release copy for the recording. Only the calls of `jig staging` and `jig task pr-status` are replayed (`--argv`);
# the tests that make none are not selected. Those that also hold bash's `jig status` to the acknowledgements stay in
# their files (_PLD_KEPT): those of tests/staging.t.sh, whose calls of `jig status` no replay takes, and one of
# tests/status.t.sh that also asks the terminal form, which the status port prints plain.
#
# No replay reaches the network: gh and glab are the tests' stubs, origin is a local bare repository, the recording runs
# with a PATH that holds no `jig`, and the replay runs under GIT_ALLOW_PROTOCOL=file.
#
# The shares are fixed by the selection, in the order of _PLD_FILES and then of each file, dealt out round by round.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests are taken from, and the files.
_PLD_TAG="v0.51.2"
_PLD_FILES="staging status prdo"

# The selected tests the replay cannot hold to the port, kept in their files: one `<file>::<test>` per line, each group
# behind a comment line that says why.
_PLD_UNREPLAYABLE="
"

# The selected tests that stay in their own files after the replay: they also hold bash's `jig status` to what the
# acknowledgements hide, where no replay of `jig status` holds the port to it (tests/staging.t.sh), or at a terminal.
_PLD_KEPT="
staging::test_staging_ack_silences_what_it_acknowledged_and_names_what_is_new
staging::test_staging_ack_holds_across_a_rewrite_of_staging
staging::test_staging_ack_from_a_worktree_is_seen_by_the_main_checkout
status::test_status_counts_staging_work_no_live_task_owns
"

# The number of shares the selected tests are dealt into.
_PLD_SHARES=3

# _pld_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_pld_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PLD_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _pld_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that calls
# `jig staging` or `jig task pr-status` (the project's `jig` or the dispatcher by "$JIG_BIN").
_pld_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t(])(jig|"\$JIG_BIN") (staging|task pr-status)([ \t]|$)/ && $0 !~ /^[ \t]*(#|assert_)/ { hit[name] = 1 }
    END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
  ' "$1" || true
}

# _pld_all — every selected test, one `<file>::<test>` per line, in the order of _PLD_FILES and then of each file.
_pld_all() {
  local f
  for f in $_PLD_FILES; do
    _pld_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PLD_TAG:tests/$f.t.sh (is the tag fetched?)"
    _pld_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _pld_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_pld_share() {
  _pld_all | awk -v k="$1" -v n="$_PLD_SHARES" '(NR - 1) % n == k { print }'
}

# _pld_list <text> — the `<file>::<test>` lines of a list such as _PLD_UNREPLAYABLE.
_pld_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _pld_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pld_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pld_list "$_PLD_UNREPLAYABLE") | sed '/^$/d' || true
}

# _pld_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_pld_record() {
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
    for f in $_PLD_FILES; do
      _pld_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _pld_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pld_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pld_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test may cut PATH down to a few tools).
_pld_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  {
    printf '#!/bin/sh\n'
    # shellcheck disable=SC2016 # $JIG_HOME is the replayed call's, expanded by the wrapper when it runs
    printf 'exec %q "$JIG_HOME/scripts/jig-next-ts" "$@"\n' "$(command -v node)"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pld_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_pld_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^(staging|task pr-status)( |$)' \
    --port "$(_pld_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pld_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig staging` and `jig task pr-status` on the TypeScript port, but the unreplayable tests'; every compared call must be
# equal or intended, with at least one compared.
_pld_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pld_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PLD_FILES; do
    b=$(git -C "$root" rev-parse "$_PLD_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PLD_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pld_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pld_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pld_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pld_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pld_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_land_matches_the_recordings_of_share_1() {
  _pld_check land-share-1 "$(_pld_share 0)"
}

test_ts_land_matches_the_recordings_of_share_2() {
  _pld_check land-share-2 "$(_pld_share 1)"
}

test_ts_land_matches_the_recordings_of_share_3() {
  _pld_check land-share-3 "$(_pld_share 2)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones, the ones that test other bash too, and every test of the baseline that calls neither command.
test_ts_land_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_pld_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 10 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PLD_SHARES" ]; do
    shares="$shares$(_pld_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_pld_list "$_PLD_UNREPLAYABLE")" "$(_pld_list "$_PLD_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PLD_FILES; do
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
$(_pld_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
