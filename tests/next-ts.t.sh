# Tests for the TypeScript skeleton: next/ts and its launcher scripts/jig
# (spec stack-migration, Phase 1).
#
# The skeleton has its own checks, written in TypeScript and run by Node: type check, unit and
# integration tests, the schema drift check, the bundle, the dependency rules. This file is how
# they run under `tests/run.sh` and so under `jig verify`: one test installs the locked
# dependencies when they are missing or stale and runs `npm run check`, under a lock of its own
# (next/ts/.check.lock) because both change next/ts in place; two hold the launcher to
# `jig --version` and to a bad JIG_NOW; one lints its shell part. The map (.ai/verify/shell.map)
# sends changes of next/ts/** and scripts/jig* here. CI runs what test_next_ts_checks_pass runs in jobs of
# its own, in shares on every platform (`ts`, `ts-checks`, `rollback`), and skips that one test
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own).
#
# Node 22.18 or later is part of what this branch needs. A machine without it fails these tests
# with the reason; it does not skip them, because a skip would read as a pass for the TypeScript half.
# shellcheck shell=bash

# The helpers (_nts_root, _nts_need_node, the lock, the install) are in tests/lib/next-ts.sh.
# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

test_next_ts_checks_pass() {
  local dir log="$JIG_TEST_TMP/npm-check.log"
  _nts_need_node
  dir="$(_nts_root)/next/ts"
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
  # typecheck, schema drift, unit and integration tests, bundle, dependency rules.
  if ! (cd "$dir" && npm run check) > "$log" 2>&1; then
    # The whole log is too long to print: every failing subtest's title first, then every one of
    # node's TAP `not ok` blocks, then the tail, so each failure is read (a CI run shows no file).
    grep -E '^ *not ok ' "$log"
    awk '/^ *not ok /{n=60} n>0{print; n--}' "$log"
    tail -n 40 "$log"
    _nts_lock_release "$dir"
    fail "npm run check failed in next/ts"
  fi
  if [ ! -f "$dir/dist/jig.mjs" ]; then
    _nts_lock_release "$dir"
    fail "the bundle was not built"
  fi
  _nts_lock_release "$dir"
  assert_file_contains "$log" "check-deps: ok"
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
