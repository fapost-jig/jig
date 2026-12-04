# Tests that the TypeScript port of `jig housekeeping` (next/ts/src/core/housekeeping, task port-housekeeping) gives
# the same answer as the bash jig for every recorded call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md). The port's own in-process tests are next/ts/test/housekeeping.test.ts, run by
# tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests as they are at the baseline tag v0.51.2 (the bash oracle): tests/housekeeping.t.sh,
# put back into a private copy of the release copy for the recording. Only the calls of `jig housekeeping` are replayed
# (`--argv`); the tests that make none (the policy table, the lock and the leftover helpers, which call bash functions
# directly) are not selected and stay in the file.
#
# No replay reaches the network: gh is the tests' stub, origin is a local repository, the recording runs with a PATH
# that holds no `jig` (a maintainer's own global copy would be asked of GitHub for the newest release; CI has none), and
# the replay runs under GIT_ALLOW_PROTOCOL=file. Housekeeping deletes branches, worktrees and trash: each replay runs in
# the recorded test's own temporary tree, at the recorded paths, and nowhere else.
#
# The shares are fixed by the selection, in file order, dealt out round by round; a test left out of the replay stays in
# its share for the recording, so that naming one more moves no other share's key.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests are taken from, and the files.
_PHK_TAG="v0.51.2"
_PHK_FILES="housekeeping"

# The selected tests the replay cannot hold to the port, kept in their files: one `<file>::<test>` per line, each group
# behind a comment line that says why.
_PHK_UNREPLAYABLE="
# The task's worktree is made beside the test's directory (../wt-stale), outside the trees a recording keeps, so the
# replay's world has no worktree to keep the task for.
housekeeping::test_housekeeping_does_not_archive_a_stale_task_with_a_worktree
# The lock is held by the pid of the test's own shell, which is gone when the call is replayed.
housekeeping::test_housekeeping_skips_while_another_run_holds_the_lock
# Not ported yet (port-housekeeping-rest), refused by name: a GitLab forge.
housekeeping::test_housekeeping_forge_cache_asks_gitlab_for_the_review_of_staging_merge_requests
housekeeping::test_housekeeping_forge_cache_reuses_a_gitlab_review_while_the_head_is_unchanged
housekeeping::test_housekeeping_forge_cache_asks_gitlab_for_no_review_off_the_staging_flow
housekeeping::test_housekeeping_forge_cache_from_gitlab_has_no_ci
housekeeping::test_housekeeping_gitlab_upgrade_merge_request_reaches_status
housekeeping::test_housekeeping_closes_the_merge_request_of_a_superseded_upgrade_branch_on_gitlab
housekeeping::test_housekeeping_keeps_origins_upgrade_branch_with_a_merge_request_stacked_on_it_on_gitlab
# Not ported yet (port-housekeeping-rest), refused by name: the staging flow.
housekeeping::test_housekeeping_a_closed_pull_request_into_staging_is_not_abandoned_when_on_staging
housekeeping::test_housekeeping_a_pull_request_merged_into_staging_is_not_wrong_base
housekeeping::test_housekeeping_an_open_pull_request_into_staging_keeps_an_old_task
housekeeping::test_housekeeping_does_not_archive_a_task_on_staging_as_stale
housekeeping::test_housekeeping_reads_what_ci_landed_on_staging
housekeeping::test_housekeeping_reports_each_tasks_staging_state
housekeeping::test_housekeeping_prints_the_staging_drift_report
"

# The selected tests that stay in their own files after the replay: they test bash the port leaves there as well.
_PHK_KEPT="
# tests/parity-doctor-measure-ts.t.sh keeps them for the doctor and measure calls they also make.
housekeeping::test_housekeeping_report_appended_to_the_log_changes_no_count
housekeeping::test_housekeeping_trim_keeps_ten_runs_and_every_purge_line
# They also hold bash's jig status to what the run logged.
housekeeping::test_status_counts_one_task_flagged_across_runs_once
housekeeping::test_status_forgets_a_flag_once_the_task_is_consolidated
housekeeping::test_status_still_reads_the_newest_run_after_a_trim
"

# The number of shares the selected tests are dealt into.
_PHK_SHARES=12

# _phk_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_phk_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PHK_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _phk_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that calls
# `jig housekeeping` (the project's `jig`, the installed copy's, the dispatcher by "$JIG_BIN").
_phk_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t])(jig|jig_installed|jig_installed_without_global|\.ai\/scripts\/jig|"\$JIG_BIN") housekeeping([ \t]|$)/ && $0 !~ /^[ \t]*(#|assert_)/ { hit[name] = 1 }
    END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
  ' "$1" || true
}

# _phk_all — every selected test, one `<file>::<test>` per line, in the order of _PHK_FILES and then of each file.
_phk_all() {
  local f
  for f in $_PHK_FILES; do
    _phk_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PHK_TAG:tests/$f.t.sh (is the tag fetched?)"
    _phk_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _phk_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_phk_share() {
  _phk_all | awk -v k="$1" -v n="$_PHK_SHARES" '(NR - 1) % n == k { print }'
}

# _phk_list <text> — the `<file>::<test>` lines of a list such as _PHK_UNREPLAYABLE.
_phk_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _phk_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_phk_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_phk_list "$_PHK_UNREPLAYABLE") | sed '/^$/d' || true
}

# _phk_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_phk_record() {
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
    for f in $_PHK_FILES; do
      _phk_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _phk_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_phk_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _phk_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test cuts PATH down to a few tools), with this machine's docker kept out
# of PATH as tests/parity-doctor-measure-ts.t.sh does.
_phk_port() {
  local wrapper="$JIG_TEST_TMP/jig-port" nodocker="$JIG_TEST_TMP/no-docker"
  mkdir -p "$nodocker"
  printf '#!/bin/sh\necho "Cannot connect to the Docker daemon (kept out of a parity replay)" >&2\nexit 1\n' > "$nodocker/docker"
  chmod +x "$nodocker/docker"
  {
    printf '#!/bin/sh\n'
    printf 'nd=%q\n' "$nodocker"
    # shellcheck disable=SC2016
    printf '%s\n' 'p=""; done_=0; IFS=:' \
      'for d in $PATH; do' \
      '  case "$d" in "$HOME"/*) ;; *) if [ "$done_" = 0 ] && [ -x "$d/docker" ]; then p="$p${p:+:}$nd"; done_=1; fi ;; esac' \
      '  p="$p${p:+:}$d"' \
      'done' \
      'unset IFS' \
      'PATH=$p; export PATH'
    # shellcheck disable=SC2016 # $JIG_HOME is the replayed call's, expanded by the wrapper when it runs
    printf 'exec %q "$JIG_HOME/scripts/jig-next-ts" "$@"\n' "$(command -v node)"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _phk_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_phk_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^housekeeping( |$)' \
    --port "$(_phk_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _phk_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig housekeeping` on the TypeScript port, but the unreplayable tests'; every compared call must be
# equal or intended, with at least one compared.
_phk_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_phk_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PHK_FILES; do
    b=$(git -C "$root" rev-parse "$_PHK_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PHK_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _phk_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _phk_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _phk_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _phk_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_phk_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_housekeeping_matches_the_recordings_of_share_1() {
  _phk_check housekeeping-share-1 "$(_phk_share 0)"
}

test_ts_housekeeping_matches_the_recordings_of_share_2() {
  _phk_check housekeeping-share-2 "$(_phk_share 1)"
}

test_ts_housekeeping_matches_the_recordings_of_share_3() {
  _phk_check housekeeping-share-3 "$(_phk_share 2)"
}

test_ts_housekeeping_matches_the_recordings_of_share_4() {
  _phk_check housekeeping-share-4 "$(_phk_share 3)"
}

test_ts_housekeeping_matches_the_recordings_of_share_5() {
  _phk_check housekeeping-share-5 "$(_phk_share 4)"
}

test_ts_housekeeping_matches_the_recordings_of_share_6() {
  _phk_check housekeeping-share-6 "$(_phk_share 5)"
}

test_ts_housekeeping_matches_the_recordings_of_share_7() {
  _phk_check housekeeping-share-7 "$(_phk_share 6)"
}

test_ts_housekeeping_matches_the_recordings_of_share_8() {
  _phk_check housekeeping-share-8 "$(_phk_share 7)"
}

test_ts_housekeeping_matches_the_recordings_of_share_9() {
  _phk_check housekeeping-share-9 "$(_phk_share 8)"
}

test_ts_housekeeping_matches_the_recordings_of_share_10() {
  _phk_check housekeeping-share-10 "$(_phk_share 9)"
}

test_ts_housekeeping_matches_the_recordings_of_share_11() {
  _phk_check housekeeping-share-11 "$(_phk_share 10)"
}

test_ts_housekeeping_matches_the_recordings_of_share_12() {
  _phk_check housekeeping-share-12 "$(_phk_share 11)"
}

# Every selected test is in exactly one share; the replayed ones left the file, and the file keeps the unreplayable
# ones, the ones that test other bash too, and every test of the baseline that does not call `jig housekeeping`.
test_ts_housekeeping_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_phk_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 200 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PHK_SHARES" ]; do
    shares="$shares$(_phk_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_phk_list "$_PHK_UNREPLAYABLE")" "$(_phk_list "$_PHK_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PHK_FILES; do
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
$(_phk_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
