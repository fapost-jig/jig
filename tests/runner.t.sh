# Tests for tests/run.sh itself: JIG_TEST_SHARD and JIG_TEST_SKIP (README.md,
# .github/workflows/ci.yml windows share).
#
# Each test builds a throwaway copy of the runner under ./root/tests/ (the
# real tests/run.sh and tests/lib/, a stub scripts/jig, the launcher the
# runner calls) and a couple of tiny
# *.t.sh fixture files, then invokes the copy with `env -u JIG_TEST_SHARD -u
# JIG_TEST_SKIP` plus whatever the test under it needs. The runner itself no
# longer hands a test the outer run's JIG_TEST_SHARD/SKIP/DURATIONS/REPORT
# (enter_test_env; CI's test jobs set them all); the `env -u` stays as
# belt and braces. Every run below forces JIG_TEST_JOBS=1: the parallel path
# builds a fixture cache through a real `jig init`, which the stub does not
# implement, and these tests are about sharding/skip, not about jig init.
# shellcheck shell=bash

# rn_build_suite — a copy of the real runner and its assertion library under
# ./root/tests/, plus a scripts/jig stub that always exits 0 (the runner's
# JIG_BIN; the real launcher is not called, and with no next/ts beside the stub
# the assertion library's jig() prepares no Node). The stub is
# enough for fixture_cache_prepare's `jig init --from ...` too, which is why
# a JIG_TEST_JOBS=2 run does not need the real framework (see the jobs=2 test
# below).
rn_build_suite() {
  mkdir -p root/tests/lib root/scripts
  cp "$JIG_HOME/tests/run.sh" root/tests/run.sh
  chmod +x root/tests/run.sh
  cp -R "$JIG_HOME/tests/lib/." root/tests/lib/
  cat > root/scripts/jig <<'EOF'
#!/bin/sh
exit 0
EOF
  chmod +x root/scripts/jig
}

# rn_write_ab_fixture — two files, seven trivial passing tests, discovered in
# this exact order (files alphabetically, test_* functions alphabetically
# within a file — bash's `declare -F` order):
#
#   1 a::test_1_drop   2 a::test_2_keep   3 a::test_3_drop   4 a::test_4_keep
#   5 b::test_1_keep    6 b::test_2_drop    7 b::test_3_keep
#
# The "_keep"/"_drop" suffixes exist so a single, unambiguous name filter
# ("keep") selects exactly {2, 4, 5, 7} — a non-contiguous subset spanning
# both files — to prove a shard position is counted after the filter runs,
# not before it.
rn_write_ab_fixture() {
  cat > root/tests/a.t.sh <<'EOF'
# shellcheck shell=bash
test_1_drop() { :; }
test_2_keep() { :; }
test_3_drop() { :; }
test_4_keep() { :; }
EOF
  cat > root/tests/b.t.sh <<'EOF'
# shellcheck shell=bash
test_1_keep() { :; }
test_2_drop() { :; }
test_3_keep() { :; }
EOF
}

# rn_write_c_fixture — one file, three tests, the middle one failing on
# purpose (for the skip-covers-a-failure and unknown-name-ignored tests).
rn_write_c_fixture() {
  cat > root/tests/c.t.sh <<'EOF'
# shellcheck shell=bash
test_1_ok() { :; }
test_2_bad() { fail "boom"; }
test_3_ok() { :; }
EOF
}

# rn_run <shard> <skip> [filter] — invoke the copied runner with JIG_TEST_JOBS
# forced to 1 and JIG_TEST_SHARD/JIG_TEST_SKIP cleared, then set back only to
# the non-empty values given. Leaves OUT/RC set (assert.sh's run()).
rn_run() {
  local shard="$1" skip="$2" filter="${3:-}"
  local -a envargs=(-u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1)
  [ -z "$shard" ] || envargs+=("JIG_TEST_SHARD=$shard")
  [ -z "$skip" ] || envargs+=("JIG_TEST_SKIP=$skip")
  run env "${envargs[@]}" "$PWD/root/tests/run.sh" "$filter"
}

# rn_names <output> — the full names the runner reported ok/FAIL/skip for, in
# the order it printed them. Anchored on the line's own verdict word so the
# "slowest:" section (which also prints full names) is never picked up.
rn_names() {
  printf '%s\n' "$1" | grep -E '^(ok|FAIL|skip) ' | awk '{print $2}'
}

# --- the name filter ----------------------------------------------------

# What a passed test says about a part it did not cover is not lost with its log; the rest of the log stays unsaid.
test_runner_shows_the_notes_of_a_test_that_passed() {
  rn_build_suite
  mkdir -p root/tests
  cat > root/tests/n.t.sh <<'FIX'
# shellcheck shell=bash
test_1_quiet() { echo "a line of its log"; }
test_2_notes() { echo "NOTE: x: part (1 of 2, full set left to CI)"; echo "another line"; echo "NOTE: left: y"; }
FIX
  rn_run_args --
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ok   n::test_1_quiet
ok   n::test_2_notes
     x: part (1 of 2, full set left to CI)
     left: y
"
  assert_not_contains "$OUT" "line"
}

test_runner_filter_matching_nothing_is_an_error() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" "nonesuch"
  assert_eq 1 "$RC" "a filter that selects no test exits 1"
  assert_contains "$OUT" "no test matched nonesuch"
  assert_not_contains "$OUT" "0 passed"
}

# A file bash cannot parse: sourcing it would stop at the error and its tests
# would vanish from discovery while the run stays green. It fails the run and
# names the file, with a filter that selects another file too.
rn_write_unparsable_fixture() {
  cat > root/tests/z.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_before() { :; }
test_2_broken() { if :; then :; }
test_3_after() { :; }
EOF2
}

test_runner_unparsable_file_fails_the_run_and_is_named() {
  rn_build_suite
  rn_write_ab_fixture
  rn_write_unparsable_fixture

  rn_run "" ""
  assert_eq 1 "$RC" "a file that does not parse fails the run"
  assert_contains "$OUT" "cannot parse tests/z.t.sh"
  assert_not_contains "$OUT" "passed"

  rn_run "" "" "a::"
  assert_eq 1 "$RC" "a filter on another file does not hide the broken one"
  assert_contains "$OUT" "cannot parse tests/z.t.sh"
}

test_runner_filter_error_names_the_filter_as_given() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" "a.t.sh::test_nonesuch"
  assert_eq 1 "$RC" "exit code"
  assert_contains "$OUT" "no test matched a.t.sh::test_nonesuch"
}

test_runner_filter_accepts_the_file_name_with_its_suffix() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" "a::test_2_keep"
  assert_eq 0 "$RC" "plain form"
  rn_run "" "" "a.t.sh::test_2_keep"
  assert_eq 0 "$RC" "file name with .t.sh"
  assert_eq "a::test_2_keep" "$(rn_names "$OUT")" "the one test"
  rn_run "" "" "tests/a.t.sh::test_2_keep"
  assert_eq 0 "$RC" "path with .t.sh"
  assert_eq "a::test_2_keep" "$(rn_names "$OUT")" "the one test, by path"
  rn_run "" "" "a.t.sh::"
  assert_eq 0 "$RC" "whole file"
  assert_eq 4 "$(rn_names "$OUT" | grep -c .)" "all four tests of a"
  rn_run "" "" "b.t.sh"
  assert_eq 0 "$RC" "file name alone"
  assert_eq 3 "$(rn_names "$OUT" | grep -c .)" "all three tests of b"
}

test_runner_filter_that_is_only_decoration_is_not_no_filter() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" "tests/"
  assert_eq 1 "$RC" "tests/ names no test"
  assert_contains "$OUT" "no test matched tests/"
  assert_eq 0 "$(rn_names "$OUT" | grep -c .)" "nothing ran"
  rn_run "" "" ".t.sh"
  assert_eq 1 "$RC" ".t.sh names no test"
}

test_runner_filter_matching_nothing_in_a_shard_is_not_an_error() {
  rn_build_suite
  rn_write_ab_fixture

  # One test selected, three shares: two of them hold none of it.
  rn_run "2/3" "" "b::test_3_keep"
  assert_eq 0 "$RC" "a share without the selected test still passes"
}

test_runner_empty_filter_runs_everything_and_is_not_an_error() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" ""
  assert_eq 0 "$RC" "no filter"
  assert_eq 7 "$(rn_names "$OUT" | grep -c .)" "all tests"
}

# --- JIG_TEST_SHARD ------------------------------------------------------

test_runner_shard_shares_partition_the_suite() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" ""
  local full share1 share2 share3
  full=$(rn_names "$OUT" | sort)
  assert_eq 7 "$(printf '%s\n' "$full" | grep -c .)" "full suite size"

  rn_run "1/3" "" ""
  share1=$(rn_names "$OUT")
  rn_run "2/3" "" ""
  share2=$(rn_names "$OUT")
  rn_run "3/3" "" ""
  share3=$(rn_names "$OUT")

  assert_eq "$(printf 'a::test_1_drop\na::test_4_keep\nb::test_3_keep')" "$share1" "share 1/3"
  assert_eq "$(printf 'a::test_2_keep\nb::test_1_keep')" "$share2" "share 2/3"
  assert_eq "$(printf 'a::test_3_drop\nb::test_2_drop')" "$share3" "share 3/3"

  local union dup
  union=$(printf '%s\n%s\n%s\n' "$share1" "$share2" "$share3" | sort)
  assert_eq "$full" "$union" "the shares union to the whole list"
  dup=$(printf '%s\n%s\n%s\n' "$share1" "$share2" "$share3" | sort | uniq -d)
  assert_eq "" "$dup" "the shares are pairwise disjoint"
}

test_runner_shard_counts_positions_after_name_filter() {
  rn_build_suite
  rn_write_ab_fixture

  # Filtered to "*keep*", the discovery order becomes:
  #   1 a::test_2_keep   2 a::test_4_keep   3 b::test_1_keep   4 b::test_3_keep
  # A shard computed from the *unfiltered* positions (2, 4, 5, 7) would give a
  # different split, so this also pins down that the filter runs first.
  rn_run "1/2" "" "keep"
  assert_eq "$(printf 'a::test_2_keep\nb::test_1_keep')" "$(rn_names "$OUT")" "1/2 of the filtered list"

  rn_run "2/2" "" "keep"
  assert_eq "$(printf 'a::test_4_keep\nb::test_3_keep')" "$(rn_names "$OUT")" "2/2 of the filtered list"
}

test_runner_shard_unset_or_1_of_1_runs_everything() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" ""
  local unset_all
  unset_all=$(rn_names "$OUT" | sort)
  assert_eq 7 "$(printf '%s\n' "$unset_all" | grep -c .)" "unset JIG_TEST_SHARD runs everything"

  rn_run "1/1" "" ""
  assert_eq "$unset_all" "$(rn_names "$OUT" | sort)" "1/1 matches unset"
}

test_runner_shard_rejects_invalid_values() {
  rn_build_suite
  rn_write_ab_fixture

  local bad
  for bad in 0/2 3/2 2 a/b 1/0 1/2/3 /2 1/ 01/2; do
    rn_run "$bad" "" ""
    assert_eq 2 "$RC" "JIG_TEST_SHARD=$bad should exit 2"
    assert_contains "$OUT" \
      "tests/run.sh: JIG_TEST_SHARD must be <i>/<n> with 1 <= i <= n: $bad" \
      "message for JIG_TEST_SHARD=$bad"
  done
}

# --- JIG_TEST_SKIP ---------------------------------------------------------

test_runner_skip_list_reports_and_counts_skipped() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "b::test_2_drop" ""
  assert_eq 0 "$RC" "an all-passing suite with one test skipped still exits 0"
  assert_contains "$OUT" "skip b::test_2_drop (JIG_TEST_SKIP)"
  assert_contains "$OUT" "6 passed, 0 failed, 1 skipped"
}

# What a `jig verify` counts its tests in (next/ts/src/core/verify/counts.ts): one line per test that ran.
test_runner_counts_each_test_for_the_verify_that_asked() {
  rn_build_suite
  rn_write_c_fixture
  cat > root/tests/d.t.sh <<'EOF'
# shellcheck shell=bash
test_1_is_not_told() { [ -z "${JIG_VERIFY_COUNTS+x}" ] || fail "a test was given the count of the run it is in"; }
test_2_skips() { echo "SKIP: no reason"; return 77; }
EOF

  : > counts
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 JIG_VERIFY_COUNTS="$PWD/counts" root/tests/run.sh
  assert_eq 1 "$RC" "$OUT"
  assert_eq "3 pass 1 fail" "$(grep -c '^pass$' counts) pass $(grep -c '^fail$' counts) fail" "a skipped test is no test that passed"
  # The name of the one that failed follows its line, with the time in seconds: no line of its own that counts.
  assert_eq "failed T c::test_2_bad" "$(sed -n '/^fail$/{n;s/ [0-9]\{10\} / T /;p;}' counts)"

  # Nobody asked, the file is gone, or it cannot be written: the run is what it was, and makes no file.
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_VERIFY_COUNTS JIG_TEST_JOBS=1 JIG_TEST_COUNTS="$PWD/counts" root/tests/run.sh c::test_1
  assert_eq 5 "$(wc -l < counts | tr -d ' ')" "a runner nobody asked wrote to its caller's caller"
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 JIG_VERIFY_COUNTS="$PWD/gone" root/tests/run.sh c::test_1
  assert_eq 0 "$RC" "$OUT"
  assert_no_file gone
  : > locked
  chmod 444 locked
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 JIG_VERIFY_COUNTS="$PWD/locked" root/tests/run.sh c::test_1
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "ermission"
}

test_runner_skip_list_covers_a_failing_test() {
  rn_build_suite
  rn_write_c_fixture

  rn_run "" "c::test_2_bad" ""
  assert_eq 0 "$RC" "a failing test in the skip list must not fail the run"
  assert_contains "$OUT" "skip c::test_2_bad (JIG_TEST_SKIP)"
  assert_contains "$OUT" "2 passed, 0 failed, 1 skipped"
}

test_runner_skip_list_takes_a_whole_file() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "b::" ""
  assert_eq 0 "$RC" "a file skipped whole still lets the run pass"
  assert_contains "$OUT" "skip b::test_2_drop (JIG_TEST_SKIP)"
  assert_contains "$OUT" "skip b::test_3_keep (JIG_TEST_SKIP)"
  assert_not_contains "$OUT" "ok   b::"
  assert_contains "$OUT" "4 passed, 0 failed, 3 skipped"
}

test_runner_skip_list_ignores_unknown_names() {
  rn_build_suite
  rn_write_c_fixture

  rn_run "" "c::test_missing,other::nope" ""
  assert_eq 1 "$RC" "an unmatched skip name must not swallow the real failure"
  assert_not_contains "$OUT" "JIG_TEST_SKIP"
  assert_contains "$OUT" "FAIL c::test_2_bad"
  assert_contains "$OUT" "2 passed, 1 failed, 0 skipped"
}

test_runner_skip_combined_with_shard() {
  rn_build_suite
  rn_write_ab_fixture

  # Shard 2/3 of the seven-test suite keeps only a::test_2_keep and
  # b::test_1_keep (see the shares test above); skip one of those two.
  rn_run "2/3" "a::test_2_keep" ""
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip a::test_2_keep (JIG_TEST_SKIP)"
  assert_contains "$OUT" "1 passed, 0 failed, 1 skipped"
  assert_not_contains "$OUT" "test_3_drop"
  assert_not_contains "$OUT" "test_4_keep"
}

# --- parallel path (JIG_TEST_JOBS=2) ---------------------------------------

# The scripts/jig stub always exits 0, which is enough for
# fixture_cache_prepare's `jig init --from ...`, so the parallel path builds
# its cache without needing the real framework. Confirms sharding and the
# skip list both still apply once tests run out of discovery order.
test_runner_shard_and_skip_still_apply_with_two_jobs() {
  rn_build_suite
  rn_write_ab_fixture

  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 \
    JIG_TEST_SHARD=1/3 JIG_TEST_SKIP=a::test_4_keep \
    "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC"
  local names
  names=$(rn_names "$OUT" | sort)
  # Share 1/3 is {a::test_1_drop, a::test_4_keep, b::test_3_keep} (see the
  # shares test above); all three still get a verdict line, one of them a
  # skip rather than an ok (rn_names captures skip lines too).
  assert_eq "$(printf 'a::test_1_drop\na::test_4_keep\nb::test_3_keep')" "$names"
  assert_contains "$OUT" "skip a::test_4_keep (JIG_TEST_SKIP)"
  assert_contains "$OUT" "2 passed, 0 failed, 1 skipped"
}

# --- nothing of a run outlives it ---------------------------------------------
# Hundreds of tests made `mktemp "${TMPDIR:-/tmp}/jig-..."` directories and never
# removed them: 4600+ git repositories at once in the machine's $TMPDIR, which
# fseventsd and Spotlight walked. The runner now points every test's TMPDIR at a
# directory of its own, inside the run, so these tests run a suite against a scratch
# $TMPDIR and assert it is empty afterwards.

# rn_write_leaky_fixture — tests that leave a directory in $TMPDIR (and a sibling of
# their own directory), one of them failing.
rn_write_leaky_fixture() {
  cat > root/tests/leak.t.sh <<'EOF'
# shellcheck shell=bash
test_1_leaves_a_dir() { mkdir "$(mktemp -d "${TMPDIR:-/tmp}/jig-leak.XXXXXX")/x"; mkdir "$JIG_TEST_TMP.sibling"; }
test_2_fails_leaving_a_dir() { mktemp -d "${TMPDIR:-/tmp}/jig-leak.XXXXXX" >/dev/null; return 1; }
test_3_leaves_a_file() { mktemp "${TMPDIR:-/tmp}/jig-leak.XXXXXX" >/dev/null; }
EOF
}

test_runner_leaves_nothing_in_tmpdir_after_a_run_that_fails() {
  rn_build_suite
  rn_write_leaky_fixture
  mkdir scratch
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 TMPDIR="$PWD/scratch" \
    "$PWD/root/tests/run.sh"
  assert_contains "$OUT" "2 passed, 1 failed"
  assert_eq "" "$(ls -A scratch)" "the run left something in TMPDIR"
}

test_runner_leaves_nothing_in_tmpdir_with_one_job() {
  rn_build_suite
  rn_write_leaky_fixture
  mkdir scratch
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 TMPDIR="$PWD/scratch" \
    "$PWD/root/tests/run.sh"
  assert_contains "$OUT" "2 passed, 1 failed"
  assert_eq "" "$(ls -A scratch)" "the run left something in TMPDIR"
}

test_runner_leaves_nothing_in_tmpdir_when_interrupted() {
  rn_build_suite
  cat > root/tests/slow.t.sh <<'EOF'
# shellcheck shell=bash
test_1_waits() { mktemp -d "${TMPDIR:-/tmp}/jig-leak.XXXXXX" >/dev/null; : > "$JIG_TEST_TMP.started"; sleep 30; }
EOF
  mkdir scratch
  # Job control gives the background run its own signal dispositions.
  set -m
  env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 TMPDIR="$PWD/scratch" \
    "$PWD/root/tests/run.sh" >/dev/null 2>&1 &
  local pid=$!
  set +m
  # A wait for the run to be alive, not a speed check: a loaded Windows runner needs minutes.
  local until=$((SECONDS + 180))
  while [ -z "$(find scratch -name '*.started' 2>/dev/null)" ] && [ "$SECONDS" -lt "$until" ]; do sleep 0.2; done
  [ -n "$(find scratch -name '*.started')" ] || fail "the test never started"
  kill -TERM "$pid"
  wait "$pid" 2>/dev/null || true
  assert_eq "" "$(ls -A scratch)" "an interrupted run left something in TMPDIR"
}

test_runner_sweeps_its_own_directories_older_than_a_day() {
  rn_build_suite
  rn_write_ab_fixture
  mkdir -p scratch/jig-test.OLD scratch/jig-test-results.OLD scratch/jig-test.NEW scratch/unrelated
  touch -t 202001010000 scratch/jig-test.OLD scratch/jig-test-results.OLD scratch/unrelated
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 TMPDIR="$PWD/scratch" \
    "$PWD/root/tests/run.sh"
  assert_no_file scratch/jig-test.OLD
  assert_no_file scratch/jig-test-results.OLD
  assert_dir scratch/jig-test.NEW "a recent directory was swept"
  assert_dir scratch/unrelated "a directory that is not the runner's was swept"
}

# --- not completed (a killed test is a third outcome) -----------------------
# adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass: a test
# killed by a signal is neither a pass nor a failure. bash reports a child
# that died on signal N as 128+N. Each test execs a fresh `sh` to kill: a
# test function runs inside run_test's own `( ... )` subshell, and bash's
# `$$` there still names the *original* shell process (unlike `$BASHPID`,
# not available in bash 3.2), so a plain `kill -9 $$` would reach for the
# outer runner instead of the one process under test.

rn_write_killed_fixture() {
  cat > root/tests/d.t.sh <<'EOF'
# shellcheck shell=bash
test_1_dies() { exec sh -c 'kill -9 $$'; }
EOF
}

rn_write_fail_and_kill_fixture() {
  cat > root/tests/e.t.sh <<'EOF'
# shellcheck shell=bash
test_1_bad() { fail "boom"; }
test_2_dies() { exec sh -c 'kill -9 $$'; }
EOF
}

test_runner_killed_test_is_reported_as_not_completed() {
  rn_build_suite
  rn_write_killed_fixture

  rn_run "" "" ""
  assert_eq 3 "$RC"
  assert_contains "$OUT" "KILLED d::test_1_dies (signal 9)"
  assert_contains "$OUT" "NOT COMPLETED d::test_1_dies (killed by signal 9)"
  assert_contains "$OUT" "0 passed, 0 failed, 0 skipped, 1 not completed"
  assert_contains "$OUT" \
    "tests/run.sh: the run did not finish, so it neither passed nor failed"
}

test_runner_not_completed_outranks_failed() {
  rn_build_suite
  rn_write_fail_and_kill_fixture

  rn_run "" "" ""
  assert_eq 3 "$RC"
  assert_contains "$OUT" "FAIL e::test_1_bad"
  assert_contains "$OUT" "NOT COMPLETED e::test_2_dies (killed by signal 9)"
  assert_contains "$OUT" "0 passed, 1 failed, 0 skipped, 1 not completed"
}

test_runner_ordinary_summary_names_zero_not_completed() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run "" "" ""
  assert_eq 0 "$RC"
  assert_contains "$OUT" "7 passed, 0 failed, 0 skipped, 0 not completed"
}

test_runner_failure_only_summary_still_exits_1() {
  rn_build_suite
  rn_write_c_fixture

  rn_run "" "" ""
  assert_eq 1 "$RC"
  assert_contains "$OUT" "2 passed, 1 failed, 0 skipped, 0 not completed"
}

# --- a test never runs where the runner was started ---------------------------
# bash 3.2 turns a command substitution that could not make its pipe into an
# empty string with status 0. Out of file descriptors, `tmp=$(mktemp -d ...)`
# came back empty: the test ran in the directory `jig verify` was started from,
# wrote its fixture there, and the cleanup's `rm -rf "" .*` removed that
# worktree's .git and .ai. A mktemp stub that prints nothing for one template
# stands in for the lost pipe.

# rn_stub_mktemp <template-name> — ./stub/mktemp, silent with status 0 for
# <template-name>.XXXXXX, the real mktemp for everything else.
rn_stub_mktemp() {
  local real
  real=$(command -v mktemp)
  mkdir -p stub
  printf '#!/bin/sh\ncase "$*" in *"/%s.XXXXXX"*) exit 0 ;; esac\nexec "%s" "$@"\n' \
    "$1" "$real" > stub/mktemp
  chmod +x stub/mktemp
}

# rn_write_escape_fixture — a test that writes into its working directory, and
# a launch directory holding what an escaped test or cleanup would destroy.
rn_write_escape_fixture() {
  cat > root/tests/esc.t.sh <<'EOF'
# shellcheck shell=bash
test_1_writes_here() { printf 'escaped\n' > escaped; }
EOF
  mkdir -p launch/.ai
  printf 'kept\n' > launch/.keep
  printf 'kept\n' > launch/.ai/config.yaml
}

test_runner_does_not_run_a_test_whose_directory_came_back_empty() {
  rn_build_suite
  rn_write_escape_fixture
  rn_stub_mktemp test
  local here=$PWD
  cd launch || return 1
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 PATH="$here/stub:$PATH" \
    "$here/root/tests/run.sh"
  cd "$here" || return 1
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "tests/run.sh: could not make a directory for esc::test_1_writes_here"
  assert_contains "$OUT" "NOT COMPLETED esc::test_1_writes_here (no result: the worker did not finish)"
  assert_no_file launch/escaped
  assert_file_contains launch/.keep kept
  assert_file_contains launch/.ai/config.yaml kept
}

test_runner_does_not_build_the_cache_where_it_was_started() {
  rn_build_suite
  rn_write_escape_fixture
  rn_stub_mktemp cache-build
  local here=$PWD
  cd launch || return 1
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 PATH="$here/stub:$PATH" \
    "$here/root/tests/run.sh"
  cd "$here" || return 1
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "tests/run.sh: could not make a directory for the fixture cache"
  assert_no_file launch/escaped
  assert_no_file launch/README.md
  assert_file_contains launch/.keep kept
  assert_file_contains launch/.ai/config.yaml kept
}

# --- the run record, and the shape that must never break ---------------------
#
# This runner takes the clone's run record so that a targeted run and a
# `jig verify` do not collide (tests/run.sh explains why that is a local
# decision of this repository's runner and not part of the profile contract).
# Two properties hold it in place, and both are about not breaking everything
# else: a tree that is not a jig project gets no record at all — which is every
# fixture in this file, and every project that vendors the runner without jig —
# and a run that inherits the record from the `jig verify` above it does not
# queue behind itself.

test_runner_in_a_non_jig_tree_takes_no_record() {
  rn_build_suite
  rn_write_ab_fixture
  assert_no_file root/.ai

  rn_run "" ""
  assert_eq 0 "$RC"
  assert_contains "$OUT" "7 passed, 0 failed, 0 skipped, 0 not completed"
  # Nothing was created to hold a record, and nothing was left behind.
  assert_no_file root/.ai
}

test_runner_does_not_queue_behind_the_verify_that_started_it() {
  rn_build_suite
  rn_write_ab_fixture

  # The record code is behind `[ -f "$ROOT/.ai/config.yaml" ]`, so a fixture
  # without one never reaches it — and a test written against such a fixture is
  # green whether the guard below exists or not. Give this one a real jig
  # project (its tests/lib/run-record.sh comes with the copy of tests/lib), so
  # the guard is actually the thing under test (conventions/detectors.md: a green detector is
  # indistinguishable from a blind one; plant a sample).
  mkdir -p root/.ai
  # Short on purpose: without the guard this run would wait, and the test must
  # end either way — it fails on the waiting line, never by hanging.
  printf 'profiles: [generic]\nverify.busy_ttl: 3s\n' > root/.ai/config.yaml

  # A live holder, as a `jig verify` in another worktree of the clone would be.
  sleep 30 &
  local holder_pid=$!
  mkdir -p root/.ai/runtime/verify/busy
  printf 'checkout: /elsewhere\npid: %s\n' "$holder_pid" > root/.ai/runtime/verify/busy/run

  # What `jig verify` exports once it holds the record. The runner must read it
  # and not queue behind its own parent.
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 \
    JIG_VERIFY_BUSY_HELD="$PWD/root/.ai/runtime/verify" \
    "$PWD/root/tests/run.sh"

  kill "$holder_pid" 2>/dev/null || true
  wait 2>/dev/null || true

  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "7 passed, 0 failed, 0 skipped, 0 not completed"
  # The assertion that carries the claim: it never waited. Remove the guard in
  # tests/run.sh and this line is what turns red.
  assert_not_contains "$OUT" "waiting for it"
  # And it left the holder's record exactly as it found it.
  assert_file_contains root/.ai/runtime/verify/busy/run "checkout: /elsewhere"
}

# A record a `jig verify` took over while this runner was still going is that
# verify's: the runner's release at exit leaves a record of another pid.
test_runner_release_leaves_a_record_of_another_pid() {
  rn_build_suite
  mkdir -p root/.ai
  printf 'profiles: [generic]\nverify.busy_ttl: 3s\n' > root/.ai/config.yaml
  cat > root/tests/a.t.sh <<'EOF'
# shellcheck shell=bash
test_1_takeover() {
  printf 'checkout: /taker\npid: 1\nttl: 60\n' > "$RN_RECORD"
}
EOF
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_VERIFY_BUSY_HELD JIG_TEST_JOBS=1 \
    RN_RECORD="$PWD/root/.ai/runtime/verify/busy/run" "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains root/.ai/runtime/verify/busy/run "checkout: /taker"
}

# A run longer than its ttl keeps the record: the runner refreshes its mtime
# while it lives, so a `jig verify` in another worktree still waits for it
# instead of starting a second set beside it. The ttl is three seconds; the test
# sleeps five, then reads how old the record's mtime is.
test_runner_keeps_its_record_fresh_past_the_ttl() {
  rn_build_suite
  mkdir -p root/.ai
  printf 'profiles: [generic]\nverify.busy_ttl: 3s\n' > root/.ai/config.yaml
  cat > root/tests/a.t.sh <<'EOF'
# shellcheck shell=bash
test_1_long() {
  local m
  grep -q '^since: [0-9]' "$RN_RECORD" || return 1
  sleep 5
  m=$(stat -f '%m' "$RN_RECORD" 2>/dev/null) || m=""
  case "$m" in '' | *[!0-9]*) m=$(stat -c '%Y' "$RN_RECORD") ;; esac
  [ $(($(date +%s) - m)) -lt 3 ]
}
EOF
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_VERIFY_BUSY_HELD JIG_TEST_JOBS=1 \
    RN_RECORD="$PWD/root/.ai/runtime/verify/busy/run" "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "1 passed, 0 failed"
  # Given back at the end, the keeper with it.
  assert_no_file root/.ai/runtime/verify/busy/run
}

# --- several filters, JIG_TEST_REPORT and JIG_TEST_DURATIONS ---------------------

# rn_run_args <env assignment>... -- <filter>... — the copied runner with one job,
# no inherited shard/skip/report/durations, the given assignments and filters.
# Leaves OUT/RC set (the test's stdout and stderr are both in OUT).
rn_run_args() {
  local -a envargs=(-u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_TEST_REPORT -u JIG_TEST_DURATIONS JIG_TEST_JOBS=1)
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do
    envargs+=("$1")
    shift
  done
  [ $# -eq 0 ] || shift
  run env "${envargs[@]}" "$PWD/root/tests/run.sh" "$@"
}

# rn_write_ten_fixture — one file, ten trivial tests, named so that discovery
# order (alphabetical) is d::test_01 .. d::test_10.
rn_write_ten_fixture() {
  {
    printf '# shellcheck shell=bash\n'
    local i
    for i in 01 02 03 04 05 06 07 08 09 10; do
      printf 'test_%s() { :; }\n' "$i"
    done
  } > root/tests/d.t.sh
}

# rn_shard_names <i> <n> [env assignment]... — the names share i/n ran, sorted.
rn_shard_names() {
  local i="$1" n="$2"
  shift 2
  rn_run_args JIG_TEST_SHARD="$i/$n" "$@" --
  assert_eq 0 "$RC" "share $i/$n: $OUT"
  rn_names "$OUT" | sort
}

# rn_assert_cover <n> <label> [env assignment]... — across the n shares every test
# of the suite ran in exactly one.
rn_assert_cover() {
  local n="$1" label="$2" i all="" want
  shift 2
  for i in $(seq 1 "$n"); do
    all="$all$(rn_shard_names "$i" "$n" "$@")"$'\n'
  done
  want=$(printf '%s\n' a::test_1_drop a::test_2_keep a::test_3_drop a::test_4_keep \
    b::test_1_keep b::test_2_drop b::test_3_keep d::test_01 d::test_02 d::test_03 \
    d::test_04 d::test_05 d::test_06 d::test_07 d::test_08 d::test_09 d::test_10 | sort)
  assert_eq "$want" "$(printf '%s' "$all" | grep . | sort)" "$label, n=$n: every test in exactly one share"
}

test_runner_several_filters_select_the_union() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run_args -- a::test_1_drop b::test_3_keep
  assert_eq 0 "$RC" "$OUT"
  assert_eq "$(printf 'a::test_1_drop\nb::test_3_keep')" "$(rn_names "$OUT")" "the union, in discovery order"

  # A test both filters select runs once.
  rn_run_args -- keep b::test_1_keep a.t.sh::test_2
  assert_eq 0 "$RC" "$OUT"
  assert_eq 4 "$(rn_names "$OUT" | grep -c .)" "four distinct tests, none twice"
}

test_runner_a_filter_that_selects_nothing_among_several_is_an_error() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run_args -- a::test_1_drop nonesuch b::test_3_keep
  assert_eq 1 "$RC" "exit code"
  assert_contains "$OUT" "no test matched nonesuch"
  assert_not_contains "$OUT" "no test matched a::test_1_drop"
  assert_eq 0 "$(rn_names "$OUT" | grep -c .)" "nothing ran"

  # An empty argument is no filter, not an error.
  rn_run_args -- "" b::test_3_keep
  assert_eq 0 "$RC" "$OUT"
  assert_eq "b::test_3_keep" "$(rn_names "$OUT")" "the empty argument is ignored"
}

test_runner_report_has_one_line_per_test_with_rc_secs_and_name() {
  rn_build_suite
  rn_write_c_fixture
  mkdir -p root/tests
  cat > root/tests/e.t.sh <<'FIX'
# shellcheck shell=bash
test_1_skips() { skip "not here"; }
FIX

  rn_run_args JIG_TEST_REPORT="$PWD/report.tsv" --
  assert_eq 1 "$RC" "the failing test fails the run"
  assert_file report.tsv
  local want got
  got=$(cut -f1,3 report.tsv)
  want=$(printf '0\tc::test_1_ok\n1\tc::test_2_bad\n0\tc::test_3_ok\n77\te::test_1_skips')
  assert_eq "$want" "$got" "rc and name per test, in discovery order"
  assert_eq 4 "$(grep -c '' report.tsv)" "one line per test"
  assert_eq 0 "$(cut -f2 report.tsv | grep -vc '^[0-9][0-9]*$')" "secs are integers"
  assert_eq "" "$(find . -name 'report.tsv.tmp.*' -print)" "no temporary file left"

  # A share reports only what it ran.
  rn_run_args JIG_TEST_SHARD=1/2 JIG_TEST_REPORT="$PWD/report1.tsv" --
  assert_eq "$(printf '0\tc::test_1_ok\n0\tc::test_3_ok')" "$(cut -f1,3 report1.tsv)" "share 1/2"
}

test_runner_report_that_cannot_be_written_warns_and_keeps_the_exit_code() {
  rn_build_suite
  rn_write_ab_fixture

  rn_run_args JIG_TEST_REPORT="$PWD/no/such/dir/report.tsv" --
  assert_eq 0 "$RC" "the run's own verdict stands"
  assert_contains "$OUT" "warning: could not write JIG_TEST_REPORT"
  assert_contains "$OUT" "7 passed"
}

test_runner_shares_by_round_robin_cover_the_suite_without_a_table() {
  rn_build_suite
  rn_write_ab_fixture
  rn_write_ten_fixture

  local n
  for n in 1 2 3 4; do
    rn_assert_cover "$n" "no table"
  done
  rn_run_args JIG_TEST_SHARD=1/2 --
  assert_contains "$OUT" "shard: 1/2 by round-robin"
  assert_not_contains "$OUT" "sharding by round-robin"
}

test_runner_shares_by_durations_cover_the_suite_for_any_table() {
  rn_build_suite
  rn_write_ab_fixture
  rn_write_ten_fixture

  : > empty.tsv
  printf 'garbage\nx\ty\tz\nabc\td::test_01\n-3\td::test_01\n1.5\td::test_02\n7\t\n' > garbage.tsv
  # Partial: only some tests have rows, one of them twice, one in the 2-column form.
  printf '0\t9\td::test_01\n0\t2\td::test_01\n5\td::test_02\n1\t4\ta::test_1_drop\n0\t1\tgone::test_x\n' > partial.tsv
  # A full report-shaped table.
  printf '0\t3\ta::test_1_drop\n0\t0\ta::test_2_keep\n0\t8\tb::test_1_keep\n0\t1\td::test_05\n' > full.tsv

  local n tbl
  for n in 1 2 3 4; do
    rn_assert_cover "$n" "empty table" JIG_TEST_DURATIONS="$PWD/empty.tsv"
    rn_assert_cover "$n" "garbage table" JIG_TEST_DURATIONS="$PWD/garbage.tsv"
    rn_assert_cover "$n" "missing table" JIG_TEST_DURATIONS="$PWD/absent.tsv"
    rn_assert_cover "$n" "partial table" JIG_TEST_DURATIONS="$PWD/partial.tsv"
    rn_assert_cover "$n" "full table" JIG_TEST_DURATIONS="$PWD/full.tsv"
  done

  for tbl in empty garbage absent; do
    rn_run_args JIG_TEST_SHARD=1/2 JIG_TEST_DURATIONS="$PWD/$tbl.tsv" --
    assert_contains "$OUT" "has no usable row; sharding by round-robin" "$tbl: said so"
    assert_contains "$OUT" "shard: 1/2 by round-robin" "$tbl"
  done
  rn_run_args JIG_TEST_SHARD=1/2 JIG_TEST_DURATIONS="$PWD/partial.tsv" --
  assert_contains "$OUT" "shard: 1/2 by durations"
  assert_not_contains "$OUT" "sharding by round-robin"
}

test_runner_shares_by_durations_balance_the_work() {
  rn_build_suite
  rn_write_ten_fixture

  # Ten tests: 100 s, 90 s, 10 s, ... Round-robin would put 100 and 10 and
  # others together; LPT into two shares puts 100 alone against everything else
  # that fits: loads 2*100+1 = 201 vs 2*90+1 + the rest.
  {
    printf '0\t100\td::test_01\n'
    printf '0\t90\td::test_02\n'
    printf '0\t60\td::test_03\n'
    printf '0\t50\td::test_04\n'
    printf '0\t1\td::test_05\n'
    printf '0\t1\td::test_06\n'
    printf '0\t1\td::test_07\n'
    printf '0\t1\td::test_08\n'
    printf '0\t1\td::test_09\n'
    printf '0\t1\td::test_10\n'
  } > table.tsv
  local s1 s2
  s1=$(rn_shard_names 1 2 JIG_TEST_DURATIONS="$PWD/table.tsv")
  s2=$(rn_shard_names 2 2 JIG_TEST_DURATIONS="$PWD/table.tsv")
  # LPT by hand, weights 2*secs+1: 01(201)->s1; 02(181)->s2; 03(121)->s2 (181<201
  # is false: s2 has 181, s1 has 201, so the smaller is s2: 302);
  # 04(101)->s1 (302 vs 201: s1 -> 302); then the 1 s tests (weight 3) go to the
  # lighter share each time, tie to share 1.
  local w1 w2
  w1=$(printf '%s\n' "$s1" | grep -c .)
  w2=$(printf '%s\n' "$s2" | grep -c .)
  assert_contains "$s1" "d::test_01"
  assert_contains "$s2" "d::test_02"
  assert_contains "$s2" "d::test_03"
  assert_contains "$s1" "d::test_04"
  assert_eq 10 "$((w1 + w2))" "every test once"
  # Seconds per share, by the table: 100+50+k vs 90+60+(6-k) with k small ones.
  local secs1=0 secs2=0 name v
  for name in $s1; do
    v=$(awk -F'\t' -v n="$name" '$3 == n { print $2 }' table.tsv)
    secs1=$((secs1 + v))
  done
  for name in $s2; do
    v=$(awk -F'\t' -v n="$name" '$3 == n { print $2 }' table.tsv)
    secs2=$((secs2 + v))
  done
  local diff=$((secs1 - secs2))
  [ "$diff" -ge 0 ] || diff=$((-diff))
  [ "$diff" -le 2 ] || fail "the shares differ by $diff s (s1=$secs1, s2=$secs2)"
}

# A skipped test runs nothing: the table's time for it, measured when it ran, would leave its share almost empty.
test_runner_shares_by_durations_count_a_skipped_test_as_nothing() {
  rn_build_suite
  rn_write_ten_fixture

  printf '0\t1000\td::test_01\n' > table.tsv
  local i n
  for i in 1 2; do
    n=$(rn_shard_names "$i" 2 JIG_TEST_DURATIONS="$PWD/table.tsv" JIG_TEST_SKIP=d::test_01 | grep -c .)
    [ "$n" -ge 4 ] || fail "share $i/2 got $n of the ten tests: the skipped one still weighed its 1000 s"
  done
}

test_runner_shares_by_durations_give_unknown_tests_the_median() {
  rn_build_suite
  rn_write_ten_fixture

  # Known: 01 -> 30 s, 02 -> 30 s, 03 -> 30 s (median 30). The seven unknown tests
  # cost 30 s each too, so three shares of ten tests come out 4/3/3.
  printf '0\t30\td::test_01\n0\t30\td::test_02\n0\t30\td::test_03\n' > table.tsv
  local i counts=""
  for i in 1 2 3; do
    counts="$counts$(rn_shard_names "$i" 3 JIG_TEST_DURATIONS="$PWD/table.tsv" | grep -c .) "
  done
  assert_eq "4 3 3 " "$counts" "the unknown tests weigh the median"
}

test_runner_shares_by_durations_are_deterministic_and_start_the_longest_first() {
  rn_build_suite
  rn_write_ten_fixture

  printf '0\t1\td::test_01\n0\t9\td::test_02\n0\t5\td::test_03\n0\t9\td::test_04\n' > table.tsv
  local first second order
  rn_run_args JIG_TEST_SHARD=1/1 JIG_TEST_DURATIONS="$PWD/table.tsv" --
  first=$OUT
  rn_run_args JIG_TEST_SHARD=1/1 JIG_TEST_DURATIONS="$PWD/table.tsv" --
  second=$OUT
  assert_eq "$(rn_names "$first")" "$(rn_names "$second")" "same share, same order"

  # One job runs in dispatch order: longest first, a tie in discovery order, the
  # unknown tests (median 5... the lower median of 1,5,9,9 is 5) among them by
  # their position.
  order=$(rn_names "$first" | head -n 4 | tr '\n' ' ')
  assert_eq "d::test_02 d::test_04 d::test_03 d::test_05 " "$order" "longest first"

  # The report, though, stays in discovery order.
  rn_run_args JIG_TEST_SHARD=1/1 JIG_TEST_DURATIONS="$PWD/table.tsv" JIG_TEST_REPORT="$PWD/r.tsv" --
  assert_eq "d::test_01" "$(sed -n 1p r.tsv | cut -f3)" "report line 1"
  assert_eq "d::test_10" "$(sed -n 10p r.tsv | cut -f3)" "report line 10"

  # The partition itself is the same on every call.
  local a b
  a=$(rn_shard_names 2 3 JIG_TEST_DURATIONS="$PWD/table.tsv")
  b=$(rn_shard_names 2 3 JIG_TEST_DURATIONS="$PWD/table.tsv")
  assert_eq "$a" "$b" "share 2/3 twice"
}

# The run's own shape (which tests it takes, how it deals the shares, where it
# writes its report) is not a test's: a test that starts a runner of its own would
# deal its fixture by CI's durations table (task flaky-runner-shard-skip). The
# nested runner still honours all four itself.
test_runner_does_not_hand_a_test_the_runs_own_shard_skip_durations_or_report() {
  rn_build_suite
  cat > root/tests/e.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_sees_none() {
  [ -z "${JIG_TEST_SHARD+x}" ] || fail "JIG_TEST_SHARD reached the test"
  [ -z "${JIG_TEST_SKIP+x}" ] || fail "JIG_TEST_SKIP reached the test"
  [ -z "${JIG_TEST_DURATIONS+x}" ] || fail "JIG_TEST_DURATIONS reached the test"
  [ -z "${JIG_TEST_REPORT+x}" ] || fail "JIG_TEST_REPORT reached the test"
}
test_2_trivial() { :; }
EOF2
  printf '3\te::test_other\n' > table.tsv

  rn_run_args JIG_TEST_SHARD=1/1 JIG_TEST_SKIP=e::test_not_there \
    JIG_TEST_DURATIONS="$PWD/table.tsv" JIG_TEST_REPORT="$PWD/report.tsv" --
  assert_eq 0 "$RC" "the fixture test saw none of the four variables: $OUT"
  assert_contains "$OUT" "ok   e::test_1_sees_none"
  # The nested runner itself still honoured them.
  assert_contains "$OUT" "shard: 1/1 by durations"
  assert_file report.tsv "the nested runner wrote its report"
  assert_contains "$(cat report.tsv)" "e::test_1_sees_none"
}

# --- inherited secrets ---------------------------------------------------

test_runner_does_not_pass_secret_looking_variables_to_a_test() {
  rn_build_suite
  cat > root/tests/s.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_sees() {
  {
    printf 'token=%s\n' "${GH_TOKEN-unset}"
    printf 'lower=%s\n' "${my_secret-unset}"
    printf 'key=%s\n' "${FOO_API_KEY-unset}"
    printf 'pass=%s\n' "${DB_PASSWORD-unset}"
    printf 'pat=%s\n' "${GH_PAT-unset}"
    printf 'plain=%s\n' "${PLAIN_VALUE-unset}"
  } > "$SEEN_FILE"
}
EOF2
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 \
    "SEEN_FILE=$PWD/seen" GH_TOKEN=leak my_secret=leak FOO_API_KEY=leak \
    DB_PASSWORD=leak GH_PAT=leak PLAIN_VALUE=kept "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "the fixture suite passes"
  seen=$(cat seen)
  assert_contains "$seen" "token=unset"
  assert_contains "$seen" "lower=unset"
  assert_contains "$seen" "key=unset"
  assert_contains "$seen" "pass=unset"
  assert_contains "$seen" "pat=unset"
  assert_contains "$seen" "plain=kept"
}

# An outer `jig verify` exports these (the dispatcher's JIG_SELF and JIG_LIB,
# jig_require_repo's JIG_PROJECT, verify's run token, a gate hook's task
# variables). A test that inherited
# JIG_PROJECT reported the revision of the clone the suite ran in.
test_runner_does_not_pass_an_outer_jig_s_project_to_a_test() {
  rn_build_suite
  cat > root/tests/s.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_sees() {
  {
    printf 'project=%s\n' "${JIG_PROJECT-unset}"
    printf 'self=%s\n' "${JIG_SELF-unset}"
    printf 'lib=%s\n' "${JIG_LIB-unset}"
    printf 'exec=%s\n' "${JIG_RUN_EXEC-unset}"
    printf 'token=%s\n' "${JIG_VERIFY_RUN_TOKEN-unset}"
    printf 'task=%s\n' "${JIG_TASK_ID-unset}"
    printf 'plain=%s\n' "${PLAIN_VALUE-unset}"
  } > "$SEEN_FILE"
}
EOF2
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 \
    "SEEN_FILE=$PWD/seen" "JIG_PROJECT=$PWD" JIG_SELF=/outer/jig \
    JIG_LIB=/outer/lib JIG_RUN_EXEC=/outer/exec JIG_VERIFY_RUN_TOKEN=outer \
    JIG_TASK_ID=outer-task PLAIN_VALUE=kept "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "the fixture suite passes"
  seen=$(cat seen)
  assert_contains "$seen" "project=unset"
  assert_contains "$seen" "self=unset"
  assert_contains "$seen" "lib=unset"
  assert_contains "$seen" "exec=unset"
  assert_contains "$seen" "token=unset"
  assert_contains "$seen" "task=unset"
  assert_contains "$seen" "plain=kept"
}

# A narrowed verify's list of changed paths reaches the tests as JIG_TEST_CHANGED_FILES, and JIG_VERIFY_FILES
# itself does not; a value inherited from an outer run does not outlive a run no verify started.
test_runner_hands_a_test_the_paths_a_narrowed_verify_named() {
  rn_build_suite
  cat > root/tests/s.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_sees() {
  {
    printf 'changed=%s\n' "${JIG_TEST_CHANGED_FILES-unset}"
    printf 'files=%s\n' "${JIG_VERIFY_FILES-unset}"
  } > "$SEEN_FILE"
}
EOF2
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 \
    "SEEN_FILE=$PWD/seen" "JIG_VERIFY_FILES=/outer/list" "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "the fixture suite passes"
  seen=$(cat seen)
  assert_contains "$seen" "changed=/outer/list"
  assert_contains "$seen" "files=unset"
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_VERIFY_FILES JIG_TEST_JOBS=1 \
    "SEEN_FILE=$PWD/seen" "JIG_TEST_CHANGED_FILES=/outer/list" "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "the fixture suite passes without a verify"
  assert_eq "changed=" "$(sed -n '/^changed=/p' seen)" "an inherited list does not outlive a run no verify started"
}

# --- no record mode ------------------------------------------------------

# The runner recorded jig calls for the parity check under JIG_RECORD until the check was retired
# (adr-20261210-parity-is-retired-after-its-last-run): a JIG_RECORD left in an environment changes
# nothing and writes nothing.
test_runner_ignores_a_left_over_record_directory() {
  rn_build_suite
  cat > root/tests/s.t.sh <<'EOF2'
# shellcheck shell=bash
test_1_runs() { :; }
EOF2
  mkdir rec
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 \
    "JIG_RECORD=$PWD/rec" "$PWD/root/tests/run.sh"
  assert_eq 0 "$RC" "the run passes: $OUT"
  assert_not_contains "$OUT" "recorded:"
  assert_eq "" "$(ls -A rec)" "nothing is written into the old record directory"
}

# --- two runs at once ----------------------------------------------------
#
# Two runs of one machine at once — two worktrees verifying side by side — share nothing but the
# machine's $TMPDIR (task verify-tmpdir-isolation). Each run's test waits for the other run's test
# to start, so the runs truly overlap; each run then names only its own tests, its tests' temporary
# directories hang off a results directory of its own, and neither leaves anything behind.

# _rn_meet_fixture <root> <me> <other> — one file with one test that marks itself started, waits
# for the other run's test to start, and records its TMPDIR and what lies beside its directory.
_rn_meet_fixture() {
  mkdir -p "$1/tests"
  cat > "$1/tests/$2.t.sh" <<EOF2
# shellcheck shell=bash
test_${2}_meets_${3}() {
  : > "\$RN_MEET/$2"
  local until=\$((SECONDS + 180))
  while [ ! -f "\$RN_MEET/$3" ] && [ "\$SECONDS" -lt "\$until" ]; do sleep 0.2; done
  printf '%s\n' "\$TMPDIR" > "\$RN_MEET/$2.tmpdir"
  ls -A "\$JIG_TEST_TMP/.." > "\$RN_MEET/$2.results"
  [ -f "\$RN_MEET/$3" ]
}
EOF2
}

test_two_runs_at_once_under_one_tmpdir_do_not_see_each_other() {
  local pa pb ra rb ta tb
  mkdir -p one two scratch meet
  (cd one && rn_build_suite)
  (cd two && rn_build_suite)
  _rn_meet_fixture one/root alpha beta
  _rn_meet_fixture two/root beta alpha
  env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 TMPDIR="$PWD/scratch" RN_MEET="$PWD/meet" \
    "$PWD/one/root/tests/run.sh" > one.out 2>&1 &
  pa=$!
  env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 TMPDIR="$PWD/scratch" RN_MEET="$PWD/meet" \
    "$PWD/two/root/tests/run.sh" > two.out 2>&1 &
  pb=$!
  ra=0
  wait "$pa" || ra=$?
  rb=0
  wait "$pb" || rb=$?
  assert_eq 0 "$ra" "$(cat one.out)"
  assert_eq 0 "$rb" "$(cat two.out)"
  assert_contains "$(cat one.out)" "1 passed, 0 failed"
  assert_contains "$(cat two.out)" "1 passed, 0 failed"
  assert_not_contains "$(cat one.out)" "beta::"
  assert_not_contains "$(cat two.out)" "alpha::"
  # Each test's TMPDIR lies in a results directory of its own run, straight under the shared one.
  ta=$(cat meet/alpha.tmpdir)
  tb=$(cat meet/beta.tmpdir)
  case "$ta" in "$PWD/scratch/jig-test-results."*) ;; *) fail "alpha's TMPDIR is not in a run of its own: $ta" ;; esac
  case "$tb" in "$PWD/scratch/jig-test-results."*) ;; *) fail "beta's TMPDIR is not in a run of its own: $tb" ;; esac
  [ "$(dirname "$ta")" != "$(dirname "$tb")" ] || fail "the two runs shared a results directory: $(dirname "$ta")"
  # What a test sees beside its own directory is its own run's, never the other run's: one test
  # directory, its own. Counted, not looked up by the other's name: two runs started together can
  # draw the same mktemp suffix in their two results directories (seen on Linux CI, test.q54Eo5 in
  # both), and a lookup by name then reads a directory of its own as the other's.
  assert_eq "$(basename "${ta%.tmpdir}")" "$(grep -E '^test\.[^.]+$' meet/alpha.results)" \
    "alpha's results directory holds its own test directory alone: $(cat meet/alpha.results)"
  assert_eq "$(basename "${tb%.tmpdir}")" "$(grep -E '^test\.[^.]+$' meet/beta.results)" \
    "beta's results directory holds its own test directory alone: $(cat meet/beta.results)"
  assert_eq "" "$(ls -A scratch)" "the runs left something in TMPDIR"
}

# --- a test over JIG_TEST_TIMEOUT is stopped and fails ----------------------------
# A Windows share sat 85 minutes in a test the log never named, because the runner
# prints a line only when a test ends. These tests run fixture suites whose tests
# sleep for a minute under a limit of seconds: they pass only when the watchdog
# names the test at once, stops it, and counts it as a failure — never as "not
# completed", which would read "run it again" and hide a hang that is code.

# rn_write_hang_fixture — one test that sleeps 60 s and one that passes at once.
rn_write_hang_fixture() {
  cat > root/tests/hang.t.sh <<'EOF'
# shellcheck shell=bash
test_1_hangs() { sleep 60; }
test_2_fine() { :; }
EOF
}

# rn_run_timed <jobs> <timeout> — the copied runner over what the test wrote, with the
# limit given and TMPDIR a scratch directory; the seconds it took go to RN_SECS.
rn_run_timed() {
  local started=$SECONDS
  mkdir -p scratch
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS="$1" JIG_TEST_TIMEOUT="$2" \
    TMPDIR="$PWD/scratch" "$PWD/root/tests/run.sh"
  RN_SECS=$((SECONDS - started))
}

# rn_assert_timed_out — what both modes report for rn_write_hang_fixture.
rn_assert_timed_out() {
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "TIMEOUT hang::test_1_hangs (running for "
  assert_contains "$OUT" "over JIG_TEST_TIMEOUT=10; stopping it)"
  assert_contains "$OUT" "FAIL hang::test_1_hangs"
  assert_contains "$OUT" "ok   hang::test_2_fine"
  assert_contains "$OUT" "1 passed, 1 failed, 0 skipped, 0 not completed"
  assert_not_contains "$OUT" "NOT COMPLETED"
  # Named when it was stopped, before the verdict line, and the log carries the tree.
  case "${OUT%%FAIL hang::test_1_hangs*}" in
    *"TIMEOUT hang::test_1_hangs"*) ;;
    *) fail "the TIMEOUT line did not come before the verdict: $OUT" ;;
  esac
  assert_contains "$OUT" "processes of the test when the limit was reached"
  assert_contains "$OUT" "sleep 60"
  [ "$RN_SECS" -lt 45 ] || fail "the run took ${RN_SECS}s: the hung test was not stopped"
  assert_eq "" "$(ls -A scratch)" "the run left something in TMPDIR"
}

# The limit is counted from the worker's fork, so the test that passes at once has to get through
# its environment (a cksum, a mkdir, sourcing the assertions) inside it: ten seconds, not two, for
# a Windows process start. The hung test sleeps 60, so the run still ends far below that.
test_runner_stops_a_test_over_the_timeout_and_fails_it_with_one_job() {
  rn_build_suite
  rn_write_hang_fixture
  rn_run_timed 1 10
  rn_assert_timed_out
}

test_runner_stops_a_test_over_the_timeout_and_fails_it_with_two_jobs() {
  rn_build_suite
  rn_write_hang_fixture
  rn_run_timed 2 10
  rn_assert_timed_out
}

# The tree under the test goes too: a background grandchild, and a test that ignores
# TERM (the grace ends in KILL, and the worker, which waits on the test alone, returns).
test_runner_stops_what_the_hung_test_started_and_one_that_ignores_term() {
  rn_build_suite
  cat > root/tests/tree.t.sh <<'EOF'
# shellcheck shell=bash
test_1_grandchild() { sleep 61 & printf '%s\n' "$!" > "$RN_PIDS/grandchild"; wait; }
test_2_ignores_term() { trap '' TERM; sh -c 'echo $PPID' > "$RN_PIDS/stubborn"; while :; do sleep 1; done; }
EOF
  mkdir pids scratch
  local started=$SECONDS
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=2 JIG_TEST_TIMEOUT=2 RN_PIDS="$PWD/pids" \
    TMPDIR="$PWD/scratch" "$PWD/root/tests/run.sh"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "TIMEOUT tree::test_1_grandchild"
  assert_contains "$OUT" "TIMEOUT tree::test_2_ignores_term"
  assert_contains "$OUT" "0 passed, 2 failed, 0 skipped, 0 not completed"
  [ $((SECONDS - started)) -lt 40 ] || fail "the run took too long: something was not stopped"
  local name pid
  for name in grandchild stubborn; do
    pid=$(cat "pids/$name")
    if kill -0 "$pid" 2>/dev/null; then
      kill -KILL "$pid" 2>/dev/null || true
      fail "the $name process ($pid) outlived the run"
    fi
  done
  assert_eq "" "$(ls -A scratch)" "the run left something in TMPDIR"
}

test_runner_timeout_of_zero_turns_the_limit_off() {
  rn_build_suite
  cat > root/tests/nap.t.sh <<'EOF'
# shellcheck shell=bash
test_1_naps() { sleep 3; }
EOF
  rn_run_timed 1 0
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "1 passed, 0 failed"
  assert_not_contains "$OUT" "TIMEOUT"
}

test_runner_a_test_under_the_timeout_passes() {
  rn_build_suite
  cat > root/tests/nap.t.sh <<'EOF'
# shellcheck shell=bash
test_1_naps() { sleep 1; }
EOF
  rn_run_timed 2 30
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "1 passed, 0 failed"
  assert_not_contains "$OUT" "TIMEOUT"
}

test_runner_rejects_a_timeout_that_is_not_a_number_of_seconds() {
  rn_build_suite
  rn_write_ab_fixture
  local value
  for value in abc -1 1.5 5s 1234567890; do
    run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS=1 JIG_TEST_TIMEOUT="$value" \
      "$PWD/root/tests/run.sh"
    assert_eq 2 "$RC" "JIG_TEST_TIMEOUT=$value: $OUT"
    assert_contains "$OUT" "JIG_TEST_TIMEOUT must be a number of seconds"
    assert_contains "$OUT" "$value"
  done
}

# An interrupted run stops what the running tests started. A test runs as a background job, which bash
# starts with SIGINT ignored, and the trap used to signal only the test's own subshell: Ctrl-C left the
# foreground child of a test running, with one job or many.
#
# This test is such a job itself, and bash cannot trap a signal it was started with ignored: the run is
# started by node, which gives a child the default signals, or it would never see the interrupt.
test_runner_interrupt_and_term_stop_the_children_of_running_tests() {
  rn_build_suite
  command -v node >/dev/null 2>&1 || fail "node was not found"
  cat > root/tests/child.t.sh <<'EOF'
# shellcheck shell=bash
test_1_child() { sh -c 'echo $$ > "$RN_PIDS/child"; exec sleep 47' && : > "$RN_PIDS/finished"; }
EOF
  cat > start.sh <<'EOF'
echo $$ > pids/run
exec env -u JIG_TEST_SHARD -u JIG_TEST_SKIP JIG_TEST_JOBS="$1" RN_PIDS="$PWD/pids" TMPDIR="$PWD/scratch" \
  "$PWD/root/tests/run.sh"
EOF
  # The end in words: to a shell `exit 130` and a death by SIGINT are both 130.
  cat > start.cjs <<'EOF'
const [bash, jobs] = process.argv.slice(2);
const end = require("node:child_process").spawnSync(bash, ["start.sh", jobs], { stdio: "ignore" });
require("node:fs").writeFileSync("pids/end", end.signal ?? `exit ${end.status}`);
EOF
  mkdir pids scratch
  local jobs sig pid child until combo
  # One job with each signal, many jobs (a fixture cache to build first, which is slow) with one.
  for combo in 1:INT 1:TERM 2:INT; do
    jobs=${combo%%:*}
    sig=${combo#*:}
    rm -f pids/*
    node start.cjs "$BASH" "$jobs" >/dev/null 2>&1 &
    pid=$!
    # A wait for the test to be running, not a speed check: a loaded Windows runner needs minutes.
    until=$((SECONDS + 180))
    while [ ! -s pids/child ] && [ "$SECONDS" -lt "$until" ]; do sleep 0.2; done
    [ -s pids/child ] || fail "the test never started (jobs $jobs, $sig)"
    child=$(cat pids/child)
    kill -"$sig" "$(cat pids/run)"
    wait "$pid" 2>/dev/null || true
    # The child is gone once the kernel has reaped it, a moment after the run ended.
    until=$((SECONDS + 10))
    while kill -0 "$child" 2>/dev/null && [ "$SECONDS" -lt "$until" ]; do sleep 0.2; done
    if kill -0 "$child" 2>/dev/null; then
      kill -KILL "$child" 2>/dev/null || true
      fail "the child of the running test outlived the run (jobs $jobs, $sig)"
    fi
    assert_eq "exit 130" "$(cat pids/end)" "how the run ended (jobs $jobs, $sig)"
    [ ! -e pids/finished ] || fail "the run waited for its test to finish (jobs $jobs, $sig)"
  done
  assert_eq "" "$(ls -A scratch)" "an interrupted run left something in TMPDIR"
}

# --- how much of the machine a run takes ------------------------------------------

# rn_write_env_fixture — a test that says, in NOTE: lines the runner shows, what the runner handed it.
rn_write_env_fixture() {
  cat > root/tests/env.t.sh <<'EOF'
# shellcheck shell=bash
test_1_says() {
  echo "NOTE: jobs=${JIG_TEST_JOBS:-none} timeout=${JIG_TEST_TIMEOUT:-none}"
  echo "NOTE: git=$(command -v git)"
}
EOF
}

# rn_run_on <cores> [VAR=value ...] — the copied runner on a machine that says it has <cores> cores, outside CI and with no
# limit of its own unless given: the run this test is part of hands its own limits on.
rn_run_on() {
  local cores="$1"
  shift
  mkdir -p stub
  printf '#!/bin/sh\necho %s\n' "$cores" > stub/getconf
  chmod +x stub/getconf
  run env -u JIG_TEST_SHARD -u JIG_TEST_SKIP -u JIG_TEST_JOBS -u JIG_TEST_TIMEOUT -u CI PATH="$PWD/stub:$PATH" "$@" \
    "$PWD/root/tests/run.sh"
}

# A run on a developer's machine leaves the rest of it to the person: a quarter of the cores, one at least. The same table
# holds next/ts/tools/test.ts to the same answers (next/ts/test/test-tool.test.ts).
test_runner_takes_a_quarter_of_the_cores_unless_told_otherwise() {
  local pair
  rn_build_suite
  rn_write_env_fixture
  for pair in 1:1 2:1 4:1 8:2 10:2 16:4; do
    rn_run_on "${pair%%:*}"
    assert_eq 0 "$RC" "$OUT"
    assert_contains "$OUT" "s, ${pair#*:} job(s)" "${pair%%:*} cores"
    assert_contains "$OUT" "jobs=${pair#*:} timeout=3600" "a runner a test starts keeps to the same limits"
  done
  rn_run_on 8 JIG_TEST_JOBS=3 JIG_TEST_TIMEOUT=60
  assert_contains "$OUT" "s, 3 job(s)" "the person's own number wins"
  assert_contains "$OUT" "jobs=3 timeout=60"
  # Refused here as tools/test.ts refuses it, not handed on to it.
  rn_run_on 8 JIG_TEST_JOBS=08
  assert_eq 2 "$RC" "$OUT"
  assert_contains "$OUT" "JIG_TEST_JOBS must be a positive integer: 08"
}

test_runner_takes_every_core_in_ci() {
  rn_build_suite
  rn_write_env_fixture
  rn_run_on 3 CI=true
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "s, 3 job(s)"
  # The tests do not see CI (enter_test_env), so a runner one of them starts would take the local numbers.
  assert_contains "$OUT" "jobs=3 timeout=1800" "a runner a test starts in CI keeps to CI's limits"
}

# /usr/bin/git on a Mac is Apple's shim, which looks the real git up at every start and costs twice as much.
test_runner_gives_its_tests_the_git_behind_apples_shim() {
  local real system="/usr/bin:/bin:/usr/sbin:/sbin"
  [ "$(uname)" = Darwin ] || skip "Apple's git shim is on macOS alone"
  real=$(/usr/bin/xcrun -f git 2>/dev/null) || skip "no Apple developer tools here"
  real="$("$real" --exec-path)/git"
  rn_build_suite
  rn_write_env_fixture
  rn_run_on 4 PATH="$PWD/stub:$system"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "git=$real"
  rn_run_on 4 CI=true PATH="$PWD/stub:$system"
  assert_contains "$OUT" "git=/usr/bin/git" "CI is left as it is"
  # A git of the person's own, or a stub, that comes before the shim stays the one that is found.
  printf '#!/bin/sh\nexec /usr/bin/git "$@"\n' > stub/git
  chmod +x stub/git
  rn_run_on 4 PATH="$PWD/stub:$system"
  assert_contains "$OUT" "git=$PWD/stub/git"
}

# Git 2.47 and later start `git maintenance run --auto --detach` after a commit, and the child still writes into .git when
# the next command copies, clones or removes the repository.
test_runner_runs_git_without_detached_maintenance() {
  assert_eq "false" "$(git config --get maintenance.auto)" "maintenance.auto in a test"
  assert_eq "0" "$(git config --get gc.auto)" "gc.auto in a test"
  mkdir repo
  git -C repo init -q .
  GIT_TRACE="$PWD/trace" git -C repo commit -q --allow-empty -m one
  assert_file "$PWD/trace"
  case "$(cat trace)" in *"maintenance run"*) fail "a commit started maintenance: $(cat trace)" ;; esac
}
