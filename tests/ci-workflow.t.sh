# Tests for .github/workflows/ci.yml itself — specifically, the division of the
# suite into shares on every platform, which is the one thing about the file
# that no CI run can check. A workflow whose shares do not cover the suite runs
# exactly what it was told to and reports green on the part it ran.
#
# That is the empty selection domains/verify/RULES.md refuses ("a narrowing
# that selects nothing is not a pass"), one level above a profile: not a filter
# matching no test, but a share of the suite nobody was asked to run at all.
#
# The shares used to be written into the matrices here, and the tests below
# held each platform's entries to 1/n .. n/n. Their number now follows the work
# the run selected (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches):
# the `scope` job computes both matrices with .github/scripts/ci-matrix.sh,
# whose tests hold every platform to 1/n .. n/n with one n
# (tests/ci-matrix.t.sh). What is left to guard here is that the jobs take
# those matrices and nothing else, and hand each share to the runner as it
# was planned.
# shellcheck shell=bash

# cw_file — this repository's workflow, the subject of every test below.
cw_file() { printf '%s\n' "$JIG_HOME/.github/workflows/ci.yml"; }

# cw_job_block <job> — the lines of one job, from its `  <job>:` line to the
# line before the next job.
cw_job_block() {
  awk -v job="  $1:" '
    $0 == job { f = 1; print; next }
    f && /^  [A-Za-z0-9_-]+:[ ]*$/ { exit }
    f { print }
  ' "$(cw_file)"
}

# cw_has <block> <line> — whether <block> holds <line> exactly, leading
# spaces aside.
cw_has() {
  printf '%s\n' "$1" | sed 's/^ *//' | grep -qxF "$2"
}

# The scope job plans the shares with ci-matrix.sh and publishes both
# matrices and the plan every share reads.
test_ci_workflow_scope_plans_the_shares() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow expressions, matched literally
  cw_has "$block" 'matrix_unix: ${{ steps.plan.outputs.matrix_unix }}' ||
    fail "scope must publish matrix_unix from its plan step"
  # shellcheck disable=SC2016
  cw_has "$block" 'matrix_windows: ${{ steps.plan.outputs.matrix_windows }}' ||
    fail "scope must publish matrix_windows from its plan step"
  # shellcheck disable=SC2016 # a workflow line, matched literally
  assert_contains "$block" '.github/scripts/ci-matrix.sh "$SUITE"' \
    "the plan step must ask ci-matrix.sh for the shares"
  assert_contains "$block" 'name: plan' "scope must upload the plan artifact"
}

# Each test job's matrix is scope's answer, with no key of its own beside it:
# a base key would make GitHub merge entries and run one share per platform.
test_ci_workflow_test_jobs_take_their_matrix_from_scope() {
  local block
  block=$(cw_job_block test)
  # shellcheck disable=SC2016
  cw_has "$block" 'matrix: ${{ fromJSON(needs.scope.outputs.matrix_unix) }}' ||
    fail "the test job's matrix must be scope's matrix_unix, whole"
  block=$(cw_job_block test-windows)
  # shellcheck disable=SC2016
  cw_has "$block" 'matrix: ${{ fromJSON(needs.scope.outputs.matrix_windows) }}' ||
    fail "the test-windows job's matrix must be scope's matrix_windows, whole"
}

# The share reaches the runner as scope named it, through the one script
# that reads the plan, and nothing else decides it.
test_ci_workflow_test_jobs_pass_their_share_and_plan_to_the_runner() {
  local job block
  for job in test test-windows; do
    block=$(cw_job_block "$job")
    # shellcheck disable=SC2016
    cw_has "$block" 'JIG_TEST_SHARD: ${{ matrix.shard }}' ||
      fail "$job must run its own share: JIG_TEST_SHARD: \${{ matrix.shard }}"
    assert_eq 1 "$(printf '%s\n' "$block" | grep -c 'JIG_TEST_SHARD:')" \
      "$job must set JIG_TEST_SHARD once, from the matrix"
    cw_has "$block" 'run: .github/scripts/ci-run-tests.sh' ||
      fail "$job must run the suite through .github/scripts/ci-run-tests.sh"
    assert_contains "$block" 'uses: actions/download-artifact@v8' \
      "$job must download the plan before it runs"
    # shellcheck disable=SC2016 # a workflow expression, matched literally
    assert_contains "$block" 'path: ${{ runner.temp }}/report/report.tsv' \
      "$job must keep its report: the nightly reports are the next plan's durations"
  done
}

# A hand-written denominator next to the share would be a second copy of the
# count that can disagree with the matrix.
test_ci_workflow_writes_no_share_count_by_hand() {
  local literal
  literal=$(grep -n 'matrix\.shard *}}/' "$(cw_file)" || true)
  assert_eq "" "$literal" "the share is <i>/<n> as scope wrote it; nothing appends a denominator"
}

# The suite a run tested is in each test job's name: ci-reuse.sh reads it to
# tell a run of the whole suite from a run of part of it.
test_ci_workflow_test_job_names_carry_the_suite() {
  # shellcheck disable=SC2016
  cw_has "$(cw_job_block test)" 'name: ${{ matrix.os }} ${{ matrix.shard }} (${{ needs.scope.outputs.suite }})' ||
    fail "the test job's name must end in (\${{ needs.scope.outputs.suite }})"
  # shellcheck disable=SC2016
  cw_has "$(cw_job_block test-windows)" 'name: windows-latest (Git Bash) ${{ matrix.shard }} (${{ needs.scope.outputs.suite }})' ||
    fail "the test-windows job's name must end in (\${{ needs.scope.outputs.suite }})"
}

# Only a run whose proof is the whole suite releases: scope's `whole`, which
# is true for a run of the whole suite, a reuse of a pull request's run of it
# and a narrow run on top of one. Not `suite`: a narrow run may test only the
# difference and still be whole.
test_ci_workflow_release_needs_the_whole_suite() {
  local block
  block=$(cw_job_block release)
  # shellcheck disable=SC2016
  assert_contains "$block" "needs.scope.outputs.whole == 'true'" \
    "release must tag only after a run whose proof is the whole suite"
  assert_not_contains "$block" "outputs.suite" \
    "release must read scope's whole, not its suite"
  # A job no runner took is `cancelled`, which neither !cancelled() nor !failure() sees.
  assert_contains "$block" "!contains(needs.*.result, 'cancelled')" \
    "release must not tag after a run in which GitHub cancelled a job it waits for"
  # A release pull request is the one pull request that runs `ts` on every platform; a whole run that
  # planned Linux alone must not tag.
  assert_contains "$block" "needs.scope.outputs.ts_platforms == 'all'" \
    "release must tag only after a run whose TypeScript suite ran on every platform"
  # shellcheck disable=SC2016
  assert_contains "$(cw_job_block scope)" 'whole: ${{ steps.scope.outputs.whole }}' \
    "scope must publish whole"
}

# A pull request's run records the merge it tested, for the push that merges
# it (ci-reuse.sh reads the file back from the `plan` artifact).
test_ci_workflow_scope_records_the_tree_a_pull_request_tested() {
  local block
  block=$(cw_job_block scope)
  assert_contains "$block" "git rev-parse --verify --quiet 'HEAD^2'" "scope must read the head parent"
  assert_contains "$block" "git rev-parse --verify --quiet 'HEAD^{tree}'" "scope must read the tested tree"
  # shellcheck disable=SC2016
  assert_contains "$block" "'base=%s\\nhead=%s\\ntree=%s\\n' \"\$pr_base\" \"\$pr_head\" \"\$pr_tree\" > \"\$plan/tested\"" \
    "scope must write base, head and tree to the tested file of the plan"
  # Only a pull request writes it, and only when both parents resolved.
  printf '%s\n' "$block" | awk '
    /if \[ "\$EVENT" = pull_request \]; then/ { inpr = 1 }
    inpr && /plan\/tested/ { found = 1 }
    END { exit !found }
  ' || fail "the tested file must be written inside the pull_request branch"
  # shellcheck disable=SC2016
  assert_contains "$block" 'if [ -n "$pr_base" ] && [ -n "$pr_head" ] && [ -n "$pr_tree" ]; then' \
    "the tested file needs both parents and the tree"
}

# On `narrow <commit>` scope measures from that commit; what the outputs are
# is decided by .github/scripts/ci-outputs.sh (tests/ci-outputs.t.sh holds the
# rules), and written once, after the decisions, from its answer.
test_ci_workflow_scope_handles_a_narrow_answer() {
  local block
  block=$(cw_job_block scope)
  assert_contains "$block" 'narrow*)' "scope must handle the narrow answer of ci-reuse.sh"
  # shellcheck disable=SC2016
  assert_contains "$block" '.github/scripts/ci-scope.sh "$nbase"' "scope must measure a narrow push from its commit"
  # shellcheck disable=SC2016
  assert_contains "$block" '.github/scripts/ci-outputs.sh "$line" "$reuse" "$nline"' \
    "scope must decide its outputs in ci-outputs.sh"
  # shellcheck disable=SC2016
  assert_contains "$block" '>> "$GITHUB_OUTPUT"' "scope writes its outputs"
  # No output of the decision is written by the workflow itself.
  assert_not_contains "$block" 'echo "suite=' "the suite is ci-outputs.sh's to decide"
  assert_not_contains "$block" 'echo "whole=' "whole is ci-outputs.sh's to decide"
  # shellcheck disable=SC2016
  [ "$(printf '%s\n' "$block" | grep -c 'ci-outputs.sh "\$line"')" -eq 1 ] || fail "ci-outputs.sh must be asked once"
  # The outputs are written after the narrow measurement, and the shares are
  # planned from the final suite (step order: scope, then plan).
  printf '%s\n' "$block" | awk '
    /nbase=/ { n = NR }
    /ci-outputs.sh "\$line"/ { w = NR }
    END { exit !(n && w && n < w) }
  ' || fail "outputs must be decided after the narrow measurement"
}

# A push is measured from the base .github/scripts/ci-green-base.sh names, read
# from the unfiltered list of runs. The `status=success` list lagged behind a
# run that had just ended (run 44170402355), so the inline question is gone.
test_ci_workflow_scope_measures_a_push_with_ci_green_base() {
  local block
  block=$(cw_job_block scope)
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-green-base.sh' ||
    fail "the scope job must take a push's base from .github/scripts/ci-green-base.sh"
  # shellcheck disable=SC2016 # shell variables in a workflow, matched literally
  if printf '%s\n' "$block" | grep -qF -- '-f branch="$BRANCH" -f status=success'; then
    fail "the scope job must not ask for a branch's last successful run by status=success: that list lags behind a run that just ended"
  fi
}

# A pull request's run checks out the pull request merged into its base as the
# base is now. Measured from the event's base.sha — where the branch started —
# every commit that landed on the base since counts as the pull request's own:
# #394, two spec files, ran the full suite because main had changed
# scripts/lib/config.sh meanwhile. Both scope scripts take the merge commit's
# first parent instead, and nothing in the scope job reads base.sha.
test_ci_workflow_scope_measures_a_pull_request_from_its_merge_parent() {
  local block
  block=$(cw_job_block scope)
  printf '%s\n' "$block" | grep -qF "git rev-parse --verify --quiet 'HEAD^1'" ||
    fail "the scope job must take a pull request's base as the merge commit's first parent (HEAD^1)"
  # shellcheck disable=SC2016 # shell variables in a workflow, matched literally
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-scope.sh "$pr_base"' ||
    fail "the scope job must pass the merge parent to ci-scope.sh"
  if printf '%s\n' "$block" | grep -qF 'pull_request.base.sha'; then
    fail "the scope job must not read github.event.pull_request.base.sha: it is where the branch started, not what it merges into"
  fi
}

# An epic branch's first push has no successful run to measure from, and an
# empty base ran the whole suite on every platform for a branch that differed
# from main by spec files alone (nineteen jobs held the organisation's whole
# concurrent-job limit and the other runs queued behind them). ci-push-base.sh picks the base (its
# tests, tests/ci-push-base.t.sh, run it on real histories); what is left to
# guard here is that the scope job asks it and acts on each of its answers.
test_ci_workflow_push_scope_follows_ci_push_base() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # shell variables in a workflow, matched literally
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-push-base.sh "$BRANCH" "$green"' ||
    fail "a push must ask ci-push-base.sh for its base"
  # shellcheck disable=SC2016
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-scope.sh "$push_base"' ||
    fail "a push must measure its scope from push_base"
  printf '%s\n' "$block" | grep -qF 'line="light (epic holds nothing beyond its base' ||
    fail "an epic holding nothing beyond its base must be light"
  if printf '%s\n' "$block" | grep -qF 'origin/main'; then
    fail "the base is ci-push-base.sh's to compute, not the workflow's"
  fi
}

# The Windows decision is ci-windows.sh's (tests/ci-windows.t.sh holds the
# rules): the scope job asks it with the event, the branch and the pull
# request's base (a pull request that changes JIG_VERSION runs Windows), and
# does not decide by event or by diff in the workflow.
test_ci_workflow_windows_is_decided_by_ci_windows_sh_from_the_event() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-windows.sh "$EVENT" "$BRANCH" "$pr_base"' ||
    fail "the scope job must ask ci-windows.sh with the event, the branch and the base"
  if printf '%s\n' "$block" | grep -qF 'ci-windows-scope'; then
    fail "ci-windows-scope.sh is gone: no pull request asks for Windows by its diff"
  fi
  if printf '%s\n' "$block" | grep -qF 'win="skip'; then
    fail "the skip decision lives in ci-windows.sh, not in the workflow"
  fi
}

# The plan step gives ci-matrix.sh the event and scope's Windows decision: a
# pull request's whole suite is Linux only unless the pull request runs every
# platform, and that rule is the script's.
test_ci_workflow_plan_passes_the_event_to_ci_matrix() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016
  printf '%s\n' "$block" | grep -qF '.github/scripts/ci-matrix.sh "$SUITE" "$plan/filters" "$plan/durations" "$EVENT" "$WINDOWS" "$MACOS"' ||
    fail "the plan step must pass the event, the Windows and the macOS decision to ci-matrix.sh"
  # shellcheck disable=SC2016
  printf '%s\n' "$block" | grep -qF 'WINDOWS: ${{ steps.scope.outputs.windows }}' ||
    fail "the plan step must read scope's windows output"
  # shellcheck disable=SC2016
  printf '%s\n' "$block" | grep -qF 'EVENT: ${{ github.event_name }}' ||
    fail "the plan step must read github.event_name"
}

# ci-ok needs the branch to hold Windows to every run but a pull request and an
# epic push (the only ones ci-windows.sh skips).
test_ci_workflow_ci_ok_is_told_the_ref() {
  # shellcheck disable=SC2016
  cw_has "$(cw_job_block ci-ok)" 'REF_NAME: ${{ github.ref_name }}' ||
    fail "ci-ok must pass github.ref_name to ci-ok.sh"
}

# Off main the matrices are held to a few shares at a time, so one run cannot
# take the organisation's whole concurrent-job limit; main (push and nightly) is not
# held back (adr-20261016-the-suite-runs-in-shares-on-every-platform).
test_ci_workflow_matrices_are_limited_off_main_and_free_on_main() {
  # shellcheck disable=SC2016
  cw_has "$(cw_job_block test)" "max-parallel: \${{ github.ref == 'refs/heads/main' && 20 || 6 }}" ||
    fail "test must run at most 6 shares at a time off main, and at least all of them on main"
  # shellcheck disable=SC2016
  cw_has "$(cw_job_block test-windows)" "max-parallel: \${{ github.ref == 'refs/heads/main' && 20 || 5 }}" ||
    fail "test-windows must run at most 5 shares at a time off main, and at least all of them on main"
  # The main limit must stay above every ceiling ci-matrix.sh has (4 Linux, 1 macOS, 3 Windows).
  # shellcheck disable=SC2016
  [ "$(grep -c "max-parallel: \${{ github.ref == 'refs/heads/main' && 20 ||" "$(cw_file)")" -eq 3 ] ||
    fail "the three matrix jobs of shares (test, test-windows, ts) must carry the limit"
}

# A pull request into an untested base is light (ci-untested-base.sh): the
# base reaches the script through env, never interpolated into the script.
test_ci_workflow_scope_asks_ci_untested_base_with_the_base_ref_from_env() {
  local block run_part
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016
  cw_has "$block" 'BASE_REF: ${{ github.base_ref }}' || fail "scope must pass github.base_ref through env"
  # shellcheck disable=SC2016
  assert_contains "$block" '.github/scripts/ci-untested-base.sh "$EVENT" "$BASE_REF"' \
    "scope must ask ci-untested-base.sh about the event and base"
  [ "$(printf '%s\n' "$block" | grep -c 'github\.base_ref')" -eq 1 ] ||
    fail "github.base_ref must appear once, in env, and not in the run script"
  # A skip answer is light and never reaches ci-scope.sh.
  # shellcheck disable=SC2016 # a workflow line, matched literally
  assert_contains "$block" 'skip*) line="light ${untested#skip }" ;;' "a skip answer must be a light scope"
  # shellcheck disable=SC2016 # an awk program, not a shell expansion
  run_part=$(printf '%s\n' "$block" | awk '/untested=\$\(/ { f = 1 } f && /ci-scope.sh/ { print NR ": " $0; exit }')
  # shellcheck disable=SC2016 # a workflow line, matched literally
  assert_contains "$run_part" 'ci-scope.sh "$pr_base"' "ci-scope.sh stays the answer for any other base"
}

# A manual dispatch has a concurrency group of its own, so a push to the same
# branch cannot cancel it; every other event keeps ci-<ref>.
test_ci_workflow_a_dispatch_run_has_its_own_concurrency_group() {
  local group
  group=$(awk '/^concurrency:/ { f = 1; next } f && /^  group:/ { print; exit }' "$(cw_file)")
  assert_contains "$group" "github.event_name == 'workflow_dispatch'" "the group must tell a dispatch apart"
  assert_contains "$group" "format('ci-dispatch-{0}', github.run_id)" "a dispatch must be grouped by its run"
  assert_contains "$group" "format('ci-{0}', github.ref)" "every other event must keep ci-<ref>"
}

# The jobs that run the next/ts tests pin Node, so a red run means code and not the runner
# image: next-ts fails without Node at its engines floor. The Node pin is read from
# next/ts/package.json, so it cannot drift from the floor engines promises. No step of these
# jobs sets up the removed Go pilot (next/go).
test_ci_workflow_test_jobs_pin_node_for_next_ts() {
  local floor job block
  floor=$(sed -n 's/.*"node"[[:space:]]*:[[:space:]]*">=\([0-9][0-9.]*\)".*/\1/p' "$JIG_HOME/next/ts/package.json" | head -n 1)
  [ -n "$floor" ] || fail "next/ts/package.json must declare engines.node as \">=X.Y\""
  for job in test test-windows; do
    block=$(cw_job_block "$job")
    assert_contains "$block" 'uses: actions/setup-node@v7' "$job must set up Node"
    cw_has "$block" "node-version: '$floor'" ||
      fail "$job must pin Node to the engines floor of next/ts ($floor)"
    ! printf '%s\n' "$block" | grep -qF 'next/go' || fail "$job must not mention next/go: the Go pilot is removed"
  done
}

# A manual dispatch's `tests` input: empty by default (the branch's default: an epic's own suites,
# else everything), `all` the whole suite, anything else the filters. It reaches the scope script
# through env, never interpolated into it, and the filters go to the plan.
test_ci_workflow_a_dispatch_input_selects_tests() {
  local block
  awk '/^  workflow_dispatch:/ { f = 1; next } f && /^  [a-z_]+:/ { exit } f { print }' "$(cw_file)" \
    > "$JIG_TEST_TMP/dispatch"
  cw_has "$(cat "$JIG_TEST_TMP/dispatch")" "default: ''" || fail "the tests input must default to empty"
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow lines, matched literally
  cw_has "$block" 'DISPATCH_TESTS: ${{ inputs.tests }}' || fail "scope must read the input through env"
  [ "$(printf '%s\n' "$block" | grep -c 'inputs\.tests')" -eq 1 ] ||
    fail "inputs.tests must appear once, in env, and not in the run script"
  # shellcheck disable=SC2016
  assert_contains "$block" 'all) line="full ($EVENT runs everything)" ;;' "all must stay the whole suite"
  # shellcheck disable=SC2016
  assert_contains "$block" 'for f in $tests; do printf' "the tests' words must become the filters"
}

# A push to an epic, and a dispatch on one with an empty input, ask ci-epic-tests.sh for the epic's
# own suites; main is never asked (its scope is ci-scope.sh's and ci-reuse.sh's, unchanged).
test_ci_workflow_an_epic_runs_its_own_suites() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016
  assert_contains "$block" '.github/scripts/ci-epic-tests.sh "$BRANCH"' "scope must ask ci-epic-tests.sh"
  # shellcheck disable=SC2016
  assert_contains "$block" 'push:*:full* | push:*:selected* | workflow_dispatch::*)' \
    "only a tested push and a dispatch without tests ask for the epic's suites"
}

# The OS-adapter unit tests of next/ts run on every run, a light one included
# (adr-20261130, amendment "`os-adapters` runs on macOS and Windows where the OS layer can differ"): Linux always, macOS and Windows unless a pull request
# that is not a release leaves the OS layer alone. Which OSes is scope's answer
# (.github/scripts/ci-os-adapters.sh, whose tests hold the rule): the job reads it, carries no list of
# its own, and has no `if:` that could skip it; `needs: scope` only hands it the matrix, and a failed
# scope fails `ci-ok` anyway. `ci-ok` waits for it and is told the answer.
test_ci_workflow_os_adapters_takes_its_platforms_from_scope_and_is_never_decided_away() {
  local block
  block=$(cw_job_block os-adapters)
  [ -n "$block" ] || fail "ci.yml has no os-adapters job"
  # shellcheck disable=SC2016 # workflow expressions, matched literally
  {
    cw_has "$block" 'name: os-adapters (${{ matrix.os }})' || fail "os-adapters must be named after its OS"
    cw_has "$block" 'runs-on: ${{ matrix.os }}' || fail "os-adapters must run on the matrix's OS"
    cw_has "$block" 'matrix: ${{ fromJSON(needs.scope.outputs.matrix_os_adapters) }}' ||
      fail "os-adapters must take its matrix from scope's matrix_os_adapters"
  }
  cw_has "$block" 'needs: scope' || fail "os-adapters must need scope, whose answer is its matrix"
  ! printf '%s\n' "$block" | grep -v '^ *#' | grep -qE 'macos-latest|windows-latest|ubuntu-latest' ||
    fail "os-adapters must not list its platforms: they are ci-os-adapters.sh's"
  cw_has "$block" 'fail-fast: false' || fail "os-adapters must report every OS"
  cw_has "$block" 'timeout-minutes: 15' || fail "os-adapters must end an abandoned runner request after 15 minutes"
  cw_has "$block" 'shell: bash' || fail "os-adapters must run under Git Bash on Windows"
  cw_has "$block" "node-version: '24.15'" || fail "os-adapters must pin Node to 24.15"
  cw_has "$block" 'working-directory: next/ts' || fail "os-adapters must run in next/ts"
  cw_has "$block" 'run: npm ci' || fail "os-adapters must install with npm ci"
  cw_has "$block" 'run: npm run test:os' || fail "os-adapters must run npm run test:os"
  ! printf '%s\n' "$block" | grep -qE '^ *(if|max-parallel):' ||
    fail "os-adapters must not carry an if: that could skip it or hold its legs back"
  cw_has "$(cw_job_block ci-ok)" 'needs: [scope, knowledge, test, test-windows, smoke-windows, changelog, epic-pr, os-adapters, ts-other-os, ts, ts-checks, rollback]' ||
    fail "ci-ok must wait for os-adapters"
}

# The test files a pull request adds or changes run on macOS and Windows in `ts-other-os`
# (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows). Which platforms, and which
# files, is scope's answer (.github/scripts/ci-ts-other-os.sh, whose tests hold the rule): the job reads both and
# carries no list of its own. It has no `if:` on purpose: a skipped matrix job reports under its unexpanded name,
# and a release pull request's run, which main reuses (ci-reuse.sh), would always hold one. Its steps are
# `ts`'s, minus the shares, the durations and the artifacts.
test_ci_workflow_ts_other_os_takes_its_matrix_and_files_from_scope_and_is_never_decided_away() {
  local block
  block=$(cw_job_block ts-other-os)
  [ -n "$block" ] || fail "ci.yml has no ts-other-os job"
  # shellcheck disable=SC2016 # workflow expressions, matched literally
  {
    cw_has "$block" 'name: ts-other-os (${{ matrix.os }})' || fail "ts-other-os must be named after its OS"
    cw_has "$block" 'runs-on: ${{ matrix.os }}' || fail "ts-other-os must run on the matrix's OS"
    cw_has "$block" 'matrix: ${{ fromJSON(needs.scope.outputs.matrix_ts_other_os) }}' ||
      fail "ts-other-os must take its matrix from scope's matrix_ts_other_os"
    cw_has "$block" 'TESTS: ${{ needs.scope.outputs.ts_other_os_tests }}' ||
      fail "ts-other-os must take its files from scope's ts_other_os_tests"
  }
  cw_has "$block" 'needs: scope' || fail "ts-other-os must need scope, whose answer is its matrix"
  ! printf '%s\n' "$block" | grep -v '^ *#' | grep -qE 'macos-latest|windows-latest|ubuntu-latest' ||
    fail "ts-other-os must not list its platforms: they are ci-ts-other-os.sh's"
  cw_has "$block" 'fail-fast: false' || fail "ts-other-os must report every OS"
  cw_has "$block" 'timeout-minutes: 30' || fail "ts-other-os must end an abandoned run after 30 minutes"
  cw_has "$block" 'shell: bash' || fail "ts-other-os must run under Git Bash on Windows"
  # An `if:` of the job itself is two spaces and a key deep; the steps' are deeper.
  ! printf '%s\n' "$block" | grep -qE '^    (if|max-parallel):' ||
    fail "ts-other-os must not carry an if: on the job that could skip it"
}

test_ci_workflow_ts_other_os_legs_run_the_files_and_say_so_when_there_are_none() {
  local block job
  block=$(cw_job_block ts-other-os)
  job=$(printf '%s\n' "$block" | grep -v '^ *#')
  # shellcheck disable=SC2016 # workflow lines, matched literally
  {
    cw_has "$job" "if: needs.scope.outputs.ts_other_os == 'none'" || fail "ts-other-os needs a step that says there is nothing to run"
    assert_contains "$job" "nothing to run" "the leg with nothing to run must say so"
    assert_contains "$job" '+refs/tags/v0.51.2:refs/tags/v0.51.2' "ts-other-os must fetch the rollback baseline"
    cw_has "$job" "node-version: '24.15'" || fail "ts-other-os must pin Node to 24.15"
    cw_has "$job" 'run: npm ci --ignore-scripts' || fail "ts-other-os must install with npm ci --ignore-scripts"
    assert_contains "$job" 'Set-MpPreference -DisableRealtimeMonitoring' "ts-other-os must pause Defender on Windows"
    assert_contains "$job" 'node tools/test.ts $TESTS' "ts-other-os must run exactly the listed files"
    # Every step that needs a checkout and node is held back by the answer.
    [ "$(printf '%s\n' "$job" | grep -c "if: needs.scope.outputs.ts_other_os != 'none'")" -ge 5 ] ||
      fail "the steps that run the tests must each run for every answer but none, windows alone included"
  }
  # tools/test.ts without files runs the whole suite: an empty list must fail, before the call.
  # shellcheck disable=SC2016 # workflow text, matched literally
  assert_contains "$job" 'if [ -z "$TESTS" ]; then' "an empty list of files must be refused"
  assert_contains "$job" 'exit 1' "an empty list of files must fail the leg"
  # shellcheck disable=SC2016 # workflow text, matched literally
  [ "$(printf '%s\n' "$job" | grep -n 'if \[ -z "\$TESTS" \]' | cut -d: -f1)" -lt "$(printf '%s\n' "$job" | grep -n 'node tools/test.ts' | cut -d: -f1)" ] ||
    fail "the empty list must be refused before the tests are run"
  ! printf '%s\n' "$job" | grep -qE 'upload-artifact|--durations' ||
    fail "ts-other-os keeps no durations and uploads no artifact: ts-durations-* belong to ts"
}

# scope asks ci-ts-other-os.sh once, after os-adapters, with the event, `full` out of ci-outputs.sh's answer, the
# Windows answer and the pull request's base, and publishes its three outputs. There is no `|| fallback`: a
# script that cannot tell must fail scope. ci-ok is told the answer and the list.
test_ci_workflow_scope_plans_ts_other_os_with_ci_ts_other_os_and_ci_ok_is_told() {
  local block
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow lines, matched literally
  {
    cw_has "$block" 'ts_other_os: ${{ steps.scope.outputs.ts_other_os }}' || fail "scope must publish ts_other_os from the scope step"
    cw_has "$block" 'ts_other_os_tests: ${{ steps.scope.outputs.ts_other_os_tests }}' || fail "scope must publish ts_other_os_tests from the scope step"
    cw_has "$block" 'matrix_ts_other_os: ${{ steps.scope.outputs.matrix_ts_other_os }}' || fail "scope must publish matrix_ts_other_os from the scope step"
    cw_has "$block" '.github/scripts/ci-ts-other-os.sh "$EVENT" "$full_answer" "$windows_answer" "$macos_answer" "$pr_base" >> "$GITHUB_OUTPUT"' ||
      fail "the scope step must ask ci-ts-other-os.sh with the event, full, the Windows and macOS answers and the pull request's base, and no fallback"
    assert_contains "$block" "sed -n 's/^full=//p'" "scope must take full from the outputs it just decided"
    cw_has "$(cw_job_block ci-ok)" 'TS_OTHER_OS: ${{ needs.scope.outputs.ts_other_os }}' || fail "ci-ok must pass scope's ts_other_os to ci-ok.sh"
    cw_has "$(cw_job_block ci-ok)" 'TS_OTHER_OS_TESTS: ${{ needs.scope.outputs.ts_other_os_tests }}' || fail "ci-ok must pass scope's ts_other_os_tests to ci-ok.sh"
  }
  [ "$(printf '%s\n' "$block" | grep -v '^ *#' | grep -c 'ci-ts-other-os.sh')" = 1 ] || fail "scope must call ci-ts-other-os.sh once"
}

# One answer for every job with a macOS leg (.github/scripts/ci-macos.sh, whose tests hold the rule): asked once, in
# the step that decides Windows and before the four scripts that take it, so that a light run is asked about too; a
# script that failed means macOS runs. `ci-ok` is told it, with the shares of the shell suite.
test_ci_workflow_scope_asks_once_whether_the_run_takes_macos() {
  local block ask use
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow lines, matched literally
  {
    cw_has "$block" 'macos: ${{ steps.scope.outputs.macos }}' || fail "scope must publish macos from the scope step"
    cw_has "$block" 'mac=$(.github/scripts/ci-macos.sh "$EVENT" "$windows_answer" "$BRANCH") || mac="macos=true"' ||
      fail "scope must ask ci-macos.sh with the event, the Windows answer and the branch, and keep macOS when it fails"
    cw_has "$(cw_job_block ci-ok)" 'MACOS: ${{ needs.scope.outputs.macos }}' || fail "ci-ok must pass scope's macos to ci-ok.sh"
    cw_has "$(cw_job_block ci-ok)" 'MATRIX_UNIX: ${{ needs.scope.outputs.matrix_unix }}' || fail "ci-ok must pass the shell suite's shares to ci-ok.sh"
  }
  assert_contains "$(cw_job_block release)" "needs.scope.outputs.macos == 'true'" "only a run with macOS may tag a release"
  block=$(printf '%s\n' "$block" | grep -v '^ *#')
  [ "$(printf '%s\n' "$block" | grep -c 'ci-macos.sh')" = 1 ] || fail "scope must call ci-macos.sh once"
  ask=$(printf '%s\n' "$block" | grep -n 'ci-macos.sh' | cut -d: -f1)
  use=$(printf '%s\n' "$block" | grep -n 'ci-os-adapters.sh' | cut -d: -f1)
  [ "$ask" -lt "$use" ] || fail "ci-macos.sh must be asked before the scripts that take its answer"
}

# scope asks ci-os-adapters.sh once, in the step that decides Windows, with the event, the Windows answer it
# just decided and the pull request's base, and publishes the two outputs; ci-ok is told the answer, and
# checks out two commits so that HEAD^1, the pull request's base, is there to diff against.
test_ci_workflow_scope_plans_the_os_adapters_platforms_with_ci_os_adapters() {
  local block call win_call
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow lines, matched literally
  {
    cw_has "$block" 'os_adapters_platforms: ${{ steps.scope.outputs.os_adapters_platforms }}' || fail "scope must publish os_adapters_platforms from the scope step"
    cw_has "$block" 'matrix_os_adapters: ${{ steps.scope.outputs.matrix_os_adapters }}' || fail "scope must publish matrix_os_adapters from the scope step"
    cw_has "$block" '.github/scripts/ci-os-adapters.sh "$EVENT" "$windows_answer" "$macos_answer" "$pr_base" >> "$GITHUB_OUTPUT"' ||
      fail "the scope step must ask ci-os-adapters.sh with the event, the Windows and macOS answers and the pull request's base"
    cw_has "$block" 'windows_answer=false' || fail "scope must keep a Windows answer of false for ci-os-adapters.sh"
    cw_has "$block" 'windows_answer=true' || fail "scope must keep a Windows answer of true for ci-os-adapters.sh"
  }
  [ "$(printf '%s\n' "$block" | grep -v '^ *#' | grep -c 'ci-os-adapters.sh')" = 1 ] || fail "scope must call ci-os-adapters.sh once"
  call=$(printf '%s\n' "$block" | awk '/^ *\.github\/scripts\/ci-os-adapters\.sh / { print NR; exit }')
  win_call=$(printf '%s\n' "$block" | awk '/ci-windows\.sh "\$EVENT"/ { print NR; exit }')
  if [ -z "$call" ] || [ -z "$win_call" ]; then
    fail "cannot find the ci-os-adapters.sh or the ci-windows.sh call in scope"
  fi
  [ "$call" -gt "$win_call" ] || fail "ci-os-adapters.sh must run after the Windows decision, whose answer it takes"
  # shellcheck disable=SC2016 # workflow lines, matched literally
  cw_has "$(cw_job_block ci-ok)" 'OS_ADAPTERS_PLATFORMS: ${{ needs.scope.outputs.os_adapters_platforms }}' ||
    fail "ci-ok must pass scope's os_adapters_platforms to ci-ok.sh"
  cw_has "$(cw_job_block ci-ok)" 'fetch-depth: 2' ||
    fail "ci-ok must check out two commits: ci-ok.sh diffs HEAD^1 against HEAD"
}

# The TypeScript suite runs in shares of its own job
# (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own). Which platforms and shares is
# scope's answer (.github/scripts/ci-ts-matrix.sh, whose tests hold the share lists and the macOS-first
# order): the job reads it, and carries no list of its own that could disagree with it. Every share is
# handed to node's --test-shard through tools/test.ts.
test_ci_workflow_ts_takes_its_matrix_from_scope_and_runs_its_share() {
  local block
  block=$(cw_job_block ts)
  [ -n "$block" ] || fail "ci.yml has no ts job"
  # shellcheck disable=SC2016 # workflow lines, matched literally
  cw_has "$block" 'matrix: ${{ fromJSON(needs.scope.outputs.matrix_ts) }}' || fail "ts must take its matrix from scope's matrix_ts"
  ! printf '%s\n' "$block" | grep -qE '^ *include:|^ *- \{ os:' ||
    fail "ts must not list its shares: they are ci-ts-matrix.sh's"
  cw_has "$block" 'fail-fast: false' || fail "ts must report every share"
  # shellcheck disable=SC2016 # workflow lines, matched literally
  cw_has "$block" "max-parallel: \${{ github.ref == 'refs/heads/main' && 20 || 8 }}" ||
    fail "ts must hold its shares off main, as test and test-windows do, for the organisation's concurrent-job limit"
  # shellcheck disable=SC2016
  cw_has "$block" 'SHARD: ${{ matrix.shard }}' || fail "ts must take its share from the matrix"
  # shellcheck disable=SC2016
  cw_has "$block" 'run: node tools/test.ts --shard "$SHARD" --durations "$RUNNER_TEMP/ts-durations.tsv"' || fail "ts must run its share through tools/test.ts"
  cw_has "$block" 'shell: bash' || fail "ts must run under Git Bash on Windows, as the suite always did"
}

# scope plans the platforms of `ts` through ci-ts-matrix.sh with the event and its Windows and macOS decisions,
# once and after the suite's own case, so that every branch of that case (a light run and a reuse run,
# whose `ts` is skipped, included) publishes a valid matrix_ts; ci-ok is told the answer to hold it to the rule.
test_ci_workflow_scope_plans_the_typescript_platforms_with_ci_ts_matrix() {
  local block call esac_line
  block=$(cw_job_block scope)
  # shellcheck disable=SC2016 # workflow lines, matched literally
  {
    cw_has "$block" 'ts_platforms: ${{ steps.plan.outputs.ts_platforms }}' || fail "scope must publish ts_platforms from the plan step"
    cw_has "$block" 'matrix_ts: ${{ steps.plan.outputs.matrix_ts }}' || fail "scope must publish matrix_ts from the plan step"
    cw_has "$block" '.github/scripts/ci-ts-matrix.sh "$EVENT" "$WINDOWS" "$MACOS" >> "$GITHUB_OUTPUT"' ||
      fail "the plan step must ask ci-ts-matrix.sh with the event, the Windows and the macOS decision"
    cw_has "$(cw_job_block ci-ok)" 'TS_PLATFORMS: ${{ needs.scope.outputs.ts_platforms }}' ||
      fail "ci-ok must pass scope's ts_platforms to ci-ok.sh"
    cw_has "$(cw_job_block red-main)" 'TS_PLATFORMS: ${{ needs.scope.outputs.ts_platforms }}' ||
      fail "red-main must pass scope's ts_platforms to red-main.sh, or a green run never closes the issue"
    cw_has "$(printf '%s\n' "$block" | sed -n '/^ *- name: Plan the shares/,/^ *run:/p')" 'MACOS: ${{ steps.scope.outputs.macos }}' ||
      fail "the plan step must read scope's macOS decision"
  }
  [ "$(printf '%s\n' "$block" | grep -v '^ *#' | grep -c 'ci-ts-matrix.sh')" = 1 ] || fail "the plan step must call ci-ts-matrix.sh once"
  call=$(printf '%s\n' "$block" | awk '/^ *\.github\/scripts\/ci-ts-matrix\.sh / { print NR; exit }')
  esac_line=$(printf '%s\n' "$block" | awk '/^ *case "\$SUITE" in/ { f = 1 } f && /^ *esac$/ { print NR; exit }')
  if [ -z "$call" ] || [ -z "$esac_line" ]; then
    fail "cannot find the ci-ts-matrix.sh call or the end of the suite case in scope"
  fi
  [ "$call" -gt "$esac_line" ] || fail "ci-ts-matrix.sh must run after the esac of the suite case, on every branch of it"
}

# ts, ts-checks and rollback pin Node to the engines floor, as test does; the
# shares and the rollback proof read the rollback baseline tag; ci-ok and
# release wait for all three; the bash suite skips the one test that ran the
# TypeScript suite whole, so no platform runs it twice.
test_ci_workflow_typescript_jobs_are_pinned_awaited_and_not_doubled() {
  local floor job block
  floor=$(sed -n 's/.*"node"[[:space:]]*:[[:space:]]*">=\([0-9][0-9.]*\)".*/\1/p' "$JIG_HOME/next/ts/package.json" | head -n 1)
  for job in ts ts-checks rollback; do
    block=$(cw_job_block "$job")
    [ -n "$block" ] || fail "ci.yml has no $job job"
    cw_has "$block" "node-version: '$floor'" || fail "$job must pin Node to the engines floor of next/ts ($floor)"
    cw_has "$block" 'run: npm ci --ignore-scripts' || fail "$job must install with npm ci --ignore-scripts"
  done
  for job in ts rollback; do
    assert_contains "$(cw_job_block "$job")" '+refs/tags/v0.51.2:refs/tags/v0.51.2' "$job must fetch the rollback baseline"
  done
  cw_has "$(cw_job_block rollback)" 'os: [ubuntu-latest, windows-latest]' || fail "rollback must run on Linux and Windows"
  cw_has "$(cw_job_block rollback)" 'run: node tools/test.ts "rollback/*.test.ts"' || fail "rollback must run next/ts/rollback"
  block=$(cw_job_block ts-checks)
  for job in typecheck check-schemas bundle check-deps; do
    cw_has "$block" "npm run $job" || fail "ts-checks must run npm run $job"
  done
  cw_has "$(cw_job_block release)" 'needs: [scope, test, test-windows, smoke-windows, os-adapters, ts, ts-checks, rollback]' ||
    fail "release must wait for the TypeScript jobs and the OS layer's"
  cw_has "$(cw_job_block test)" 'JIG_TEST_SKIP: next-ts::test_next_ts_checks_pass' ||
    fail "test must skip the TypeScript suite run as one test"
  cw_has "$(cw_job_block test-windows)" 'JIG_TEST_SKIP: repo-knowledge::test_real_repository_knowledge_passes_with_no_failures,next-ts::test_next_ts_checks_pass' ||
    fail "test-windows must skip the TypeScript suite run as one test"
}

# cw_step <job> <name> — the lines of the step called <name> in <job>: from its
# `      - name: <name>` line to the line before the next step.
cw_step() {
  cw_job_block "$1" | awk -v want="      - name: $2" '
    $0 == want { f = 1; print; next }
    f && /^      - / { exit }
    f { print }
  '
}

# Homebrew has no shellcheck bottle for macOS on Intel, where a pull request's macOS share runs
# (ci-matrix.sh, CM_PR_MACOS): `brew install` compiled it for over 21 minutes (run 51146282153). An
# Intel runner takes the released binary, pinned and checked against its sum before it is unpacked.
test_ci_workflow_an_intel_mac_never_builds_shellcheck_from_source() {
  local brew binary sum unpack
  brew=$(cw_step test "Install shellcheck (the macOS image has none)")
  cw_has "$brew" "if: runner.os == 'macOS' && runner.arch != 'X64'" || fail "brew must not run on an Intel Mac"
  cw_has "$brew" 'run: brew install shellcheck' || fail "an arm64 Mac must still get shellcheck from brew"
  binary=$(cw_step test "Install shellcheck on an Intel Mac (Homebrew has no bottle)")
  cw_has "$binary" "if: runner.os == 'macOS' && runner.arch == 'X64'" || fail "an Intel Mac must take the released binary"
  ! printf '%s\n' "$binary" | grep -v '^ *#' | grep -E '(^|[^A-Za-z])brew ' >/dev/null ||
    fail "an Intel Mac must not install through brew"
  # The same pattern sees the arm64 step's brew, so its silence above means something.
  printf '%s\n' "$brew" | grep -v '^ *#' | grep -E '(^|[^A-Za-z])brew ' >/dev/null || fail "the brew pattern sees nothing"
  printf '%s\n' "$binary" | grep -E '^ *version=v[0-9]+\.[0-9]+\.[0-9]+$' >/dev/null || fail "the version must be pinned"
  printf '%s\n' "$binary" | grep -E '^ *sha256=[0-9a-f]{64}$' >/dev/null || fail "the checksum must be pinned"
  sum=$(printf '%s\n' "$binary" | grep -n 'shasum -a 256 -c -' | cut -d: -f1)
  unpack=$(printf '%s\n' "$binary" | grep -n 'tar -xzf' | cut -d: -f1)
  [ -n "$sum" ] || fail "the archive must be checked against its checksum"
  [ -n "$unpack" ] || fail "the archive must be unpacked"
  [ "$sum" -lt "$unpack" ] || fail "the checksum must be checked before the archive is unpacked"
}

# A share's report and durations are help for the person reading a red run and for the next
# plan, never a verdict: an artifact-service error (run 50089458626: the upload got HTML for JSON
# five times) turned a share whose every test passed red on main. The steps that carry a verdict,
# the tests and the plan the other jobs read, do not get the escape.
test_ci_workflow_an_upload_of_a_report_or_durations_does_not_fail_the_job() {
  local spec job step block
  for spec in "test|Keep the report" "test-windows|Keep the report" "ts|Keep the durations"; do
    job=${spec%%|*}
    step=${spec#*|}
    block=$(cw_step "$job" "$step")
    [ -n "$block" ] || fail "$job has no step called $step"
    cw_has "$block" 'uses: actions/upload-artifact@v7' || fail "$job's $step is not an upload"
    cw_has "$block" 'continue-on-error: true' || fail "$job's $step must not fail the job"
  done
  for spec in "test|Tests" "test-windows|Tests" "ts|TypeScript suite" "scope|Publish the plan"; do
    job=${spec%%|*}
    step=${spec#*|}
    block=$(cw_step "$job" "$step")
    [ -n "$block" ] || fail "$job has no step called $step"
    assert_not_contains "$block" "continue-on-error" "$job's $step must fail the job when it fails"
  done
}

# The time budget of a test file and the list of old-style tests (convention-test-layers, task test-layers-base). `ts` reads
# the Linux durations of the recent green pushes to main — a step that fails soft, since an API that does not answer must
# leave an empty history, never a red share — and judges the budget after the suite, a step that does fail the job: the
# test files a pull request writes (a diff against the first parent, so `ts` takes two commits), measured as three copies;
# on a push, the nightly run and a dispatch it only reports, since a second measurement of the same file could differ.
# `ts-checks` compares next/ts/test/ratchet.tsv with the first parent's, which needs the checkout to hold two commits.
test_ci_workflow_ts_judges_the_time_budget_and_ts_checks_the_list_against_its_base() {
  local block step
  block=$(cw_job_block ts)
  cw_has "$block" 'actions: read' || fail "ts must be allowed to read the artifacts of earlier runs (actions: read)"
  step=$(cw_step ts "Fetch the durations of recent runs")
  [ -n "$step" ] || fail "ts has no step that fetches the durations of recent runs"
  cw_has "$step" "if: runner.os == 'Linux'" || fail "the budget is judged on Linux only: the fetch step must say so"
  cw_has "$step" 'continue-on-error: true' || fail "a failed fetch of the history must never fail the share"
  # shellcheck disable=SC2016 # a workflow line, matched literally
  assert_contains "$step" "-p 'ts-durations-ubuntu-latest-*'" "the fetch must take the Linux durations artifacts"
  assert_contains "$step" "event=push" "the history is the pushes to main"
  assert_contains "$step" "status=success" "the history is the green runs"
  step=$(cw_step ts "Time budget of a test file")
  [ -n "$step" ] || fail "ts has no step that judges the time budget"
  cw_has "$step" "if: runner.os == 'Linux'" || fail "the budget step must run on Linux only"
  # A file is judged on its pull request (again on an epic's pull request into main): a push, the nightly run and a dispatch
  # would measure it again and could differ, turning main red, so there the step only reports.
  # shellcheck disable=SC2016 # workflow lines, matched literally
  cw_has "$step" 'EVENT: ${{ github.event_name }}' || fail "the budget step must know the event it runs for"
  # shellcheck disable=SC2016
  cw_has "$step" 'if [ "$EVENT" = pull_request ]; then set -- --changed-since HEAD^1; fi' ||
    fail "the budget step must judge the files the change writes (--changed-since HEAD^1) on a pull request only"
  # shellcheck disable=SC2016
  cw_has "$step" 'node tools/budget.ts --durations "$RUNNER_TEMP/ts-durations.tsv" --history "$RUNNER_TEMP/ts-history" "$@"' ||
    fail "the budget step must judge the share's durations against the fetched history"
  cw_has "$block" 'fetch-depth: 2' || fail "ts must fetch two commits: the budget step diffs against the first parent"
  assert_not_contains "$step" "continue-on-error" "the budget is a verdict: its step must fail the job"
  block=$(cw_job_block ts-checks)
  cw_has "$block" 'fetch-depth: 2' || fail "ts-checks must fetch two commits: the first parent holds the list to compare with"
  step=$(cw_step ts-checks "The list of old-style tests did not grow")
  [ -n "$step" ] || fail "ts-checks has no step that compares the list with the base's"
  assert_contains "$step" 'git show HEAD^1:next/ts/test/ratchet.tsv' "the base's list is the first parent's"
  assert_contains "$step" 'node tools/test-layers.ts --base' "the comparison is tools/test-layers.ts --base"
  step=$(cw_step ts-checks "Tests added and removed")
  [ -n "$step" ] || fail "ts-checks has no step that counts the tests a change adds and removes"
  cw_has "$step" 'continue-on-error: true' || fail "the count of tests judges nothing: it must never fail the job"
  assert_contains "$step" 'node tools/test-delta.ts HEAD^1' "the count is taken against the first parent"
}
