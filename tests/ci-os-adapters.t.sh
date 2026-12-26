# shellcheck shell=bash
# Tests for `.github/scripts/ci-os-adapters.sh` (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os
# and its amendment on where `os-adapters` runs): which platforms the unit tests of the OS layer run on.
# The script reads `git diff` against the pull request's base, so each case builds a throwaway repository.

# coa_workflow <dir> <os-adapters-step> <ts-step> — write a ci.yml of three jobs into <dir>: the
# `os-adapters` job in the middle, a comment between jobs, a job after it.
coa_workflow() {
  mkdir -p "$1/.github/workflows"
  cat > "$1/.github/workflows/ci.yml" <<EOT
name: ci
jobs:
  scope:
    runs-on: ubuntu-latest
  # The OS-adapter unit tests.
  os-adapters:
    runs-on: \${{ matrix.os }}
    steps:
      - run: $2
  # The TypeScript suite.
  ts:
    runs-on: ubuntu-latest
    steps:
      - run: $3
EOT
}

# coa_repo <dir> — a repository whose one commit holds a workflow and one file of
# each kind the script looks at; COA_BASE is that commit.
coa_repo() {
  local f
  mkdir -p "$1"
  (cd "$1" && fixture_repo)
  coa_workflow "$1" "npm run test:os" "npm test"
  for f in next/ts/src/core/os/path.ts next/ts/test/os/path.test.ts next/ts/test/architecture.test.ts \
    next/ts/package.json next/ts/package-lock.json .github/scripts/ci-os-adapters.sh next/ts/src/cli/main.ts docs/index.mdx; do
    mkdir -p "$1/$(dirname "$f")"
    printf 'one\n' > "$1/$f"
  done
  (cd "$1" && git add -A && git commit -q -m "base") || fail "could not commit the base of $1"
  COA_BASE=$(git -C "$1" rev-parse HEAD)
}

# coa_edit <dir> <path> — commit a change of one file.
coa_edit() {
  mkdir -p "$1/$(dirname "$2")"
  printf 'two\n' >> "$1/$2"
  (cd "$1" && git add -A && git commit -q -m "edit $2") || fail "could not commit the change of $2"
}

# coa_in <dir> <args...> — the script run in <dir>, as the `scope` job runs it in the checkout.
coa_in() {
  local dir="$1"
  shift
  (cd "$dir" && "$JIG_HOME/.github/scripts/ci-os-adapters.sh" "$@")
}

# coa_stdout <dir> <args...> — only stdout of the script, through a file.
coa_stdout() {
  local out="$PWD/stdout.txt"
  coa_in "$@" > "$out" 2>/dev/null
  cat "$out"
}

coa_linux() {
  assert_contains "$OUT" "os_adapters_platforms=linux"
  assert_contains "$OUT" 'matrix_os_adapters={"os":["ubuntu-latest"]}'
}

coa_all() {
  assert_contains "$OUT" "os_adapters_platforms=all"
  assert_contains "$OUT" 'matrix_os_adapters={"os":["ubuntu-latest","macos-latest","windows-latest"]}'
}

test_ci_os_adapters_a_pull_request_that_leaves_the_os_layer_alone_runs_linux_alone() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  coa_edit "$repo" next/ts/src/cli/main.ts
  coa_edit "$repo" docs/index.mdx
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_linux
  assert_contains "$OUT" "leaves the OS layer alone"
}

test_ci_os_adapters_a_pull_request_with_no_change_at_all_runs_linux_alone() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_linux
}

test_ci_os_adapters_a_pull_request_that_changes_the_os_layer_runs_every_platform() {
  local repo="$PWD/repo" f
  for f in next/ts/src/core/os/path.ts next/ts/src/core/os/new/deeper.ts next/ts/test/os/path.test.ts \
    next/ts/test/architecture.test.ts next/ts/package.json next/ts/package-lock.json .github/scripts/ci-os-adapters.sh; do
    rm -rf "$repo"
    coa_repo "$repo"
    coa_edit "$repo" "$f"
    run coa_in "$repo" pull_request false true "$COA_BASE"
    assert_eq 0 "$RC" "$f: $OUT"
    coa_all
    assert_contains "$OUT" "changes $f"
  done
}

test_ci_os_adapters_one_changed_path_among_others_is_enough() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  coa_edit "$repo" docs/index.mdx
  coa_edit "$repo" next/ts/test/os/path.test.ts
  coa_edit "$repo" next/ts/src/cli/main.ts
  run coa_in "$repo" pull_request false true "$COA_BASE"
  coa_all
}

test_ci_os_adapters_paths_that_only_look_like_the_os_layer_do_not_count() {
  local repo="$PWD/repo" f
  coa_repo "$repo"
  for f in next/ts/src/core/osx/a.ts next/ts/src/core/other/os/a.ts next/ts/test/other.test.ts \
    next/ts/test/architecture.test.ts.bak package.json next/ts/tools/package.json .github/scripts/ci-os-adapters.sh.orig; do
    coa_edit "$repo" "$f"
  done
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_linux
}

test_ci_os_adapters_a_change_of_the_job_in_the_workflow_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  coa_workflow "$repo" "npm run test:os -- --changed" "npm test"
  (cd "$repo" && git add -A && git commit -q -m "change the job")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "changes the os-adapters job"
}

test_ci_os_adapters_a_change_of_the_workflow_outside_the_job_runs_linux_alone() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  # Another job's step, and the comment between the jobs, are not the job.
  coa_workflow "$repo" "npm run test:os" "npm run something-else"
  printf '  # a new comment\n' >> "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "change another job")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_linux
}

test_ci_os_adapters_a_workflow_that_loses_or_lacks_the_job_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  printf 'name: ci\njobs:\n  scope:\n    runs-on: ubuntu-latest\n' > "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "drop the job")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  coa_all
  # A workflow the base does not have: nothing to compare, so the job counts as changed.
  rm -rf "$repo"
  coa_repo "$repo"
  (cd "$repo" && git rm -q .github/workflows/ci.yml && git commit -q -m "no workflow")
  COA_BASE=$(git -C "$repo" rev-parse HEAD)
  coa_workflow "$repo" "npm run test:os" "npm test"
  (cd "$repo" && git add -A && git commit -q -m "a workflow")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  coa_all
}

test_ci_os_adapters_a_pull_request_without_a_base_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  run coa_in "$repo" pull_request false true ""
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "base is unknown"
  run coa_in "$repo" pull_request false true
  coa_all
}

test_ci_os_adapters_a_base_git_cannot_read_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  run coa_in "$repo" pull_request false true 0123456789abcdef0123456789abcdef01234567
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "git cannot"
  # Outside a repository there is no diff to take either.
  mkdir -p "$PWD/plain"
  run coa_in "$PWD/plain" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
}

test_ci_os_adapters_a_release_pull_request_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  coa_edit "$repo" docs/index.mdx
  run coa_in "$repo" pull_request true true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "release"
}

test_ci_os_adapters_every_other_event_runs_every_platform() {
  local repo="$PWD/repo" args
  coa_repo "$repo"
  coa_edit "$repo" docs/index.mdx
  for args in "push false" "push true" "schedule false" "workflow_dispatch false" "workflow_dispatch true"; do
    # shellcheck disable=SC2086 # two words on purpose
    run coa_in "$repo" $args true "$COA_BASE"
    assert_eq 0 "$RC" "$args: $OUT"
    coa_all
  done
  # No base, as on a push.
  run coa_in "$repo" push false true
  coa_all
}

# Which run asks for macOS is ci-macos.sh's answer; Windows stays where macOS is left out.
test_ci_os_adapters_a_run_that_asks_for_no_macos_keeps_windows() {
  local repo="$PWD/repo" args
  coa_repo "$repo"
  coa_edit "$repo" next/ts/src/core/os/path.ts
  for args in "pull_request false" "push true"; do
    # shellcheck disable=SC2086 # two words on purpose
    run coa_in "$repo" $args false "$COA_BASE"
    assert_eq 0 "$RC" "$args: $OUT"
    assert_contains "$OUT" "os_adapters_platforms=linux-windows" "$args"
    assert_contains "$OUT" 'matrix_os_adapters={"os":["ubuntu-latest","windows-latest"]}' "$args"
  done
  # Linux alone stays Linux alone.
  run coa_in "$repo" pull_request false false "$(git -C "$repo" rev-parse HEAD)"
  coa_linux
}

test_ci_os_adapters_prints_the_two_output_lines_alone_on_stdout() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  assert_eq 'os_adapters_platforms=linux
matrix_os_adapters={"os":["ubuntu-latest"]}' "$(coa_stdout "$repo" pull_request false true "$COA_BASE")"
  assert_eq 'os_adapters_platforms=all
matrix_os_adapters={"os":["ubuntu-latest","macos-latest","windows-latest"]}' "$(coa_stdout "$repo" push false true)"
}

test_ci_os_adapters_refuses_a_call_with_the_wrong_number_of_arguments() {
  run "$JIG_HOME/.github/scripts/ci-os-adapters.sh"
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
  run "$JIG_HOME/.github/scripts/ci-os-adapters.sh" pull_request false
  assert_eq 2 "$RC"
  run "$JIG_HOME/.github/scripts/ci-os-adapters.sh" pull_request false true base extra
  assert_eq 2 "$RC"
}

# A file moved out of the OS layer changes it as much as one deleted from it: git's rename detection would
# print only the new path, outside the layer, and answer Linux alone (review F3).
test_ci_os_adapters_a_file_moved_out_of_the_os_layer_runs_every_platform() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  (cd "$repo" && git mv next/ts/src/core/os/path.ts next/ts/src/core/path.ts && git commit -q -m "move")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "changes next/ts/src/core/os/path.ts"
}

# A path git would print in C quotes (a byte above 0x7f, a quote, a backslash) is read as it is named: under
# git's default core.quotePath a new `core/os/é.ts` printed as "next/ts/src/core/os/\303\251.ts" and matched
# nothing (review F4).
test_ci_os_adapters_a_path_git_would_quote_is_read_as_named() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  coa_edit "$repo" "next/ts/src/core/os/é.ts"
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
}

# A path git prints in C quotes even with core.quotePath=false (here a tab in its name) cannot be told apart,
# and counts as touching the layer, wherever it is. A filesystem that cannot hold the name (Windows under Git
# Bash) skips the case, and so does a git that does not quote it.
test_ci_os_adapters_a_path_git_still_quotes_runs_every_platform() {
  local repo="$PWD/repo" name
  skip_unless_control_char_names
  name=$(printf 'docs/a\tb.mdx')
  coa_repo "$repo"
  coa_edit "$repo" "$name"
  case "$(git -C "$repo" -c core.quotePath=false diff --no-renames --name-only HEAD^ HEAD)" in
    \"*) ;;
    *) skip "git does not print the planted name in C quotes here" ;;
  esac
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
}

# A comment at the jobs' indent inside the `os-adapters` job does not end it: a change after the comment is a
# change of the job (re-review P3).
test_ci_os_adapters_a_comment_inside_the_job_does_not_end_it() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  cat > "$repo/.github/workflows/ci.yml" <<'EOT'
name: ci
jobs:
  os-adapters:
    runs-on: ubuntu-latest
  # a comment at the jobs' indent, inside the job
    steps:
      - run: npm run test:os
  ts:
    runs-on: ubuntu-latest
EOT
  (cd "$repo" && git add -A && git commit -q -m "a comment in the job")
  COA_BASE=$(git -C "$repo" rev-parse HEAD)
  sed 's/npm run test:os/npm run test:os -- --changed/' "$repo/.github/workflows/ci.yml" > "$repo/ci.tmp"
  mv "$repo/ci.tmp" "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "change the job after the comment")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
}

# The job is found in the real workflow: a change of its last step is a change of the job, and a change of the
# job after it is not.
test_ci_os_adapters_reads_the_job_out_of_the_real_workflow() {
  local repo="$PWD/repo"
  coa_repo "$repo"
  cp "$JIG_HOME/.github/workflows/ci.yml" "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "the real workflow")
  COA_BASE=$(git -C "$repo" rev-parse HEAD)
  grep -q 'run: npm run test:os$' "$repo/.github/workflows/ci.yml" || fail "the real workflow has no 'run: npm run test:os' line"
  sed 's/run: npm run test:os$/run: npm run test:os -- --changed/' "$repo/.github/workflows/ci.yml" > "$repo/ci.tmp"
  mv "$repo/ci.tmp" "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "change the job's last step")
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_all
  assert_contains "$OUT" "changes the os-adapters job"
  # The job after it (ci-ok) changes: not the os-adapters job.
  COA_BASE=$(git -C "$repo" rev-parse HEAD)
  sed 's/fetch-depth: 2$/fetch-depth: 3/' "$repo/.github/workflows/ci.yml" > "$repo/ci.tmp"
  mv "$repo/ci.tmp" "$repo/.github/workflows/ci.yml"
  (cd "$repo" && git add -A && git commit -q -m "change ci-ok")
  ! git -C "$repo" diff --quiet HEAD^ HEAD || fail "the ci-ok job's fetch-depth: 2 line was not found to change"
  run coa_in "$repo" pull_request false true "$COA_BASE"
  assert_eq 0 "$RC" "$OUT"
  coa_linux
}
