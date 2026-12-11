# Tests for `jig upgrade` (domains/install decision table, ADR-0003) that stay in bash: the ones the parity replay could
# not hold to the TypeScript port and the ones of what it did not do then. The rest left with the port, whose own tests
# are next/ts/test/upgrade*.test.ts (adr-20261210-parity-is-retired-after-its-last-run).
# shellcheck shell=bash

# --- path traversal in config-driven profile/adapter names -----------------
# `jig upgrade` never takes --profile/--profiles flags; the only way a bad
# name reaches it is through .ai/config.yaml, in both copy and link mode.

# --- spec templates: an install that predates them --------------------------
# Simulates a project initialised before `.ai/templates/spec/` existed: the
# installed copy and its manifest entries are removed by hand, the way a
# frozen/older install would look, then `jig upgrade` must pick it back up
# (mirrors test_upgrade_copy_mode_installs_newly_activated_profile).

# --- the global framework as a source -------------------------------------------
# (adr-20261029-the-manifest-names-the-global-framework-not-its-path)

# --- the marked instructions section ------------------------------------------
# adr-20260924-jig-owns-a-marked-section-of-the-instructions. The same three
# outcomes as any other framework-owned path — replace, keep-modified,
# install — applied to the region between the markers instead of to a file.

# --- what the project's own config.yaml does not mention ----------------------

# --- an interrupted run, and the two sides of the hash comparison ------------

# --- the upgrade as a unit of work (adr-20260930-an-upgrade-is-a-unit-of-work) ---

# _unit_project — an installed project with its install committed on main, the
# way a real one stands before an upgrade.
_unit_project() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init"
}

# --- the report's two forms (adr-20261005-output-is-decorated-only-on-a-terminal)

# --- jig upgrade --json (task upgrade-json) ----------------------------------

# --- unreleased sources (adr-20261106-copy-mode-projects-take-released-code-only) --

# upgrade_pending answers 4 — unknown for a named reason — and says nothing,
# so what asks it (verify, status, doctor) neither fails nor counts drift.
test_upgrade_pending_is_unknown_for_an_unreleased_source() {
  _unit_project
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-unrel.XXXXXX")
  src=$(cd "$src" && pwd)
  fixture_unreleased_source "$src"
  # The project's recorded source is now code no release contains.
  sed "s|^jig\\.source: .*|jig.source: $src|" .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  # From the project's installed copy, which is no source root: the source is
  # then the one the manifest records.
  run env PATH="$(path_without_jig)" bash -c '
    set -u
    JIG_LIB="$PWD/.ai/scripts/lib"; export JIG_LIB
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    . "$JIG_LIB/upgrade.sh"
    rc=0; out=$(upgrade_pending) || rc=$?
    printf "rc=%s out=[%s]" "$rc" "$out"'
  assert_eq "rc=4 out=[]" "$OUT"

  rm -rf "$src"
}

# --- the upgrade in Jig's own tree, merged by Jig (upgrade.merge) ---------------

