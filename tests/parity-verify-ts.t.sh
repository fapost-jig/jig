# Tests that the TypeScript port of `jig verify` (next/ts, tasks port-verify and port-verify-rest) gives the same answer as the bash
# jig for every recorded `jig verify` call, by the parity check (tests/lib/parity.sh, conventions/parity.md). The port's own
# in-process tests are next/ts/test/verify-*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig verify` as they are at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The
# bash oracle is the rollback baseline"): tests/verify.t.sh, the tests of where checks run that call it (tests/runenv.t.sh,
# tests/profile-environment.t.sh, tests/hostruntime.t.sh), and those of the stock profiles' files that do (profile-dotnet,
# -jvm, -lib, -php, -rust, -swift; their tests of a profile's verify.sh itself stay with the port-profile-<name> tasks). Each is put back into a private copy of the release copy for the
# recording, so a machine whose kept recording is gone can take it again. Only the calls of `jig verify` itself are replayed
# (`--argv`); the tests that make none yield nothing and are not selected.
#
# The shares are fixed by the selection (every test that calls `jig verify`), in file order, then dealt out round by round: the
# tests of tests/verify.t.sh into _PVT_SHARES shares, those of the environment files into _PVT_ENV_SHARES. A test a replay cannot
# hold to the port (_PVT_UNREPLAYABLE) stays in its share for the recording, so that no key of another share moves, and is left
# out of the replay only.
#
# The replay runs the port through a wrapper that names Node by its full path: a test of the baseline runs `jig verify` with a
# PATH cut down to a few tools (run_no_tools), on which `#!/usr/bin/env node` finds no node. The wrapper also keeps this
# machine's docker out of the call: a directory of PATH outside the test's own tree that holds a `docker` is preceded by one
# whose `docker` answers as a daemon that is not there, so a detector (Devilbox) never asks the machine's containers, while a
# test's own stub (stub-bin/ in its tree) still answers first.
#
# Everything else is as in tests/parity-spec-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, and judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline tag the bash tests of `jig verify` are taken from, and the files: the first is dealt into _PVT_SHARES shares,
# the others (the environments, and the stock profiles' files that call `jig verify`) into _PVT_ENV_SHARES.
_PVT_TAG="v0.51.2"
_PVT_FILES="verify runenv profile-environment hostruntime profile-dotnet profile-jvm profile-lib profile-php profile-rust profile-swift"
_PVT_BASELINE="$_PVT_TAG:tests/verify.t.sh"

# The selected tests the replay cannot hold to the port: one name per line, each group behind a comment line that says why
# and where the port is held instead. The names stay as they are (a share's key is its list), though all but one of the
# tests have left the live files.
_PVT_UNREPLAYABLE="
# run_no_tools: the PATH of the call is a directory of wrappers made in the test runner's cache, which is not in the call's
# tree, so a replay finds no git there (the bash jig replayed would not either). Held by next/ts/test/verify-installed.test.ts,
# which runs the same profiles on a PATH of git alone.
test_verify_go_skips_without_toolchain
test_verify_laravel_alone_without_tools_skips_the_suite
test_verify_node_skips_without_toolchain
test_verify_php_passes_with_fake_phpunit_binary
test_verify_php_skips_every_check_without_toolchain
test_verify_shell_without_tools_and_generic_together_check_nothing
# A stub directory beside the test's own temporary one, outside the call's tree, so a replay finds the machine's
# tool or none in its place. Held by next/ts/test/verify-installed.test.ts, with its stub beside the project too.
profile-rust::test_profile_rust_real_verify_changed_reads_project_map
profile-swift::test_profile_swift_real_verify_changed_reads_project_map
# The upgrade gate reads the source a replay runs, this unreleased checkout, as unknown and lets the run go on, as bash
# does from an unreleased source; the recordings were taken from a release. One call runs the project's own installed copy
# of jig with no framework source behind it, which a port run from the checkout cannot stand in for. Held by
# next/ts/test/verify-cli.test.ts (a pending install refused before any profile runs) and verify-installed.test.ts (no source).
test_verify_hint_resolved_by_upgrade_copy_mode
test_verify_hint_resolved_by_upgrade_link_mode
test_verify_fails_before_running_any_profile_when_framework_pending
test_verify_a_kept_old_laravel_profile_yaml_fails_loudly_without_the_source
# A process beside the call: a live holder of the run record the call waits for, a TERM sent during the call, a reader of
# the live output that answers it. The replay runs the call alone. Held by next/ts/test/verify-processes.test.ts and
# verify-runenv.test.ts; the one under a GNU-shaped stat stays in tests/verify-bash.t.sh, since the port starts no stat program.
test_verify_waits_for_a_live_record_then_proceeds_once_it_is_freed
test_verify_sees_a_live_record_when_the_first_stat_answers_like_gnu
test_verify_env_waits_for_a_live_record_of_another_clone_then_proceeds
test_verify_env_waiter_believes_the_holders_ttl_in_the_record
test_verify_env_term_during_a_run_releases_both_records
test_verify_narrowed_run_streams_the_profiles_lines_as_they_come
# Processes the test plants beside the call for the orphan sweep to find, a dead run's and a live run's (Linux only: it needs
# /proc); they are gone when the replay runs, so the port finds nothing to end. Held by next/ts/test/verify-cli.test.ts (a
# later run ends what a dead run of this host left).
test_verify_orphans_a_later_run_ends_a_dead_runs_processes_and_spares_a_live_ones
"

# The number of shares the selected tests of tests/verify.t.sh, and of the environment files, are dealt into.
_PVT_SHARES=8
_PVT_ENV_SHARES=3

# _pvt_baseline <file> [<name>] — write the baseline's tests/<name>.t.sh (default verify) to <file>, from the checkout's git.
_pvt_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PVT_TAG:tests/${2:-verify}.t.sh" > "$1" 2> /dev/null
}

# _pvt_names <file> — the selected tests of a test file, one name per line, in file order: those with a line that calls
# `jig verify` (the project's `jig`, the installed copy's, the dispatcher by "$JIG_BIN", or a run without the global one).
_pvt_names() {
  awk '
    /^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); all[++n] = name; next }
    name != "" && /(^|[ \t])(jig|jig_installed_without_global|\.ai\/scripts\/jig|"\$JIG_BIN") verify([ \t]|$)/ && $0 !~ /^[ \t]*(#|assert_)/ { hit[name] = 1 }
    END { for (i = 1; i <= n; i++) if (all[i] in hit) print all[i] }
  ' "$1" || true
}

# _pvt_share <k> — the tests of share <k> (0-based) of tests/verify.t.sh, one `verify::<test>` per line, the unreplayable
# ones included.
_pvt_share() {
  _pvt_baseline "$JIG_TEST_TMP/verify.t.sh" || fail "cannot read $_PVT_BASELINE (is the tag fetched?)"
  _pvt_names "$JIG_TEST_TMP/verify.t.sh" \
    | awk -v k="$1" -v n="$_PVT_SHARES" '(NR - 1) % n == k { print "verify::" $0 }'
}

# _pvt_env_share <k> — the tests of share <k> (0-based) of the environment files, one `<file>::<test>` per line, in the order
# of _PVT_FILES and then of each file.
_pvt_env_share() {
  local f
  for f in $_PVT_FILES; do
    [ "$f" != verify ] || continue
    _pvt_baseline "$JIG_TEST_TMP/$f.t.sh" "$f" || fail "cannot read $_PVT_TAG:tests/$f.t.sh (is the tag fetched?)"
    _pvt_names "$JIG_TEST_TMP/$f.t.sh" | sed "s/^/$f::/"
  done | awk -v k="$1" -v n="$_PVT_ENV_SHARES" '(NR - 1) % n == k { print }'
}

# _pvt_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pvt_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(printf '%s\n' "$_PVT_UNREPLAYABLE" | sed -e '/^$/d' -e '/^#/d' -e '/::/!s/^/verify::/') | sed '/^$/d' || true
}

# _pvt_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/verify.t.sh put back. Returns 0 only for a complete, clean run.
_pvt_record() {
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
    pcache_copy_tree "$JIG_HOME" "$own/src" || exit 1
    for f in $_PVT_FILES; do
      _pvt_baseline "$own/src/tests/$f.t.sh" "$f" || exit 1
    done
    cd "$own/src" || exit 1
    export LC_ALL=C
    # A runner that ignores SIGPIPE (the GitHub Linux runner does) passes that on, and bash cannot take back a signal
    # ignored when it started: a producer of a process substitution whose reader stopped early then prints `write
    # error: Broken pipe` into the call's output, as it never does on a user's machine. The nested run starts with
    # SIGPIPE at its default where env can set it (GNU env); elsewhere (macOS) it is run as it is.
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

# _pvt_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pvt_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pvt_port <root> — the program the replay runs: a wrapper that starts the launcher with this Node, by full path, with this
# machine's docker kept out of PATH (a `docker` that answers as a daemon that is not there goes before the first directory
# outside the test's tree, its HOME, that holds one).
_pvt_port() {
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
    printf 'exec %q %q "$@"\n' "$(command -v node)" "$1/scripts/jig-next-ts"
  } > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pvt_parity <root> <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT
# and RC.
_pvt_parity() {
  local root="$1" intended="$2" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$3
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^verify( |$)' \
    --port "$(_pvt_port "$root")" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    --port-env "GIT_AUTHOR_NAME=${GIT_AUTHOR_NAME:-jig}" --port-env "GIT_AUTHOR_EMAIL=${GIT_AUTHOR_EMAIL:-jig@test}" \
    --port-env "GIT_COMMITTER_NAME=${GIT_COMMITTER_NAME:-jig}" --port-env "GIT_COMMITTER_EMAIL=${GIT_COMMITTER_EMAIL:-jig@test}" \
    "${only[@]}"
}

# _pvt_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls
# of `jig verify` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended,
# with at least one compared.
_pvt_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pvt_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=""
  local f b
  for f in $_PVT_FILES; do
    b=$(git -C "$root" rev-parse "$_PVT_TAG:tests/$f.t.sh" 2> /dev/null) || fail "cannot read $_PVT_TAG:tests/$f.t.sh (is the tag fetched?)"
    blob="$blob$f=$b,"
  done
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test files are not in the release copy, so their blobs are a line of the key.
  # sigpipe=default: recordings kept before the nested run reset SIGPIPE may hold a broken pipe's noise.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "sigpipe=default")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pvt_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pvt_parity "$root" "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pvt_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pvt_parity "$root" "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pvt_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_verify_matches_the_recordings_of_verify_share_1() {
  _pvt_check verify-share-1 "$(_pvt_share 0)"
}

test_ts_verify_matches_the_recordings_of_verify_share_2() {
  _pvt_check verify-share-2 "$(_pvt_share 1)"
}

test_ts_verify_matches_the_recordings_of_verify_share_3() {
  _pvt_check verify-share-3 "$(_pvt_share 2)"
}

test_ts_verify_matches_the_recordings_of_verify_share_4() {
  _pvt_check verify-share-4 "$(_pvt_share 3)"
}

test_ts_verify_matches_the_recordings_of_verify_share_5() {
  _pvt_check verify-share-5 "$(_pvt_share 4)"
}

test_ts_verify_matches_the_recordings_of_verify_share_6() {
  _pvt_check verify-share-6 "$(_pvt_share 5)"
}

test_ts_verify_matches_the_recordings_of_verify_share_7() {
  _pvt_check verify-share-7 "$(_pvt_share 6)"
}

test_ts_verify_matches_the_recordings_of_verify_share_8() {
  _pvt_check verify-share-8 "$(_pvt_share 7)"
}

test_ts_verify_matches_the_recordings_of_the_environment_tests_share_1() {
  _pvt_check verify-env-share-1 "$(_pvt_env_share 0)"
}

test_ts_verify_matches_the_recordings_of_the_environment_tests_share_2() {
  _pvt_check verify-env-share-2 "$(_pvt_env_share 1)"
}

test_ts_verify_matches_the_recordings_of_the_environment_tests_share_3() {
  _pvt_check verify-env-share-3 "$(_pvt_env_share 2)"
}

# Every selected test of the baselines is in exactly one share, and the shares replay every one of them but the
# unreplayable ones.
test_ts_verify_shares_cover_every_selected_test_once() {
  local all shares k kept listed f
  _pvt_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PVT_BASELINE"
  all=$(_pvt_names "$JIG_TEST_TMP/all.t.sh" | wc -l | tr -d ' ')
  [ "$all" -gt 100 ] || fail "only $all tests that call jig verify found in $_PVT_BASELINE"
  for f in $_PVT_FILES; do
    [ "$f" != verify ] || continue
    _pvt_baseline "$JIG_TEST_TMP/all-$f.t.sh" "$f" || fail "cannot read $_PVT_TAG:tests/$f.t.sh"
    all=$((all + $(_pvt_names "$JIG_TEST_TMP/all-$f.t.sh" | wc -l | tr -d ' ')))
  done
  shares=""
  k=0
  while [ "$k" -lt "$_PVT_SHARES" ]; do
    shares="$shares$(_pvt_share "$k")
"
    k=$((k + 1))
  done
  k=0
  while [ "$k" -lt "$_PVT_ENV_SHARES" ]; do
    shares="$shares$(_pvt_env_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
  # Each unreplayable test is a selected one, and is named once.
  kept=$(printf '%s\n' "$_PVT_UNREPLAYABLE" | sed -e '/^$/d' -e '/^#/d' -e '/::/!s/^/verify::/' | sort)
  listed=$(printf '%s\n' "$kept" | sed '/^$/d' | sort -u)
  assert_eq "$listed" "$(printf '%s\n' "$kept" | sed '/^$/d')" "an unreplayable test is named twice"
  local t
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    printf '%s' "$shares" | grep -qxF "$t" || fail "unreplayable test $t is in no share"
  done <<EOT
$kept
EOT
}
