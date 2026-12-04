# Tests for `jig housekeeping` (domains/housekeeping; ADR-0005; ADR-0006).
#
# The tests whose calls the TypeScript port answers as bash did left this file: tests/parity-housekeeping-ts.t.sh
# replays them from the baseline v0.51.2. What stays here calls bash functions directly (the policy table, the lock,
# the leftover cleanup), runs the session hook, holds bash's jig status to the log, or is not ported yet (a GitLab
# forge, the staging flow); a section header may now head no test of its own.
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

# hk_cfg_local <key> <value> — set one key in .ai/config.local.yaml (ADR-0038),
# creating the file or appending the key when it is not there yet.
hk_cfg_local() {
  local file=".ai/config.local.yaml"
  touch "$file"
  if grep -q "^$1:" "$file"; then
    sed "s|^$1:.*|$1: $2|" "$file" > "$file.tmp"
    mv "$file.tmp" "$file"
  else
    printf '%s: %s\n' "$1" "$2" >> "$file"
  fi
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

# hk_days_ago <n> — a YYYY-MM-DD date <n> days in the past, on BSD and GNU
# date alike (the same portability split as jig_file_age_days).
hk_days_ago() {
  if date -v-"$1"d +%Y-%m-%d 2>/dev/null; then :; else date -d "$1 days ago" +%Y-%m-%d; fi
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

# --- ancestry (design.md §2) -------------------------------------------------

# --- purge (ADR-0006) --------------------------------------------------------

test_housekeeping_does_not_archive_a_stale_task_with_a_worktree() {
  hk_setup
  git branch wt-br
  git worktree add -q ../wt-stale wt-br >/dev/null 2>&1 || fail "could not add a worktree"
  # Work of its own, so the branch does not read as merged into main.
  printf 'work\n' > ../wt-stale/work.txt
  git -C ../wt-stale add work.txt
  hk_tick
  git -C ../wt-stale commit -q -m "work"
  fixture_task wt "wt-br" active "updated_at:$(hk_days_ago 90)"

  run jig housekeeping --verbose
  assert_file_contains .ai/workspace/tasks/wt/state "status: active"
  assert_contains "$OUT" "flags=STALE_CANDIDATE"
  assert_not_contains "$OUT" "action=archive"
  assert_dir ../wt-stale
}

# --- dry run -----------------------------------------------------------------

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

# The end-to-end case the review named: two runs at once help nobody. A
# second run, finding the lock held by a live process, skips instead of also
# fetching and walking the same task directory.
test_housekeeping_skips_while_another_run_holds_the_lock() {
  hk_setup
  fixture_merge_repo
  fixture_task ff "ff-merged" consolidated

  mkdir -p .ai/runtime/housekeeping-lock/busy
  sleep 30 &
  local holder_pid=$!
  printf 'checkout: %s\npid: %s\n' "$PWD" "$holder_pid" \
    > .ai/runtime/housekeeping-lock/busy/run

  run jig housekeeping
  assert_eq 0 "$RC"
  assert_contains "$OUT" "another housekeeping run holds this clone; skipping"
  assert_dir .ai/workspace/tasks/ff "a skipped run must not purge anything"
  assert_no_file .ai/runtime/housekeeping.log
  kill "$holder_pid" 2>/dev/null || true
}

# --- trash expiry (phase two of ADR-0006) ------------------------------------

# --- report, log, exit codes -------------------------------------------------

# --- forge tier (alternatives.md C1) -----------------------------------------

# Install a fake `gh` on PATH that answers the one call the forge tier makes.
hk_stub_gh() {
  mkdir -p stub-bin
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
case "\$1" in
  auth) exit 0 ;;
  pr) printf '%s\n' "$1" ;;
esac
STUB
  chmod +x stub-bin/gh
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://github.com/example/example.git 2>/dev/null || true
}

# hk_stub_ssh — a fake `ssh` whose `-G` resolves the alias github-personal to
# github.com, the way a `Host` block with `HostName` does, and any other host
# to itself.
hk_stub_ssh() {
  mkdir -p stub-bin
  cat > stub-bin/ssh <<'STUB'
#!/usr/bin/env bash
[ "$1" = -G ] || exit 255
case "$2" in
  github-personal) printf 'user git\nhostname github.com\nport 22\n' ;;
  *) printf 'hostname %s\n' "$2" ;;
esac
STUB
  chmod +x stub-bin/ssh
}

# --- forge wrong-base (ADR-0039) -----------------------------------------------
# A pull request into a branch other than the task's own base is not the
# task's landing: a phase merged into `main` instead of its epic, or stacked
# on another phase's branch, must not read as done.

# --- session hook (domains/housekeeping) -------------------------------------------------

# hk_wait_for <file> [seconds] — wait for the detached housekeeping run to
# produce <file>, up to [seconds] (default 60) of wall-clock time.
#
# The hook returns before housekeeping ends and hands back nothing to wait on,
# so this polls. The deadline is sized for a loaded machine, not for a test
# running alone: a passing test leaves at the first poll that sees the file, so
# only a real failure pays for it. A 5 s budget failed under a full parallel
# run, where this test took 13 s. The deadline is measured with $SECONDS rather
# than counted in iterations, because under load each `sleep 0.1` takes longer
# than it says.
hk_wait_for() {
  local f="$1" deadline=$((SECONDS + ${2:-60}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    [ -e "$f" ] && return 0
    sleep 0.1
  done
  [ -e "$f" ]
}

test_session_hook_runs_housekeeping_when_due() {
  hk_setup
  assert_no_file .ai/runtime/last-housekeeping
  run .ai/scripts/jig-session-hook
  assert_eq 0 "$RC"
  hk_wait_for .ai/runtime/last-housekeeping \
    || fail "hook did not run housekeeping"
}

test_session_hook_runs_housekeeping_when_jig_lost_its_executable_bit() {
  # A project committed from Windows records .ai/scripts/jig as 100644, so a
  # teammate's checkout has no executable bit. The hook tested -x and gave up
  # silently: housekeeping never ran for anyone on macOS or Linux.
  hk_setup
  [ ! -L .ai/scripts ] || fail "fixture must be a copy install to change a file mode"
  chmod -x .ai/scripts/jig
  run .ai/scripts/jig-session-hook
  assert_eq 0 "$RC"
  hk_wait_for .ai/runtime/last-housekeeping \
    || fail "hook did not run housekeeping for a jig without the executable bit"
}

test_session_hook_exits_0_when_the_project_is_not_initialised() {
  # A hook that can fail is a hook that can break the session it is attached
  # to, so every giving-up path returns 0.
  fixture_jig_repo
  local hook=".ai/scripts/jig-session-hook"
  cp "$hook" ./hook-copy
  rm -rf .ai
  run ./hook-copy
  assert_eq 0 "$RC"
}

# --- trunk-based work has no local evidence of landing -----------------------

# --- the report reflects one run, not the whole log --------------------------

test_status_counts_one_task_flagged_across_runs_once() {
  hk_setup
  fixture_merge_repo
  fixture_task ff "ff-merged" active

  jig housekeeping >/dev/null || true
  jig housekeeping >/dev/null || true
  jig housekeeping >/dev/null || true

  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
}

test_status_forgets_a_flag_once_the_task_is_consolidated() {
  hk_setup
  fixture_merge_repo
  fixture_task ff "ff-merged" active

  jig housekeeping >/dev/null || true
  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"

  # Consolidate it: the next run purges it, and the stale flag from the
  # previous run must not keep being reported.
  task_route_done ff
  jig task set ff knowledge_consolidated true >/dev/null
  jig task set ff status consolidated >/dev/null
  jig housekeeping >/dev/null
  run jig status
  assert_not_contains "$OUT" "needs consolidation"
}

# --- the fork point (ADR-0008; a branch that did nothing has landed nothing) --

# --- own work vs. a foreign fast-forward (ADR-0032) --------------------------
# Git's refs alone cannot tell "merged by fast-forward" from "fast-forwarded
# onto a newer base with nothing of its own": in both, the tip is an ancestor
# of the base. Only reflog timing tells them apart.

# --- tasks cut from a base other than the project's default (ADR-0039) --------

# --- released: a phase's workspace waits for its epic to reach main (ADR-0040) -

# --- what a purged task leaves behind ----------------------------------------
# The purge is the last moment a task's own attributes exist anywhere: the
# workspace is about to move to trash and be erased (ADR-0006). Recording them
# on the line that removes it is what lets `jig measure` count a task nobody
# can open any more.

# --- task worktrees (ADR-0029) -------------------------------------------------

# hk_worktree_task <id> — a task started in its own worktree, committed to and
# fast-forwarded into main, then consolidated: the case housekeeping purges.
# The project is put one level down so the default worktree root lands inside
# the test's temporary directory. Prints the worktree path.
hk_worktree_setup() {
  mkdir repo || return 1
  cd repo || return 1
  hk_setup
  git add -A
  git commit -q -m "jig init snapshot"
}

hk_worktree_task() {
  local id="$1" wt
  jig task new "$id" >/dev/null
  hk_tick
  wt=$(jig task start "$id" --worktree 2>/dev/null)
  printf 'work\n' > "$wt/$id.txt"
  git -C "$wt" add "$id.txt"
  hk_tick
  git -C "$wt" commit -q -m "work for $id"
  hk_tick
  git merge -q --ff-only "task/$id"
  task_route_done "$id"
  jig task set "$id" knowledge_consolidated true >/dev/null
  jig task set "$id" status consolidated >/dev/null
  printf '%s\n' "$wt"
}

# hk_worktree_ignores <pattern> — a project that ignores <pattern>, committed
# before a task is started so the worktree is cut with the rule in it.
hk_worktree_ignores() {
  printf '%s\n' "$1" >> .gitignore
  git add .gitignore
  hk_tick
  git commit -q -m "ignore $1"
}

# hk_nested_repo <dir> — a repository of its own, with a commit and no remote:
# work that exists in no other repository.
hk_nested_repo() {
  mkdir -p "$1"
  git -C "$1" init -q
  printf 'notes\n' > "$1/notes.txt"
  git -C "$1" add notes.txt
  git -C "$1" commit -q -m "never pushed"
}

test_housekeeping_walks_many_ignored_files_without_running_out_of_descriptors() {
  # Files ignored one by one inside a tracked directory are listed one by one
  # whatever the untracked mode (*.pyc next to the sources). A walk that keeps a
  # process substitution open per path holds one descriptor each until the
  # function returns on bash 3.2 — measured, and on 2026-10-16 that exhausted
  # the system's file table. Under a low limit the run must still finish. Only
  # bash 3.2 (macOS) can fail this: bash 5 closes each substitution as it goes.
  hk_worktree_setup
  local wt i
  hk_worktree_ignores '*.cache'
  wt=$(hk_worktree_task T-1)
  i=0
  while [ "$i" -lt 300 ]; do
    : > "$wt/f$i.cache"
    i=$((i + 1))
  done

  ( ulimit -n 64 ) 2>/dev/null || skip "ulimit -n 64 is refused here"
  run bash -c 'ulimit -n 64 && exec "$0" housekeeping' "$JIG_BIN"
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "Too many open files"
  assert_no_file "$wt"
}

# hk_worktree_keeps_its_own_directory <worktree> <id> — give <worktree> the
# task directory of ADR-0029 before its 2026-09-25 amendment: a real directory
# of its own holding one link to the task's workspace. That is what an older
# jig left behind, what `git worktree add` by hand leaves, and what
# `task start` falls back to in a project whose gitignore would leave a
# directory link untracked. A worktree that borrows the directory whole can
# hold no workspace of its own, so it is the only shape the guard can be
# tested against.
hk_worktree_keeps_its_own_directory() {
  local wt="$1" id="$2" owner
  owner=$(cd ".ai/workspace/tasks/$id" && pwd -P) || return 1
  [ -L "$wt/.ai/workspace/tasks" ] || return 0
  rm -f "$wt/.ai/workspace/tasks" || return 1
  mkdir -p "$wt/.ai/workspace/tasks" || return 1
  plant_dir_link "$owner" "$wt/.ai/workspace/tasks/$id"
}

# hk_foreign_worktree_task <id> — the task's branch checked out in a worktree
# jig did not create (`../manual`, beside the default root), committed to,
# fast-forwarded into main and closed: how an agent runtime's own session
# worktree looks once a task was started inside it.
hk_foreign_worktree_task() {
  local id="$1"
  # The root exists, so what decides is the path check, not a missing root.
  mkdir -p ../repo.worktrees
  jig task new "$id" >/dev/null
  hk_tick
  git worktree add -q -b "task/$id" ../manual main
  sed "s|^created_at:|branch: task/$id\nbase_commit: $(git rev-parse main)\ncreated_at:|" \
    ".ai/workspace/tasks/$id/state" > ../s.tmp
  mv ../s.tmp ".ai/workspace/tasks/$id/state"
  printf 'work\n' > "../manual/$id.txt"
  git -C ../manual add "$id.txt"
  hk_tick
  git -C ../manual commit -q -m "work"
  hk_tick
  git merge -q --ff-only "task/$id"
  task_route_done "$id"
  jig task set "$id" knowledge_consolidated true >/dev/null
  jig task set "$id" status consolidated >/dev/null
}

# --- a phase's worktree leaves when it lands on its epic (ADR-0029 as amended
# 2026-09-22, ADR-0040) ------------------------------------------------------
# The workspace of a phase waits for its epic to reach main; the worktree does
# not: the workspace lives in the filing checkout, the worktree only links it.

# hk_epic_worktree_task <id> <status> [unmerged] — a task started in its own
# worktree under the default root, cut from epic/x with base_branch epic/x,
# committed to and merged into epic/x (not into main) unless `unmerged`, then
# left at <status>. Prints the worktree's physical path.
hk_epic_worktree_task() {
  local id="$1" status="$2" merge="${3:-merged}" fork wt
  git rev-parse --verify --quiet refs/heads/epic/x >/dev/null || git branch epic/x
  fork=$(git rev-parse epic/x)
  jig task new "$id" >/dev/null
  hk_tick
  mkdir -p ../repo.worktrees
  git worktree add -q -b "task/$id" "../repo.worktrees/$id" epic/x
  wt=$(cd -P "../repo.worktrees/$id" && pwd -P)
  mkdir -p "$wt/.ai/workspace/tasks"
  hk_link "$(pwd -P)/.ai/workspace/tasks/$id" "$wt/.ai/workspace/tasks/$id"
  sed "s|^created_at:|branch: task/$id\nbase_commit: $fork\nbase_branch: epic/x\ncreated_at:|" \
    ".ai/workspace/tasks/$id/state" > ../s.tmp
  mv ../s.tmp ".ai/workspace/tasks/$id/state"
  printf 'work\n' > "$wt/$id.txt"
  git -C "$wt" add "$id.txt"
  hk_tick
  git -C "$wt" commit -q -m "work for $id"
  if [ "$merge" = merged ]; then
    hk_tick
    git checkout -q epic/x
    git merge -q --no-ff -m "merge task/$id into epic/x" "task/$id"
    git checkout -q main
  fi
  task_route_done "$id"
  jig task set "$id" knowledge_consolidated true >/dev/null
  case "$status" in
    consolidated) jig task set "$id" status consolidated >/dev/null ;;
    ready) jig task set "$id" status ready >/dev/null ;;
  esac
  printf '%s\n' "$wt"
}

# --- the checkout guard (a purge target checked out in this checkout) -------
# `_task_worktrees` never lists the checkout housekeeping itself runs from, so
# a task whose branch is checked out right here, not in a worktree, needs its
# own guard: uncommitted changes on that branch are most likely the task's
# own, and a `merged` verdict must not take the workspace from beside them.

# --- the grouped report -------------------------------------------------------

test_housekeeping_report_appended_to_the_log_changes_no_count() {
  # Run the way the session hook runs it: the report goes into the same log
  # as the audit lines. It purges one task and flags one; each must be counted
  # exactly once by the readers of the log.
  hk_setup
  fixture_merge_repo
  fixture_task ff "ff-merged" consolidated
  fixture_task todo "commit-merged" active

  jig housekeeping --verbose >> .ai/runtime/housekeeping.log 2>&1 || true
  assert_file_contains .ai/runtime/housekeeping.log "ff status=consolidated remote=merged via=ancestry action=purge"
  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
  run jig measure
  # Counted once: the report line in the log carries no `task=` field.
  assert_contains "$OUT" "2 tasks (1 live, 1 recorded at purge)"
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


# --- the run marker's forge= field (schemas: --- run <UTC> forge=<...>) -------
#
# `_hk_log "--- run ... forge=$_HK_FORGE_TOKEN"`: github|gitlab|none|failed —
# the status page shows `remote=open` only as fresh as this.

# hk_stub_gh_failing — a fake `gh` whose `auth status` succeeds but whose
# `pr list` fails, so `_hk_forge_init` (housekeeping.sh) takes the
# `__failed__` branch and reports the run's forge token as `failed`.
hk_stub_gh_failing() {
  mkdir -p stub-bin
  cat > stub-bin/gh <<'STUB'
#!/usr/bin/env bash
case "$1" in
  auth) exit 0 ;;
  pr) exit 1 ;;
esac
STUB
  chmod +x stub-bin/gh
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://github.com/example/example.git 2>/dev/null || true
}

# --- the forge cache (lib/forgecache.sh; schemas/json.md) ---------------------
#
# What a run heard from the forge is kept for the reads that never ask it:
# `<head> <base> <state> <ci> <fetched_at> ...` per pull request, CI and the
# review only for the open ones, asked in a second list call.

# hk_stub_gh_lists <all-rows> <open-rows> — a fake `gh` that answers the list of
# every pull request with <all-rows> and the open ones' checks with
# <open-rows> (already the `<head>\t<base>\t<ci>\t<mergeable>\t<head-commit>\t<url>\t<decision>\t<reviews>\t<pending>`
# the --jq makes of them, a row may end after any of them); an
# <open-rows> of `FAIL` makes that second call fail. Every call is logged.
hk_stub_gh_lists() {
  mkdir -p stub-bin
  printf '%s\n' "$1" > stub-bin/all
  printf '%s\n' "$2" > stub-bin/open
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
esac
case "\$*" in
  *"--state open"*)
    [ "\$(cat "$PWD/stub-bin/open")" != FAIL ] || exit 1
    cat "$PWD/stub-bin/open" ;;
  *) cat "$PWD/stub-bin/all" ;;
esac
STUB
  chmod +x stub-bin/gh
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://github.com/example/example.git 2>/dev/null || true
}

# The cache's rows with fetched_at, the fifth column, replaced by T once its
# form is checked.
hk_cache_rows() {
  sed '/^#/d' .ai/runtime/forge-cache | awk -F '\t' -v OFS='\t' '
    $5 !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z$/ {
      print "bad fetched_at: " $0; next
    }
    { $5 = "T"; if (NF >= 11) $11 = "T"; print }'
}

# GitLab's list has no approvals: on the staging flow each open merge request
# into the staging branch is asked about once, and no other row is.
test_housekeeping_forge_cache_asks_gitlab_for_the_review_of_staging_merge_requests() {
  local t u
  t=$(printf '\t')
  u=https://gitlab.com/example/example/-/merge_requests
  hk_staging_setup
  hk_cfg forge gitlab
  mkdir -p stub-bin
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
  mr)
    if [ "\$2" = list ]; then
      printf '[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"aaa","web_url":"$u/1"},{"iid":2,"source_branch":"task/b","target_branch":"main","state":"opened","sha":"bbb","web_url":"$u/2"},{"iid":3,"source_branch":"task/c","target_branch":"staging","state":"merged","sha":"ccc","web_url":"$u/3"}]\n'
    else
      printf '{"iid":1,"reviewers":[]}\n'
    fi ;;
  api) printf '{"approved_by":[{"user":{"username":"ann"}}],"approvals_left":0}\n' ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  
  run jig housekeeping
  assert_eq "task/a${t}staging${t}open${t}-${t}T${t}aaa${t}$u/1${t}-${t}approved${t}-${t}T
task/b${t}main${t}open${t}-${t}T${t}bbb${t}$u/2${t}-${t}-${t}-
task/c${t}staging${t}merged${t}-${t}T${t}ccc${t}$u/3${t}-${t}-${t}-" "$(hk_cache_rows)"
  # One approvals call, for the one merge request that qualifies.
  assert_eq 1 "$(grep -c '^api ' stub-bin/calls)"
}

# A merge request whose head commit has not changed and whose review the cache
# heard a moment ago is not asked about again: housekeeping makes no call of its
# own for it. A new head commit, or an entry heard long ago, is asked.
test_housekeeping_forge_cache_reuses_a_gitlab_review_while_the_head_is_unchanged() {
  local t u calls
  t=$(printf '\t')
  u=https://gitlab.com/example/example/-/merge_requests
  hk_staging_setup
  hk_cfg forge gitlab
  mkdir -p stub-bin
  printf 'aaa\n' > stub-bin/sha
  printf '{"approved_by":[],"approvals_left":1}\n' > stub-bin/approvals
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
  mr)
    if [ "\$2" = list ]; then
      printf '[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"%s","web_url":"$u/1"}]\n' "\$(cat "$PWD/stub-bin/sha")"
    else
      printf '{"iid":1,"reviewers":[]}\n'
    fi ;;
  api) cat "$PWD/stub-bin/approvals" ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH

  run jig housekeeping
  assert_eq none "$(hk_cache_rows | cut -f 9)"
  assert_eq 1 "$(grep -c '^api ' stub-bin/calls)"
  calls=$(grep -c '^mr view' stub-bin/calls || true)

  # Unchanged and fresh: the review is kept, nothing is asked, and the stamp of
  # the ask is carried, not renewed.
  local stamp
  stamp=$(sed '/^#/d' .ai/runtime/forge-cache | cut -f 11)
  assert_eq 1 "$(printf '%s\n' "$stamp" | grep -c '^20')"
  printf '{"approved_by":[{"user":{"username":"ann"}}],"approvals_left":0}\n' > stub-bin/approvals
  run jig housekeeping
  assert_eq none "$(hk_cache_rows | cut -f 9)" "the review was asked again inside the window"
  assert_eq 1 "$(grep -c '^api ' stub-bin/calls)"
  assert_eq "$calls" "$(grep -c '^mr view' stub-bin/calls || true)"
  assert_eq "$stamp" "$(sed '/^#/d' .ai/runtime/forge-cache | cut -f 11)" "the reused review's stamp slid"

  # A new head commit: asked again, and the new answer is read.
  printf 'bbb\n' > stub-bin/sha
  run jig housekeeping
  assert_eq approved "$(hk_cache_rows | cut -f 9)"
  assert_eq 2 "$(grep -c '^api ' stub-bin/calls)"

  # Asked long ago by its own stamp (the row's fetched_at is fresh): asked
  # again, and a changed review is read.
  printf '{"approved_by":[],"approvals_left":1}\n' > stub-bin/approvals
  awk -F '\t' -v OFS='\t' '/^#/ { print; next } { $11 = "2020-01-01T00:00:00Z"; print }' .ai/runtime/forge-cache > fc.tmp
  mv fc.tmp .ai/runtime/forge-cache
  run jig housekeeping
  assert_eq 3 "$(grep -c '^api ' stub-bin/calls)"
  assert_eq none "$(hk_cache_rows | cut -f 9)"

}

# Off the staging flow GitLab is asked for no approval at all.
test_housekeeping_forge_cache_asks_gitlab_for_no_review_off_the_staging_flow() {
  local t
  t=$(printf '\t')
  hk_setup
  hk_cfg forge gitlab
  mkdir -p stub-bin
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
  mr) printf '[{"iid":1,"source_branch":"task/a","target_branch":"staging","state":"opened","sha":"aaa","web_url":"https://gitlab.com/example/example/-/merge_requests/1"}]\n' ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://gitlab.com/example/example.git

  run jig housekeeping
  assert_eq "task/a${t}staging${t}open${t}-${t}T${t}aaa${t}https://gitlab.com/example/example/-/merge_requests/1${t}-${t}-${t}-" "$(hk_cache_rows)"
  assert_eq 0 "$(grep -c '^api ' stub-bin/calls || true)"
}

# GitLab's list carries states and no pipeline: CI stays unknown, and no call
# per merge request is made to learn it.
test_housekeeping_forge_cache_from_gitlab_has_no_ci() {
  local t
  t=$(printf '\t')
  hk_setup
  hk_cfg forge gitlab
  mkdir -p stub-bin
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
  mr) printf '[{"iid":1,"source_branch":"task/a","target_branch":"main","state":"opened","author":{"web_url":"https://gitlab.com/someone"},"sha":"aaa","web_url":"https://gitlab.com/example/example/-/merge_requests/1","detailed_merge_status":"conflict"},{"iid":2,"source_branch":"task/b","target_branch":"main","state":"merged","sha":"bbb"}]\n' ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://gitlab.com/example/example.git

  run jig housekeeping
  # The merge request's own address, not its author's, which comes first.
  assert_eq "task/a${t}main${t}open${t}-${t}T${t}aaa${t}https://gitlab.com/example/example/-/merge_requests/1${t}conflicting${t}-${t}-
task/b${t}main${t}merged${t}-${t}T${t}bbb${t}-${t}-${t}-${t}-" "$(hk_cache_rows)"
  assert_eq 1 "$(grep -c '^mr ' stub-bin/calls)"
}

# The GitLab project sees its upgrade waiting for a merge request as a GitHub
# project sees its pull request (task gitlab-upgrade-mr-in-status): GitLab's
# `opened` is open in the cache, and `jig status` names it, in text and JSON.
# The list asks for GitLab's largest page, so an upgrade behind 30 newer merge
# requests stays in the cache.
test_housekeeping_gitlab_upgrade_merge_request_reaches_status() {
  hk_setup
  hk_cfg forge gitlab
  mkdir -p stub-bin
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"
case "\$1" in
  auth) exit 0 ;;
  mr) printf '[{"iid":157,"source_branch":"jig/upgrade-9.9.9","target_branch":"main","state":"opened","author":{"web_url":"https://gitlab.com/someone"},"sha":"abc123","web_url":"https://gitlab.com/example/example/-/merge_requests/157","detailed_merge_status":"mergeable"}]\n' ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git remote add origin https://gitlab.com/example/example.git

  jig housekeeping >/dev/null
  assert_contains "$(cat stub-bin/calls)" "mr list --all --per-page 100 --output json"

  run jig status --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"kind":"upgrade-pull-request-waiting"'
  assert_contains "$OUT" '"url":"https://gitlab.com/example/example/-/merge_requests/157"'
  run jig status
  assert_contains "$OUT" "upgrade pull request: jig/upgrade-9.9.9 into main open as of"
  assert_contains "$OUT" "(https://gitlab.com/example/example/-/merge_requests/157)"
}

# --- the live status page (jig_status_page_touch, common.sh) ------------------
#
# A non-dry run does a full redraw (`status --html`) when the page exists;
# `--dry-run` never creates or changes it; a run with no page creates none.

# --- the daily latest-release check (task status-says-a-newer-jig-exists) ----
#
# housekeeping asks the same question doctor does — what is the newest
# release tag at the global framework checkout's origin — but unattended and
# once a run, writing the answer to .ai/runtime/latest-release for `jig
# status` to read without a network call of its own. The mechanics
# (jig_check_newest_release, common.sh) are proven against doctor already
# (tests/doctor.t.sh); these tests are about housekeeping's own wiring:
# gated on housekeeping.fetch exactly like its own fetch, and it must not
# fail the run when the network does not answer.

# _hk_release_source <dir> <version> — a minimal framework source root at
# <dir>, git-initialised and tagged v<version> (mirrors
# tests/doctor.t.sh's _doctor_release_source: this file's own tests need the
# same fixture, and the two are deliberately kept separate rather than
# shared, since nothing here may depend on another test file's helpers).
_hk_release_source() {
  local dir="$1" version="$2"
  mkdir -p "$dir"
  cp -R "$JIG_HOME/scripts" "$dir/"
  cp -R "$JIG_HOME/skills" "$dir/"
  cp -R "$JIG_HOME/templates" "$dir/"
  sed 's/^JIG_VERSION=.*/JIG_VERSION="'"$version"'"/' "$JIG_HOME/scripts/lib/version.sh" \
    > "$dir/scripts/lib/version.sh"
  (cd "$dir" && git init -q . && git symbolic-ref HEAD refs/heads/main \
     && git add -A && git commit -q -m "v$version" && git tag -a "v$version" -m "v$version")
}

# _hk_release_upstream <work> <upstream> — a bare remote outside any fixture,
# with <work>'s main branch and tags pushed to it, <work>'s origin pointed at
# it (network-free by construction, like tests/doctor.t.sh's own version).
_hk_release_upstream() {
  local work="$1" upstream="$2"
  rm -rf "$upstream"
  git init -q --bare "$upstream"
  git -C "$upstream" symbolic-ref HEAD refs/heads/main
  (cd "$work" && git remote add origin "$upstream" && git push -q origin main --tags)
}

# _hk_global_bin <source-root> — a directory to put first on PATH so that
# `jig` resolves to <source-root>/scripts/jig (mirrors
# tests/doctor.t.sh's _doctor_global_bin).
_hk_global_bin() {
  local src="$1" bin
  bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-hk-globalbin.XXXXXX") || return 1
  if ln -s "$src/scripts/jig" "$bin/jig" 2>/dev/null && [ -L "$bin/jig" ]; then
    printf '%s\n' "$bin"
  else
    rm -f "$bin/jig"
    printf '%s\n' "$src/scripts"
  fi
}

# --- merged branches (adr-20261007-a-merged-branch-leaves-with-its-work) -----

# hk_branch <name> [merge|none] — a branch off main with one commit of its own,
# merged back into main by a merge commit unless `none`; this checkout stays
# on main.
hk_branch() {
  local name="$1" how="${2:-merge}" file
  file=$(printf '%s' "$name" | tr '/' '-').txt
  hk_tick
  git checkout -q -b "$name" main
  printf '%s\n' "$name" > "$file"
  git add "$file"
  git commit -q -m "work on $name"
  git checkout -q main
  if [ "$how" = merge ]; then
    hk_tick
    git merge -q --no-ff -m "merge $name" "$name"
  fi
}

# hk_squash_origin <branch> — a local bare origin; <branch> is pushed with an
# upstream, then squash-merged into main and main pushed, so no ancestry
# shows the landing. GitHub is the forge, fetch is on, and this person's agent
# may push (agent.git push), which origin is touched only for. Prints the bare
# repository's path.
hk_squash_origin() {
  local b="$1" remote
  # Inside the test's own directory: `..` is shared by tests running at once.
  remote="$PWD/hk-origin.git"
  printf 'hk-origin.git/\n' >> .git/info/exclude
  git init -q --bare "$remote"
  git remote add origin "$remote"
  git push -q origin main
  hk_tick
  git checkout -q -b "$b" main
  printf 'sq\n' > sq.txt
  git add sq.txt
  git commit -q -m "squash work"
  git push -q -u origin "$b" 2>/dev/null
  git checkout -q main
  hk_tick
  git merge --squash "$b" >/dev/null
  git commit -q -m "squashed $b"
  git push -q origin main
  hk_cfg forge github
  hk_cfg housekeeping.fetch true
  hk_cfg_local agent.git push
  git add -A
  git commit -q -m "fixture: github, fetch on"
  git push -q origin main
  printf '%s\n' "$remote"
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
  # With a level: GitHub as the forge, fetch on, this person's agent at <level>.
  if [ -n "${1:-}" ]; then
    hk_cfg forge github
    hk_cfg housekeeping.fetch true
    hk_cfg_local agent.git "$1"
  fi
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

# hk_upgrade_origin — a bare origin holding main and the upgrade branch
# jig/upgrade-1.5.0 (pushed with an upstream). Prints the bare repository's path.
hk_upgrade_origin() {
  local remote
  remote="$PWD/hk-origin.git"
  printf 'hk-origin.git/\n' >> .git/info/exclude
  git init -q --bare "$remote"
  git remote add origin "$remote"
  git push -q origin main
  git push -q -u origin jig/upgrade-1.5.0 2>/dev/null
  printf '%s\n' "$remote"
}

# hk_stub_gh_close <rows> [<close-exit-code>] — a gh that lists <rows> and
# records every other call in stub-bin/calls; `pr close` exits with the code.
hk_stub_gh_close() {
  mkdir -p stub-bin
  printf '%s\n' "$1" > stub-bin/rows
  : > stub-bin/calls
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
case "\$1" in
  auth) exit 0 ;;
  pr)
    case "\$2" in
      list)
        # The run's list of every pull request, or one branch's open ones
        # (--head/--base <branch>), in the shape each call's --jq gives.
        case "\$3" in
          --head) awk -F '\t' -v b="\$4" 'BEGIN { OFS = FS } \$1 == b && \$3 == "OPEN" { print \$1, \$2, \$4, \$5 }' "$PWD/stub-bin/rows" ;;
          --base) awk -F '\t' -v b="\$4" 'BEGIN { OFS = FS } \$2 == b && \$3 == "OPEN" { print \$1, \$2, \$4, \$5 }' "$PWD/stub-bin/rows" ;;
          *) if [ -f "$PWD/stub-bin/all" ]; then cat "$PWD/stub-bin/all"; else cat "$PWD/stub-bin/rows"; fi ;;
        esac ;;
      close) printf '%s\n' "\$*" >> "$PWD/stub-bin/calls"; exit ${2:-0} ;;
    esac ;;
esac
STUB
  chmod +x stub-bin/gh
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# hk_stub_glab_close <rows> — a glab for the GitLab path of the same sweep.
# <rows> are `<source>\t<target>\t<sha>\t<url>` open merge requests; `mr list
# --source-branch/--target-branch <b>` prints the JSON array of those from or
# onto <b>, any other list (the run's `--all`) prints them all. Every call is
# in stub-bin/all-calls; `mr note` and `mr close` are also in stub-bin/calls.
hk_stub_glab_close() {
  mkdir -p stub-bin
  printf '%s\n' "$1" > stub-bin/mr-rows
  : > stub-bin/calls
  : > stub-bin/all-calls
  cat > stub-bin/glab <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/stub-bin/all-calls"
case "\$1" in
  auth) exit 0 ;;
  mr)
    case "\$2" in
      list)
        col=0
        case "\$3" in
          --source-branch) col=1 ;;
          --target-branch) col=2 ;;
        esac
        awk -F '\t' -v c="\$col" -v b="\$4" '
          BEGIN { printf "[" }
          NF && (c == 0 || \$c == b) {
            printf "%s{\"iid\":9,\"source_branch\":\"%s\",\"target_branch\":\"%s\",\"state\":\"opened\",\"sha\":\"%s\",\"web_url\":\"%s\"}", (n++ ? "," : ""), \$1, \$2, \$3, \$4
          }
          END { print "]" }' "$PWD/stub-bin/mr-rows" ;;
      note|close) printf '%s\n' "\$*" >> "$PWD/stub-bin/calls" ;;
    esac ;;
esac
STUB
  chmod +x stub-bin/glab
  printf 'stub-bin/\n' >> .git/info/exclude
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

test_housekeeping_closes_the_merge_request_of_a_superseded_upgrade_branch_on_gitlab() {
  hk_upgrade_setup pr
  hk_cfg forge gitlab
  hk_upgrade_branch jig/upgrade-1.5.0 1.5.0
  hk_upgrade_base 2.0.0
  local remote tip url t
  t=$(printf '\t')
  url=https://gitlab.com/example/example/-/merge_requests/9
  remote=$(hk_upgrade_origin)
  tip=$(git rev-parse jig/upgrade-1.5.0)
  hk_stub_glab_close "jig/upgrade-1.5.0${t}main${t}$tip${t}$url"

  run jig housekeeping
  assert_eq 0 "$RC"
  assert_contains "$OUT" "housekeeping: closed pull request $url: superseded by Jig 2.0.0"
  assert_contains "$OUT" "housekeeping: deleted branch jig/upgrade-1.5.0 on origin"
  assert_file_contains stub-bin/calls "mr note jig/upgrade-1.5.0 -m Superseded: main already carries Jig 2.0.0, newer than this upgrade (1.5.0)."
  assert_file_contains stub-bin/calls "mr close jig/upgrade-1.5.0"
  assert_file_contains stub-bin/all-calls "mr list --source-branch jig/upgrade-1.5.0"
  assert_file_contains stub-bin/all-calls "mr list --target-branch jig/upgrade-1.5.0"
  if git -C "$remote" show-ref --verify --quiet refs/heads/jig/upgrade-1.5.0; then fail "origin's branch is still there"; fi
  rm -rf "$remote"
}

test_housekeeping_keeps_origins_upgrade_branch_with_a_merge_request_stacked_on_it_on_gitlab() {
  hk_upgrade_setup pr
  hk_cfg forge gitlab
  hk_upgrade_branch jig/upgrade-1.5.0 1.5.0
  hk_upgrade_base 2.0.0
  local remote t
  t=$(printf '\t')
  remote=$(hk_upgrade_origin)
  hk_stub_glab_close "task/next${t}jig/upgrade-1.5.0${t}abc${t}https://gitlab.com/example/example/-/merge_requests/10"

  run jig housekeeping
  assert_contains "$OUT" "housekeeping: kept branch jig/upgrade-1.5.0 on origin: a pull request is stacked on it"
  git -C "$remote" show-ref --verify --quiet refs/heads/jig/upgrade-1.5.0 || fail "origin's branch was deleted"
  assert_eq 0 "$(wc -c < stub-bin/calls | tr -d ' ')"
  rm -rf "$remote"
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

# --- the log is bounded (_hk_log_trim) ---------------------------------------

# hk_purge_line <id> — a purge line as housekeeping writes it (the same shape
# tests/measure.t.sh appends), on stdout.
hk_purge_line() {
  printf '2026-09-11T10:00:00Z task=%s status=consolidated remote=merged via=ancestry action=purge dest=.ai/runtime/trash/2026-09-11/%s class=T2 created=2026-09-01 consolidated=true\n' "$1" "$1"
}

# hk_seed_runs <n> — append <n> old runs to the log. Run k holds its marker and
# one record line naming task r<k>, so a test can tell which runs survived.
hk_seed_runs() {
  local k=1 ts
  mkdir -p .ai/runtime
  while [ "$k" -le "$1" ]; do
    ts=$(printf '2026-09-11T10:00:%02dZ' "$k")
    printf -- '--- run %s forge=none\n' "$ts" >> .ai/runtime/housekeeping.log
    printf '%s task=r%d status=active remote=unknown via=none action=preserve\n' "$ts" "$k" >> .ai/runtime/housekeeping.log
    k=$((k + 1))
  done
}

test_housekeeping_trim_keeps_ten_runs_and_every_purge_line() {
  hk_setup
  mkdir -p .ai/runtime
  # A log older than markers: a purge line ahead of the first marker, and one
  # inside the oldest run, which is dropped whole except for that line.
  hk_purge_line pre-marker > .ai/runtime/housekeeping.log
  hk_seed_runs 12
  # Line 1 is the pre-marker purge, line 2 run 1's marker: splice a purge line
  # in right after that marker.
  { sed -n 1,2p .ai/runtime/housekeeping.log; hk_purge_line in-run-1; sed -n '3,$p' .ai/runtime/housekeeping.log; } > log.tmp
  mv log.tmp .ai/runtime/housekeeping.log

  run jig housekeeping
  assert_eq 0 "$RC"

  local log=.ai/runtime/housekeeping.log
  # Ten previous runs and the one just made.
  assert_eq 11 "$(grep -c '^--- run ' "$log")"
  # Runs 1 and 2 are gone, 3 through 12 stay.
  assert_eq 0 "$(grep -c 'task=r1 \|task=r2 ' "$log")"
  assert_file_contains "$log" "task=r3 "
  assert_file_contains "$log" "task=r12 "
  # Both purge lines survive, ahead of everything else and in their order.
  assert_eq "task=pre-marker" "$(sed -n 1p "$log" | awk '{print $2}')"
  assert_eq "task=in-run-1" "$(sed -n 2p "$log" | awk '{print $2}')"
  assert_eq 2 "$(grep -c 'action=purge' "$log")"

  # `jig measure` still counts the purged tasks from the trimmed log.
  run jig measure
  assert_contains "$OUT" "2 recorded at purge"
}

test_status_still_reads_the_newest_run_after_a_trim() {
  hk_setup
  fixture_merge_repo
  fixture_task ff "ff-merged" active
  hk_seed_runs 12

  jig housekeeping >/dev/null || true
  assert_eq 11 "$(grep -c '^--- run ' .ai/runtime/housekeeping.log)"
  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
}

# --- the staging flow ------------------------------------------------------------

hk_staging_setup() {
  fixture_staging_repo
  hk_cfg forge none
  hk_cfg housekeeping.fetch false
}

# Each task's staging state is derived every run and goes into the log and the
# report, never into the task's state (ADR-0005).
test_housekeeping_reports_each_tasks_staging_state() {
  hk_staging_setup
  run jig housekeeping --verbose
  assert_contains "$OUT" "on status=active remote=unknown via=none action=preserve staging=on"
  assert_contains "$OUT" "behind status=active remote=unknown via=none action=preserve staging=behind"
  assert_contains "$OUT" "never status=active remote=unknown via=none action=preserve"$'\n'
  assert_contains "$OUT" "  behind staging: behind"
  assert_contains "$OUT" "  on staging: on, promoted"
  assert_contains "$(cat .ai/runtime/housekeeping.log)" "task=promoted status=active remote=unknown via=none action=preserve staging=on"
  assert_not_contains "$(cat .ai/workspace/tasks/on/state)" "staging"
  # Off the staging flow the run says what it always said.
  hk_cfg git.flow direct
  run jig housekeeping --verbose
  assert_not_contains "$OUT" "staging"
}

# A task waiting on the staging branch for its promotion is not a task nobody
# touches: it is kept and named stale, never archived
# (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).
test_housekeeping_does_not_archive_a_task_on_staging_as_stale() {
  hk_staging_setup
  local old
  old=$(hk_days_ago 90)
  fixture_task on task/on active "updated_at:$old"
  fixture_task never task/never active "updated_at:$old"
  run jig housekeeping --verbose
  assert_contains "$OUT" "on status=active remote=unknown via=none action=preserve flags=STALE_CANDIDATE staging=on"
  assert_contains "$OUT" "never status=active remote=unknown via=none action=archive reason=stale"
  assert_contains "$(cat .ai/workspace/tasks/on/state)" "status: active"
}

# The staging drift report is printed after the run's report, as `jig status`
# words it: a task waiting on staging past git.staging_stale_after, work on
# staging no live task branch holds, and a promotion the forge cache calls
# conflicting. Nothing of it on the direct flow.
test_housekeeping_prints_the_staging_drift_report() {
  local t
  t=$(printf '\t')
  hk_staging_setup
  printf 'git.staging_stale_after: 0d\n' >> .ai/config.yaml
  git checkout -q -B staging origin/staging
  printf 'direct\n' > direct.txt
  git add direct.txt
  git commit -q -m "straight onto staging"
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  printf 'promote_url: https://example.test/pull/7\n' >> .ai/workspace/tasks/promoted/state
  mkdir -p .ai/runtime
  printf '%s\n' "task/promoted${t}main${t}open${t}-${t}2026-11-12T09:00:00Z${t}-${t}https://example.test/pull/7${t}conflicting" > .ai/runtime/forge-cache
  run jig housekeeping
  assert_contains "$OUT" "staging: on has waited on staging 0 day(s) with no promotion (jig task promote on)"
  assert_contains "$OUT" "staging: behind has waited on staging 0 day(s) with no promotion (jig task promote behind)"
  assert_not_contains "$OUT" "staging: promoted has waited"
  assert_contains "$OUT" "staging: 1 commit(s) of yours on staging that the base does not have and no live task branch holds"
  assert_contains "$OUT" "staging: the promotion of promoted conflicts with main as of 2026-11-12T09:00:00Z (run jig task promote promoted again)"
  hk_cfg git.flow direct
  run jig housekeeping
  assert_not_contains "$OUT" "staging:"
}

# A pull request merged into the staging branch is the flow's own step, not
# work landed outside the task's base (ADR-0039 before the staging flow).
test_housekeeping_a_pull_request_merged_into_staging_is_not_wrong_base() {
  hk_staging_setup
  hk_cfg forge github
  hk_stub_gh "task/on$(printf '\t')staging$(printf '\t')MERGED"
  run jig housekeeping --verbose
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "on status=active remote=unknown via=none action=preserve staging=on"
  assert_not_contains "$OUT" "wrong-base"
  run jig status
  assert_not_contains "$OUT" "wrong base"
  # On the direct flow the same pull request is still work in the wrong place.
  hk_cfg git.flow direct
  run jig housekeeping --verbose
  assert_contains "$OUT" "on status=active remote=unknown via=forge action=preserve flags=wrong-base"
}

# With `git.staging_land: external` CI merges a task into the staging branch and
# the forge knows no pull request of it: the run reads it on staging from git,
# keeps it from the stale archive and flags nothing.
test_housekeeping_reads_what_ci_landed_on_staging() {
  hk_staging_setup
  printf 'git.staging_land: external\n' >> .ai/config.yaml
  hk_cfg forge github
  hk_stub_gh ""
  fixture_staging_ci_lands never
  fixture_task never task/never active "updated_at:$(hk_days_ago 90)"
  run jig housekeeping --verbose
  assert_contains "$OUT" "never status=active remote=unknown via=none action=preserve flags=STALE_CANDIDATE staging=on"
  assert_not_contains "$OUT" "wrong-base"
  assert_not_contains "$OUT" "action=archive"
  assert_contains "$(cat .ai/workspace/tasks/never/state)" "status: active"
}

# A pull request into staging closed unmerged, while git shows the work on
# staging (a landing pushed directly, its pull request closed by hand), is no
# abandoned work: no `abandoned?` and no advice to abandon the task.
test_housekeeping_a_closed_pull_request_into_staging_is_not_abandoned_when_on_staging() {
  hk_staging_setup
  hk_cfg forge github
  hk_stub_gh "task/on$(printf '\t')staging$(printf '\t')CLOSED"
  run jig housekeeping --verbose
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "on status=active remote=closed via=forge action=preserve staging=on"
  assert_not_contains "$OUT" "abandoned?"
  assert_not_contains "$OUT" "jig task abandon"
}

# The pull request a staging `task ship` leaves is into the staging branch: while
# it is open the task is kept as one with an open pull request into its base is,
# never archived as stale.
test_housekeeping_an_open_pull_request_into_staging_keeps_an_old_task() {
  hk_staging_setup
  hk_cfg forge github
  fixture_task never task/never active "updated_at:$(hk_days_ago 90)"
  hk_stub_gh "task/never$(printf '\t')staging$(printf '\t')OPEN"
  run jig housekeeping --verbose
  assert_contains "$OUT" "never status=active remote=open via=forge action=preserve"
  assert_not_contains "$OUT" "action=archive"
  assert_contains "$(cat .ai/workspace/tasks/never/state)" "status: active"
}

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
