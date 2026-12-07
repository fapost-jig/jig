# Tests for `jig spec` (specifications under .ai/specs/, the jig-idea skill).
#
# Every subcommand has a TypeScript port now, and its tests left this file with it: `new`, `resume`, `list`, `read`,
# `draft` and the dispatcher's own words (task port-spec), `plan`, `stop`, `done`, `link` and `close` (task
# port-spec-rest), `item`, `drop` and `remove` (task port-owntree-users), `epic` and `ship` (task port-spec-epic-ship):
# tests/parity-spec-ts.t.sh replays their calls from this file as it is at v0.51.2. What stays here is what a replay
# cannot hold to the port (the reasons are in tests/parity-spec-ts.t.sh, _PSP_UNREPLAYABLE), the check that a spec is
# not knowledge, and a test of a bash function of its own.
# shellcheck shell=bash
# shellcheck disable=SC2016 # single-quoted fixture text deliberately keeps its backticks literal

# --- specs are not knowledge --------------------------------------------------
# A spec is a plan outside .ai/knowledge/ (spec.sh header comment); it must
# never surface through the knowledge machinery an agent's context is built
# from.

test_spec_is_not_knowledge() {
  fixture_jig_repo
  mkdir -p .ai/specs/idea-a
  printf '%s\n' '# Idea A' > .ai/specs/idea-a/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/idea-a/roadmap.md

  run jig knowledge check
  assert_eq 0 "$RC"

  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" ".ai/specs"
}

# --- tests of ported subcommands the parity check cannot replay ------------------
# tests/parity-spec-ts.t.sh names them (_PSP_UNREPLAYABLE, _PSP_UNREPLAYABLE_OWNTREE): their calls stay held by bash here.

# When neither the installed copy nor a resolvable framework checkout has the
# template, spec new dies naming the missing file and points at `jig upgrade`
# rather than silently falling through (jig_installed runs from a copy with
# no source checkout to fall back to, mirroring
# test_upgrade_missing_from_falls_back_to_manifest_source's setup).
test_spec_new_dies_when_no_template_is_resolvable() {
  fixture_jig_repo
  rm -rf .ai/templates/spec
  run jig_installed spec new idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec new: no template spec.md; run: jig upgrade"
  assert_no_file .ai/specs/idea-x
}

# A failed template copy (e.g. an unreadable template) must not leave a
# half-created spec directory behind, and a retry after the fix must work.
# Runs through the installed dispatcher (as test_spec_new_dies_when_no_template_is_resolvable
# does) so no framework-checkout fallback can mask the forced failure.
test_spec_new_rolls_back_and_dies_when_a_template_copy_fails() {
  # The copy this test forces to fail succeeds wherever chmod 000 does not
  # block reads: as root, and in Git Bash on NTFS.
  skip_unless_unreadable_files
  fixture_jig_repo
  chmod 000 .ai/templates/spec/roadmap.md

  run jig_installed spec new partial
  chmod 644 .ai/templates/spec/roadmap.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec new: could not copy the templates into .ai/specs/partial"
  assert_no_file .ai/specs/partial

  run jig_installed spec new partial
  assert_eq 0 "$RC"
  assert_file .ai/specs/partial/spec.md
  assert_file .ai/specs/partial/roadmap.md
}

# A file that exists and cannot be read is a refusal, not cat's own error and a
# success; it holds in the text form as in the envelope. chmod 000 blocks no
# read as root or in Git Bash on NTFS.
# _sr_json [args] — `jig spec read <args> --json`: stdout in OUT with the
# envelope's revision and time normalised (the revision kept in REV), stderr in
# ERR, status in RC.
_sr_json() {
  local out err
  out=$(_run_out)
  err=$(_run_out .err)
  ( jig spec read "$@" --json ) >"$out" 2>"$err"
  RC=$?
  OUT=$(cat "$out")
  ERR=$(cat "$err")
  rm -f "$out" "$err"
  REV=$(printf '%s\n' "$OUT" | sed -n 's/^{"schema":1,"revision":\([0-9]*\),.*/\1/p')
  [ -n "$REV" ] || fail "revision is not an integer in $OUT"
  OUT=$(printf '%s\n' "$OUT" | sed 's/"generated_at":"[^"]*"/"generated_at":"T"/; s/^{"schema":1,"revision":[0-9]*,/{"schema":1,"revision":"R",/')
}

test_spec_read_refuses_a_file_it_cannot_read() {
  skip_unless_unreadable_files
  fixture_repo
  mkdir -p .ai/specs/r-nr
  printf '# NR\n' > .ai/specs/r-nr/spec.md
  : > .ai/specs/r-nr/roadmap.md
  chmod 000 .ai/specs/r-nr/spec.md
  run jig spec read r-nr spec
  local rc=$RC out=$OUT
  _sr_json r-nr spec
  local jrc=$RC jout=$OUT jerr=$ERR
  chmod 644 .ai/specs/r-nr/spec.md
  assert_eq 1 "$rc" "$out"
  assert_contains "$out" "spec read: cannot read .ai/specs/r-nr/spec.md"
  assert_eq 1 "$jrc" "$jout"
  assert_contains "$jout" "spec read: cannot read .ai/specs/r-nr/spec.md"
  assert_contains "$jerr" "jig: error: spec read: cannot read .ai/specs/r-nr/spec.md"
}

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
