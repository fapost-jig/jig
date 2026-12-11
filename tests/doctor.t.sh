# Tests for the bash `jig doctor` that stayed when its TypeScript port's parity
# check took the others (retired since: adr-20261210-parity-is-retired-after-its-last-run): a stub `ln`, `cmd` or
# `cygpath` on PATH, and runs of the project's installed copy as itself; and
# `jig help`, which is the dispatcher's.
# shellcheck shell=bash

# --- PATH fixtures ------------------------------------------------------------
#
# A curated tool directory, resolved with `env -i` rather than a bare
# `command -v` (conventions/shell.md: "a test that asserts a tool is absent
# controls PATH by enumerating the tools it needs, never by listing
# directories it believes are tool-free"). `jig doctor` itself needs bash,
# git and the usual text tools to run at all; cmd/cygpath are deliberately
# left off this list so a test can prove they are genuinely absent rather
# than merely unmentioned.
_DOCTOR_TOOLS="bash sh git sed awk grep find mktemp cat cp mv rm mkdir sort
tr head tail wc chmod ls date dirname basename cmp paste stat readlink diff
env printf cut"

_doctor_tools_bin() {
  local dir t p
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-tools.XXXXXX") || return 1
  for t in $_DOCTOR_TOOLS; do
    p=$(env -i PATH="$PATH" /bin/sh -c "command -v $t" 2>/dev/null) || continue
    case "$p" in /*) ln -sf "$p" "$dir/$t" ;; esac
  done
  printf '%s\n' "$dir"
}

# --- basic shape ---------------------------------------------------------------

# --- the two forms (output.sh, adr-20261005-output-is-decorated-only-on-a-terminal)
#
# A pipe gets the report exactly as doctor printed it before the output layer
# existed; a terminal gets what needs a person first and the passing checks in
# one line. _doctor_fixed_env makes every line of the report known in advance
# on any machine that can simulate "no links": PATH holds the curated tools
# (no global jig, no cmd) and an `ln` that always fails.

_doctor_fixed_env() {
  local tools stub
  tools=$(_doctor_tools_bin)
  stub=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-fixed.XXXXXX")
  printf '#!/bin/sh\nexit 1\n' > "$stub/ln"
  chmod +x "$stub/ln"
  mkdir work || return 1
  cd work || return 1
  git config --global user.name "Doctor Test"
  git config --global user.email "doctor@example.com"
  DOCTOR_PATH="$stub:$tools"
  DOCTOR_GIT_VERSION=$(env PATH="$DOCTOR_PATH" git --version)
}

# The engine: scripts/jig hands a run to bash only where the port cannot
# start, and says why in JIG_ENGINE; doctor names it first, as a warning with
# its fix (adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback). A run
# of jig-bash itself, as above, names none.
test_doctor_names_bash_as_the_engine_with_the_launchers_reason() {
  skip_unless_link_simulation
  _doctor_fixed_env || return 1
  {
    printf "warn  engine: bash (no Node on PATH or in the install root's runtime)\n"
    printf '      fix: install Node 22.18 or newer\n'
    printf 'ok    git: %s\n' "$DOCTOR_GIT_VERSION"
  } > "$TMPDIR/expected.txt"
  env PATH="$DOCTOR_PATH" JIG_ENGINE="no Node on PATH or in the install root's runtime" "$JIG_BIN" doctor > "$TMPDIR/actual.txt" 2>&1
  assert_eq 0 "$?"
  head -n 3 "$TMPDIR/actual.txt" > "$TMPDIR/head.txt"
  cmp "$TMPDIR/expected.txt" "$TMPDIR/head.txt" || fail "engine line differs: $(diff "$TMPDIR/expected.txt" "$TMPDIR/head.txt")"
  assert_contains "$(cat "$TMPDIR/actual.txt")" "doctor: 2 ok, 3 warn, 0 fail"
}

test_doctor_names_bash_without_a_bundle_with_the_fix_for_that() {
  run env JIG_ENGINE="no scripts/jig.mjs beside the launcher and no installed next/ts dependencies" "$JIG_BIN" doctor
  assert_contains "$OUT" "warn  engine: bash (no scripts/jig.mjs beside the launcher and no installed next/ts dependencies)"
  assert_contains "$OUT" "      fix: jig upgrade from a release, which carries scripts/jig.mjs (in a framework checkout: cd next/ts && npm ci --ignore-scripts)"
}

# jig-bash takes JIG_ENGINE out of the environment as it starts: no program
# the run starts inherits the launcher's reason (here, a nested jig-bash).
test_doctor_engine_reason_is_not_inherited_by_what_the_run_starts() {
  local probe="$TMPDIR/probe"
  mkdir -p "$probe"
  # shellcheck disable=SC2016 # expanded by the shell the hook starts
  printf '#!/bin/sh\nprintf "%%s\\n" "${JIG_ENGINE-unset}" > "%s/seen"\n' "$probe" > "$probe/git"
  chmod +x "$probe/git"
  JIG_ENGINE="no Node on PATH or in the install root's runtime" PATH="$probe:$PATH" "$JIG_BIN" doctor > /dev/null 2>&1 || true
  assert_eq unset "$(cat "$probe/seen")"
}

# --- directory links (ADR-0029, common.sh's jig_link_detect) ------------------

# --- upgrade check: reuses upgrade_pending's own 0/unknown contract -----------
# Same reproduction as next/ts/test/status-head-versions.test.ts's copy-mode
# install whose source is gone (once tests/status.t.sh's
# test_status_omits_pending_when_source_root_unknown) and tests/upgrade.t.sh's
# test_upgrade_still_dies_without_from_when_source_root_gone: a copy-mode
# install whose source checkout has since been deleted makes
# `cmd_upgrade --dry-run` die, which upgrade_pending turns into its "unknown"
# return (3) rather than propagating the die. Doctor, unlike status, reports
# that as a fail: an environment check exists to surface exactly this.

# --- pending items and the framework version answer different questions ------
#
# The report used to print "framework version: … current" and "upgrade check:
# 41 pending item(s)" side by side with nothing tying them together, which
# reads as a contradiction. The line now says which question pending answers
# and against which source — not which of the two moved, which doctor has not
# measured: a source ahead of the install and a framework file edited here
# both produce pending items.

