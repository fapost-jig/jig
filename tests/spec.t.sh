# Tests for `jig spec` (specifications under .ai/specs/, the jig-idea skill).
#
# Every subcommand has a TypeScript port, and its tests are next/ts/test/spec-*.test.ts: the last scenarios this
# file held, and the v0.51.2 ones the parity replay held (adr-20261210-parity-is-retired-after-its-last-run), moved
# there with task bash-tests-to-ts-4. What stays here is a test of a bash function of its own, which goes with the
# bash library at delete-bash.
# shellcheck shell=bash
# shellcheck disable=SC2016 # single-quoted fixture text deliberately keeps its backticks literal

# --- spec_phase_counts / spec_phase_rows (schemas/spec.md) --------------------
#
# The roadmap counted by section: a `## Phase <n> — <title>` heading opens a
# phase, listed even with no items; every other `##` section, and anything
# before the first heading, is counted under `-` and listed only when it has
# items. `spec_progress` is their sum, so `jig spec list`'s total cannot
# disagree with the per-phase breakdown the status page shows.

# spec_phase_counts_of <roadmap.md> — call spec_phase_counts directly, the
# same way housekeeping.t.sh's hk_decide calls a pure function: source the
# libraries in a subshell and let its own stdout/exit code answer.
spec_phase_counts_of() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/spec.sh"
    spec_phase_counts "$1"
  ' _ "$1"
}

# spec_mixed_roadmap <file> — a roadmap with a preamble item, a non-phase
# "## Waves" section (plus a numbered list, never counted) and two phases.
spec_mixed_roadmap() {
  {
    printf -- '- [ ] `T-0` - preamble filed item\n'
    printf -- '- [ ] plain preamble item\n'
    printf '\n'
    printf '## Waves\n'
    printf '1. Wave one\n'
    printf '2. Wave two\n'
    printf '\n'
    printf -- '- [ ] `T-9` - waves section filed item\n'
    printf -- '- [x] waves done item\n'
    printf '\n'
    printf '## Phase 1 — Design\n'
    printf -- '- [x] `T-1` - phase1 done task\n'
    printf -- '- [ ] fog: uncertain direction\n'
    printf '\n'
    printf '## Phase 2 — Build\n'
    printf -- '- [ ] `T-2` - phase2 filed task\n'
    printf -- '- [x] plain phase2 done item\n'
  } > "$1"
}

test_spec_phase_counts_mixed_preamble_waves_and_phases() {
  mkdir -p roadmap-fixture
  spec_mixed_roadmap roadmap-fixture/roadmap.md

  local tab out expected
  tab=$(printf '\t')
  out=$(spec_phase_counts_of roadmap-fixture/roadmap.md)
  expected="-${tab}-${tab}0${tab}2${tab}1${tab}0
-${tab}Waves${tab}1${tab}2${tab}1${tab}0
1${tab}Design${tab}1${tab}2${tab}0${tab}1
2${tab}Build${tab}1${tab}2${tab}1${tab}0"

  assert_eq "$expected" "$out"
}
