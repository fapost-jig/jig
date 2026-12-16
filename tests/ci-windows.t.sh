# shellcheck shell=bash
# Tests for `.github/scripts/ci-windows.sh` (the 2026-11-25 amendment of
# adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour):
# which events run the Windows shards.

cwn_run() {
  run "$JIG_HOME/.github/scripts/ci-windows.sh" "$@"
}

test_ci_windows_a_pull_request_never_runs_the_shards() {
  cwn_run pull_request
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (pull_request leaves Windows to main, nightly and manual runs)"
}

test_ci_windows_a_push_to_an_epic_branch_skips_them() {
  cwn_run push epic/profile-layers
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (push leaves Windows to main, nightly and manual runs)"
}

test_ci_windows_main_the_nightly_run_and_a_dispatch_run_every_platform() {
  cwn_run push main
  assert_eq 0 "$RC"
  assert_contains "$OUT" "windows (push runs every platform)"
  cwn_run schedule main
  assert_contains "$OUT" "windows (schedule runs every platform)"
  cwn_run workflow_dispatch epic/x
  assert_contains "$OUT" "windows (workflow_dispatch runs every platform)"
  # Only a pull request or a push to an epic is skipped: any other branch's
  # push is tested everywhere.
  cwn_run push task/x
  assert_contains "$OUT" "windows (push runs every platform)"
}

test_ci_windows_refuses_a_call_without_an_event() {
  cwn_run
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
}

# cwn_repo <dir> <version> — a repository whose one commit declares <version>
# in scripts/lib/version.sh, the way ci-scope.t.sh's fixtures do.
cwn_repo() {
  mkdir -p "$1"
  (cd "$1" && fixture_repo)
  cwn_version "$1" "$2"
}

# cwn_version <dir> <version> — commit a change of the declared version.
cwn_version() {
  mkdir -p "$1/scripts/lib"
  printf 'JIG_VERSION="%s"\n' "$2" > "$1/scripts/lib/version.sh"
  (cd "$1" && git add -A && git commit -q -m "version $2")
}

# cwn_in <dir> [args...] — the script run in the fixture repository, as the
# `scope` job runs it in the root of the checkout.
cwn_in() {
  local dir="$1"
  shift
  (cd "$dir" && "$JIG_HOME/.github/scripts/ci-windows.sh" "$@")
}

test_ci_windows_a_pull_request_that_changes_the_version_runs_every_platform() {
  local repo="$PWD/repo" base
  cwn_repo "$repo" 1.0.0
  base=$(git -C "$repo" rev-parse HEAD)
  cwn_version "$repo" 1.1.0
  run cwn_in "$repo" pull_request task/x "$base"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "windows (a pull request that changes JIG_VERSION runs every platform, so main reuses its run)"
}

test_ci_windows_a_pull_request_that_leaves_the_version_alone_skips() {
  local repo="$PWD/repo" base
  cwn_repo "$repo" 1.0.0
  base=$(git -C "$repo" rev-parse HEAD)
  printf 'x\n' > "$repo/other.txt"
  (cd "$repo" && git add -A && git commit -q -m "other")
  run cwn_in "$repo" pull_request task/x "$base"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (pull_request leaves Windows to main, nightly and manual runs)"
}

test_ci_windows_an_empty_base_counts_as_absent() {
  local repo="$PWD/repo" base
  cwn_repo "$repo" 1.0.0
  base=$(git -C "$repo" rev-parse HEAD)
  cwn_version "$repo" 1.1.0
  run cwn_in "$repo" pull_request task/x ""
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (pull_request leaves Windows"
}

test_ci_windows_a_push_to_an_epic_branch_skips_whatever_the_base_says() {
  local repo="$PWD/repo" base
  cwn_repo "$repo" 1.0.0
  base=$(git -C "$repo" rev-parse HEAD)
  cwn_version "$repo" 1.1.0
  run cwn_in "$repo" push epic/x "$base"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "skip (push leaves Windows to main, nightly and manual runs)"
}

test_ci_windows_refuses_a_fourth_argument() {
  cwn_run pull_request task/x abc extra
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
}
