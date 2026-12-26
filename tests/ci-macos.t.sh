# shellcheck shell=bash
# Tests for `.github/scripts/ci-macos.sh`: which runs of `ci` ask GitHub for a macOS runner
# (adr-20261226-ordinary-runs-ask-for-no-macos-runner).

# cma_main <version> [<tag>...] — the current directory becomes a checkout that declares <version>, whose origin holds
# the tags; `gh` answers from the file `open` (the number of the open red-main issue, none when absent) and fails while
# the file `gh.fail` is there. The last green daily run started as many hours ago as the file `daily` says, 20 without it; with `runs.json`, GitHub's own
# answer, the script's filter reads the hours out of it with jq.
cma_main() {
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

# cma_paused <0|1> — the script with the pause off or on, whatever it is set to today: ending the pause is one line,
# and turns no test red.
cma_paused() {
  mkdir -p copy
  cp "$JIG_HOME/.github/scripts/release-lib.sh" copy/
  sed "s/^CI_MACOS_PAUSED=[01]\$/CI_MACOS_PAUSED=$1/" "$JIG_HOME/.github/scripts/ci-macos.sh" > copy/ci-macos.sh
  grep -q "^CI_MACOS_PAUSED=$1\$" copy/ci-macos.sh || fail "ci-macos.sh has no line CI_MACOS_PAUSED=<0|1>"
  chmod +x copy/ci-macos.sh
  CMA_SCRIPT="$PWD/copy/ci-macos.sh"
}

# cma_push — the answer for a push to main of that checkout.
cma_push() {
  run env PATH="$PWD/stub-bin:$PATH" GITHUB_REPOSITORY=o/r "${CMA_SCRIPT:-$JIG_HOME/.github/scripts/ci-macos.sh}" push true main
}

cma_run() {
  run "${CMA_SCRIPT:-$JIG_HOME/.github/scripts/ci-macos.sh}" "$@"
}

test_ci_macos_a_pull_request_that_is_not_a_release_asks_for_none() {
  cma_paused 1
  cma_run pull_request false 7/merge
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=false"
  assert_contains "$OUT" "paused"
  # Nothing but the line for $GITHUB_OUTPUT is on stdout; the why is on stderr.
  assert_eq "macos=false" "$("$CMA_SCRIPT" pull_request false 7/merge 2>/dev/null)"
}

test_ci_macos_a_pull_request_asks_again_once_the_pause_is_over() {
  cma_paused 0
  run "$CMA_SCRIPT" pull_request false 7/merge
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=true"
}

# Both hold in the shortage the pause is for: the daily run gets no runner, and every push would ask for one.
test_ci_macos_a_paused_push_to_main_asks_for_none_while_main_is_red_or_the_daily_run_is_late() {
  cma_paused 1
  cma_main 1.2.0 v1.2.0
  echo 77 > open
  echo 90 > daily
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=false"
  : > gh.fail
  cma_push
  assert_contains "$OUT" "macos=false" "GitHub did not answer"
}

# The daily run and a dispatch on main are given a main a push would leave macOS out of.
test_ci_macos_a_release_and_every_other_event_ask_for_it() {
  local args
  cma_main 1.2.0 v1.2.0
  PATH="$PWD/stub-bin:$PATH"
  export GITHUB_REPOSITORY=o/r
  for args in "pull_request true 7/merge" "push false epic/x" "push true other" "schedule true main" \
    "workflow_dispatch true main" "workflow_dispatch true epic/x"; do
    # shellcheck disable=SC2086 # three words on purpose
    cma_run $args
    assert_eq 0 "$RC" "$args: $OUT"
    assert_contains "$OUT" "macos=true" "$args"
  done
}

test_ci_macos_a_push_to_main_that_releases_nothing_asks_for_none() {
  cma_main 1.2.0 v1.1.0 v1.2.0
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=false"
  assert_contains "$OUT" "daily run"
}

# `release` tags only a run of every platform, so the version must meet one: also on a push that does not change it.
test_ci_macos_a_push_to_main_with_an_unreleased_version_keeps_macos() {
  cma_main 1.3.0 v1.2.0
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=true"
  assert_contains "$OUT" "version 1.3.0 is not released yet"
}

# release_existing_tag answers yes for a version it cannot read.
test_ci_macos_a_push_to_main_with_a_version_that_is_no_release_keeps_macos() {
  cma_main 1.3.0-rc.1 v1.2.0
  cma_push
  assert_contains "$OUT" "macos=true"
  assert_contains "$OUT" "version 1.3.0-rc.1 is not major.minor.patch"
}

# A daily run that never ran is reported by nobody.
test_ci_macos_a_push_to_main_does_the_work_of_a_daily_run_that_did_not_come() {
  cma_paused 0
  cma_main 1.2.0 v1.2.0
  echo 35 > daily
  cma_push
  assert_contains "$OUT" "macos=false"
  echo 36 > daily
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=true"
  assert_contains "$OUT" "last green daily run started 36 hours ago"
  # None is known: GitHub answered with no run.
  : > daily
  cma_push
  assert_contains "$OUT" "macos=true"
  assert_contains "$OUT" "last green daily run cannot be read"
}

test_ci_macos_the_age_of_the_daily_run_is_counted_in_hours() {
  command -v jq >/dev/null 2>&1 || skip "jq is not installed"
  local minutes want
  cma_paused 0
  cma_main 1.2.0 v1.2.0
  while read -r minutes want; do
    jq -n --argjson m "$minutes" '{workflow_runs: [{created_at: (now - $m * 60 | floor | todate)}]}' > runs.json
    cma_push
    assert_contains "$OUT" "macos=$want" "a daily run $minutes minutes old"
  done <<'EOT'
2150 false
2170 true
EOT
  echo '{"workflow_runs": []}' > runs.json
  cma_push
  assert_contains "$OUT" "last green daily run cannot be read"
}

# Only a run of every platform can close the issue (red-main.sh), and what mends main may be a mend for macOS.
test_ci_macos_a_push_to_main_keeps_macos_while_main_is_red() {
  cma_paused 0
  cma_main 1.2.0 v1.2.0
  echo 77 > open
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=true"
  assert_contains "$OUT" "red-main issue #77 is open"
}

test_ci_macos_a_push_to_main_keeps_macos_when_it_cannot_tell() {
  cma_paused 0
  cma_main 1.2.0 v1.2.0
  : > gh.fail
  cma_push
  assert_contains "$OUT" "macos=true" "GitHub did not answer"
  assert_contains "$OUT" "issue cannot be asked for"
  rm gh.fail

  git remote set-url origin "$PWD/gone.git"
  cma_push
  assert_contains "$OUT" "macos=true" "origin did not answer"
  assert_contains "$OUT" "tags of origin cannot be read"
  git remote set-url origin "$PWD/origin.git"

  : > scripts/VERSION
  cma_push
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "macos=true" "no version to read"
  assert_contains "$OUT" "declared version cannot be read"
}

test_ci_macos_refuses_a_call_with_the_wrong_number_of_arguments() {
  local args
  for args in "" "pull_request false" "pull_request false main extra"; do
    # shellcheck disable=SC2086 # words on purpose
    cma_run $args
    assert_eq 2 "$RC" "$args"
    assert_contains "$OUT" "usage"
  done
}
