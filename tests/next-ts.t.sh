# Tests for the TypeScript skeleton: next/ts and its launcher scripts/jig
# (spec stack-migration, Phase 1).
#
# The skeleton has its own checks, written in TypeScript and run by Node: type check, unit and
# integration tests, the schema drift check, the bundle, the dependency rules. This file is how
# they run under `tests/run.sh` and so under `jig verify`: one test installs the locked
# dependencies when they are missing or stale and runs `npm run check`, under a lock of its own
# (next/ts/.check.lock) because both change next/ts in place — under a narrowed `jig verify` only the
# test files the change reaches (next/ts/tools/affected-tests.ts), with the type check, the schema drift, the
# architecture, the bundle and the dependency rules, and it says by path what is left to CI: a narrowed run
# never runs the whole suite here (`verify.full_run: ci`, ADR-0041). Two hold the launcher to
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
  local root dir log="$JIG_TEST_TMP/npm-check.log" sel kind files rc what full_run=""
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
  # A narrowed jig verify runs the test files its change reaches and names what it leaves to CI; an unscoped run, the whole
  # check. CI runs the whole suite either way (the `ts` job).
  if [ -n "${JIG_TEST_CHANGED_FILES:-}" ]; then
    full_run=$(_nts_full_run "$root") || {
      _nts_lock_release "$dir"
      fail "cannot read verify.full_run, which says whether CI runs the full set"
    }
  fi
  sel=$(_nts_checks_selection "$root" "${JIG_TEST_CHANGED_FILES:-}" "$full_run")
  kind=${sel%%
*}
  case "$kind" in
    "ALL "*)
      # typecheck, schema drift, unit and integration tests, the rollback proof, bundle, dependency rules.
      what="npm run check (${kind#ALL })"
      printf 'whole check: %s\n' "${kind#ALL }" > "$log"
      (cd "$dir" && npm run check) >> "$log" 2>&1
      rc=$?
      ;;
    "SOME "*)
      # Shown for a green run too (tests/run.sh prints a test's NOTE: lines): part of the suite ran nowhere here.
      _nts_selection_notes "$sel"
      # typecheck, schema drift, the reached test files and the architecture, bundle, dependency rules.
      files=$({ printf '%s\n' "$sel" | sed -n '/^test\//p'; printf 'test/architecture.test.ts\n'; } | sort -u | tr '\n' ' ')
      what="the narrowed checks ($files)"
      printf 'narrowed: %s\n' "$files" > "$log"
      # Word splitting is wanted: the file names hold no blanks.
      # shellcheck disable=SC2086
      (cd "$dir" && npm run typecheck && npm run check-schemas && _nts_test_files $files && npm run bundle &&
        npm run check-deps) >> "$log" 2>&1
      rc=$?
      ;;
    *)
      _nts_lock_release "$dir"
      fail "no test was selected, so none was run: ${kind#BROKEN }"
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

# What test_next_ts_checks_pass runs of the suite: the whole check with no list; else the files the change reaches, without the
# test files the list names itself (test_next_ts_named_test_files_pass runs those), and by path what is left to CI. A project
# that does not leave its full set to CI keeps the whole check.
test_next_ts_checks_selection_reads_the_changed_files() {
  local root list="$PWD/list" got
  _nts_need_node
  root="$(_nts_root)"
  # _nts_full_run below asks this checkout's jig, which needs the dependencies.
  _nts_deps "$root/next/ts"
  got=$(_nts_checks_selection "$root" "" ci)
  assert_eq "ALL no narrowed jig verify named files" "$got" "no list is the whole check"
  printf '%s\n' next/ts/package.json > "$list"
  got=$(_nts_checks_selection "$root" "$list" ci)
  assert_contains "$got" "SOME " "a path the graph cannot place is never the whole check"
  assert_contains "$got" "left next/ts/package.json: " "it is named as left to CI"
  printf '%s\n' docs/changelog.mdx > "$list"
  got=$(_nts_checks_selection "$root" "$list" ci | sed 's/ [0-9]*$/ N/')
  assert_eq "SOME 0 N" "$got" "a change no test reads runs no test file"
  printf '%s\n' docs/manual-control.mdx > "$list"
  got=$(_nts_checks_selection "$root" "$list" ci | sed '1s/ [0-9]*$/ N/')
  assert_eq "SOME 1 N
test/adapters-install.test.ts" "$got" "a page one test reads runs that test"
  assert_contains "$(_nts_checks_selection "$root" "$list" local)" "ALL verify.full_run is local" "with no full set in CI it is the whole check"
  printf '%s\n' next/ts/src/core/housekeeping/housekeeping.ts next/ts/test/hk-run-report.test.ts > "$list"
  got=$(_nts_checks_selection "$root" "$list" ci)
  case "
$got
" in
    *"
test/hk-run-report.test.ts
"*) fail "a test file the list names runs once, in test_next_ts_named_test_files_pass: $got" ;;
  esac
  assert_contains "$got" "test/housekeeping.test.ts" "the other housekeeping tests stay"
  assert_eq "ci" "$(_nts_full_run "$root")" "this repository leaves its full set to CI"
}

# A selector that fails or says nothing it should is not "nothing to run", and what it leaves to CI is said in the words
# `jig verify` counts.
test_next_ts_checks_selection_fails_loudly_and_names_what_is_left() {
  local root="$PWD/fake" list="$PWD/list" tool got
  _nts_need_node
  tool="$root/next/ts/tools/affected-tests.ts"
  mkdir -p "${tool%/*}"
  printf 'src/x\n' > "$list"
  printf 'throw new Error("no graph");\n' > "$tool"
  assert_eq "BROKEN next/ts/tools/affected-tests.ts exited 1: Error: no graph" "$(_nts_checks_selection "$root" "$list" ci)" "a crash"
  printf '\n' > "$tool"
  assert_eq "BROKEN next/ts/tools/affected-tests.ts gave no answer" "$(_nts_checks_selection "$root" "$list" ci)" "silence"
  printf 'console.log("test/a.test.ts");\n' > "$tool"
  assert_eq "BROKEN next/ts/tools/affected-tests.ts gave no answer" "$(_nts_checks_selection "$root" "$list" ci)" "an answer without its first line"
  printf 'console.log("suite 9\\nleft a/b.md: why\\ntest/a.test.ts");\n' > "$tool"
  got=$(_nts_checks_selection "$root" "$list" ci)
  assert_eq "SOME 1 9
left a/b.md: why
test/a.test.ts" "$got" "an answer"
  assert_eq "NOTE: left to CI: a/b.md: why
NOTE: next-ts: TypeScript suite: narrowed (1 of 9 test files, full set left to CI)" "$(_nts_selection_notes "$got")" "the notes"
}

# Whoever limits this runner to N tests at a time limits the test files one of its tests starts too: tools/test.ts reads the
# limit where it is, in the environment, so the helper has only to keep an empty list from it.
test_next_ts_test_files_keep_the_limit_of_the_runner() {
  _nts_need_node
  # A run's directory of this test's own: the helper takes turns with the other tests of a run.
  export JIG_TEST_CACHE="$PWD/run/cache"
  mkdir -p tools run
  printf 'console.log([process.env.JIG_TEST_JOBS, ...process.argv.slice(2)].join(" "));\n' > tools/test.ts
  assert_eq "4 test/a.test.ts test/b.test.ts" "$(JIG_TEST_JOBS=4 _nts_test_files test/a.test.ts test/b.test.ts)" "the limit is there to read"
  # A list that came out empty must not reach tools/test.ts, which would run the whole suite.
  if (JIG_TEST_JOBS=4 _nts_test_files) > out 2>&1; then fail "no file at all must fail: $(cat out)"; fi
  assert_eq "" "$(grep -n 'node tools/test\.ts' "$JIG_HOME/tests/next-ts.t.sh" | grep -v '^[0-9]*: *#' | grep -v grep || true)" "every start of test files here goes through the helper"
}

# Two tests of one run start test files, and the runner runs them side by side: each at the run's limit would be twice the
# limit. They take turns; what each one answered is still its own, and one that died holds nobody up.
test_next_ts_test_files_of_one_run_take_turns() {
  _nts_need_node
  local a b
  export JIG_TEST_CACHE="$PWD/run/cache"
  mkdir -p tools run a b
  cat > tools/test.ts <<'EOF'
import fs from "node:fs";
let alone = true;
try {
  fs.mkdirSync("running");
} catch {
  alone = false;
}
setTimeout(() => {
  if (alone) fs.rmdirSync("running");
  console.log(alone ? "alone" : "beside another");
  process.exitCode = process.argv[2] === "test/bad.test.ts" ? 1 : 0;
}, 1500);
EOF
  # What a killed run left: its process is gone.
  sh -c 'echo $$' > run/.check.lock
  JIG_TEST_TMP="$PWD/a" _nts_test_files test/a.test.ts > a.out 2>&1 &
  a=$!
  JIG_TEST_TMP="$PWD/b" _nts_test_files test/bad.test.ts > b.out 2>&1 &
  b=$!
  wait "$a" || fail "a: $(cat a.out)"
  if wait "$b"; then fail "the status of the test files was lost"; fi
  assert_eq "alone" "$(cat a.out)"
  assert_eq "alone" "$(cat b.out)"
  [ ! -e run/.check.lock ] || fail "the turn was not given back"
}

# A lock whose holder is gone is taken over by one test only. This test finds the holder gone, and before it goes on another test
# takes the lock over: the second must see a live holder, not take that test's lock away. The other test runs inside `kill`,
# the step between the two, so the order is the same every time.
test_next_ts_a_stale_lock_is_taken_over_once() {
  local other="" rc=0 waited=0
  mkdir -p run other
  sh -c 'echo $$' > run/.check.lock
  other_takes() {
    JIG_TEST_TMP="$PWD/other" _nts_lock_try run || rc=$?
    echo "$rc" > other/rc.new
    mv other/rc.new other/rc
    exec sleep 30
  }
  kill() {
    unset -f kill
    other_takes &
    other=$!
    while [ ! -e other/rc ] && [ "$waited" -lt 10 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    kill "$@"
  }
  _nts_lock_try run || rc=$?
  assert_eq 0 "$(cat other/rc)" "the first one takes the stale lock over"
  assert_eq "$other" "$(cat run/.check.lock)" "and keeps it"
  assert_eq "1 $other" "$rc ${_NTS_LOCK_HOLDER:-}" "the second one is told who holds it"
  kill "$other"
  assert_eq ".check.lock" "$(ls -A run)" "nothing else is left beside the lock"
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
  if ! { (cd "$dir" && npm run typecheck) && (cd "$dir" && _nts_test_files $files); } > "$log" 2>&1; then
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
