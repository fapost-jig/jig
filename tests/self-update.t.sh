# Tests for `jig self-update` (design.md, task framework-self-update).
# shellcheck shell=bash
#
# No network: every "remote" is a local bare repository (su_build_upstream),
# the same pattern tests/housekeeping.t.sh uses for its own remotes. Helpers
# below are prefixed su_.
#
# Fixture shape, all under the test's own isolated $HOME (tests/run.sh):
#   $HOME/work              a working framework checkout the test commits to
#   $HOME/upstream.git      a bare remote, pushed to from $HOME/work
#   $HOME/.local/share/jig  the fixture "global install" (su_share)
#   $HOME/.local/bin/jig    the fixture "global executable" (su_bin), a
#                           symlink into su_share, mirroring install.sh
#   $HOME/project           an installed project, for AC-02/AC-08/AC-11
#
# PATH is never inherited: su_path prepends the fixture bin dir to a fixed
# set of system directories resolved from this run's own PATH, so neither a
# maintainer's real ~/.local/bin/jig nor anything else ambient is reachable
# (conventions/shell.md: "a test decides its own environment").

# --- fixture builders --------------------------------------------------------

su_share() { printf '%s/.local/share/jig\n' "$HOME"; }
su_bin() { printf '%s/.local/bin\n' "$HOME"; }

# A fixed, deterministic system PATH: the directory of every tool jig's
# scripts invoke, resolved once from this run's own PATH. Never the run's
# PATH verbatim — that could also contain a real jig ahead of our fixture's.
su_system_path() {
  local tools="bash sh git sed awk grep find cut sort mktemp cp mv rm mkdir basename dirname tr date stat paste head tail wc printf env xargs ln"
  local t p dir result=""
  for t in $tools; do
    p=$(command -v "$t" 2>/dev/null) || continue
    case "$p" in /*) ;; *) continue ;; esac
    dir=${p%/*}
    # install.sh's own default bin dir (design.md section 1): excluded even
    # if it happens to hold one of the tools above, so a maintainer's real
    # ~/.local/bin/jig is never reachable through this constructed PATH.
    case "$dir" in */.local/bin) continue ;; esac
    case ":$result:" in *":$dir:"*) ;; *) result="$result:$dir" ;; esac
  done
  printf '%s\n' "${result#:}"
}

# _SU_GLOBAL_SCRIPTS_DIR — set by su_link_global when `ln -s` cannot make a
# real link here (Windows Git Bash copies instead): the framework's own
# scripts/ directory, to be put on PATH directly instead of the su_bin
# symlink. Empty means the bin-dir symlink is in play, as on every platform
# where it works.
_SU_GLOBAL_SCRIPTS_DIR=""

# su_link_global <framework-dir> — expose <framework-dir>/scripts/jig as "the
# global jig" every su_jig/su_path call finds. When `ln -s` makes a real
# symlink here (macOS/Linux, this repository's default), a real symlink is
# placed at su_bin/jig, exactly as install.sh's own bin-dir layout
# (design.md §1) -- unchanged from what every fixture builder did before.
# Where it does not (Windows Git Bash copies instead of linking: a copied jig
# looks for lib/ beside itself and dies with "no such file or directory"),
# no link is attempted; su_path and su_jig instead reach
# <framework-dir>/scripts directly, the same PATH fallback install.sh itself
# uses (_install_symlinks_work). One decision, made once per fixture, so
# every place in this file that used to hardcode
# `ln -s ".../scripts/jig" "$(su_bin)/jig"` calls this instead.
su_link_global() {
  local fw="$1" bin
  bin=$(su_bin)
  mkdir -p "$bin"
  rm -f "$bin/jig"
  if ln -s "$fw/scripts/jig" "$bin/jig" 2>/dev/null && [ -L "$bin/jig" ]; then
    _SU_GLOBAL_SCRIPTS_DIR=""
    return 0
  fi
  rm -f "$bin/jig"
  _SU_GLOBAL_SCRIPTS_DIR=$(cd -P "$fw/scripts" && pwd -P)
}

# su_global_jig — the executable su_jig invokes directly: the su_bin symlink,
# or (su_link_global's fallback) the framework's own scripts/jig.
su_global_jig() {
  if [ -n "$_SU_GLOBAL_SCRIPTS_DIR" ]; then
    printf '%s/jig\n' "$_SU_GLOBAL_SCRIPTS_DIR"
  else
    printf '%s/jig\n' "$(su_bin)"
  fi
}

su_path() {
  if [ -n "$_SU_GLOBAL_SCRIPTS_DIR" ]; then
    printf '%s:%s\n' "$_SU_GLOBAL_SCRIPTS_DIR" "$(su_system_path)"
  else
    printf '%s:%s\n' "$(su_bin)" "$(su_system_path)"
  fi
}

# Run the fixture's global jig (the symlink at su_bin, or su_link_global's
# PATH fallback) as `jig self-update` would find it via PATH.
su_jig() { env PATH="$(su_path)" "$(su_global_jig)" "$@"; }

# su_jig_git_logged <log> <args...> — su_jig, but with a `git` ahead of
# everything else on PATH that logs every invocation's GIT_TERMINAL_PROMPT
# and GIT_SSH_COMMAND to <log> before delegating to the real one
# (stub_git_env_log_dir, tests/lib/assert.sh). This task's own test, not part
# of the fixture: a plain su_jig call never needs it.
su_jig_git_logged() {
  local log="$1"
  shift
  env PATH="$(stub_git_env_log_dir "$log"):$(su_path)" "$(su_global_jig)" "$@"
}

# Run a project's installed copy, the same way its own users would.
su_installed_jig() {
  local proj="$1"
  shift
  env PATH="$(su_path)" "$proj/.ai/scripts/jig" "$@"
}

# su_copy_framework_files <dest> — everything a framework source root needs
# (scripts/, skills/, templates/, adapters/, profiles/, ...), copied from
# this repository's own checkout. Mirrors upgrade.t.sh's _mk_source_v2, minus
# this checkout's own .git (a worktree pointer file, never wanted here) and
# its .claude/.codex (this repository dogfoods itself, so those hold
# committed symlinks -- git mode 120000 -- to its own skills/; a framework
# source root never reads its own .claude/.codex, only adapters/<name>, so
# skipping them changes nothing a test observes). Copying them verbatim
# flooded the log on Windows Git Bash, where `ln -s` cannot reproduce a
# symlink and either errors per entry or checks one out as a plain text file
# pointing nowhere.
su_copy_framework_files() {
  local dest="$1" entry name
  mkdir -p "$dest"
  for entry in "$JIG_HOME"/* "$JIG_HOME"/.[!.]*; do
    [ -e "$entry" ] || continue
    name=$(basename "$entry")
    case "$name" in .git | .claude | .codex) continue ;; esac
    cp -R "$entry" "$dest/"
  done
}

# su_set_version <dir> <version> — rewrite a source tree's scripts/VERSION
# and the JIG_VERSION scripts/lib/version.sh repeats (atomic tmp+mv, per shell
# conventions).
su_set_version() {
  local dir="$1" version="$2" f tmp
  f="$dir/scripts/lib/version.sh"
  tmp="$f.tmp.$$"
  sed 's/^JIG_VERSION=.*/JIG_VERSION="'"$version"'"/' "$f" > "$tmp"
  mv "$tmp" "$f"
  printf '%s\n' "$version" > "$dir/scripts/VERSION.tmp.$$"
  mv "$dir/scripts/VERSION.tmp.$$" "$dir/scripts/VERSION"
}

# su_build_source <dir> — a fresh git checkout at <dir>, version 0.1.0,
# tagged v0.1.0, able to run its own scripts/jig and to be `jig init --from`.
su_build_source() {
  local dir="$1"
  # Copy first, then init: su_copy_framework_files removes any .git it
  # copied in from $JIG_HOME, which would otherwise clobber a .git created
  # beforehand.
  su_copy_framework_files "$dir"
  (cd "$dir" && git init -q . && git symbolic-ref HEAD refs/heads/main)
  su_set_version "$dir" 0.1.0
  (cd "$dir" && git add -A && git commit -q -m "v0.1.0" && git tag -a v0.1.0 -m v0.1.0)
}

# su_commit_release <dir> <version> — bump JIG_VERSION, commit, tag
# v<version>. For a plain (untagged) commit, use su_commit_plain instead.
su_commit_release() {
  local dir="$1" version="$2"
  su_set_version "$dir" "$version"
  (cd "$dir" && git add -A && git commit -q -m "release $version" && git tag -a "v$version" -m "v$version")
}

# su_commit_plain <dir> <name> — an ordinary commit that does not touch
# JIG_VERSION and carries no tag, for the branch-channel "version unchanged"
# case.
su_commit_plain() {
  local dir="$1" name="$2"
  (cd "$dir" && printf '%s\n' "$name" > "$name.txt" && git add "$name.txt" && git commit -q -m "$name")
}

# su_build_upstream <work> <upstream> — a bare remote outside any project
# fixture, with <work>'s main branch and tags pushed to it, <work>'s origin
# pointed at it.
su_build_upstream() {
  local work="$1" upstream="$2"
  git init -q --bare "$upstream"
  # A bare repo's own default branch may be "master" regardless of what the
  # pushing client uses; without this a clone's HEAD points at a ref that
  # was never pushed ("main") and checks out nothing.
  git -C "$upstream" symbolic-ref HEAD refs/heads/main
  (cd "$work" && git remote add origin "$upstream" && git push -q origin main --tags)
}

# su_push <work> — push whatever is new in <work> to its already-configured origin.
su_push() { (cd "$1" && git push -q origin main --tags); }

# su_clone_global_detached <upstream> <tag> — the fixture "global install":
# a clone of <upstream> detached at <tag>, exposed the way `jig self-update`
# finds a global install (su_link_global: install.sh's own layout,
# design.md section 1, or its PATH fallback where a symlink cannot be made).
su_clone_global_detached() {
  local upstream="$1" tag="$2" share
  share=$(su_share)
  mkdir -p "$(dirname "$share")"
  git clone -q "$upstream" "$share"
  (cd "$share" && git checkout -q --detach "$tag")
  su_link_global "$share"
}

# su_clone_global_branch <upstream> — the fixture "global install" on branch
# main, tracking origin/main (a developer's checkout, `--ref main`).
su_clone_global_branch() {
  local upstream="$1" share
  share=$(su_share)
  mkdir -p "$(dirname "$share")"
  git clone -q "$upstream" "$share"
  su_link_global "$share"
}

# su_init_project <source> <project> [jig-init-args...] — a project
# initialised from <source> via the real jig (setup only; not itself under
# test). Uses $JIG_BIN directly, never PATH, so su_path's fixture PATH plays
# no part in building the fixture.
su_init_project() {
  local source="$1" proj="$2"
  shift 2
  mkdir -p "$proj"
  (
    cd "$proj" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    printf '# project\n' > README.md
    git add README.md
    git commit -q -m init
    jig init --from "$source" "$@" >/dev/null
  )
}

# su_tree_digest <dir> — one hash summarising every file's content under
# <dir>, order-independent of mtime/mode: sorted paths, each blob-hashed,
# the list of hashes hashed again. Used to prove a copy-mode project's
# installed files are byte-identical before and after self-update (AC-08).
su_tree_digest() {
  (cd "$1" && find . -type f | LC_ALL=C sort | xargs -n1 git hash-object) | git hash-object --stdin
}

# --- AC-01: detached checkout, release-tag channel --------------------------

test_self_update_detached_updates_to_newer_release_tag() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"

  local share head tag_commit
  share=$(su_share)
  head=$(git -C "$share" rev-parse HEAD)
  tag_commit=$(git -C "$share" rev-parse 'v0.2.0^{commit}')
  assert_eq "$tag_commit" "$head" "HEAD must land exactly on the new release tag"

  run su_jig version
  assert_contains "$OUT" "jig 0.2.0"
}

test_self_update_detached_rerun_reports_already_current() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  run su_jig self-update
  assert_eq 0 "$RC"
  assert_contains "$OUT" "self-update: already current at 0.1.0 ("

  local share head_before head_after
  share=$(su_share)
  head_before=$(git -C "$share" rev-parse HEAD)
  run su_jig self-update
  assert_eq 0 "$RC"
  assert_contains "$OUT" "self-update: already current at 0.1.0 ("
  head_after=$(git -C "$share" rev-parse HEAD)
  assert_eq "$head_before" "$head_after" "a repeat self-update must not move HEAD"
}

# A tag that is numerically older but lexically larger (0.9.0 vs 0.10.0) must
# never be picked: version.sh's ordering is field-by-field arithmetic, not
# string comparison (design.md section 3; AC-01).
test_self_update_detached_ignores_lexically_larger_older_tag() {
  su_build_source "$HOME/work"
  su_commit_release "$HOME/work" 0.10.0
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.10.0

  su_commit_release "$HOME/work" 0.9.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: already current at 0.10.0 ("

  local share head
  share=$(su_share)
  head=$(git -C "$share" rev-parse HEAD)
  assert_eq "$(git -C "$share" rev-parse 'v0.10.0^{commit}')" "$head" \
    "a numerically older tag must never be selected"
}

test_self_update_detached_ignores_prerelease_tag() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  (cd "$HOME/work" && git tag -a v0.2.0-rc1 -m rc1)
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: already current at 0.1.0 ("
}

# A tag whose content disagrees with its own name must be caught, not
# silently installed (design AC-01: "jig_version_of <global> must equal the
# tag's version; otherwise print the discrepancy ... and exit non-zero").
test_self_update_detached_tag_version_mismatch_fails() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  su_set_version "$HOME/work" 9.9.9
  (cd "$HOME/work" && git add -A && git commit -q -m "mislabeled release" && git tag -a v0.3.0 -m v0.3.0)
  su_push "$HOME/work"

  local share release_commit
  share=$(su_share)
  release_commit=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must fail on a tag/version mismatch: $OUT"
  # The checkout at the tag declares 9.9.9 under a v0.3.0 tag, so it is not a
  # release and the version it reports carries its commit.
  assert_contains "$OUT" "v0.3.0 reports version 9.9.9+"
  assert_contains "$OUT" "(expected 0.3.0); staying at 0.1.0"
  # The checkout goes back to the release it came from: left on the bad tag,
  # the next run would read it as current and report nothing wrong.
  assert_eq "$release_commit" "$(git -C "$share" rev-parse HEAD)" "HEAD must return to v0.1.0"

  run su_jig self-update
  [ "$RC" != 0 ] || fail "a second run must report the mismatch again, not 'already current': $OUT"
  assert_not_contains "$OUT" "already current"
}

# fetch-never-waits-for-a-prompt: self-update runs unattended too (a CI job,
# a scheduled task), so `git fetch --tags origin` must never sit waiting for
# a credential prompt. Asserted on the actual invocation
# (stub_git_env_log_dir), the same way housekeeping's own fetch is: a local
# bare upstream never prompts for anything either way.
test_self_update_detached_fetch_never_waits_for_a_prompt() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  local log="$HOME/git-calls.log"
  run su_jig_git_logged "$log" self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"

  assert_file "$log"
  local fetch_line
  fetch_line=$(grep 'ARGS=.*fetch --tags origin' "$log") \
    || fail "no logged git fetch --tags origin call: $(cat "$log")"
  assert_contains "$fetch_line" "TERMINAL_PROMPT=0"
  case "$fetch_line" in
    *"BatchMode=yes"*) ;;
    *) fail "GIT_SSH_COMMAND must carry -o BatchMode=yes: $fetch_line" ;;
  esac
}

# The pull and the fetch run against Jig's own source tree, so it is that tree's
# SSH command they carry, not the project's (nor a global one): the project and
# the source name different keys here.
test_self_update_ssh_command_is_the_source_trees_not_the_projects() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"
  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"
  unset GIT_SSH_COMMAND GIT_SSH GIT_SSH_VARIANT
  git config --global core.sshCommand "ssh -i /keys/project"
  git -C "$(su_share)" config core.sshCommand "ssh -i /keys/source"

  local log="$HOME/git-calls.log"
  run su_jig_git_logged "$log" self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  local pull_line
  pull_line=$(grep 'ARGS=.*pull --ff-only' "$log") \
    || fail "no logged git pull --ff-only call: $(cat "$log")"
  assert_contains "$pull_line" "SSH_COMMAND=ssh -i /keys/source -o BatchMode=yes"
  assert_not_contains "$pull_line" "/keys/project"
}

# --- AC-01a: branch channel, and detached-but-not-a-release refusal --------

test_self_update_branch_with_upstream_fast_forwards() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"

  local share
  share=$(su_share)
  assert_eq "$(git -C "$HOME/work" rev-parse HEAD)" "$(git -C "$share" rev-parse HEAD)" \
    "a branch checkout must fast-forward to the pushed commit"
  assert_eq "refs/heads/main" "$(git -C "$share" symbolic-ref HEAD)" "must stay on the branch"
}

test_self_update_branch_pull_never_waits_for_a_prompt() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  local log="$HOME/git-calls.log"
  run su_jig_git_logged "$log" self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"

  assert_file "$log"
  local pull_line
  pull_line=$(grep 'ARGS=.*pull --ff-only' "$log") \
    || fail "no logged git pull --ff-only call: $(cat "$log")"
  assert_contains "$pull_line" "TERMINAL_PROMPT=0"
  case "$pull_line" in
    *"BatchMode=yes"*) ;;
    *) fail "GIT_SSH_COMMAND must carry -o BatchMode=yes: $pull_line" ;;
  esac
}

test_self_update_branch_fast_forward_reports_version_unchanged() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_plain "$HOME/work" unrelated
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: source updated, version unchanged at 0.1.0 ("
}

# adr-20261106-copy-mode-projects-take-released-code-only: a pull on a branch
# lands on code no release contains, and says that copy-mode projects will not
# take it. The number is still the release's, so the update line names the
# plain number, never the build.
test_self_update_branch_pull_warns_about_the_development_channel() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_plain "$HOME/work" unrelated
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "a warning is not a failure: $OUT"
  assert_contains "$OUT" "self-update: source updated, version unchanged at 0.1.0 ("
  assert_not_contains "$OUT" "0.1.0+"
  assert_contains "$OUT" "the global jig is on the development channel (on branch main at "
  assert_contains "$OUT" "copy-mode projects will not take files from it without --unreleased"
}

# The warning goes to stderr: whatever reads the update line is not handed it.
test_self_update_branch_development_channel_warning_is_on_stderr() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_plain "$HOME/work" unrelated
  su_push "$HOME/work"

  local out="$HOME/su-out.txt"
  su_jig self-update > "$out" 2>/dev/null
  assert_file_contains "$out" "self-update: source updated, version unchanged at 0.1.0 ("
  assert_not_contains "$(cat "$out")" "development channel"
}

test_self_update_branch_pull_onto_a_release_commit_does_not_warn() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"
  assert_not_contains "$OUT" "development channel"
}

test_self_update_detached_at_non_release_commit_is_refused() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"
  local share
  share=$(su_share)
  # main's tip is the v0.1.0-tagged commit itself; add one more, untagged,
  # commit so detaching HEAD lands somewhere that is genuinely not a release.
  (cd "$share" && printf 'untagged\n' > untagged.txt && git add untagged.txt \
     && git commit -q -m untagged && git checkout -q --detach HEAD)

  local head_before status_before
  head_before=$(git -C "$share" rev-parse HEAD)
  status_before=$(git -C "$share" status --porcelain)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse a non-release detached commit: $OUT"
  assert_contains "$OUT" "detached at a commit that is not a release tag"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
  assert_eq "$status_before" "$(git -C "$share" status --porcelain)" "working tree must not change"
}

# --- AC-02 / AC-08: delegation from an installed project; copy mode stays
#                    pinned until an explicit `jig upgrade` -------------------

test_self_update_copy_mode_project_delegates_and_stays_pinned() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  su_init_project "$HOME/work" "$HOME/project"

  local digest_before
  digest_before=$(su_tree_digest "$HOME/project/.ai/scripts")

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_installed_jig "$HOME/project" self-update
  assert_eq 0 "$RC" "delegated self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"

  run su_jig version
  assert_contains "$OUT" "jig 0.2.0"

  # AC-08: the copy-mode project's own installed files never moved.
  local digest_after
  digest_after=$(su_tree_digest "$HOME/project/.ai/scripts")
  assert_eq "$digest_before" "$digest_after" "a copy-mode project's files must stay pinned"

  run su_installed_jig "$HOME/project" version
  assert_contains "$OUT" "jig 0.1.0"
}

# --- AC-11: link mode acts directly, nothing to delegate to -----------------

test_self_update_link_mode_acts_without_delegation() {
  skip_unless_symlinks
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  local share
  share=$(su_share)
  su_init_project "$share" "$HOME/project" --link

  # Precondition for "nothing to delegate to": the project's installed
  # dispatcher and the global one are the same physical file (ARCHITECTURE.md,
  # install modes: link mode symlinks .ai/scripts straight into the source).
  assert_eq "$(cd -P "$share/scripts" && pwd -P)/jig" \
    "$(cd -P "$HOME/project/.ai/scripts" && pwd -P)/jig" \
    "link mode must resolve to the same executable as the global"

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_installed_jig "$HOME/project" self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"

  run su_installed_jig "$HOME/project" version
  assert_contains "$OUT" "jig 0.2.0"
}

# --- AC-03: negative fixtures leave HEAD and files untouched ----------------

test_self_update_refuses_dirty_tracked_change() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  local share
  share=$(su_share)
  printf '# dirty\n' >> "$share/scripts/lib/version.sh"

  local head_before
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse a dirty checkout: $OUT"
  assert_contains "$OUT" "uncommitted changes"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
  assert_file_contains "$share/scripts/lib/version.sh" "# dirty"
}

test_self_update_refuses_dirty_untracked_file() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  local share
  share=$(su_share)
  printf 'scratch\n' > "$share/scratch.txt"

  local head_before
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse an untracked file: $OUT"
  assert_contains "$OUT" "uncommitted changes"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
  assert_file "$share/scratch.txt"
}

test_self_update_refuses_when_source_not_a_git_checkout() {
  local plain
  plain=$(su_share)
  su_copy_framework_files "$plain"
  su_link_global "$plain"

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse a non-Git source: $OUT"
  assert_contains "$OUT" "not a git checkout"
}

test_self_update_refuses_when_nested_inside_another_worktree() {
  local outer="$HOME/outer" nested
  mkdir -p "$outer"
  (cd "$outer" && git init -q . && git symbolic-ref HEAD refs/heads/main \
     && printf 'x\n' > r.md && git add r.md && git commit -q -m init)
  nested="$outer/fw"
  su_copy_framework_files "$nested"
  (cd "$outer" && git add -A && git commit -q -m "add nested framework")
  su_link_global "$nested"

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse a nested worktree: $OUT"
  assert_contains "$OUT" "nested inside another git worktree"
}

test_self_update_refuses_branch_without_upstream() {
  su_build_source "$HOME/work"
  local share
  share=$(su_share)
  mkdir -p "$(dirname "$share")"
  # A git clone, not `cp -R`: `cp` recreates the framework's committed
  # relative symlinks with the OS's own `cp` semantics rather than git's,
  # and on Windows the copy reads back with different link text than the
  # original even though the link still resolves. Git then sees the tree as
  # modified, so self-update refused for "uncommitted changes" before it
  # ever reached the upstream check this test is about. Cloning checks the
  # symlinks out the same way every other fixture in this file does
  # (su_clone_global_detached, su_clone_global_branch); dropping the
  # tracking branch afterwards leaves a clean tree on a branch with no
  # upstream, which is the condition under test.
  #
  # core.createObject=rename: on the macOS runner this clone died now and then
  # with "fatal: hardlink different from source at .../objects/pack/tmp_pack_*"
  # (git links a finished temporary file into place and checks the inode it
  # got back), which deleted the half-made clone and left .local/bin/jig
  # dangling: the symptom was "env: .../.local/bin/jig: No such file or
  # directory" instead of "no upstream". Rename never takes that path. The
  # clone is also checked, so a failure names itself.
  git -c core.createObject=rename clone -q "$HOME/work" "$share" \
    || fail "could not clone the source checkout into $share"
  git -C "$share" branch --unset-upstream
  su_link_global "$share"

  local head_before
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse a branch with no upstream: $OUT"
  assert_contains "$OUT" "no upstream"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
}

# --- AC-04: pull divergence and transport failure ---------------------------

test_self_update_branch_pull_diverged_fails_without_merge() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"

  su_commit_plain "$HOME/work" remote-change
  su_push "$HOME/work"

  local share
  share=$(su_share)
  (cd "$share" && printf 'local\n' > local.txt && git add local.txt && git commit -q -m "local change")

  local head_before
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must fail on divergence: $OUT"
  assert_contains "$OUT" "git pull --ff-only failed"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
  local parents
  parents=$(git -C "$share" rev-list --parents -n1 HEAD | wc -w | tr -d ' ')
  assert_eq 2 "$parents" "no merge commit may be created (single-parent HEAD)"
}

test_self_update_branch_pull_unreachable_remote_fails() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"
  local share
  share=$(su_share)
  git -C "$share" remote set-url origin "$HOME/does-not-exist.git"

  local head_before
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must fail when the remote is unreachable: $OUT"
  assert_contains "$OUT" "git pull --ff-only failed"

  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
}

# --- no global executable ----------------------------------------------------

test_self_update_dies_when_no_global_jig_on_path() {
  # $JIG_BIN is invoked directly (an absolute path, no PATH lookup needed to
  # find it); the PATH it runs with has no `jig` entry at all, so
  # jig_global_executable's own `command -v jig` finds nothing.
  run env PATH="$(su_system_path)" "$JIG_BIN" self-update
  [ "$RC" != 0 ] || fail "self-update must fail with no global jig on PATH: $OUT"
  assert_contains "$OUT" "no global jig on PATH"
  assert_contains "$OUT" "install.sh"
}

test_self_update_refuses_untracked_file_hidden_by_git_config() {
  # status.showUntrackedFiles=no makes plain `git status --porcelain` print
  # nothing for untracked files; the clean-checkout check must not inherit it.
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  local share head_before
  share=$(su_share)
  git -C "$share" config status.showUntrackedFiles no
  printf 'scratch\n' > "$share/scratch.txt"
  head_before=$(git -C "$share" rev-parse HEAD)

  run su_jig self-update
  [ "$RC" != 0 ] || fail "self-update must refuse an untracked file hidden by config: $OUT"
  assert_contains "$OUT" "uncommitted changes"
  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move"
}

test_self_update_rejects_arguments() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0

  run su_jig self-update --force
  assert_eq 1 "$RC"
  assert_contains "$OUT" "unknown argument: --force"
}

# --- the per-user pr-review skill ---------------------------------------------
# (adr-20261112-the-pr-review-skill-is-installed-per-user)

test_self_update_places_the_pr_review_skill_and_leaves_a_foreign_one() {
  skip_unless_symlinks
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  mkdir -p "$HOME/.claude" "$HOME/.agents/skills/jig-pr-review" "$HOME/.codex"
  printf 'mine\n' > "$HOME/.agents/skills/jig-pr-review/SKILL.md"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "pr-review skill: linked $HOME/.claude/skills/jig-pr-review"
  assert_contains "$OUT" "pr-review skill: left alone $HOME/.agents/skills/jig-pr-review (not installed by Jig)"
  assert_symlink "$HOME/.claude/skills/jig-pr-review"
  assert_file "$HOME/.claude/skills/jig-pr-review/SKILL.md"
  assert_eq "mine" "$(cat "$HOME/.agents/skills/jig-pr-review/SKILL.md")"
}


# --- origin left at fapost-lab/jig by an install made before the move -------
# (adr-20261118-jig-lives-in-its-own-organisation). No network: the share's
# own url.<upstream>.insteadOf sends the GitHub address to the local bare
# remote, and the raw remote.origin.url shows what self-update wrote.

# su_point_origin <url> <github-url-to-serve-locally> — set the global
# install's origin to <url> and route <github-url> to $HOME/upstream.git.
su_point_origin() {
  local share
  share=$(su_share)
  git -C "$share" config url."$HOME/upstream.git".insteadOf "$2"
  git -C "$share" remote set-url origin "$1"
}

test_self_update_repoints_https_origin_from_fapost_lab() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  su_point_origin https://github.com/fapost-lab/jig.git https://github.com/fapost-jig/jig.git

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: origin moved: https://github.com/fapost-lab/jig.git -> https://github.com/fapost-jig/jig.git"
  assert_contains "$OUT" "self-update: updated 0.1.0 -> 0.2.0"
  assert_eq "https://github.com/fapost-jig/jig.git" "$(git -C "$(su_share)" config --get remote.origin.url)"
}

test_self_update_repoints_ssh_origin_from_fapost_lab_on_a_branch() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_branch "$HOME/upstream.git"
  su_point_origin git@github.com:fapost-lab/jig.git git@github.com:fapost-jig/jig.git

  su_commit_release "$HOME/work" 0.2.0
  su_push "$HOME/work"

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_contains "$OUT" "self-update: origin moved: git@github.com:fapost-lab/jig.git -> git@github.com:fapost-jig/jig.git"
  assert_eq "git@github.com:fapost-jig/jig.git" "$(git -C "$(su_share)" config --get remote.origin.url)"

  run su_jig self-update
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "origin moved" "a repointed origin is not moved again"
}

test_self_update_leaves_any_other_origin_alone() {
  su_build_source "$HOME/work"
  su_build_upstream "$HOME/work" "$HOME/upstream.git"
  su_clone_global_detached "$HOME/upstream.git" v0.1.0
  su_point_origin https://github.com/someone/jig.git https://github.com/someone/jig.git

  run su_jig self-update
  assert_eq 0 "$RC" "self-update should succeed: $OUT"
  assert_not_contains "$OUT" "origin moved"
  assert_eq "https://github.com/someone/jig.git" "$(git -C "$(su_share)" config --get remote.origin.url)"
}
