# shellcheck shell=bash
# Tests for `.github/scripts/ci-ts-matrix.sh` (the amendments "a pull request runs `ts` on Linux alone" and "a push to main
# leaves macOS to the daily run" of adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own): which
# platforms the `ts` job runs on, and its shares.

ctm_run() {
  run "$JIG_HOME/.github/scripts/ci-ts-matrix.sh" "$@"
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
  ctm_run pull_request false false
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ts_platforms=linux"
  assert_contains "$OUT" 'matrix_ts={"include":[{"os":"ubuntu-latest","shard":"1/2"},{"os":"ubuntu-latest","shard":"2/2"}]}'
  # Nothing but the two lines for $GITHUB_OUTPUT is on stdout; the why is on stderr.
  "$JIG_HOME/.github/scripts/ci-ts-matrix.sh" pull_request false false > "$PWD/stdout.txt" 2>/dev/null
  assert_eq 2 "$(grep -c . "$PWD/stdout.txt")"
  assert_contains "$OUT" "Linux alone"
}

test_ci_ts_matrix_a_release_pull_request_runs_every_platform() {
  ctm_run pull_request true true
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ts_platforms=all"
  assert_contains "$OUT" '"os":"macos-latest"'
  assert_contains "$OUT" '"os":"windows-latest"'
}

test_ci_ts_matrix_every_other_event_runs_every_platform() {
  local ev
  for ev in push schedule workflow_dispatch; do
    ctm_run "$ev" true true
    assert_eq 0 "$RC"
    assert_contains "$OUT" "ts_platforms=all"
    assert_contains "$OUT" '"os":"macos-latest"'
  done
}

# Which run asks for macOS is ci-macos.sh's answer.
test_ci_ts_matrix_a_run_that_asks_for_no_macos_keeps_windows_and_linux() {
  ctm_run push true false
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "ts_platforms=linux-windows"
  assert_eq "windows-latest
ubuntu-latest" "$(ctm_oses | uniq)"
}

test_ci_ts_matrix_the_shares_of_each_platform_cover_the_suite() {
  local os n shares i
  ctm_run schedule true true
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
  ctm_run push true false
  assert_eq "1/6
2/6
3/6
4/6
5/6
6/6" "$(ctm_shares windows-latest)"
  assert_eq "1/2
2/2" "$(ctm_shares ubuntu-latest)"
  ctm_run pull_request false false
  assert_eq "1/2
2/2" "$(ctm_shares ubuntu-latest)"
}

test_ci_ts_matrix_lists_macos_first_and_at_most_two_then_windows_then_linux() {
  local oses seen_other=0 seen_linux=0 macos=0 os
  ctm_run schedule true true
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
  for args in "pull_request false false" "schedule true true"; do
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
  ctm_run pull_request false false extra
  assert_eq 2 "$RC"
}
