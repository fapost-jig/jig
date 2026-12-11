# Tests for writes in Jig's own tree (scripts/lib/owntree.sh;
# adr-20261104-a-write-goes-in-jigs-own-tree): the branch, the level, what holds a
# write off, and what a reader sees. The writers themselves left with their port (task
# port-owntree-users), and the tests of `jig writes list|ship` and `jig refresh` with theirs
# (next/ts, task port-owntree; next/ts/test/owntree.test.ts).
# shellcheck shell=bash

_w_add() {
  run jig spec item add idea-x --phase 2 --text "$1" --json
}

# --- the level ------------------------------------------------------------------

# --- what holds a write off -----------------------------------------------------

# _w_net <body> — run <body> in a shell that has loaded common.sh.
_w_net() {
  printf '#!/usr/bin/env bash\nset -eu\n. "%s/scripts/lib/common.sh"\n%s\n' "$JIG_HOME" "$1" > net.sh
  run bash net.sh
}

test_writes_jig_net_without_a_deadline_is_the_call_itself() {
  _w_net 'jig_net sh -c "echo out; echo err >&2; exit 3" || echo "rc=$?"'
  assert_contains "$OUT" "out"
  assert_contains "$OUT" "err"
  assert_contains "$OUT" "rc=3"
}

test_writes_jig_net_under_a_deadline_cuts_a_call_off_at_its_budget() {
  local start elapsed
  start=$SECONDS
  # shellcheck disable=SC2016 # the body expands in the shell it runs in
  _w_net '_JIG_NET_CALL=1
_JIG_NET_DEADLINE=$(($(date +%s) + 600))
jig_net sh -c "echo partial; exec sleep 60" || echo "rc=$?"
jig_net sh -c "echo whole; exit 2" || echo "rc2=$?"
_JIG_NET_DEADLINE=$(($(date +%s) - 1))
jig_net sh -c ": > started" || echo "rc3=$?"'
  elapsed=$((SECONDS - start))
  assert_contains "$OUT" "rc=124"
  assert_contains "$OUT" "sh: no answer within 1s; cut off"
  assert_contains "$OUT" "sh: not started"
  assert_not_contains "$OUT" "partial"
  assert_contains "$OUT" "whole"
  assert_contains "$OUT" "rc2=2"
  assert_contains "$OUT" "rc3=124"
  assert_no_file started "a call past the deadline was started"
  if [ "$elapsed" -ge 30 ]; then
    fail "jig_net took ${elapsed}s; expected the call cut off after 1s"
  fi
}

# --- a clone whose git directory is not named .git --------------------------------

# --- the branch, between edits --------------------------------------------------

test_writes_never_force_a_push() {
  own_tree_repo push
  _w_add "First"
  assert_not_contains "$(grep -n -- '--force' "$JIG_HOME/scripts/lib/writes.sh" || true)" "push"
  assert_not_contains "$(grep -n 'push.*--force\|reset --hard\|git clean\|branch -D' "$JIG_HOME/scripts/lib/owntree.sh" || true)" "git"
}

# --- what git leaves of the tree (Windows) ---------------------------------------
# On Windows `git worktree remove` can drop the registration and leave the directory
# (housekeeping measured it for a task worktree). macOS/Linux git removes it outright,
# so a fake `git` leaves one: after the real `worktree remove` took a tree that was
# there, it runs stub-git/leftover, which plants what Windows would leave.

# The link the fake git plants is made the way Jig makes one (jig_link_dir): a junction
# on Windows Git Bash, where `ln -s` copies. Expanded by the leftover script, from the clone.
# shellcheck disable=SC2016
_W_PLANT_LINK='bash -c ". \"\$JIG_HOME/scripts/lib/version.sh\"; . \"\$JIG_HOME/scripts/lib/common.sh\"; jig_link_dir \"\$1\" \"\$2\"" _ "$PWD/stub-git/owner" "$PWD/.git/jig/tree/borrowed"'

# --- what a reader sees ---------------------------------------------------------

# --- what the record knows, whatever the base; what origin holds, by its answer ----

# --- what the parity replay could not hold to the port -----------------------------
#
# A lock held by "another write" that is this test's own shell: its pid is alive while the
# test runs and was gone when a recording was replayed, where the lock is taken back.

