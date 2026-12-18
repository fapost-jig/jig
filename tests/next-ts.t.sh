# Tests for the TypeScript skeleton: next/ts and its launcher scripts/jig
# (spec stack-migration, Phase 1).
#
# The skeleton has its own checks, written in TypeScript and run by Node: type check, unit and
# integration tests, the schema drift check, the bundle, the dependency rules. This file is how
# they run under `tests/run.sh` and so under `jig verify`: one test installs the locked
# dependencies when they are missing or stale and runs `npm run check`, under a lock of its own
# (next/ts/.check.lock) because both change next/ts in place — under a narrowed `jig verify` only the
# test files the change reaches by import (next/ts/tools/affected-tests.ts) with the type check, the schema drift,
# the architecture, the bundle and the dependency rules, unless the change is one the import graph cannot see; two hold the launcher to
# `jig --version` and to a bad JIG_NOW; one lints its shell part. The map (.ai/verify/shell.map)
# sends changes of next/ts/** and scripts/jig* here. CI runs what test_next_ts_checks_pass runs in jobs of
# its own, in shares on every platform (`ts`, `ts-checks`, `rollback`), and skips that one test
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).
# test_next_ts_named_test_files_pass is what a changed TypeScript test file runs under a narrowed `jig verify`
# instead of the suite: the type check and the named files alone, read from JIG_TEST_CHANGED_FILES (tests/run.sh);
# it skips when no verify named any. Its helper, _nts_named_test_files, has a planted sample beside it.
#
# Node 24.15 or later is part of what this branch needs. A machine without it fails these tests
# with the reason; it does not skip them, because a skip would read as a pass for the TypeScript half.
# shellcheck shell=bash

# The helpers (_nts_root, _nts_need_node, the lock, the install) are in tests/lib/next-ts.sh.
# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

test_next_ts_checks_pass() {
  local root dir log="$JIG_TEST_TMP/npm-check.log" sel files rc what
  _nts_need_node
  root="$(_nts_root)"
  dir="$root/next/ts"
  assert_dir "$dir" "the skeleton is missing"
  assert_file "$dir/package-lock.json" "the lockfile is missing"
  # The install waits for another test of the same run that is installing them (_nts_deps); the
  # check itself then takes the lock and fails at once on a live holder, as before.
  _nts_deps "$dir"
  _nts_lock_take "$dir"
  if ! _nts_install "$dir"; then
    _nts_lock_release "$dir"
    fail "npm ci failed in $dir"
  fi
  # A narrowed jig verify runs the test files its change reaches; an unscoped run, or a change the graph cannot see, the
  # whole check. CI runs the whole suite either way (the `ts` job).
  sel=$(_nts_checks_selection "$root" "${JIG_TEST_CHANGED_FILES:-}")
  case "$sel" in
    ALL*)
      # typecheck, schema drift, unit and integration tests, the rollback proof, bundle, dependency rules.
      # The second line says why: no narrowed verify, or the changed path the import graph cannot see.
      what="npm run check (${sel#*
})"
      printf 'whole check: %s\n' "${sel#*
}" > "$log"
      (cd "$dir" && npm run check) >> "$log" 2>&1
      rc=$?
      ;;
    *)
      # typecheck, schema drift, the reached test files and the architecture, bundle, dependency rules.
      files=$(printf '%s\n' "$sel" test/architecture.test.ts | sort -u | tr '\n' ' ')
      what="the narrowed checks ($files)"
      printf 'narrowed: %s\n' "$files" > "$log"
      # Word splitting is wanted: the file names hold no blanks.
      # shellcheck disable=SC2086
      (cd "$dir" && npm run typecheck && npm run check-schemas && node tools/test.ts $files && npm run bundle &&
        npm run check-deps) >> "$log" 2>&1
      rc=$?
      ;;
  esac
  if [ "$rc" -ne 0 ]; then
    # The whole log is too long to print: every failing subtest's title first, then every one of
    # node's TAP `not ok` blocks, then the tail, so each failure is read (a CI run shows no file).
    grep -E '^ *not ok ' "$log"
    awk '/^ *not ok /{n=60} n>0{print; n--}' "$log"
    awk '/✖/{n=40} n>0{print; n--}' "$log"
    tail -n 40 "$log"
    _nts_lock_release "$dir"
    fail "$what failed in next/ts"
  fi
  if [ ! -f "$dir/dist/jig.mjs" ]; then
    _nts_lock_release "$dir"
    fail "the bundle was not built"
  fi
  _nts_lock_release "$dir"
  assert_file_contains "$log" "check-deps: ok"
}

# What test_next_ts_checks_pass runs of the suite: the whole check with no list, for a file the graph cannot see, and for a
# path the map sends to the suite; else the files the change reaches, without the test files the list names itself
# (test_next_ts_named_test_files_pass runs those), and nothing for a change that reaches no test.
test_next_ts_checks_selection_reads_the_changed_files() {
  local root list="$PWD/list" got
  _nts_need_node
  root="$(_nts_root)"
  got=$(_nts_checks_selection "$root" "")
  assert_eq "ALL" "${got%%
*}" "no list is the whole check"
  printf '%s\n' next/ts/package.json > "$list"
  got=$(_nts_checks_selection "$root" "$list")
  assert_eq "ALL" "${got%%
*}" "package.json is the whole check"
  printf '%s\n' docs/changelog.mdx > "$list"
  got=$(_nts_checks_selection "$root" "$list")
  assert_eq "" "$got" "a change no test reads runs no test file"
  printf '%s\n' next/ts/src/core/housekeeping/housekeeping.ts > "$list"
  got=$(_nts_checks_selection "$root" "$list")
  case "$got" in
    ALL* | "") fail "a deep core module is narrowed to the files it reaches: $got" ;;
  esac
  assert_contains "$got" "test/housekeeping.test.ts" "the housekeeping tests are among them"
  printf '%s\n' next/ts/src/core/housekeeping/housekeeping.ts next/ts/test/hk-run-report.test.ts > "$list"
  got=$(_nts_checks_selection "$root" "$list")
  case "
$got
" in
    *"
test/hk-run-report.test.ts
"*) fail "a test file the list names runs once, in test_next_ts_named_test_files_pass: $got" ;;
  esac
  assert_contains "$got" "test/housekeeping.test.ts" "the other housekeeping tests stay"
}

# The helper that picks the test files out of a list of changed paths: what it names, and what it stays silent about.
test_next_ts_named_test_files_picks_the_test_files_only() {
  local root="$PWD/fake" list="$PWD/list" got
  mkdir -p "$root/next/ts/test/os" "$root/next/ts/src" "$root/next/ts/rollback" "$root/docs"
  : > "$root/next/ts/test/a.test.ts"
  : > "$root/next/ts/test/os/b.test.ts"
  : > "$root/next/ts/test/helpers.ts"
  : > "$root/next/ts/src/x.ts"
  : > "$root/next/ts/rollback/rollback.test.ts"
  : > "$root/docs/x.mdx"
  printf '%s\n' next/ts/test/os/b.test.ts next/ts/test/helpers.ts next/ts/src/x.ts \
    next/ts/rollback/rollback.test.ts docs/x.mdx next/ts/test/gone.test.ts next/ts/test/a.test.ts \
    next/ts/test/os/b.test.ts > "$list"
  printf 'next/ts/test/a.test.ts\r\n' >> "$list"
  got=$(_nts_named_test_files "$root" "$list")
  assert_eq "test/a.test.ts
test/os/b.test.ts" "$got" "only the existing test files, once each, relative to next/ts"
  got=$(_nts_named_test_files "$root" "$PWD/no-such-list")
  assert_eq "" "$got" "a missing list names nothing"
  got=$(_nts_named_test_paths "$list")
  assert_eq "next/ts/test/a.test.ts
next/ts/test/gone.test.ts
next/ts/test/os/b.test.ts" "$got" "every named test path, a deleted one included, once each"
}

# The summary of node's spec reporter, read: a test passed, every test skipped here, or nothing ran.
test_next_ts_named_outcome_tells_ran_skipped_and_none_apart() {
  printf 'ℹ tests 3\nℹ pass 2\nℹ fail 0\nℹ skipped 1\n' > ran.log
  printf 'ℹ tests 2\nℹ pass 0\nℹ fail 0\nℹ skipped 2\n' > skipped.log
  printf 'ℹ tests 0\nℹ pass 0\nℹ fail 0\nℹ skipped 0\n' > none.log
  printf 'no summary at all\n' > empty.log
  assert_eq "ran" "$(_nts_named_outcome ran.log)" "a passing test"
  assert_eq "skipped" "$(_nts_named_outcome skipped.log)" "every test skipped"
  assert_eq "none" "$(_nts_named_outcome none.log)" "no test"
  assert_eq "none" "$(_nts_named_outcome empty.log)" "no summary"
}

# What a narrowed `jig verify` runs for a changed test file of the suite: the type check and those files. A named
# test file that is gone (deleted) runs the type check alone: there is nothing left to run, but what imported it may
# no longer compile.
test_next_ts_named_test_files_pass() {
  local root dir log="$JIG_TEST_TMP/npm-named.log" files f
  _nts_need_node
  root="$(_nts_root)"
  dir="$root/next/ts"
  if [ -z "${JIG_TEST_CHANGED_FILES:-}" ] || [ ! -f "$JIG_TEST_CHANGED_FILES" ]; then
    skip "no narrowed jig verify named files; the ts job and test_next_ts_checks_pass run the suite"
  fi
  files=$(_nts_named_test_files "$root" "$JIG_TEST_CHANGED_FILES" | tr '\n' ' ')
  if [ -z "$files" ] && [ -z "$(_nts_named_test_paths "$JIG_TEST_CHANGED_FILES")" ]; then
    skip "the named paths include no TypeScript test file"
  fi
  # The install waits for another test of the same run that is installing; the lock is not taken, so
  # this test does not fail beside test_next_ts_checks_pass, which holds it.
  _nts_deps "$dir"
  if [ -z "$files" ]; then
    (cd "$dir" && npm run typecheck) > "$log" 2>&1 || { tail -n 40 "$log"; fail "the type check failed in next/ts"; }
    return 0
  fi
  # Word splitting is wanted: the file names hold no blanks.
  # shellcheck disable=SC2086
  if ! { (cd "$dir" && npm run typecheck) && (cd "$dir" && node tools/test.ts $files); } > "$log" 2>&1; then
    # tools/test.ts reports with node's spec reporter: a failing test is a `✖` line, its details below it.
    awk '/✖/{n=40} n>0{print; n--}' "$log"
    tail -n 20 "$log"
    fail "the type check or the named test files failed in next/ts: $files"
  fi
  f=$(_nts_named_outcome "$log")
  case "$f" in
    ran) ;;
    # The files' tests skip on this platform: what ran is the type check, and the suite run says the same.
    skipped) skip "every test of the named files skipped here: $files" ;;
    *) fail "the named test files ran no test: $files" ;;
  esac
}

test_next_ts_launcher_prints_what_jig_version_prints() {
  local root version got
  _nts_need_node
  root="$(_nts_root)"
  assert_file "$root/scripts/jig"
  assert_file "$root/scripts/jig.cmd"
  # The launcher runs the port from next/ts only once its dependencies are installed.
  _nts_deps "$root/next/ts"
  version=$(tr -d '\r\n' < "$root/scripts/VERSION")
  got=$(node "$root/scripts/jig" --version) || fail "scripts/jig --version failed"
  # A checkout of git adds the revision it is at, as +<hash>.
  case "$got" in
    "jig $version" | "jig $version+"[0-9a-f]*) ;;
    *) fail "the launcher printed '$got', not 'jig $version'" ;;
  esac
}

test_next_ts_launcher_refuses_a_bad_jig_now() {
  local root
  _nts_need_node
  root="$(_nts_root)"
  _nts_deps "$root/next/ts"
  run env JIG_NOW=soon node "$root/scripts/jig" --version
  [ "$RC" -ne 0 ] || fail "the launcher accepted JIG_NOW=soon: $OUT"
  assert_contains "$OUT" "JIG_NOW must be seconds since the epoch, got 'soon'"
}

# The launcher is a sh/JS polyglot (scripts/jig): its shell part, up to the line that
# closes the JavaScript comment, is checked by shellcheck here. That the whole file stays out of
# the shell profile's lint (its TypeScript module), which would read its JavaScript as sh and
# fail an installed project's verify, is held by next/ts/test/jig-launcher.test.ts.
test_next_ts_launcher_shell_part_is_linted() {
  local root end part
  root="$(_nts_root)"
  end=$(grep -n '^\*/$' "$root/scripts/jig" | head -n 1 | cut -d: -f1)
  [ -n "$end" ] || fail "scripts/jig has no line closing its shell part"
  command -v shellcheck >/dev/null 2>&1 || skip "shellcheck is not installed"
  part="$JIG_TEST_TMP/launcher-sh-part"
  head -n "$((end - 1))" "$root/scripts/jig" > "$part"
  run shellcheck -s sh "$part"
  assert_eq 0 "$RC" "the shell part of scripts/jig fails shellcheck: $OUT"
}
