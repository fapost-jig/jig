# shellcheck shell=bash
# Tests for `.github/scripts/ci-ts-matrix.sh` (the amendments "a pull request runs `ts` on Linux alone" and "a push to main
# leaves macOS to the daily run" of adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own): which
# platforms the `ts` job runs on, and its shares.

ctm_run() {
  run "$JIG_HOME/.github/scripts/ci-ts-matrix.sh" "$@"
}

# ctm_main <version> [<tag>...] — the current directory becomes a checkout that declares <version>, whose origin holds
# the tags; `gh` answers from the file `open` (the number of the open red-main issue, none when absent) and fails while
# the file `gh.fail` is there. The last green daily run started as many hours ago as the file `daily` says, 20 without it; with `runs.json`, GitHub's own
# answer, the script's filter reads the hours out of it with jq.
ctm_main() {
  local version="$1" tag bare
  shift
  bare="$PWD/origin.git"
  mkdir -p scripts stub-bin
  printf '%s\n' "$version" > scripts/VERSION
  git init -q -b main .
  git add scripts
  git -c user.name=t -c user.email=t@example.com commit -q -m "declare $version"
  git init -q --bare "$bare"
  git remote add origin "$bare"
  for tag in "$@"; do git tag "$tag"; done
  git push -q origin main --tags
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
if [ -f "$PWD/gh.fail" ]; then exit 1; fi
case "\$*" in
  "issue list -R o/r --label red-main --state open "*) if [ -f "$PWD/open" ]; then cat "$PWD/open"; fi ;;
  "api -X GET repos/o/r/actions/workflows/ci.yml/runs -f branch=main -f event=schedule -f status=success "*)
    if [ -f "$PWD/runs.json" ]; then
      while [ "\$1" != --jq ]; do shift; done
      jq -r "\$2" "$PWD/runs.json"
    elif [ -f "$PWD/daily" ]; then cat "$PWD/daily"; else echo 20; fi ;;
  *) exit 1 ;;
esac
STUB
  chmod +x stub-bin/gh
}

# ctm_push — the answer for a push to main of that checkout.
ctm_push() {
  run env PATH="$PWD/stub-bin:$PATH" GITHUB_REPOSITORY=o/r "$JIG_HOME/.github/scripts/ci-ts-matrix.sh" push true main
}

# ctm_oses — the os of each entry of the matrix in $OUT, one per line.
ctm_oses() {
  printf '%s\n' "$OUT" | sed -n 's/^matrix_ts=//p' | grep -o '"os":"[a-z]*-latest"' | sed 's/"os":"//; s/"$//'
}

# ctm_shares <os> — the shares of one platform in $OUT, one per line.
ctm_shares() {
  printf '%s\n' "$OUT" | sed -n 's/^matrix_ts=//p' | grep -o "\"os\":\"$1\",\"shard\":\"[0-9]*/[0-9]*\"" | sed 's/.*"shard":"//; s/"$//'
}

test_ci_ts_matrix_a_pull_request_that_is_not_a_release_runs_linux_alone() {
  ctm_run pull_request false 7/merge
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ts_platforms=linux"
  assert_contains "$OUT" 'matrix_ts={"include":[{"os":"ubuntu-latest","shard":"1/2"},{"os":"ubuntu-latest","shard":"2/2"}]}'
  # Nothing but the two lines for $GITHUB_OUTPUT is on stdout; the why is on stderr.
  "$JIG_HOME/.github/scripts/ci-ts-matrix.sh" pull_request false 7/merge > "$PWD/stdout.txt" 2>/dev/null
  assert_eq 2 "$(grep -c . "$PWD/stdout.txt")"
  assert_contains "$OUT" "Linux alone"
}

test_ci_ts_matrix_a_release_pull_request_runs_every_platform() {
  ctm_run pull_request true 7/merge
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" '"os":"macos-latest"'
  assert_contains "$OUT" '"os":"windows-latest"'
}

# The scheduled run and a dispatch on main are given a main a push would leave macOS out of.
test_ci_ts_matrix_every_other_event_runs_every_platform() {
  local args
  ctm_main 1.2.0 v1.2.0
  PATH="$PWD/stub-bin:$PATH"
  export GITHUB_REPOSITORY=o/r
  for args in "push false epic/x" "push true other" "schedule true main" "workflow_dispatch true main" "workflow_dispatch true epic/x"; do
    # shellcheck disable=SC2086 # three words on purpose
    ctm_run $args
    assert_eq 0 "$RC"
    assert_contains "$OUT" "ts_platforms=all"
    assert_contains "$OUT" '"os":"macos-latest"'
  done
}

test_ci_ts_matrix_a_push_to_main_that_releases_nothing_leaves_macos_out() {
  ctm_main 1.2.0 v1.1.0 v1.2.0
  ctm_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=linux-windows"
  assert_eq "windows-latest
ubuntu-latest" "$(ctm_oses | uniq)"
  assert_contains "$OUT" "daily run"
}

# `release` tags only a run of every platform, so the version must meet one: also on a push that does not change it.
test_ci_ts_matrix_a_push_to_main_with_an_unreleased_version_keeps_macos() {
  ctm_main 1.3.0 v1.2.0
  ctm_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" '"os":"macos-latest"'
  assert_contains "$OUT" "version 1.3.0 is not released yet"
}

# release_existing_tag answers yes for a version it cannot read.
test_ci_ts_matrix_a_push_to_main_with_a_version_that_is_no_release_keeps_macos() {
  ctm_main 1.3.0-rc.1 v1.2.0
  ctm_push
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" "version 1.3.0-rc.1 is not major.minor.patch"
}

# A daily run that never ran is reported by nobody.
test_ci_ts_matrix_a_push_to_main_does_the_work_of_a_daily_run_that_did_not_come() {
  ctm_main 1.2.0 v1.2.0
  echo 35 > daily
  ctm_push
  assert_contains "$OUT" "ts_platforms=linux-windows"
  echo 36 > daily
  ctm_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" "last green daily run started 36 hours ago"
  # None is known: GitHub answered with no run.
  : > daily
  ctm_push
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" "last green daily run cannot be read"
}

test_ci_ts_matrix_the_age_of_the_daily_run_is_counted_in_hours() {
  command -v jq >/dev/null 2>&1 || skip "jq is not installed"
  local minutes want
  ctm_main 1.2.0 v1.2.0
  while read -r minutes want; do
    jq -n --argjson m "$minutes" '{workflow_runs: [{created_at: (now - $m * 60 | floor | todate)}]}' > runs.json
    ctm_push
    assert_contains "$OUT" "ts_platforms=$want" "a daily run $minutes minutes old"
  done <<'EOT'
2150 linux-windows
2170 all
EOT
  echo '{"workflow_runs": []}' > runs.json
  ctm_push
  assert_contains "$OUT" "last green daily run cannot be read"
}

# Only a run of every platform can close the issue (red-main.sh), and what mends main may be a mend for macOS.
test_ci_ts_matrix_a_push_to_main_keeps_macos_while_main_is_red() {
  ctm_main 1.2.0 v1.2.0
  echo 77 > open
  ctm_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" "red-main issue #77 is open"
}

test_ci_ts_matrix_a_push_to_main_keeps_macos_when_it_cannot_tell() {
  ctm_main 1.2.0 v1.2.0
  : > gh.fail
  ctm_push
  assert_contains "$OUT" "ts_platforms=all" "GitHub did not answer"
  assert_contains "$OUT" "issue cannot be asked for"
  rm gh.fail

  git remote set-url origin "$PWD/gone.git"
  ctm_push
  assert_contains "$OUT" "ts_platforms=all" "origin did not answer"
  assert_contains "$OUT" "tags of origin cannot be read"
  git remote set-url origin "$PWD/origin.git"

  : > scripts/VERSION
  ctm_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=all" "no version to read"
  assert_contains "$OUT" "declared version cannot be read"
}

test_ci_ts_matrix_the_shares_of_each_platform_cover_the_suite() {
  local os n shares i
  ctm_run schedule true main
  for os in macos-latest windows-latest ubuntu-latest; do
    shares=$(ctm_shares "$os")
    [ -n "$shares" ] || fail "no $os share in the matrix"
    n=$(printf '%s\n' "$shares" | head -n 1 | sed 's|.*/||')
    i=0
    while IFS= read -r share; do
      i=$((i + 1))
      assert_eq "$i/$n" "$share"
    done <<EOT
$shares
EOT
    assert_eq "$n" "$i"
  done
  # The same holds on the matrix of a push to main and on the Linux-only one.
  ctm_main 1.2.0 v1.2.0
  ctm_push
  assert_eq "1/6
2/6
3/6
4/6
5/6
6/6" "$(ctm_shares windows-latest)"
  assert_eq "1/2
2/2" "$(ctm_shares ubuntu-latest)"
  ctm_run pull_request false 7/merge
  assert_eq "1/2
2/2" "$(ctm_shares ubuntu-latest)"
}

test_ci_ts_matrix_lists_macos_first_and_at_most_two_then_windows_then_linux() {
  local oses seen_other=0 seen_linux=0 macos=0 os
  ctm_run schedule true main
  oses=$(ctm_oses)
  while IFS= read -r os; do
    case "$os" in
      macos-latest)
        macos=$((macos + 1))
        [ "$seen_other" -eq 0 ] || fail "a macOS share comes after a Windows or Linux one"
        ;;
      windows-latest)
        seen_other=1
        [ "$seen_linux" -eq 0 ] || fail "a Windows share comes after a Linux one"
        ;;
      ubuntu-latest)
        seen_other=1
        seen_linux=1
        ;;
      *) fail "unknown platform '$os'" ;;
    esac
  done <<EOT
$oses
EOT
  [ "$macos" -ge 1 ] || fail "no macOS share"
  [ "$macos" -le 2 ] || fail "$macos macOS shares; the account gets about five macOS runners at once"
  [ "$seen_linux" -eq 1 ] || fail "no Linux share"
}

test_ci_ts_matrix_every_entry_has_exactly_an_os_and_a_share() {
  local entries entry args
  for args in "pull_request false 7/merge" "schedule true main"; do
    # shellcheck disable=SC2086 # three words on purpose
    ctm_run $args
    entries=$(printf '%s\n' "$OUT" | sed -n 's/^matrix_ts={"include":\[\(.*\)\]}$/\1/p' | sed 's/},{/}\
{/g')
    [ -n "$entries" ] || fail "matrix_ts is not {\"include\":[...]} on one line: $OUT"
    while IFS= read -r entry; do
      printf '%s\n' "$entry" | grep -Eq '^\{"os":"(ubuntu|macos|windows)-latest","shard":"[0-9]+/[0-9]+"\}$' \
        || fail "entry '$entry' is not {\"os\":\"<os>-latest\",\"shard\":\"i/n\"}"
    done <<EOT
$entries
EOT
  done
}

test_ci_ts_matrix_refuses_a_call_with_the_wrong_number_of_arguments() {
  ctm_run
  assert_eq 2 "$RC"
  assert_contains "$OUT" "usage"
  ctm_run pull_request false
  assert_eq 2 "$RC"
  ctm_run pull_request false main extra
  assert_eq 2 "$RC"
}
