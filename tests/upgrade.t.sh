# Tests for `jig upgrade` (domains/install decision table, ADR-0003) that stay in bash: the ones the parity replay could
# not hold to the TypeScript port and the ones of what it did not do then. The rest left with the port, whose own tests
# are next/ts/test/upgrade*.test.ts (adr-20261210-parity-is-retired-after-its-last-run).
# shellcheck shell=bash

# _mk_source_v2 <dest> — a modified copy of $JIG_HOME: a changed profile
# script, a bumped version, and a brand-new skill (with a slash invocation,
# so the codex transform is exercised on install too).
_mk_source_v2() {
  fixture_source_v2_copy "$1"
}

# _unbump_source <dest> — give a source made by _mk_source_v2 the running
# version back, so the running code carries out the upgrade itself instead of
# handing it to the source's newer dispatcher. The tests that are about the old
# code doing the work need exactly that.
_unbump_source() {
  local tmp_version="$1/scripts/lib/version.sh.tmp"
  cp "$JIG_HOME/scripts/lib/version.sh" "$tmp_version"
  mv "$tmp_version" "$1/scripts/lib/version.sh"
  cp "$JIG_HOME/scripts/VERSION" "$1/scripts/VERSION"
  fixture_release_source "$1"
}

# Reproduces the Windows Git Bash gap: `ln -s` copies instead of linking, so
# a link-mode project must refuse rather than silently place a copy where the
# manifest expects a symlink (jig_link_detect, common.sh).
test_upgrade_link_mode_refuses_when_only_copying_links_are_available() {
  skip_unless_symlinks
  fixture_repo
  jig init --from "$JIG_HOME" --link --profiles generic >/dev/null
  assert_no_file .ai/profiles/shell
  cat > .ai/config.yaml <<'EOF'
profiles: [generic, shell]
adapters: [claude, codex]
EOF
  local before lndir
  before=$(git status --porcelain)
  lndir=$(stub_ln_copy_dir)
  export PATH="$lndir:$PATH"

  run jig upgrade --from "$JIG_HOME"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "installed in link mode, which needs symbolic links"
  assert_no_file .ai/profiles/shell
  assert_eq "$before" "$(git status --porcelain)" "a refused upgrade must change nothing"

  run jig upgrade --from "$JIG_HOME" --dry-run
  assert_eq 1 "$RC"
  assert_contains "$OUT" "installed in link mode, which needs symbolic links"
  assert_no_file .ai/profiles/shell
  assert_eq "$before" "$(git status --porcelain)" "a refused dry-run must change nothing"
}

# Reported 2026-09-23: an upgrade in a project installed in copy mode ended in
# `.ai/scripts/jig: line 112: key: No such file or directory`, a line the
# dispatcher it had just replaced does not contain. `cp` onto the destination
# rewrites it in place, keeping the inode, and the destination here is the very
# script bash is executing: once the file grew, bash read on from the offset it
# had reached and ran whatever the *new* bytes said there. The new dispatcher
# below is the installed one plus a trailing block, so a shell that reads past
# the end of the file it started lands exactly on it and says so.
test_upgrade_copy_mode_replaces_the_running_dispatcher_without_running_its_tail() {
  fixture_jig_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src2.XXXXXX")
  src=$(cd "$src" && pwd)
  _mk_source_v2 "$src"
  _unbump_source "$src"
  cat >> "$src/scripts/jig" <<'EOF'

printf 'TAIL-EXECUTED\n'
exit 42
EOF
  fixture_release_source "$src"

  run jig_installed upgrade --from "$src"
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "TAIL-EXECUTED"
  assert_contains "$OUT" "replace .ai/scripts/jig"

  rm -rf "$src"
}

# --- path traversal in config-driven profile/adapter names -----------------
# `jig upgrade` never takes --profile/--profiles flags; the only way a bad
# name reaches it is through .ai/config.yaml, in both copy and link mode.

# --- spec templates: an install that predates them --------------------------
# Simulates a project initialised before `.ai/templates/spec/` existed: the
# installed copy and its manifest entries are removed by hand, the way a
# frozen/older install would look, then `jig upgrade` must pick it back up
# (mirrors test_upgrade_copy_mode_installs_newly_activated_profile).

test_upgrade_missing_from_falls_back_to_manifest_source() {
  fixture_jig_repo
  # from inside the installed copy's own tree, jig_source_root cannot find a
  # source checkout, so upgrade must fall back to the manifest's jig.source.
  run jig_installed upgrade
  assert_eq 0 "$RC"
}

# Regression for `upgrade_pending` (stale-install-check task): `status` and
# `verify` treat an unresolvable source root as "unknown, skip the check"
# (see next/ts/test/status-head-versions.test.ts, tests/verify.t.sh), but that graceful degradation
# lives entirely in upgrade_pending — a direct `jig upgrade` with no --from
# and a deleted source checkout must still die exactly as before.
test_upgrade_still_dies_without_from_when_source_root_gone() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-del.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null
  rm -rf "$src"

  # No global jig either: with one, upgrade_source reads from it.
  run jig_installed_without_global upgrade
  assert_eq 1 "$RC"
  assert_contains "$OUT" "cannot determine the framework source root"
}

# --- the global framework as a source -------------------------------------------
# (adr-20261029-the-manifest-names-the-global-framework-not-its-path)

# _upgrade_global_path <framework-dir> — a PATH whose only `jig` is
# <framework-dir>/scripts/jig, the way install.sh places it: a symlink in a bin
# directory, or that scripts/ directory itself where `ln -s` cannot link
# (jig_global_executable only recognises a path ending in /scripts/jig).
_upgrade_global_path() {
  local root="$1" bin
  bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-global-bin.XXXXXX")
  if ln -s "$root/scripts/jig" "$bin/jig" 2>/dev/null && [ -L "$bin/jig" ]; then
    path_without_jig "$bin"
  else
    path_without_jig "$root/scripts"
  fi
}

# _upgrade_foreign_manifest — record another machine's install path as the
# source, the way a colleague's committed upgrade leaves it (jig-ui,
# 2026-10-29), and commit it.
_upgrade_foreign_manifest() {
  sed 's|^jig.source:.*|jig.source: /nonexistent/someone-else/.local/share/jig|' \
    .ai/manifest > .ai/manifest.tmp
  mv .ai/manifest.tmp .ai/manifest
  git add .ai/manifest
  git commit -q -m "manifest from another machine"
}

# The reported case: the manifest names a path that does not exist here, and
# the project's own copy refused to upgrade although `jig status` had just
# found the global jig and offered the upgrade.
test_upgrade_reads_from_the_global_jig_when_the_recorded_source_is_not_here() {
  _unit_project
  _upgrade_foreign_manifest
  local global path
  global=$(_unit_source)
  _unbump_source "$global" # same version: the project's copy does the work itself
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" .ai/scripts/jig upgrade --dry-run
  assert_eq 0 "$RC"
  assert_contains "$OUT" "install .claude/skills/jig-newthing/SKILL.md"
  assert_not_contains "$OUT" "/nonexistent"

  run env PATH="$path" .ai/scripts/jig upgrade
  assert_eq 0 "$RC"
  assert_contains "$OUT" "manifest updated"
  assert_file .claude/skills/jig-newthing/SKILL.md
  # The foreign path is replaced, and not by this machine's path either.
  assert_file_contains .ai/manifest "jig.source: global"
  assert_not_contains "$(cat .ai/manifest)" "/nonexistent"
  assert_not_contains "$(cat .ai/manifest)" "$global"

  rm -rf "$global"
}

# Nothing to read from: the refusal says where it looked and names no path the
# manifest records — on this machine that path means nothing.
test_upgrade_without_any_source_names_where_it_looked_not_the_foreign_path() {
  _unit_project
  _upgrade_foreign_manifest

  run jig_installed_without_global upgrade
  assert_eq 1 "$RC"
  assert_contains "$OUT" "cannot determine the framework source root"
  assert_contains "$OUT" "no global jig is on PATH"
  assert_contains "$OUT" "pass --from <dir>"
  assert_not_contains "$OUT" "/nonexistent"
}

# An older global jig is no stand-in for a recorded source that is not here:
# reading from it would plan a downgrade, and `status`/`verify` would count it
# as pending and ask for it. Pending stays unknown, as it was, and the refusal
# names the way forward.
test_upgrade_does_not_fall_back_to_an_older_global_jig() {
  _unit_project
  _upgrade_foreign_manifest
  local global path
  global=$(_unit_source)
  sed 's/^JIG_VERSION=.*/JIG_VERSION="0.0.1"/' "$global/scripts/lib/version.sh" > "$global/v.tmp"
  mv "$global/v.tmp" "$global/scripts/lib/version.sh"
  printf '0.0.1\n' > "$global/scripts/VERSION"
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" .ai/scripts/jig upgrade --dry-run
  assert_eq 1 "$RC"
  assert_contains "$OUT" "older than this project"
  assert_contains "$OUT" "jig self-update"
  assert_not_contains "$OUT" "/nonexistent"

  run env PATH="$path" .ai/scripts/jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "pending"

  rm -rf "$global"
}

# The rule holds for unreleased code too: a project on `X.Y.Z+<sha>` is newer
# than a released global jig at an older version, so that global is no stand-in
# for its recorded source either.
test_upgrade_does_not_fall_back_to_an_older_global_for_unreleased_code() {
  _unit_project
  local src global path
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-unrel.XXXXXX")
  src=$(cd "$src" && pwd)
  fixture_unreleased_source "$src"
  run jig upgrade --from "$src" --unreleased
  assert_eq 0 "$RC"
  assert_file_contains .ai/manifest "jig.version: $(_unreleased_declared)+"
  git add -A
  git commit -q -m "took unreleased code"
  _upgrade_foreign_manifest

  global=$(_unit_source)
  sed 's/^JIG_VERSION=.*/JIG_VERSION="0.0.1"/' "$global/scripts/lib/version.sh" > "$global/v.tmp"
  mv "$global/v.tmp" "$global/scripts/lib/version.sh"
  printf '0.0.1\n' > "$global/scripts/VERSION"
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" .ai/scripts/jig upgrade --dry-run
  assert_eq 1 "$RC"
  assert_contains "$OUT" "older than this project"
  assert_contains "$OUT" "jig self-update"

  rm -rf "$global" "$src"
}

# The same rule when the manifest records `global`: on a colleague's machine
# with an older global jig, `global` is that older checkout, and it must not
# be read from either.
test_upgrade_does_not_read_a_recorded_global_that_is_older() {
  _unit_project
  sed 's|^jig.source:.*|jig.source: global|' .ai/manifest > .ai/manifest.tmp
  mv .ai/manifest.tmp .ai/manifest
  git add .ai/manifest
  git commit -q -m "manifest names the global framework"
  local global path
  global=$(_unit_source)
  sed 's/^JIG_VERSION=.*/JIG_VERSION="0.0.1"/' "$global/scripts/lib/version.sh" > "$global/v.tmp"
  mv "$global/v.tmp" "$global/scripts/lib/version.sh"
  printf '0.0.1\n' > "$global/scripts/VERSION"
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" .ai/scripts/jig upgrade --dry-run
  assert_eq 1 "$RC"
  assert_contains "$OUT" "older than this project"
  assert_contains "$OUT" "jig self-update"

  run env PATH="$path" .ai/scripts/jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "pending"

  rm -rf "$global"
}

# `global` names the global framework of whichever machine reads it: written
# when the source is the global jig, read back as this machine's.
test_init_from_the_global_jig_records_global_and_upgrade_reads_it() {
  fixture_repo
  local global path
  global=$(mktemp -d "${TMPDIR:-/tmp}/jig-global-src.XXXXXX")
  cp -R "$JIG_HOME"/. "$global"/
  fixture_release_source "$global"
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" "$global/scripts/jig" init
  assert_eq 0 "$RC"
  assert_file_contains .ai/manifest "jig.source: global"
  assert_not_contains "$(cat .ai/manifest)" "$global"

  run env PATH="$path" .ai/scripts/jig upgrade --dry-run
  assert_eq 0 "$RC"
  assert_contains "$OUT" "manifest unchanged (dry run)"

  # On a machine without a global jig, `global` names nothing: the same
  # refusal as a missing path, never a crash.
  run jig_installed_without_global upgrade --dry-run
  assert_eq 1 "$RC"
  assert_contains "$OUT" "cannot determine the framework source root"

  rm -rf "$global"
}

# --- the marked instructions section ------------------------------------------
# adr-20260924-jig-owns-a-marked-section-of-the-instructions. The same three
# outcomes as any other framework-owned path — replace, keep-modified,
# install — applied to the region between the markers instead of to a file.

# --- what the project's own config.yaml does not mention ----------------------

test_upgrade_names_config_keys_the_project_file_does_not_mention() {
  fixture_jig_repo
  grep -v 'verify.full_run' .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml
  local before
  before=$(cat .ai/config.yaml)

  run jig upgrade
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/config.yaml does not mention 1 key(s) this version reads, each on its default: verify.full_run"
  # shellcheck disable=SC2016  # a literal backticked command name
  assert_contains "$OUT" 'hint: `jig config keys` lists them'
  # The whole point: an upgrade says what changed underneath and changes
  # nothing in the team's file (ADR-0024).
  assert_eq "$before" "$(cat .ai/config.yaml)" "upgrade touched .ai/config.yaml"
}

test_upgrade_says_nothing_about_config_keys_when_the_file_mentions_them_all() {
  fixture_jig_repo
  run jig upgrade
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "does not mention"
}

test_upgrade_dry_run_says_nothing_about_config_keys() {
  fixture_jig_repo
  grep -v 'verify.full_run' .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml

  run jig upgrade --dry-run
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "does not mention"
}

# --- an interrupted run, and the two sides of the hash comparison ------------

# The run asks the install it just made whether anything is still missing, and
# names it (finding F1, from a live case: a run printed "55 placed, 49 kept,
# 2 removed; manifest updated" and left .ai/templates/AGENTS.md unplaced, found
# a day later in `jig doctor` as "1 pending item(s) although the version is the
# same").
#
# The check has to be the newly installed dispatcher, as a subprocess, and this
# test is the reason: an upgrade is carried out by the code of the version being
# replaced, and that code stages only what it knows about. Here the source
# stages one path this running code does not, exactly as 0.16.0 staged
# .ai/templates/AGENTS.md and 0.15.1 did not. Asking upgrade_pending in this
# process would ask the old decision table, which is satisfied by construction
# and would stay silent.
test_upgrade_names_what_is_still_not_installed() {
  fixture_jig_repo

  # A complete run says nothing about leftovers.
  run jig upgrade --from "$JIG_HOME"
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "still not installed"

  local src anchor
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-next.XXXXXX")
  _mk_source_v2 "$src"
  _unbump_source "$src"
  # The literal source line, $source and all: it is grepped for, not evaluated.
  # shellcheck disable=SC2016
  anchor='cp -p "$source/templates/AGENTS.md" "$stage/.ai/templates/AGENTS.md"'
  grep -qF "$anchor" "$src/scripts/lib/upgrade.sh" \
    || fail "the staging line this test patches is gone; rewrite the test"
  # The next version stages one more path than the running code does.
  awk -v anchor="$anchor" '
    { print }
    index($0, anchor) { print "  cp -p \"$source/templates/AGENTS.md\" \"$stage/.ai/templates/NEWTHING.md\"" }
  ' "$src/scripts/lib/upgrade.sh" > "$src/scripts/lib/upgrade.sh.tmp"
  mv "$src/scripts/lib/upgrade.sh.tmp" "$src/scripts/lib/upgrade.sh"
  fixture_release_source "$src"

  run jig upgrade --from "$src"
  assert_eq 0 "$RC"
  assert_no_file .ai/templates/NEWTHING.md
  assert_contains "$OUT" "1 item(s) still not installed"
  # Indented: quoted from another run, and not to be mistaken for this run's
  # own report lines by a reader or by anything reading line starts.
  assert_contains "$OUT" "  install .ai/templates/NEWTHING.md"
  assert_contains "$OUT" "not committed, because the install is not complete"

  # And the run the message asks for finishes the job — done by the project's
  # own dispatcher, which is now the newer code, the way the check itself asked
  # that code whether anything was left.
  run jig_installed upgrade --from "$src"
  assert_eq 0 "$RC"
  assert_file .ai/templates/NEWTHING.md
  assert_not_contains "$OUT" "still not installed"

  rm -rf "$src"
}

# --- the upgrade as a unit of work (adr-20260930-an-upgrade-is-a-unit-of-work) ---

# _unit_project — an installed project with its install committed on main, the
# way a real one stands before an upgrade.
_unit_project() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init"
}

# _unit_source — a newer source (9.9.9) in a fresh directory; prints its path.
_unit_source() {
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-unit.XXXXXX")
  src=$(cd "$src" && pwd)
  _mk_source_v2 "$src"
  printf '%s\n' "$src"
}

# Older code hands the upgrade to the source's newer dispatcher; code as new as
# the source does the work itself.
test_upgrade_hands_itself_to_newer_code() {
  _unit_project
  local src
  src=$(_unit_source)
  printf '\nprintf "NEW-DISPATCHER\\n" >&2\n' >> "$src/scripts/lib/version.sh"
  fixture_release_source "$src"

  run jig upgrade --from "$src"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "; handing the upgrade to 9.9.9 from $src"
  assert_contains "$OUT" "NEW-DISPATCHER"
  assert_file_contains .ai/manifest "jig.version: 9.9.9"

  rm -rf "$src"
}

# A worktree of a bare repository has no main checkout to move to: the answer to
# "is this the main checkout" is the one the rest of Jig gives (the clone root
# is the tree itself), so the refusal does not send the upgrade to a checkout
# that does not exist.
test_upgrade_in_a_bare_repositorys_worktree_does_not_name_a_main_checkout() {
  _unit_project
  local bare="$PWD/../bare.git" wt="$PWD/../bare-wt"
  git clone -q --bare "$PWD" "$bare" || fail "could not make a bare clone"
  git -C "$bare" worktree add -q "$wt" HEAD >/dev/null 2>&1 || fail "could not add a worktree"
  cd "$wt" || fail "could not enter the worktree"
  jig task new T-1 >/dev/null
  jig task start T-1 >/dev/null 2>&1
  # The bare clone has an origin; what is asked of the checkout belongs to the
  # run that works in it (upgrade.merge human, and no level that pushes).
  printf 'upgrade.merge: human\n' > .ai/config.local.yaml

  run jig upgrade --from "$JIG_HOME"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "task T-1 is started and its branch task/T-1 is checked out here"
  assert_not_contains "$OUT" "run \`jig upgrade\` in the main checkout instead"
  assert_contains "$OUT" "\`jig task start T-1 --worktree\`"
}

test_upgrade_stops_while_verify_runs_in_this_checkout() {
  _unit_project
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: %s\npid: %s\n' "$PWD" "$$" > .ai/runtime/verify/busy/run

  run jig upgrade --from "$JIG_HOME"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "\`jig verify\` is running in this checkout"

  rm -rf .ai/runtime/verify/busy
  run jig upgrade --from "$JIG_HOME"
  assert_eq 0 "$RC"
}

# _upgrade_merge_project [<level>] — _unit_project with an origin, GitHub as
# the forge (committed, as a project setting is) and agent.git <level> (default
# merge), with a fake `gh` in stub-bin/ that opens, checks and merges whatever is
# shipped: its `pr view` answers with the newest upgrade branch's head (the
# upgrade is built in Jig's own tree, so the checkout's HEAD is not the shipped
# commit), its checks with what stub-bin/checks holds (green by default), and
# its merge moves the bare remote's main to the commit it was asked to merge.
# Prints the bare remote's path; the caller removes it, and puts stub-bin/ on
# PATH itself, since a `$(...)` would lose the change.
_upgrade_merge_project() {
  local remote dir level="${1:-merge}"
  _unit_project
  sed 's|^forge:.*|forge: github|' .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml
  git commit -q -am "fixture: github is the forge"
  remote=$(mktemp -d "${TMPDIR:-/tmp}/jig-remote.XXXXXX")
  git init -q --bare "$remote"
  git remote add origin "$remote"
  git push -q origin main
  git fetch -q origin
  jig config set --local agent.git "$level" agent.ci_timeout 0 >/dev/null
  dir="$PWD"
  mkdir -p stub-bin
  printf 'pass\n' > stub-bin/checks
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
case "\$1 \$2" in
  "auth status") exit 0 ;;
  "pr list") printf 'null\n' ;;
  "pr create") printf 'https://github.com/example/example/pull/7\n' ;;
  "pr view") printf 'false %s\n' "\$(git -C "$dir" for-each-ref --sort=-committerdate --count=1 --format='%(objectname)' 'refs/heads/jig/upgrade-*')" ;;
  "repo view") printf 'true true true\n' ;;
  "pr checks") cat "$dir/stub-bin/checks" ;;
  "pr merge") printf '%s\n' "\$*" > "$dir/stub-bin/merged"; git -C "$remote" update-ref refs/heads/main "\$5" ;;
esac
STUB
  chmod +x stub-bin/gh
  printf 'stub-bin/\n' >> .git/info/exclude
  printf '%s\n' "$remote"
}

# --- the report's two forms (adr-20261005-output-is-decorated-only-on-a-terminal)

# The two readers inside jig — upgrade_pending and the self-check — filter the
# plain lines, so a reader who asked for the terminal form must not blind them.
test_upgrade_a_terminal_reader_does_not_blind_the_pending_check() {
  fixture_jig_repo
  rm -f .ai/scripts/lib/spec.sh
  run env JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "1 pending"
}

test_upgrade_a_terminal_reader_still_hears_what_is_not_installed() {
  fixture_jig_repo
  local src anchor
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-next.XXXXXX")
  _mk_source_v2 "$src"
  _unbump_source "$src"
  # shellcheck disable=SC2016
  anchor='cp -p "$source/templates/AGENTS.md" "$stage/.ai/templates/AGENTS.md"'
  grep -qF "$anchor" "$src/scripts/lib/upgrade.sh" \
    || fail "the staging line this test patches is gone; rewrite the test"
  awk -v anchor="$anchor" '
    { print }
    index($0, anchor) { print "  cp -p \"$source/templates/AGENTS.md\" \"$stage/.ai/templates/NEWTHING.md\"" }
  ' "$src/scripts/lib/upgrade.sh" > "$src/scripts/lib/upgrade.sh.tmp"
  mv "$src/scripts/lib/upgrade.sh.tmp" "$src/scripts/lib/upgrade.sh"
  fixture_release_source "$src"

  run env JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" upgrade --from "$src"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "fail  1 item(s) still not installed"
  assert_contains "$OUT" "      install .ai/templates/NEWTHING.md"
  rm -rf "$src"
}

# --- jig upgrade --json (task upgrade-json) ----------------------------------

# _up_json <args> — run jig with stdout in OUT and stderr in ERR, apart.
_up_json() {
  local o e
  o=$(mktemp "${TMPDIR:-/tmp}/jig-up-out.XXXXXX")
  e=$(mktemp "${TMPDIR:-/tmp}/jig-up-err.XXXXXX")
  set +e
  jig "$@" >"$o" 2>"$e"
  RC=$?
  set -e
  OUT=$(cat "$o")
  ERR=$(cat "$e")
  rm -f "$o" "$e"
}

test_upgrade_json_reports_nothing_to_do_and_refuses_an_argument_as_usage() {
  _unit_project
  _up_json upgrade --json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"outcome":"nothing-to-do"'
  assert_contains "$OUT" '"git":null'

  _up_json upgrade --bogus --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"error":{"code":"usage","message":"upgrade: unknown argument: --bogus"}'
  _up_json upgrade --json --from
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"error":{"code":"usage","message":"upgrade: --from requires a value"}'
}

# --- unreleased sources (adr-20261106-copy-mode-projects-take-released-code-only) --

# _unreleased_declared — the version the running framework declares.
_unreleased_declared() {
  sed -n 's/^JIG_VERSION="\([^"]*\)".*/\1/p' "$JIG_HOME/scripts/lib/version.sh"
}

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

# A write that holds the clone's lock keeps the upgrade out, as it keeps another
# write: write-busy, and nothing is changed.
test_upgrade_refuses_while_a_write_holds_the_lock() {
  local src remote
  remote=$(_upgrade_merge_project pr)
  PATH="$PWD/stub-bin:$PATH"
  src=$(_unit_source)
  mkdir -p .ai/runtime/writes/lock/busy
  printf 'checkout: %s\npid: %s\n' "$PWD" "$$" > .ai/runtime/writes/lock/busy/run

  _up_json upgrade --from "$src" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"write-busy"'
  [ -z "$(git branch --list 'jig/upgrade-*')" ] || fail "a branch was cut"
  assert_file .ai/runtime/writes/lock/busy/run

  rm -rf "$src" "$remote"
}

# A `jig verify` running in the checkout that stands on the base: the base is not
# moved under it, and the run says how to move it later. The merge is made.
test_upgrade_does_not_move_a_base_under_a_running_verify() {
  local src remote
  remote=$(_upgrade_merge_project pr)
  PATH="$PWD/stub-bin:$PATH"
  src=$(_unit_source)
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: %s\npid: %s\n' "$PWD" "$$" > .ai/runtime/verify/busy/run
  local before
  before=$(git rev-parse main)

  _up_json upgrade --from "$src" --json
  assert_eq 0 "$RC"
  assert_contains "$ERR" "merged https://github.com/example/example/pull/7"
  assert_contains "$ERR" "next: main here has not moved, because \`jig verify\` is running in this checkout"
  assert_contains "$OUT" '"base":"verify-running"'
  assert_eq "$before" "$(git rev-parse main)"
  assert_eq "$(git -C "$remote" rev-parse main)" "$(git rev-parse origin/main)"

  rm -rf "$src" "$remote"
}

# `--land` run by a project's older copy goes to the newer jig on this machine,
# which brings the upgrade here without asking for a switch (jig-ui, 0.45.0).
test_upgrade_land_is_handed_to_a_newer_global_jig() {
  _unit_project
  local global path
  global=$(_unit_source)
  printf '\nprintf "NEW-DISPATCHER\\n" >&2\n' >> "$global/scripts/lib/version.sh"
  fixture_release_source "$global"
  global=$(cd "$global" && pwd -P)
  path=$(_upgrade_global_path "$global")

  run env PATH="$path" bash "$JIG_HOME/scripts/jig" upgrade --land
  assert_contains "$OUT" "NEW-DISPATCHER"
  assert_contains "$OUT" "handing --land to 9.9.9 from $global"

  # Not newer: no hand-off.
  _unbump_source "$global"
  run env PATH="$path" bash "$JIG_HOME/scripts/jig" upgrade --land
  assert_not_contains "$OUT" "NEW-DISPATCHER"

  rm -rf "$global"
}

