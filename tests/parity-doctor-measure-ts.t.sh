# Tests that the TypeScript ports of `jig doctor` and `jig measure` (next/ts/src/core/doctor, core/measure, task
# port-doctor-measure) give the same answer as the bash jig for every recorded call, by the parity check
# (tests/lib/parity.sh, conventions/parity.md). The ports' own in-process tests are next/ts/test/doctor.test.ts, run by
# tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests as they are at the baseline tag v0.51.2 (the bash oracle): tests/doctor.t.sh and
# tests/measure.t.sh, and the tests of other files that call either command (tests/hostruntime.t.sh, notify.t.sh,
# housekeeping.t.sh). Each is put back into a private copy of the release copy for the recording. Only the calls of
# `jig doctor` and `jig measure` are replayed (`--argv`); the tests that make none are not selected.
#
# No replay reaches the network. `jig doctor` asks the global jig's origin for its newest release: the recording runs
# with a PATH that holds no `jig` (a maintainer's own global copy would be asked of GitHub; CI has none), so only the
# global copies a test makes itself, with a local origin, are asked; and the replay runs under GIT_ALLOW_PROTOCOL=file.
#
# The shares are fixed by the selection, in the order of _PDM_FILES and then of each file, dealt out round by round; a
# test left out of the replay stays in its share for the recording, so that naming one more moves no other share's key.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests are taken from, and the files.
_PDM_TAG="v0.51.2"
_PDM_FILES="doctor measure hostruntime notify housekeeping"

# The selected tests the replay cannot hold to the port, kept in their files: one `<file>::<test>` per line, each group
# behind a comment line that says why.
_PDM_UNREPLAYABLE="
# A stub ln (or a fake cmd and cygpath) on PATH stands in for a machine without symbolic links: the port makes its probe
# link through the file system, not by running ln, so the stub does not reach it. next/ts/test/doctor.test.ts covers the
# link kinds with the probe answering, and the terminal form's bytes.
doctor::test_doctor_a_pipe_gets_the_report_byte_for_byte_as_before
doctor::test_doctor_a_terminal_gets_problems_first_and_the_passing_checks_in_one_line
doctor::test_doctor_a_terminal_colours_the_level_words
doctor::test_doctor_directory_links_none_warns
doctor::test_doctor_directory_links_junction_ok
# The project's installed copy run as itself (.ai/scripts/jig doctor): its upgrade check measures the install against the
# source the manifest records or the global jig, where a port run from the release copy measures it against that copy.
doctor::test_doctor_a_terminal_puts_a_failure_first
doctor::test_doctor_upgrade_check_fails_when_source_root_is_gone
doctor::test_doctor_upgrade_check_warns_pending_items
doctor::test_doctor_upgrade_check_warns_not_fails_for_an_unreleased_source
doctor::test_doctor_pending_at_the_same_version_names_the_source
doctor::test_doctor_pending_at_a_different_version_stays_plain
"

# The selected tests that stay in their own files after the replay: they test bash the port leaves there as well (the
# status report, housekeeping, jig verify's bash rest).
_PDM_KEPT="
hostruntime::test_hostruntime_checks_the_php_the_checks_would_run_with
notify::test_notify_hook_status_and_doctor_name_the_hook_only_when_asked_for
housekeeping::test_housekeeping_report_appended_to_the_log_changes_no_count
housekeeping::test_housekeeping_trim_keeps_ten_runs_and_every_purge_line
"

# The number of shares the selected tests are dealt into.
_PDM_SHARES=6

# _pdm_baseline <file> <name> — write the baseline's tests/<name>.t.sh to <file>, from the checkout's git.
_pdm_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PDM_TAG:tests/$2.t.sh" > "$1" 2> /dev/null
}

# _pdm_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that calls
# `jig doctor` or `jig measure` (the project's `jig`, the installed copy's, the dispatcher by "$JIG_BIN"), or the
# helper of tests/doctor.t.sh that does (_flow_doctor).
_pdm_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t])(jig|jig_installed|jig_installed_without_global|\.ai\/scripts\/jig|"\$JIG_BIN") (doctor|measure)([ \t]|$)/ && $0 !~ /^[ \t]*(#|assert_)/ { hit[name] = 1 }
    name != "" && /^[ \t]*_flow_doctor([ \t]|$)/ { hit[name] = 1 }
    END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
  ' "$1" || true
}

# _pdm_all — every selected test, one `<file>::<test>` per line, in the order of _PDM_FILES and then of each file.
_pdm_all() {
  local f
  for f in $_PDM_FILES; do
    _pdm_baseline "$JIG_TEST_TMP/base-$f.t.sh" "$f" || fail "cannot read $_PDM_TAG:tests/$f.t.sh (is the tag fetched?)"
    _pdm_names "$JIG_TEST_TMP/base-$f.t.sh" | sed "s/^/$f::/"
  done
}

# _pdm_share <k> — the tests of share <k> (0-based), the unreplayable ones included.
_pdm_share() {
  _pdm_all | awk -v k="$1" -v n="$_PDM_SHARES" '(NR - 1) % n == k { print }'
}

# _pdm_list <text> — the `<file>::<test>` lines of a list such as _PDM_UNREPLAYABLE.
_pdm_list() {
  printf '%s\n' "$1" | sed -e '/^$/d' -e '/^#/d'
}

# _pdm_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pdm_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pdm_list "$_PDM_UNREPLAYABLE") | sed '/^$/d' || true
}

# _pdm_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's test files put back, on a PATH that holds no `jig`. Returns 0 only for a
# complete, clean run.
_pdm_record() {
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
    for f in $_PDM_FILES; do
      _pdm_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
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

# _pdm_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pdm_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pdm_port — the program the replay runs: a wrapper that starts the launcher of the call's world's release copy
# ($JIG_HOME) with this Node, by full path (a test cuts PATH down to a few tools), with this machine's docker kept out
# of PATH as tests/parity-verify-ts.t.sh does (doctor asks where the checks would run).
_pdm_port() {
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

# _pdm_parity <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT and RC.
_pdm_parity() {
  local intended="$1" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$2
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^(doctor|measure)( |$)' \
    --port "$(_pdm_port)" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_ALLOW_PROTOCOL=file" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pdm_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig doctor` and `jig measure` on the TypeScript port, but the unreplayable tests'; every compared call must be
# equal or intended, with at least one compared.
_pdm_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed f b
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pdm_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  for f in $_PDM_FILES; do
    b=$(git -C "$root" rev-parse "$_PDM_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PDM_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default" "path=no-jig")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pdm_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pdm_parity "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pdm_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pdm_parity "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pdm_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_doctor_measure_matches_the_recordings_of_share_1() {
  _pdm_check doctor-measure-share-1 "$(_pdm_share 0)"
}

test_ts_doctor_measure_matches_the_recordings_of_share_2() {
  _pdm_check doctor-measure-share-2 "$(_pdm_share 1)"
}

test_ts_doctor_measure_matches_the_recordings_of_share_3() {
  _pdm_check doctor-measure-share-3 "$(_pdm_share 2)"
}

test_ts_doctor_measure_matches_the_recordings_of_share_4() {
  _pdm_check doctor-measure-share-4 "$(_pdm_share 3)"
}

test_ts_doctor_measure_matches_the_recordings_of_share_5() {
  _pdm_check doctor-measure-share-5 "$(_pdm_share 4)"
}

test_ts_doctor_measure_matches_the_recordings_of_share_6() {
  _pdm_check doctor-measure-share-6 "$(_pdm_share 5)"
}

# Every selected test is in exactly one share; the replayed ones left their files, and the files keep the unreplayable
# ones, the ones that test other bash too, and every test of the baseline that calls neither command.
test_ts_doctor_measure_shares_cover_every_selected_test_once() {
  local all shares k f t left kept
  all=$(_pdm_all)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 90 ] || fail "only $(printf '%s\n' "$all" | wc -l) selected tests found"
  shares=""
  k=0
  while [ "$k" -lt "$_PDM_SHARES" ]; do
    shares="$shares$(_pdm_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s' "$shares" | sed '/^$/d' | sort)"
  kept=$(printf '%s\n%s\n' "$(_pdm_list "$_PDM_UNREPLAYABLE")" "$(_pdm_list "$_PDM_KEPT")" | sed '/^$/d' | sort)
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s\n' "$all" | grep -qxF "$t" || fail "$t is kept but not a selected test"
  done <<EOT
$kept
EOT
  for f in $_PDM_FILES; do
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
$(_pdm_names "$JIG_TEST_TMP/base-$f.t.sh")
EOT
  done
  return 0
}
