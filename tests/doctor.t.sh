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

# _doctor_global_bin <source-root> — a directory to put first on PATH so that
# `jig` resolves to <source-root>/scripts/jig, the way the installer places it
# (design.md §1). The framework-version line compares the project's manifest
# against whatever `jig` PATH selects, so a test that asserts on that line has
# to supply the global side itself: on a machine with no global install — a CI
# runner, a colleague who only cloned the project — the line reads
# "global=unavailable" and the comparison never happens.
#
# Prints <bin-dir>, or <source-root>/scripts when `ln -s` makes no real link
# (Windows Git Bash copies instead of linking, and jig_global_executable only
# ever recognises a path ending in /scripts/jig — install.sh's own PATH
# fallback exists for the same reason).
_doctor_global_bin() {
  local src="$1" bin
  bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-globalbin.XXXXXX") || return 1
  if ln -s "$src/scripts/jig" "$bin/jig" 2>/dev/null && [ -L "$bin/jig" ]; then
    printf '%s\n' "$bin"
  else
    rm -f "$bin/jig"
    printf '%s\n' "$src/scripts"
  fi
}

# --- basic shape ---------------------------------------------------------------

test_doctor_help_lists_doctor() {
  run jig help
  assert_contains "$OUT" "doctor"
}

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

_doctor_fixed_problems() {
  printf 'warn  global jig: not found on PATH\n'
  printf '      fix: curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash\n'
  printf 'warn  directory links: task worktrees are unavailable\n'
  printf '      fix: enable Windows Developer Mode, or use a local NTFS or POSIX filesystem\n'
}

# The byte-for-byte proof: this expected text is the report in the format
# doctor had before the layer, and the same test passes on the commit before
# it (doctor-reads-in-one-pass, verification.md).
test_doctor_a_pipe_gets_the_report_byte_for_byte_as_before() {
  skip_unless_link_simulation
  _doctor_fixed_env || return 1
  {
    printf 'ok    git: %s\n' "$DOCTOR_GIT_VERSION"
    printf 'ok    git identity: Doctor Test <doctor@example.com>\n'
    printf 'warn  global jig: not found on PATH\n'
    printf '      fix: curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash\n'
    printf 'warn  directory links: task worktrees are unavailable\n'
    printf '      fix: enable Windows Developer Mode, or use a local NTFS or POSIX filesystem\n'
    printf 'doctor: 2 ok, 2 warn, 0 fail\n'
  } > "$TMPDIR/expected.txt"
  env PATH="$DOCTOR_PATH" "$JIG_BIN" doctor > "$TMPDIR/actual.txt" 2>&1
  assert_eq 0 "$?"
  cmp "$TMPDIR/expected.txt" "$TMPDIR/actual.txt" || fail "piped report changed: $(diff "$TMPDIR/expected.txt" "$TMPDIR/actual.txt")"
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

test_doctor_a_terminal_gets_problems_first_and_the_passing_checks_in_one_line() {
  skip_unless_link_simulation
  _doctor_fixed_env || return 1
  {
    _doctor_fixed_problems
    printf '\n'
    printf 'ok    2 passed: git, git identity\n'
    printf 'doctor: 2 ok, 2 warn, 0 fail\n'
  } > "$TMPDIR/expected.txt"
  env PATH="$DOCTOR_PATH" JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" doctor > "$TMPDIR/actual.txt" 2>&1
  assert_eq 0 "$?"
  cmp "$TMPDIR/expected.txt" "$TMPDIR/actual.txt" || fail "terminal report differs: $(diff "$TMPDIR/expected.txt" "$TMPDIR/actual.txt")"
}

test_doctor_a_terminal_colours_the_level_words() {
  skip_unless_link_simulation
  _doctor_fixed_env || return 1
  local esc
  esc=$(printf '\033')
  run env -u NO_COLOR PATH="$DOCTOR_PATH" TERM=xterm JIG_TERMINAL=1 "$JIG_BIN" doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "${esc}[33mwarn${esc}[0m  global jig: not found on PATH"
  assert_contains "$OUT" "${esc}[32mok${esc}[0m    2 passed: git, git identity"
}

# A failure comes before every warning, whatever order the checks ran in, and
# the exit code is the one the plain form gives.
test_doctor_a_terminal_puts_a_failure_first() {
  fixture_repo
  local src first
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-src-del.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null
  rm -rf "$src"

  run env JIG_TERMINAL=1 NO_COLOR=1 PATH="$(path_without_jig)" .ai/scripts/jig doctor
  assert_eq 1 "$RC"
  first=$(printf '%s\n' "$OUT" | sed -n 1p)
  assert_eq "fail  upgrade check: cannot determine pending state" "$first"
  assert_not_contains "$OUT" "ok    upgrade check"
  assert_contains "$OUT" " passed: "
}

# --- directory links (ADR-0029, common.sh's jig_link_detect) ------------------

test_doctor_directory_links_none_warns() {
  skip_unless_link_simulation
  local tools stub
  tools=$(_doctor_tools_bin)
  stub=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-none.XXXXXX")
  cat > "$stub/ln" <<'EOF'
#!/bin/sh
# Fake `ln`: every invocation fails, so jig_link_detect cannot make a
# symlink; cmd/cygpath are simply absent from this PATH, so the junction
# fallback fails too and the measurement settles on "none".
exit 1
EOF
  chmod +x "$stub/ln"

  run env PATH="$stub:$tools" "$JIG_BIN" doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "warn  directory links: task worktrees are unavailable"
  assert_contains "$OUT" "fix: enable Windows Developer Mode, or use a local NTFS or POSIX filesystem"
}

# Optional per the task: proves the junction branch itself, not just that
# "no symlink" falls back to something. `ln -s` is made to fail so
# jig_link_detect reaches _jig_junction; the fake `cmd`/`cygpath` pair then
# fulfils that function's actual contract (cygpath -w echoes a path, cmd /c
# mklink /J makes the link) using the real `ln` underneath.
test_doctor_directory_links_junction_ok() {
  skip_unless_link_simulation
  local tools stub real_ln
  tools=$(_doctor_tools_bin)
  real_ln=$(command -v ln)
  stub=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-junction.XXXXXX")

  cat > "$stub/ln" <<'EOF'
#!/bin/sh
# Refuse a real symlink so jig_link_detect falls through to the junction path.
exit 1
EOF
  chmod +x "$stub/ln"

  cat > "$stub/cygpath" <<'EOF'
#!/bin/sh
# cygpath -w <path>: this fixture only needs the path echoed back.
shift
printf '%s\n' "$1"
EOF
  chmod +x "$stub/cygpath"

  cat > "$stub/cmd" <<EOF
#!/bin/sh
# cmd /c mklink /J <link> <target>: fake an NTFS junction with a real symlink.
shift; shift; shift
"$real_ln" -s "\$2" "\$1"
EOF
  chmod +x "$stub/cmd"

  run env PATH="$stub:$tools" "$JIG_BIN" doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ok    directory links: junction (symlinks unavailable)"
}

# --- upgrade check: reuses upgrade_pending's own 0/unknown contract -----------
# Same reproduction as next/ts/test/status-head-versions.test.ts's copy-mode
# install whose source is gone (once tests/status.t.sh's
# test_status_omits_pending_when_source_root_unknown) and tests/upgrade.t.sh's
# test_upgrade_still_dies_without_from_when_source_root_gone: a copy-mode
# install whose source checkout has since been deleted makes
# `cmd_upgrade --dry-run` die, which upgrade_pending turns into its "unknown"
# return (3) rather than propagating the die. Doctor, unlike status, reports
# that as a fail: an environment check exists to surface exactly this.

test_doctor_upgrade_check_fails_when_source_root_is_gone() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-src-del.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null
  rm -rf "$src"

  # No global jig either: with one, upgrade_source reads from it.
  run jig_installed_without_global doctor
  assert_eq 1 "$RC"
  assert_contains "$OUT" "fail  upgrade check: cannot determine pending state"
  # shellcheck disable=SC2016
  assert_contains "$OUT" 'fix: run `jig upgrade --dry-run` to see the error'
  local fail_count
  fail_count=$(printf '%s\n' "$OUT" | sed -n 's/^doctor: .* \([0-9]\{1,\}\) fail$/\1/p')
  [ "$fail_count" -ge 1 ] || fail "expected at least one fail, tally said $fail_count"
}

test_doctor_upgrade_check_warns_pending_items() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-src2.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null

  mkdir -p "$src/skills/jig-newthing"
  cat > "$src/skills/jig-newthing/SKILL.md" <<'EOF'
---
name: jig-newthing
description: fixture skill added to the source after init
---
# jig-newthing
Run `/jig-newthing` to do the thing.
EOF
  # Released again with the new skill: a source with local changes is no
  # release, and is not measured against.
  fixture_release_source "$src"

  run jig_installed doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "warn  upgrade check:"
  assert_contains "$OUT" "fix: jig upgrade"

  rm -rf "$src"
}

# adr-20261106-copy-mode-projects-take-released-code-only: an install is not
# measured against code no release contains. That is not a fault of this
# machine, so it warns, and the pending items are not counted.
test_doctor_upgrade_check_warns_not_fails_for_an_unreleased_source() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-unrel.XXXXXX")
  src=$(cd "$src" && pwd)
  fixture_unreleased_source "$src"
  jig init --from "$src" --unreleased >/dev/null

  run jig_installed_without_global doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "warn  upgrade check: not measured: the framework source is not a release"
  assert_not_contains "$OUT" "fail  upgrade check"
  assert_not_contains "$OUT" "pending item"
  # shellcheck disable=SC2016
  assert_contains "$OUT" 'fix: run `jig upgrade --dry-run` to see where it stands'

  rm -rf "$src"
}

# --- pending items and the framework version answer different questions ------
#
# The report used to print "framework version: … current" and "upgrade check:
# 41 pending item(s)" side by side with nothing tying them together, which
# reads as a contradiction. The line now says which question pending answers
# and against which source — not which of the two moved, which doctor has not
# measured: a source ahead of the install and a framework file edited here
# both produce pending items.

test_doctor_pending_at_the_same_version_names_the_source() {
  fixture_repo
  local src version recorded bin
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-src3.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null

  mkdir -p "$src/skills/jig-newthing"
  cat > "$src/skills/jig-newthing/SKILL.md" <<'EOF'
---
name: jig-newthing
description: fixture skill added to the source after init
---
# jig-newthing
Run `/jig-newthing` to do the thing.
EOF
  # Released again with the new skill: a source with local changes is no
  # release, and is not measured against.
  fixture_release_source "$src"

  # The version line has a global jig to compare the manifest against only
  # when PATH offers one; the fixture source is that global here, so the two
  # versions agree by construction rather than by what the machine happens to
  # have installed.
  bin=$(_doctor_global_bin "$src")
  run env PATH="$bin:$PATH" .ai/scripts/jig doctor
  assert_eq 0 "$RC"
  # The versions still agree, and the line says so rather than leaving the
  # reader to reconcile it with "current" above.
  assert_contains "$OUT" "ok    framework version:"
  assert_contains "$OUT" " current"
  # The source as the manifest recorded it (manifest_source), not as mktemp
  # spelled it: a TMPDIR with a trailing slash makes the two differ.
  version=$(sed -n 's/^jig\.version: //p' .ai/manifest)
  recorded=$(sed -n 's/^jig\.source: //p' .ai/manifest)
  assert_contains "$OUT" "although the version is the same ($version): pending measures this install against its source, $recorded"
  assert_contains "$OUT" "fix: jig upgrade"

  rm -rf "$src" "$bin"
}

# The other half of the same rule: when the versions disagree, the version
# line already carries the explanation and its hint, so the pending line adds
# nothing and stays as it was.
test_doctor_pending_at_a_different_version_stays_plain() {
  fixture_repo
  local src bin
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-doctor-src4.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null

  mkdir -p "$src/skills/jig-newthing"
  cat > "$src/skills/jig-newthing/SKILL.md" <<'EOF'
---
name: jig-newthing
description: fixture skill added to the source after init
---
# jig-newthing
Run `/jig-newthing` to do the thing.
EOF
  # Released again with the new skill: a source with local changes is no
  # release, and is not measured against.
  fixture_release_source "$src"
  # Only the recorded version moves: the install itself is untouched.
  sed 's/^jig\.version: .*/jig.version: 0.0.1/' .ai/manifest > .ai/manifest.new
  mv .ai/manifest.new .ai/manifest

  # The mismatch is between the manifest and a global jig, so the test puts
  # one on PATH itself: the fixture source, which still declares its own
  # version.
  bin=$(_doctor_global_bin "$src")
  run env PATH="$bin:$PATH" .ai/scripts/jig doctor
  assert_eq 0 "$RC"
  assert_contains "$OUT" "warn  framework version: project=0.0.1"
  assert_contains "$OUT" "mismatch"
  assert_contains "$OUT" "warn  upgrade check:"
  assert_not_contains "$OUT" "although the version is the same"

  rm -rf "$src" "$bin"
}
