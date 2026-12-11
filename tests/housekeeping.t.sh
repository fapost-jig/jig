# Tests for `jig housekeeping` (domains/housekeeping; ADR-0005; ADR-0006).
#
# Every scenario that runs `jig housekeeping` or `jig status` is held by the TypeScript port's own tests
# (next/ts/test/hk-*.test.ts and housekeeping.test.ts; task bash-tests-to-ts-5). What stays here calls bash library
# functions directly: the policy table, the lock, the leftover cleanup, the upgrade-branch and branch-name rules, the
# forge readers and the forge row filter. They go with the bash libraries (delete-bash); each names the port test of
# the same decision in the task's ledger.
# shellcheck shell=bash

hk_setup() {
  fixture_jig_repo
  # Most tests exercise the policy and the purge, not the network: without
  # this every run would try to fetch and reach for `gh`, and the forge tier
  # would answer differently on a maintainer's machine than in CI.
  hk_cfg forge none
  hk_cfg housekeeping.fetch false
}

# hk_cfg <key> <value> — rewrite one line of the project's config.yaml.
hk_cfg() {
  sed "s|^$1:.*|$1: $2|" .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml
}

# hk_tick — move git's clock ten seconds past the previous tick, starting from
# now. Ancestry tells a branch's own commit from one the base already had by
# when each ref moved, and a tie goes to the base (ADR-0032), so a test that
# commits and merges within one second would read its own work as foreign.
# Call it before every git command that moves a ref the test relies on. The
# clock lives in the repository's git directory: it survives the subshells a
# helper runs in, is shared with the repository's worktrees, and never shows up
# in `git status` — a clock in HOME did, whenever the test repository was HOME.
hk_tick() {
  local clock now
  clock="$(git rev-parse --git-common-dir)/hk-clock"
  if [ -f "$clock" ]; then
    now=$(( $(cat "$clock") + 10 ))
  else
    now=$(( $(date +%s) + 10 ))
  fi
  printf '%s\n' "$now" > "$clock"
  export GIT_COMMITTER_DATE="@$now +0000" GIT_AUTHOR_DATE="@$now +0000"
}

# Call housekeeping_decide directly. The policy is a pure function, so the
# whole domains/housekeeping table is testable without a git repository or a workspace.
hk_decide() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    housekeeping_decide "$@"
  ' _ "$@"
}

# hk_lock_acquire <dir> — call _hk_lock_acquire directly, the same way
# hk_decide calls housekeeping_decide: source the libraries in a subshell,
# set JIG_PROJECT (the "checkout:" field _hk_lock_acquire records) to the
# current directory, and invoke the function under test.
hk_lock_acquire() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    JIG_PROJECT="$PWD"
    _hk_lock_acquire "$1"
  ' _ "$@"
}

# hk_lock_release <dir> — call _hk_lock_release directly.
hk_lock_release() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    _hk_lock_release "$1"
  ' _ "$@"
}

# hk_leftover <path> — call jig_worktree_leftover directly, the same way
# hk_decide calls housekeeping_decide: source the libraries in a subshell and
# invoke the function under test, so its exit code is the caller's.
hk_leftover() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    jig_worktree_leftover "$@"
  ' _ "$@"
}

# hk_link <target-abs> <link-abs> — plant a directory link the same way the
# framework itself would (jig_link_dir, common.sh): a real symlink on
# macOS/Linux, an NTFS junction on Windows Git Bash, where plain `ln -s`
# copies instead of linking -- exactly the case `jig_worktree_leftover`
# exists to clean up (its own comment: "measured on windows-latest"). Skips
# the calling test when neither kind of link can be made here.
hk_link() { plant_dir_link "$1" "$2"; }

# --- policy table (domains/housekeeping) -------------------------------------------------

test_housekeeping_decide_consolidated_merged_purges() {
  assert_eq "purge" "$(hk_decide consolidated merged "" 1 14 60)"
}

# --- released (ADR-0040): a phase merged into an epic that has not itself ----
# reached the default branch is kept, not purged, until it has.

test_housekeeping_decide_consolidated_merged_released_true_purges() {
  # Explicit true is the same as the default omitted above.
  assert_eq "purge" "$(hk_decide consolidated merged "" 1 14 60 true)"
}

test_housekeeping_decide_consolidated_merged_released_false_preserves_flagged() {
  assert_eq "preserve base-unreleased" "$(hk_decide consolidated merged "" 1 14 60 false)"
}

test_housekeeping_decide_active_merged_ignores_released() {
  # A phase still active or ready needs a human regardless of where its base
  # stands: needs-consolidation is unaffected by released.
  assert_eq "preserve needs-consolidation" "$(hk_decide active merged "" 1 14 60 false)"
  assert_eq "preserve needs-consolidation" "$(hk_decide ready merged "" 1 14 60 false)"
}

test_housekeeping_decide_released_only_matters_for_consolidated_merged() {
  # Every other status:remote pair is unaffected by released, false or true.
  local st remote
  for st in active ready consolidated abandoned; do
    for remote in open closed unknown; do
      [ "$st:$remote" = "consolidated:merged" ] && continue
      assert_eq "$(hk_decide "$st" "$remote" "" 1 14 60 true)" \
        "$(hk_decide "$st" "$remote" "" 1 14 60 false)" "released changed $st/$remote"
    done
  done
}

test_housekeeping_decide_active_merged_needs_consolidation() {
  assert_eq "preserve needs-consolidation" "$(hk_decide active merged "" 1 14 60)"
}

test_housekeeping_decide_ready_merged_needs_consolidation() {
  assert_eq "preserve needs-consolidation" "$(hk_decide ready merged "" 1 14 60)"
}

test_housekeeping_decide_open_preserves_every_status() {
  local st
  for st in active ready consolidated abandoned; do
    assert_eq "preserve" "$(hk_decide "$st" open "" 1 14 60)" "status $st on open"
  done
}

test_housekeeping_decide_closed_flags_abandoned_question() {
  assert_eq "preserve abandoned?" "$(hk_decide active closed "" 1 14 60)"
  assert_eq "preserve abandoned?" "$(hk_decide ready closed "" 1 14 60)"
}

test_housekeeping_decide_unknown_preserves_every_status() {
  local st
  for st in active ready consolidated; do
    assert_eq "preserve" "$(hk_decide "$st" unknown "" 1 14 60)" "status $st on unknown"
  done
}

test_housekeeping_decide_abandoned_archives_only_past_ttl() {
  assert_eq "preserve" "$(hk_decide abandoned unknown "" 14 14 60)" "at the ttl"
  assert_eq "archive" "$(hk_decide abandoned unknown "" 15 14 60)" "past the ttl"
}

test_housekeeping_decide_abandoned_archives_regardless_of_remote() {
  local remote
  for remote in merged open closed unknown; do
    assert_eq "archive" "$(hk_decide abandoned "$remote" "" 30 14 60)" "abandoned on $remote"
  done
}

test_housekeeping_decide_stale_unfinished_task_is_archived() {
  assert_eq "preserve" "$(hk_decide active unknown "" 60 14 60)" "at stale_after"
  assert_eq "archive" "$(hk_decide active unknown "" 61 14 60)" "past stale_after"
  assert_eq "archive" "$(hk_decide ready unknown "" 61 14 60)"
  assert_eq "archive" "$(hk_decide active unknown true 99 14 60)" "paused or not"
}

test_housekeeping_decide_stale_task_with_a_flag_or_a_pull_request_is_not_archived() {
  # Semantic lifecycle beats age: a merged, closed or open pull request has
  # something to say, so the task is flagged, never archived.
  assert_eq "preserve needs-consolidation,STALE_CANDIDATE" \
    "$(hk_decide active merged "" 99 14 60)"
  assert_eq "preserve abandoned?,STALE_CANDIDATE" "$(hk_decide active closed "" 99 14 60)"
  assert_eq "preserve STALE_CANDIDATE" "$(hk_decide active open "" 99 14 60)"
  assert_eq "preserve STALE_CANDIDATE" "$(hk_decide ready open true 99 14 60)"
}

test_housekeeping_decide_consolidated_is_never_archived() {
  assert_eq "preserve STALE_CANDIDATE" "$(hk_decide consolidated unknown "" 99 14 60)"
  assert_eq "purge" "$(hk_decide consolidated merged "" 99 14 60)"
}

test_housekeeping_decide_consolidated_never_started_is_purged() {
  # Arguments: status remote paused age ttl stale released from reason started.
  # A closed task that never had a branch has no change whose landing could be
  # unknown: the person's close is the decision.
  assert_eq "purge" "$(hk_decide consolidated unknown "" 1 14 60 true "" "" false)"
  assert_eq "purge" "$(hk_decide consolidated unknown "" 99 14 60 true "" "" false)" "no stale flag"
  assert_eq "preserve" "$(hk_decide consolidated unknown "" 1 14 60 true "" "" true)"
  assert_eq "preserve" "$(hk_decide consolidated unknown "" 1 14 60)" "started omitted"
  assert_eq "preserve STALE_CANDIDATE" "$(hk_decide consolidated unknown "" 99 14 60 true "" "" true)"
  # Only a closed task with an unknown remote is affected.
  assert_eq "$(hk_decide consolidated closed "" 1 14 60)" \
    "$(hk_decide consolidated closed "" 1 14 60 true "" "" false)"
  assert_eq "$(hk_decide active unknown "" 99 14 60)" "$(hk_decide active unknown "" 99 14 60 true "" "" false)"
  assert_eq "$(hk_decide abandoned unknown "" 99 14 60)" "$(hk_decide abandoned unknown "" 99 14 60 true "" "" false)"
  assert_eq "$(hk_decide archived unknown "" 99 14 60)" "$(hk_decide archived unknown "" 99 14 60 true "" "" false)"
}

test_housekeeping_decide_archive_carries_no_stale_flag() {
  # The task is set aside by this very decision; a "look at this" marker on it
  # would say the opposite.
  assert_eq "archive" "$(hk_decide abandoned unknown "" 99 14 60)"
  assert_eq "archive" "$(hk_decide active unknown "" 99 14 60)"
}

test_housekeeping_decide_archived_is_preserved_and_never_stale() {
  assert_eq "preserve" "$(hk_decide archived unknown "" 1 14 60)"
  assert_eq "preserve" "$(hk_decide archived unknown "" 999 14 60)"
  assert_eq "preserve" "$(hk_decide archived open "" 999 14 60)"
  assert_eq "preserve" "$(hk_decide archived closed "" 999 14 60)"
}

test_housekeeping_decide_archived_merged_needs_consolidation() {
  # Its work landed after all.
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged "" 1 14 60)"
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged true 999 14 60)"
}

test_housekeeping_decide_archived_unfinished_and_merged_needs_consolidation() {
  # Archived while unfinished — stale, or by hand from active/ready — its work
  # landed with nobody's knowledge decision.
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged "" 1 14 60 true active stale)"
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged "" 1 14 60 true ready stale)"
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged "" 1 14 60 true active manual)"
  # Paused changes nothing, and neither does an archive from before the keys.
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged true 999 14 60 true active stale)"
  assert_eq "preserve needs-consolidation" "$(hk_decide archived merged "" 1 14 60 true "" "")"
}

test_housekeeping_decide_archived_abandoned_or_absorbed_and_merged_is_not_flagged() {
  # The question was answered when the task was set aside: abandoned:merged is
  # not flagged, and archiving it must not raise a flag the same facts did not
  # raise a day earlier. Flagged, it led to a loop nobody could finish:
  # unarchive gives back `abandoned`, whose close needs a fresh review of code
  # already reviewed elsewhere, and it went back to the archive by TTL.
  assert_eq "preserve" "$(hk_decide archived merged "" 1 14 60 true abandoned abandoned)"
  assert_eq "preserve" "$(hk_decide archived merged "" 1 14 60 true abandoned manual)"
  assert_eq "preserve" "$(hk_decide archived merged true 999 14 60 true abandoned abandoned)"
  # Absorbed: the receiver does its work, from whatever status.
  assert_eq "preserve" "$(hk_decide archived merged "" 1 14 60 true active absorbed)"
  assert_eq "preserve" "$(hk_decide archived merged "" 1 14 60 true ready absorbed)"
  assert_eq "preserve" "$(hk_decide archived merged true 999 14 60 true active absorbed)"
}

test_housekeeping_decide_abandoned_is_never_flagged_for_consolidation() {
  # An abandoned task has nothing to consolidate. Paused and merged, it used to
  # be flagged anyway: five tasks on this repository, exit 3 on every run.
  assert_eq "preserve" "$(hk_decide abandoned merged true 1 14 60)"
  assert_eq "preserve" "$(hk_decide abandoned merged "" 1 14 60)"
}

test_housekeeping_decide_closed_asks_only_a_task_that_is_not_abandoned_yet() {
  assert_eq "preserve" "$(hk_decide abandoned closed "" 1 14 60)"
  assert_eq "preserve abandoned?" "$(hk_decide consolidated closed "" 1 14 60)"
}

# --- pause is orthogonal (ADR-0012) ------------------------------------------

test_housekeeping_decide_paused_never_changes_the_action() {
  local st remote
  for st in active ready consolidated; do
    for remote in open closed unknown; do
      assert_eq "$(hk_decide "$st" "$remote" "" 1 14 60)" \
        "$(hk_decide "$st" "$remote" true 1 14 60)" "paused changed $st/$remote"
    done
  done
}

test_housekeeping_decide_paused_and_merged_still_needs_consolidation() {
  assert_eq "preserve needs-consolidation" "$(hk_decide active merged true 1 14 60)"
  assert_eq "preserve needs-consolidation" "$(hk_decide ready merged true 1 14 60)"
}

test_housekeeping_decide_paused_consolidated_merged_still_purges() {
  # Pause exempts a task from auto-resume, never from its lifecycle end.
  assert_eq "purge" "$(hk_decide consolidated merged true 1 14 60)"
}

test_housekeeping_decide_paused_is_still_reported_stale() {
  assert_eq "preserve STALE_CANDIDATE" "$(hk_decide active open true 99 14 60)"
}

# --- housekeeping's own lock (review, minor point) ---------------------------

test_housekeeping_lock_acquire_claims_a_fresh_directory() {
  local dir="$PWD/lock"
  run hk_lock_acquire "$dir"
  assert_eq 0 "$RC"
  assert_file_contains "$dir/busy/run" "pid: "
}

# hk_uutils_mkdir — put first on PATH a `mkdir` that answers as uutils' does at its
# worst: success though the directory is already there. Ubuntu 25.10 and later
# ship it, and two racing `mkdir`s both succeeded 110 times in 300 on
# ubuntu:26.04; this makes that race the rule, so a claim made by `mkdir` fails
# every time (adr-20261023-a-claim-is-an-exclusive-create).
hk_uutils_mkdir() {
  local real
  real=$(command -v mkdir)
  mkdir -p uubin
  printf '#!/bin/sh\nexec "%s" -p "$@"\n' "$real" > uubin/mkdir
  chmod +x uubin/mkdir
  PATH="$PWD/uubin:$PATH"
}

test_housekeeping_lock_is_held_where_mkdir_excludes_nobody() {
  hk_uutils_mkdir
  local dir="$PWD/lock"
  mkdir -p "$dir/busy"
  sleep 30 &
  local holder_pid=$!
  printf 'checkout: elsewhere\npid: %s\n' "$holder_pid" > "$dir/busy/run"

  run hk_lock_acquire "$dir"
  assert_eq 1 "$RC" "a live holder's lock was taken by a second claim"
  assert_file_contains "$dir/busy/run" "pid: $holder_pid"
  kill "$holder_pid" 2>/dev/null || true
}

test_housekeeping_lock_acquire_refuses_while_a_live_holder_has_it() {
  local dir="$PWD/lock"
  mkdir -p "$dir/busy"
  # A background process of this test's own is "another run": alive, and not
  # this call's own $$.
  sleep 30 &
  local holder_pid=$!
  printf 'checkout: elsewhere\npid: %s\n' "$holder_pid" > "$dir/busy/run"

  run hk_lock_acquire "$dir"
  assert_eq 1 "$RC" "a live holder must refuse the claim"
  kill "$holder_pid" 2>/dev/null || true
}

test_housekeeping_lock_acquire_reclaims_a_dead_holder() {
  local dir="$PWD/lock"
  mkdir -p "$dir/busy"
  printf 'checkout: elsewhere\npid: 999999999\n' > "$dir/busy/run"

  run hk_lock_acquire "$dir"
  assert_eq 0 "$RC" "a record whose pid is not alive must be reclaimed: $OUT"
  assert_file_contains "$dir/busy/run" "pid: "
}

test_housekeeping_lock_release_gives_the_record_back() {
  hk_setup
  # _hk_lock_release only ever removes the exact shape cmd_housekeeping
  # builds (RULES.md: no `rm -rf` on a path computed elsewhere), so the test
  # has to use that shape too, not an arbitrary directory.
  local dir="$PWD/.ai/runtime/housekeeping-lock"
  run hk_lock_acquire "$dir"
  assert_eq 0 "$RC"
  assert_dir "$dir/busy"

  hk_lock_release "$dir"
  assert_no_file "$dir/busy"
}

# --- jig_worktree_leftover (Windows leftover cleanup) -------------------------------------------------
# On Windows, `git worktree remove` (no --force) has been seen to exit 0 and
# leave the worktree directory behind, junction included (measured on
# windows-latest, 2026-09-14). `_hk_worktree_retire` calls this function only
# after git reported success and the path still exists. It must remove
# nothing but links and the now-empty directories, and never touch what a
# link points at: what the junction borrows -- the owner's whole task
# directory, or one workspace inside it where the fallback applies -- lives
# outside the worktree, and is the one thing here it would be catastrophic to
# delete (RULES.md).
# git is not exercised: macOS/Linux git removes the directory outright, so
# these call jig_worktree_leftover directly on a hand-built leftover, the way
# hk_decide calls housekeeping_decide.

# hk_leftover_owner <dir> — build a workspace a leftover's junction borrows
# from: a `state` file, a doc with real content, and a nested subdirectory
# with a file of its own, so a test can tell "moved/renamed" from "untouched".
hk_leftover_owner() {
  local dir="$1"
  mkdir -p "$dir/nested"
  printf 'task_id: T-1\nstatus: active\n' > "$dir/state"
  printf '# Design\n\nSome real content, byte for byte.\n' > "$dir/design.md"
  printf 'nested file content\n' > "$dir/nested/note.txt"
}

# hk_leftover_assert_owner_intact <dir> — the owner's files and their content
# are exactly what hk_leftover_owner wrote, nothing added or missing.
hk_leftover_assert_owner_intact() {
  local dir="$1"
  assert_file_contains "$dir/state" "task_id: T-1"
  assert_file_contains "$dir/design.md" "Some real content, byte for byte."
  assert_file_contains "$dir/nested/note.txt" "nested file content"
}

test_hk_worktree_leftover_removes_links_and_empty_dirs_keeps_owner_content() {
  mkdir owner
  hk_leftover_owner "$(pwd)/owner"
  local owner_abs wt_abs
  owner_abs=$(cd owner && pwd)

  mkdir -p wt/.ai/workspace/tasks
  hk_link "$owner_abs" wt/.ai/workspace/tasks/T-1
  # Extra empty directories a leftover can carry alongside the junction.
  mkdir -p wt/.ai/runtime/empty-a/empty-b
  mkdir -p wt/empty-top
  wt_abs=$(cd wt && pwd)

  run hk_leftover "$wt_abs"
  assert_eq 0 "$RC"
  assert_no_file "$wt_abs"
  hk_leftover_assert_owner_intact "$owner_abs"
}

test_hk_worktree_leftover_keeps_a_leftover_that_still_holds_a_file() {
  mkdir owner
  hk_leftover_owner "$(pwd)/owner"
  local owner_abs wt_abs
  owner_abs=$(cd owner && pwd)

  mkdir -p wt/.ai/workspace/tasks
  hk_link "$owner_abs" wt/.ai/workspace/tasks/T-1
  printf 'meeting notes\n' > wt/notes.txt
  wt_abs=$(cd wt && pwd)

  run hk_leftover "$wt_abs"
  [ "$RC" -ne 0 ] || fail "expected a non-zero exit: a regular file remained in $wt_abs"
  assert_dir "$wt_abs"
  assert_file "$wt_abs/notes.txt"
  assert_no_file "$wt_abs/.ai/workspace/tasks/T-1"
  hk_leftover_assert_owner_intact "$owner_abs"
}

test_hk_worktree_leftover_does_not_descend_into_a_linked_directory() {
  # find does not follow links (domains/housekeeping): a link inside the
  # leftover that points at a directory which itself holds a link and a file
  # must be left exactly as it is — only the link at the top is ever seen.
  mkdir target
  printf 'target data\n' > target/data.txt
  hk_link /nonexistent-leftover-probe target/inner-link
  local target_abs wt_abs
  target_abs=$(cd target && pwd)

  mkdir -p wt/.ai/workspace/tasks
  hk_link "$target_abs" wt/.ai/workspace/tasks/T-1
  wt_abs=$(cd wt && pwd)

  run hk_leftover "$wt_abs"
  assert_eq 0 "$RC"
  assert_no_file "$wt_abs"
  assert_file_contains "$target_abs/data.txt" "target data"
  [ -L "$target_abs/inner-link" ] || fail "a link inside the linked-to directory must survive untouched"
}

test_hk_worktree_leftover_handles_a_path_with_spaces() {
  mkdir "owner with spaces"
  hk_leftover_owner "$(pwd)/owner with spaces"
  local owner_abs wt_abs
  owner_abs=$(cd "owner with spaces" && pwd)

  mkdir -p "wt with spaces/.ai/workspace/tasks"
  hk_link "$owner_abs" "wt with spaces/.ai/workspace/tasks/T-1"
  wt_abs=$(cd "wt with spaces" && pwd)

  run hk_leftover "$wt_abs"
  assert_eq 0 "$RC"
  assert_no_file "$wt_abs"
  hk_leftover_assert_owner_intact "$owner_abs"
}

# --- superseded upgrade branches (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing) ---

# hk_set_version <version> — the manifest records Jig <version>.
hk_set_version() {
  sed "s|^jig.version:.*|jig.version: $1|" .ai/manifest > .ai/manifest.tmp
  mv .ai/manifest.tmp .ai/manifest
}

# hk_upgrade_setup — main records Jig 1.0.0, committed.
hk_upgrade_setup() {
  hk_setup
  hk_set_version 1.0.0
  git add -A
  git commit -q -m "jig init snapshot"
}

# hk_upgrade_branch <name> <version> — a branch cut from main with the one
# commit `jig upgrade` writes: the manifest moves to <version>. Stays on main.
hk_upgrade_branch() {
  hk_tick
  git checkout -q -b "$1" main
  hk_set_version "$2"
  git add .ai/manifest
  git commit -q -m "Upgrade Jig 1.0.0 -> $2"
  git checkout -q main
}

# hk_upgrade_base <version> — main moves on to Jig <version> by a commit of its
# own, so no upgrade branch is merged into it.
hk_upgrade_base() {
  hk_tick
  hk_set_version "$1"
  git commit -q -am "Upgrade Jig 1.0.0 -> $1"
}

# hk_upgrade_commit_on <branch> <file> — a commit of a person's on <branch>.
hk_upgrade_commit_on() {
  hk_tick
  git checkout -q "$1"
  printf 'mine\n' > "$2"
  git add "$2"
  git commit -q -m "my own work"
  git checkout -q main
}

# jig_upgrade_superseded and jig_upgrade_commits_are_jigs (common.sh), called
# directly in the repository the test built.
hk_upgrade_lib() {
  run bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    JIG_PROJECT="$PWD"
    JIG_AI_DIR=.ai
    '"$1"
}

test_jig_upgrade_superseded_needs_a_name_a_manifest_and_a_newer_base_that_agree() {
  hk_upgrade_setup
  hk_upgrade_branch jig/upgrade-1.5.0 1.5.0
  hk_upgrade_branch jig/upgrade-1.5.0-2 1.5.0
  hk_upgrade_branch jig/upgrade-1.6.0 1.5.0
  hk_upgrade_branch feature/x 1.5.0
  hk_upgrade_base 2.0.0

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  hk_upgrade_lib 'for b in jig/upgrade-1.5.0 jig/upgrade-1.5.0-2 jig/upgrade-1.6.0 feature/x; do
      if h=$(jig_upgrade_superseded "$b" "refs/heads/$b" refs/heads/main); then printf "%s=%s " "$b" "$h"; else printf "%s=no " "$b"; fi
    done
    if h=$(jig_upgrade_superseded jig/upgrade-2.0.0 refs/heads/jig/upgrade-1.5.0 refs/heads/main); then printf "name-newer=%s" "$h"; else printf "name-newer=no"; fi'
  assert_eq 0 "$RC"
  assert_eq "jig/upgrade-1.5.0=2.0.0 jig/upgrade-1.5.0-2=2.0.0 jig/upgrade-1.6.0=no feature/x=no name-newer=no" "$OUT"
}

test_jig_upgrade_commits_are_jigs_names_the_first_commit_that_is_not() {
  hk_upgrade_setup
  hk_upgrade_branch jig/upgrade-1.5.0 1.5.0
  hk_upgrade_commit_on jig/upgrade-1.5.0 mine.txt
  local foreign
  foreign=$(git rev-parse jig/upgrade-1.5.0)

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  hk_upgrade_lib 'if jig_upgrade_commits_are_jigs refs/heads/main refs/heads/jig/upgrade-1.5.0 1.5.0; then printf "jigs"; else printf "not:%s" "$JIG_UPGRADE_NOT_JIGS"; fi
    if jig_upgrade_commits_are_jigs refs/heads/main refs/heads/jig/upgrade-1.5.0~1 1.5.0; then printf " jigs:[%s]" "$JIG_UPGRADE_NOT_JIGS"; else printf " not"; fi
    if jig_upgrade_commits_are_jigs refs/heads/main refs/heads/main 1.5.0; then printf " jigs"; else printf " empty:[%s]" "$JIG_UPGRADE_NOT_JIGS"; fi'
  assert_eq 0 "$RC"
  assert_eq "not:$foreign jigs:[] empty:[]" "$OUT"
}

# _hk_origin_head (housekeeping.sh) under pipefail, as `jig` runs it, on an
# ls-remote answer far past the pipe buffer with the wanted branch first: a
# reader that quit at the first match would leave the writer to SIGPIPE.
test_housekeeping_origin_head_reads_a_large_ls_remote_answer_to_its_end() {
  hk_setup
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run bash -c '
    set -euo pipefail
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    JIG_PROJECT="$PWD"
    JIG_AI_DIR=.ai
    sha=$(printf "a%.0s" $(seq 40))
    heads=$(awk -v s="$sha" "BEGIN { printf \"%s\\trefs/heads/jig/upgrade-1.5.0\\n\", s
      for (i = 1; i <= 4000; i++) printf \"%s\\trefs/heads/zz-filler-%04d-with-a-long-name-to-fill-the-pipe-buffer-up\\n\", s, i }")
    for round in 1 2 3 4 5; do
      got=$(_hk_origin_head "$heads" jig/upgrade-1.5.0)
      [ "$got" = "$sha" ] || { printf "round %s: got [%s]\n" "$round" "$got"; exit 1; }
    done
    none=$(_hk_origin_head "$heads" jig/upgrade-9.9.9)
    printf "found=%s absent=[%s] bytes=%s" "$got" "$none" "${#heads}"
  '
  assert_eq 0 "$RC"
  assert_contains "$OUT" "found=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa absent=[] bytes="
}

# _hk_forge_state (housekeeping.sh) under pipefail on a forge list far past the
# pipe buffer, with the task's pull request first: an awk that quit at its
# first match would leave the writer to SIGPIPE. Two rows of the same branch
# and base also prove the flag keeps the first: the newest answer, not the
# last one, is the state.
test_housekeeping_forge_state_reads_a_large_pr_list_to_its_end() {
  hk_setup
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run bash -c '
    set -euo pipefail
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/housekeeping.sh"
    JIG_PROJECT="$PWD"
    JIG_AI_DIR=.ai
    _HK_FORGE_KIND=github
    _HK_STAGING_BRANCH=""
    _HK_FORGE_PRS=$(awk "BEGIN { printf \"task/a\\tmain\\topen\\ntask/a\\tmain\\tmerged\\n\"
      for (i = 1; i <= 4000; i++) printf \"zz-filler-%04d-with-a-long-name-to-fill-the-pipe-buffer\\tmain\\tmerged\\n\", i }")
    for round in 1 2 3 4 5; do
      got=$(_hk_forge_state task/a main)
      [ "$got" = open ] || { printf "round %s: got [%s]\n" "$round" "$got"; exit 1; }
    done
    none=$(_hk_forge_state task/none main)
    printf "state=%s absent=[%s] bytes=%s" "$got" "$none" "${#_HK_FORGE_PRS}"
  '
  assert_eq 0 "$RC"
  assert_contains "$OUT" "state=open absent=[] bytes="
}

# hk_is_jigs <branch> — call jig_branch_is_jigs (common.sh) directly.
hk_is_jigs() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    JIG_PROJECT="$PWD"
    jig_branch_is_jigs "$1"
  ' _ "$1"
}

test_jig_branch_is_jigs_names_only_jigs_own_branches() {
  hk_setup
  local b
  for b in task/T-1 jig/upgrade-0.23.0 jig/upgrade-0.23.0-2 finish/idea-x close/idea-x; do
    hk_is_jigs "$b" || fail "$b should be Jig's"
  done
  for b in main epic/idea-x spec/idea-x feature/x task/ task/a/b finish/ close/ jig/upgrade- T-1; do
    if hk_is_jigs "$b"; then fail "$b should not be Jig's"; fi
  done
  # The template decides a task branch's name; one with nothing before {id}
  # would call every id-shaped branch Jig's, so it names none.
  hk_cfg git.branch_template 'work/{id}-x'
  hk_is_jigs work/T-1-x || fail "work/T-1-x should be Jig's under work/{id}-x"
  if hk_is_jigs task/T-1; then fail "task/T-1 is not Jig's under work/{id}-x"; fi
  hk_cfg git.branch_template '{id}'
  if hk_is_jigs T-1; then fail "a template without a prefix names no branch as Jig's"; fi
}

# hk_deletable <branch> — call jig_branch_deletable (common.sh) directly, with
# a fresh read of the task records.
hk_deletable() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    JIG_PROJECT="$PWD"
    _JIG_RECORDED_READ=0
    jig_branch_deletable "$1"
  ' _ "$1"
}

# hk_record <dir> <branch> [where] — a task `state` naming <branch>, in the
# workspace (default) or in trash under a date.
hk_record() {
  local dir="$1" branch="$2" where="${3:-workspace}" d
  if [ "$where" = trash ]; then
    d=".ai/runtime/trash/2026-01-01/$dir"
  else
    d=".ai/workspace/tasks/$dir"
  fi
  mkdir -p "$d"
  printf 'task_id: %s\nbranch: %s\nstatus: consolidated\n' "$dir" "$branch" > "$d/state"
}

test_jig_branch_deletable_under_a_bare_id_template_needs_a_task_record() {
  hk_setup
  hk_cfg git.branch_template '{id}'
  if hk_deletable T-1; then fail "T-1 with no task record is not deletable"; fi
  hk_record T-1 T-1
  hk_deletable T-1 || fail "T-1 recorded by its workspace should be deletable"
  hk_record T-2 T-2 trash
  hk_deletable T-2 || fail "T-2 recorded only in trash should be deletable"
  # A trash directory's collision suffix is not part of the id.
  hk_record T-3-2 T-3 trash
  hk_deletable T-3 || fail "T-3 recorded by trash dir T-3-2 should be deletable"
  # The record must name the branch the template gives its own id.
  hk_record T-4 main
  if hk_deletable main; then fail "the base branch is never deletable"; fi
  hk_record T-5 other-name
  if hk_deletable other-name; then fail "a branch not named after its task is not deletable"; fi
  hk_record T-6 feature/x
  if hk_deletable feature/x; then fail "feature/x recorded by T-6 is not deletable"; fi
  hk_record main main
  if hk_deletable main; then fail "main recorded under its own name is still not deletable"; fi
  if hk_deletable T-7; then fail "T-7 has no record"; fi
}

# With git.branch_per_task: false a record names the branch the person was on,
# not one Jig cut, so it never makes a branch deletable.
test_jig_branch_deletable_ignores_records_when_branch_per_task_is_off() {
  hk_setup
  hk_cfg git.branch_template '{id}'
  hk_record T-6 T-6
  hk_cfg git.branch_per_task false
  if hk_deletable T-6; then fail "T-6 is not deletable with git.branch_per_task false"; fi
  hk_cfg git.branch_per_task true
  hk_deletable T-6 || fail "T-6 should be deletable with git.branch_per_task true"
}

test_jig_branch_deletable_keeps_the_name_based_rule_under_a_prefixed_template() {
  hk_setup
  hk_deletable task/T-1 || fail "task/T-1 should be deletable without a record"
  hk_deletable jig/upgrade-1.0.0 || fail "an upgrade branch should be deletable"
  if hk_deletable T-1; then fail "T-1 is not deletable under task/{id}"; fi
  # A record does not widen the rule when the template has a prefix.
  hk_record T-1 T-1
  if hk_deletable T-1; then fail "a record is not enough under task/{id}"; fi
  if hk_deletable main; then fail "main is never deletable"; fi
}

# --- the staging flow ------------------------------------------------------------

# hk_jq_filter <file> <function> [n] — the n-th (default first) single-quoted --jq
# filter in <function> of <file>, as the script spells it; the tests run it
# through jq in place of gh's own gojq.
hk_jq_filter() {
  awk -v fn="$2" -v n="${3:-1}" '
    index($0, fn "() {") == 1 { on = 1 }
    on {
      line = $0
      if (!inq) {
        i = index(line, "--jq '\''")
        if (!i) next
        line = substr(line, i + 6)
        inq = 1
        seen++
      }
      j = index(line, "'\''")
      if (j) {
        if (seen == n) { printf "%s", substr(line, 1, j - 1); exit }
        inq = 0
      } else if (seen == n) print line
    }' "$1"
}

test_housekeeping_forge_ci_filter_prints_what_the_forge_row_needs() {
  command -v jq >/dev/null 2>&1 || skip "jq is not here to run gh's filters"
  local filter
  filter=$(hk_jq_filter "$JIG_HOME/scripts/lib/housekeeping.sh" _hk_forge_ci)
  assert_contains "$filter" "statusCheckRollup" "the filter was not found"
  # One pull request per case: no rollup, an empty one, a StatusContext beside
  # a CheckRun, a re-run (the newest run counts), a missing workflowName, a
  # name that is null beside a context, no start time, every conclusion, and
  # empty or null words that print as "-".
  cat > forge-ci.json <<'EOF'
[
{"headRefName":"a","baseRefName":"main","statusCheckRollup":null,"mergeable":null,"headRefOid":null,"url":null,"reviewDecision":null,"latestReviews":[],"reviewRequests":[]},
{"headRefName":"b","baseRefName":"main","statusCheckRollup":[],"mergeable":"","headRefOid":"","url":"","reviewDecision":"","latestReviews":[],"reviewRequests":[]},
{"headRefName":"c","baseRefName":"main","statusCheckRollup":[
 {"__typename":"StatusContext","context":"ci/legacy","state":"SUCCESS"},
 {"__typename":"CheckRun","name":"build","workflowName":"CI","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-01-01T00:00:00Z","completedAt":"2026-01-01T00:01:00Z"}],
 "mergeable":"MERGEABLE","headRefOid":"abc","url":"u1","reviewDecision":"APPROVED","latestReviews":[{"state":"APPROVED"},{"state":"COMMENTED"}],"reviewRequests":[{"login":"bob"},{"slug":"team-x"},{"name":"Nm"},{"__typename":"Mannequin"}]},
{"headRefName":"d","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-01-01T00:00:00Z","completedAt":"2026-01-01T00:01:00Z"},
 {"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-01-01T01:00:00Z","completedAt":"2026-01-01T01:01:00Z"}],
 "mergeable":"CONFLICTING","headRefOid":"def","url":"u2","reviewDecision":"REVIEW_REQUIRED","latestReviews":[],"reviewRequests":[{"login":"x"}]},
{"headRefName":"e","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":"test","workflowName":"W","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-01-01T00:00:00Z","completedAt":"2026-01-01T00:01:00Z"},
 {"__typename":"CheckRun","name":"test","workflowName":"W","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-01-01T01:00:00Z","completedAt":"2026-01-01T01:01:00Z"}],
 "mergeable":"MERGEABLE","headRefOid":"e1","url":"u3","reviewDecision":"CHANGES_REQUESTED","latestReviews":[{"state":"CHANGES_REQUESTED"}],"reviewRequests":[]},
{"headRefName":"f","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":null,"context":"ctxname","status":"IN_PROGRESS","conclusion":null,"startedAt":null,"completedAt":"2026-01-01T00:00:00Z"},
 {"__typename":"CheckRun","name":"x","status":"COMPLETED","conclusion":"SKIPPED","startedAt":null,"completedAt":null},
 {"__typename":"CheckRun","name":"y","status":"COMPLETED","conclusion":"NEUTRAL"}],
 "mergeable":"UNKNOWN","headRefOid":"f1","url":"u4","reviewDecision":null,"latestReviews":[],"reviewRequests":[]},
{"headRefName":"g","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":"s","status":"COMPLETED","conclusion":"SKIPPED"},
 {"__typename":"CheckRun","name":"t","status":"COMPLETED","conclusion":"NEUTRAL"}],
 "mergeable":"MERGEABLE","headRefOid":"g1","url":"u5","reviewDecision":"","latestReviews":[],"reviewRequests":[]},
{"headRefName":"h","baseRefName":"main","statusCheckRollup":[
 {"__typename":"StatusContext","context":"s1","state":"PENDING"},
 {"__typename":"StatusContext","context":"s2","state":"ERROR"},
 {"__typename":"CheckRun","name":"c1","status":"COMPLETED","conclusion":"CANCELLED"},
 {"__typename":"CheckRun","name":"c2","status":"COMPLETED","conclusion":"TIMED_OUT"},
 {"__typename":"CheckRun","name":"c3","status":"COMPLETED","conclusion":"ACTION_REQUIRED"},
 {"__typename":"CheckRun","name":"c4","status":"COMPLETED","conclusion":"STALE"}],
 "mergeable":"MERGEABLE","headRefOid":"h1","url":"u6","reviewDecision":"APPROVED","latestReviews":[{"state":"APPROVED"}],"reviewRequests":[]},
{"headRefName":"i","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":"q","status":"QUEUED","conclusion":null,"startedAt":"2026-01-01T00:00:00Z"},
 {"__typename":"StatusContext","context":"z","state":"SUCCESS"}],
 "mergeable":"MERGEABLE","headRefOid":"i1","url":"u7","reviewDecision":"APPROVED","latestReviews":[],"reviewRequests":[]},
{"headRefName":"j","baseRefName":"main","statusCheckRollup":[
 {"__typename":"CheckRun","name":"a","workflowName":"W1","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-01-01T00:00:00Z"},
 {"__typename":"CheckRun","name":"a","workflowName":"W2","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-01-01T01:00:00Z"}],
 "mergeable":"MERGEABLE","headRefOid":"j1","url":"u8","reviewDecision":"APPROVED","latestReviews":[],"reviewRequests":[]}
]
EOF
  jq -r "$filter" forge-ci.json | tr -d '\r' > forge-ci.out
  tr '~' '\t' > forge-ci.want <<'EOF'
a~main~none~-~-~-~-~-~-
b~main~none~-~-~-~-~-~-
c~main~green~MERGEABLE~abc~u1~APPROVED~APPROVED,COMMENTED~bob,team-x,Nm
d~main~green~CONFLICTING~def~u2~REVIEW_REQUIRED~-~x
e~main~red~MERGEABLE~e1~u3~CHANGES_REQUESTED~CHANGES_REQUESTED~-
f~main~pending~UNKNOWN~f1~u4~-~-~-
g~main~none~MERGEABLE~g1~u5~-~-~-
h~main~red~MERGEABLE~h1~u6~APPROVED~APPROVED~-
i~main~pending~MERGEABLE~i1~u7~APPROVED~-~-
j~main~red~MERGEABLE~j1~u8~APPROVED~-~-
EOF
  assert_eq "$(cat forge-ci.want)" "$(cat forge-ci.out)" "the row of a pull request changed"
}
