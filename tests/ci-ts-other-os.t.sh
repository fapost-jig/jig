# shellcheck shell=bash
# Tests for `.github/scripts/ci-ts-other-os.sh` (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows):
# whether, and for which test files, a pull request runs the TypeScript suite on macOS and Windows.
# The script reads `git diff` against the pull request's base, so each case builds a throwaway repository.

# cto_repo <dir> — a repository whose one commit holds a test file, a nested one and a file of each kind the
# script must not take; CTO_BASE is that commit.
cto_repo() {
  local f
  mkdir -p "$1"
  (cd "$1" && fixture_repo)
  for f in next/ts/test/a.test.ts next/ts/test/os/b.test.ts next/ts/test/helpers.ts next/ts/rollback/rollback.test.ts \
    next/ts/src/cli/main.ts docs/index.mdx; do
    mkdir -p "$1/$(dirname "$f")"
    printf 'one\n' > "$1/$f"
  done
  (cd "$1" && git add -A && git commit -q -m "base") || fail "could not commit the base of $1"
  CTO_BASE=$(git -C "$1" rev-parse HEAD)
}

# cto_edit <dir> <path>... — commit a change (or an addition) of each path.
cto_edit() {
  local dir="$1" f
  shift
  for f in "$@"; do
    mkdir -p "$dir/$(dirname "$f")"
    printf 'two\n' >> "$dir/$f"
  done
  (cd "$dir" && git add -A && git commit -q -m "edit") || fail "could not commit the change of $*"
}

# cto_in <dir> <args...> — the script run in <dir>, as the `scope` job runs it in the checkout.
cto_in() {
  local dir="$1"
  shift
  (cd "$dir" && "$JIG_HOME/.github/scripts/ci-ts-other-os.sh" "$@")
}

# cto_stdout <dir> <args...> — only stdout of the script, through a file.
cto_stdout() {
  local out="$PWD/stdout.txt"
  cto_in "$@" > "$out" 2>/dev/null
  cat "$out"
}

cto_none() {
  assert_contains "$OUT" "ts_other_os=none"
  assert_contains "$OUT" "ts_other_os_tests="
  assert_contains "$OUT" 'matrix_ts_other_os={"os":["ubuntu-latest"]}'
}

# cto_both <files> — the answer for macOS and Windows, with the file list <files> (space-separated).
cto_both() {
  assert_contains "$OUT" "ts_other_os=macos-windows"
  assert_contains "$OUT" "ts_other_os_tests=$1"
  assert_contains "$OUT" 'matrix_ts_other_os={"os":["macos-latest","windows-latest"]}'
}

test_ci_ts_other_os_a_pull_request_that_adds_a_test_file_runs_it_on_macos_and_windows() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/new.test.ts
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_both "test/new.test.ts"
}

test_ci_ts_other_os_a_pull_request_that_modifies_a_test_file_runs_it_on_macos_and_windows() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/a.test.ts
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_both "test/a.test.ts"
}

# Which run asks for macOS is ci-macos.sh's answer; the files still run on Windows.
test_ci_ts_other_os_a_run_that_asks_for_no_macos_runs_the_files_on_windows() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/a.test.ts
  run cto_in "$repo" pull_request true false false "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  assert_eq 'ts_other_os=windows
ts_other_os_tests=test/a.test.ts
matrix_ts_other_os={"os":["windows-latest"]}' "$(cto_stdout "$repo" pull_request true false false "$CTO_BASE")"
}

test_ci_ts_other_os_a_deleted_test_file_drops_out() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  (cd "$repo" && git rm -q next/ts/test/a.test.ts && git commit -q -m "delete") || fail "could not delete the test file"
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
  # Deleted next to a changed one: only the changed one stays.
  cto_edit "$repo" next/ts/test/os/b.test.ts
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  cto_both "test/os/b.test.ts"
}

test_ci_ts_other_os_a_renamed_test_file_is_taken_under_its_new_path() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  (cd "$repo" && git mv next/ts/test/a.test.ts next/ts/test/renamed.test.ts && git commit -q -m "rename") || fail "could not rename the test file"
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_both "test/renamed.test.ts"
  # Moved out of the tests, the old path is a deletion and the new one is no test.
  (cd "$repo" && git mv next/ts/test/renamed.test.ts docs/renamed.test.ts && git commit -q -m "move out") || fail "could not move the test file out"
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
}

test_ci_ts_other_os_a_test_file_under_the_os_directory_is_taken() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/os/b.test.ts next/ts/test/os/deeper/c.test.ts
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_both "test/os/b.test.ts test/os/deeper/c.test.ts"
}

test_ci_ts_other_os_files_that_are_not_test_files_are_not_taken() {
  local repo="$PWD/repo" f
  cto_repo "$repo"
  for f in next/ts/test/helpers.ts next/ts/rollback/rollback.test.ts next/ts/src/cli/main.ts docs/index.mdx \
    next/ts/test/a.test.ts.bak next/ts/test/a.test.tsx next/ts/test/atest.ts next/ts/tools/x.test.ts \
    next/ts/test/fixtures/data.json "next/ts/test/dir with space/data.txt" test/a.test.ts; do
    cto_edit "$repo" "$f"
  done
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
  assert_contains "$OUT" "adds or changes no test file"
}

test_ci_ts_other_os_several_test_files_are_listed_sorted_and_separated_by_a_space() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/zeta.test.ts next/ts/test/os/b.test.ts next/ts/test/alpha.test.ts next/ts/test/a-1.test.ts
  assert_eq 'ts_other_os=macos-windows
ts_other_os_tests=test/a-1.test.ts test/alpha.test.ts test/os/b.test.ts test/zeta.test.ts
matrix_ts_other_os={"os":["macos-latest","windows-latest"]}' "$(cto_stdout "$repo" pull_request true false true "$CTO_BASE")"
}

test_ci_ts_other_os_a_pull_request_without_a_test_file_answers_none() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/src/cli/main.ts docs/index.mdx
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
  # No change at all.
  rm -rf "$repo"
  cto_repo "$repo"
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
}

# A light run runs no tests, so it asks for none on any platform.
test_ci_ts_other_os_a_light_pull_request_answers_none() {
  local repo="$PWD/repo" full
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/new.test.ts
  for full in false ""; do
    run cto_in "$repo" pull_request "$full" false true "$CTO_BASE"
    assert_eq 0 "$RC" "full='$full': $OUT"
    cto_none
    assert_contains "$OUT" "light run"
  done
  # A light run does not need a base either.
  run cto_in "$repo" pull_request false false true
  assert_eq 0 "$RC" "$OUT"
  cto_none
}

# A release pull request (windows=true on a pull request) runs the whole suite on every platform already.
test_ci_ts_other_os_a_release_pull_request_answers_none() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/new.test.ts
  run cto_in "$repo" pull_request true true true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_none
  assert_contains "$OUT" "release"
}

test_ci_ts_other_os_every_other_event_answers_none() {
  local repo="$PWD/repo" args
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/new.test.ts
  for args in "push true true" "push true false" "push false false" "schedule true true" "workflow_dispatch true true" \
    "workflow_dispatch true false"; do
    # shellcheck disable=SC2086 # three words on purpose
    run cto_in "$repo" $args true "$CTO_BASE"
    assert_eq 0 "$RC" "$args: $OUT"
    cto_none
  done
  # No base, as on a push.
  run cto_in "$repo" push true true true
  assert_eq 0 "$RC" "$OUT"
  cto_none
}

test_ci_ts_other_os_a_pull_request_without_a_base_is_an_error_with_nothing_on_stdout() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" next/ts/test/new.test.ts
  assert_eq "" "$(cto_stdout "$repo" pull_request true false true "" || true)"
  run cto_in "$repo" pull_request true false true ""
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "base is unknown"
  run cto_in "$repo" pull_request true false true
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "base is unknown"
}

test_ci_ts_other_os_a_base_git_cannot_read_is_an_error_with_nothing_on_stdout() {
  local repo="$PWD/repo" bad=0123456789abcdef0123456789abcdef01234567
  cto_repo "$repo"
  assert_eq "" "$(cto_stdout "$repo" pull_request true false true "$bad" || true)"
  run cto_in "$repo" pull_request true false true "$bad"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "git cannot"
  # Outside a repository there is no diff to take either.
  mkdir -p "$PWD/plain"
  export GIT_CEILING_DIRECTORIES="$PWD"
  run cto_in "$PWD/plain" pull_request true false true "$CTO_BASE"
  unset GIT_CEILING_DIRECTORIES
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "git cannot"
}

# A test path the job could not hand to a shell word by word must not be skipped: that would leave the file
# unrun on the platform where it may fail. Nothing reaches stdout, so scope fails with the reason.
test_ci_ts_other_os_a_test_path_with_an_unsafe_character_is_an_error_with_nothing_on_stdout() {
  local repo name
  # shellcheck disable=SC2016 # a $ in a file name, written literally
  for name in "next/ts/test/a b.test.ts" "next/ts/test/it's.test.ts" 'next/ts/test/a"b.test.ts' 'next/ts/test/a$b.test.ts' \
    "next/ts/test/é.test.ts" "next/ts/test/a;b.test.ts"; do
    repo="$PWD/repo"
    rm -rf "$repo"
    cto_repo "$repo"
    # A good one next to it: the error is not partial output.
    cto_edit "$repo" next/ts/test/good.test.ts "$name"
    assert_eq "" "$(cto_stdout "$repo" pull_request true false true "$CTO_BASE" || true)"
    run cto_in "$repo" pull_request true false true "$CTO_BASE"
    assert_eq 1 "$RC" "$name: $OUT"
    # git prints a name with a double quote in C quotes, escaped; the others are named as they are. NTFS cannot hold
    # a double quote: MSYS stores a private-use character instead, which git prints unquoted, so the name is then an
    # unsafe character, not a C-quoted path. Expect what git actually printed.
    case "$name" in
      *\"*)
        case "$(git -C "$repo" -c core.quotePath=false diff --no-renames --name-only HEAD^ HEAD)" in
          \"*|*"
\""*) assert_contains "$OUT" "C quotes" ;;
          *) assert_contains "$OUT" "outside [A-Za-z0-9._/-]" ;;
        esac
        ;;
      *) assert_contains "$OUT" "$name" ;;
    esac
  done
}

# A path git prints in C quotes even with core.quotePath=false (here a tab in its name) cannot be matched; under
# next/ts/test/ it is an error too. A filesystem that cannot hold the name (Windows under Git Bash) skips the
# case, and so does a git that does not quote it.
test_ci_ts_other_os_a_test_path_git_still_quotes_is_an_error() {
  local repo="$PWD/repo" name
  skip_unless_control_char_names
  name=$(printf 'next/ts/test/a\tb.test.ts')
  cto_repo "$repo"
  cto_edit "$repo" "$name"
  case "$(git -C "$repo" -c core.quotePath=false diff --no-renames --name-only HEAD^ HEAD)" in
    \"*) ;;
    *) skip "git does not print the planted name in C quotes here" ;;
  esac
  assert_eq "" "$(cto_stdout "$repo" pull_request true false true "$CTO_BASE" || true)"
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "C quotes"
}

# An odd name outside the tests is no concern of this job: only the paths it would hand to node are checked.
test_ci_ts_other_os_an_odd_path_outside_the_tests_is_not_an_error() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  cto_edit "$repo" "docs/a b é.mdx" "next/ts/test/data/it's.json" next/ts/test/new.test.ts
  run cto_in "$repo" pull_request true false true "$CTO_BASE"
  assert_eq 0 "$RC" "$OUT"
  cto_both "test/new.test.ts"
}

test_ci_ts_other_os_prints_the_three_output_lines_alone_on_stdout() {
  local repo="$PWD/repo"
  cto_repo "$repo"
  assert_eq 'ts_other_os=none
ts_other_os_tests=
matrix_ts_other_os={"os":["ubuntu-latest"]}' "$(cto_stdout "$repo" pull_request true false true "$CTO_BASE")"
  assert_eq 'ts_other_os=none
ts_other_os_tests=
matrix_ts_other_os={"os":["ubuntu-latest"]}' "$(cto_stdout "$repo" push true true true)"
}

test_ci_ts_other_os_refuses_a_call_with_the_wrong_number_of_arguments() {
  run "$JIG_HOME/.github/scripts/ci-ts-other-os.sh"
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
  run "$JIG_HOME/.github/scripts/ci-ts-other-os.sh" pull_request true false
  assert_eq 2 "$RC"
  run "$JIG_HOME/.github/scripts/ci-ts-other-os.sh" pull_request true false true base extra
  assert_eq 2 "$RC"
}
