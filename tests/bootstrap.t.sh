# Tests for carrying into a task worktree the state git does not track
# (adr-20260924-a-worktree-carries-what-git-does-not; domains/task): the engine in scripts/lib/bootstrap.sh, its
# declarations (profiles_carry/profiles_lock/profiles_install in
# scripts/lib/profiles.sh, cfg_list_lines in scripts/lib/config.sh), and the
# two commands that drive it, `jig task start --worktree` and
# `jig task bootstrap`, both in scripts/lib/task.sh. The tests of the two
# commands left this file with their TypeScript port, which a replay of them
# held to bash until the parity check was retired
# (adr-20261210-parity-is-retired-after-its-last-run). Those left here call the library's functions
# themselves.
# shellcheck shell=bash

# --- fixtures -----------------------------------------------------------

# bootstrap_setup_nested — a fresh, committed jig project one level below
# this test's own temporary directory, with only the `generic` profile
# active. Nested so the default `../<project>.worktrees` root
# `task start --worktree` uses lands inside this test's directory and is
# removed with it. Once task_setup_nested of tests/task.t.sh, which left with
# the task tests (task bash-tests-to-ts-3); each test file sources only itself.
bootstrap_setup_nested() {
  mkdir repo || return 1
  cd repo || return 1
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init snapshot"
  bootstrap_ignore
}

# bootstrap_ignore — keep out of git the paths these tests carry, which is
# what every project with an install step does and what the carry now
# requires: anything it puts in a worktree that git can see would strand that
# worktree, so the carry refuses it. jig init already wrote and tracked
# .gitignore, so no `git add -f` is needed here -- only a brand new .gitignore
# hits this machine's gitignore-of-.gitignore.
bootstrap_ignore() {
  printf 'vendor/\nnode_modules/\npackages/\ndata/\nconfig/\n.env\n' >> .gitignore
  git add .gitignore
  git commit -q -m "keep derived state out of git"
}

# --- cfg_list_lines (item 12) -------------------------------------------------
# Tested directly, the way tests/config.t.sh probes cfg(): a bare `bash -c`
# sourcing common.sh and config.sh, without going through any jig command.

_cfg_list_lines() {
  bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    cfg_list_lines "$1"
  ' _ "$1"
}

test_cfg_list_lines_reads_a_bracketed_list() {
  fixture_jig_repo
  printf 'worktree.carry: [a, b]\n' >> .ai/config.yaml

  run _cfg_list_lines worktree.carry
  assert_eq 0 "$RC"
  assert_eq "$(printf 'a\nb')" "$OUT"
}

test_cfg_list_lines_reads_a_bare_scalar() {
  fixture_jig_repo
  printf 'worktree.carry: data\n' >> .ai/config.yaml

  run _cfg_list_lines worktree.carry
  assert_eq 0 "$RC"
  assert_eq "data" "$OUT"
}

test_cfg_list_lines_strips_quotes() {
  fixture_jig_repo
  printf 'worktree.carry: ["x y", "z"]\n' >> .ai/config.yaml

  run _cfg_list_lines worktree.carry
  assert_eq 0 "$RC"
  assert_eq "$(printf 'x y\nz')" "$OUT"
}

# The reason cfg_list_lines exists rather than a bareword `for p in $(cfg_list ...)`:
# a glob-shaped item must reach its caller as the literal pattern, never as
# whatever files in the real tree happen to match it (cfg_list_lines's own
# doc comment, config.sh).
test_cfg_list_lines_does_not_expand_a_glob_shaped_item() {
  fixture_jig_repo
  mkdir -p packages/one packages/two
  touch packages/one/f packages/two/g
  printf 'worktree.carry: [packages/*]\n' >> .ai/config.yaml

  run _cfg_list_lines worktree.carry
  assert_eq 0 "$RC"
  assert_eq "packages/*" "$OUT"
}

# --- regressions from the architecture review (2026-09-24) -------------------
# Each of these reproduces a finding that review raised against the first
# implementation, so the hole stays shut.

# F2 (P1) and F3 (P1). A carry that fails partway must remove what it made:
# the loop reads an existing destination as already carried, so remains would
# be taken for a finished carry by every later run, `jig task bootstrap`
# included. And the removal is the one deletion this library makes, so it is
# bounded -- never outside the worktree, never the worktree root.
test_bootstrap_discard_removes_its_own_remains_and_nothing_else() {
  bootstrap_setup_nested
  local root outside
  root=$(pwd -P)/tree
  outside=$(pwd -P)/outside
  mkdir -p "$root/packages/half" "$outside"
  printf 'keep\n' > "$outside/keep.txt"

  (
    # All three are read or called by the library sourced just below.
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck disable=SC2329
    jig_info() { :; }
    # shellcheck disable=SC2329
    jig_warn() { :; }
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"

    _bootstrap_discard "$root" "$root/packages"
    [ -e "$root/packages" ] && exit 11

    _bootstrap_discard "$root" "$outside"
    [ -e "$outside/keep.txt" ] || exit 12

    _bootstrap_discard "$root" "$root"
    [ -d "$root" ] || exit 13
    exit 0
  )
  local rc=$?
  case "$rc" in
    0) ;;
    11) fail "discard left its own remains behind" ;;
    12) fail "discard deleted a path outside the worktree" ;;
    13) fail "discard deleted the worktree root itself" ;;
    *) fail "discard check exited $rc" ;;
  esac
}

# F6 (P2). `rm -rf` exits 0 having deleted nothing when a directory inside the
# tree is not writable -- and a copy keeps the source's modes, so a carried
# tree can contain one. The cleanup used to swallow that and report success,
# which put the remains back where the outer loop reads them as already
# carried: F2's hole, reopened from the other end.
test_bootstrap_discard_does_not_report_a_removal_that_failed() {
  skip_unless_readonly_dirs
  bootstrap_setup_nested
  local root
  root=$(pwd -P)/tree
  mkdir -p "$root/carried/locked"
  printf 'x\n' > "$root/carried/locked/file.txt"
  chmod 500 "$root/carried/locked"

  local rc=0
  (
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck disable=SC2329
    jig_info() { :; }
    # shellcheck disable=SC2329
    jig_warn() { :; }
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"
    _bootstrap_discard "$root" "$root/carried"
  ) || rc=$?
  chmod 700 "$root/carried/locked" 2>/dev/null || true

  [ "$rc" -ne 0 ] || fail "discard reported success for a removal that did not happen"
}

# F6, the property that actually matters: whatever the cleanup manages, the
# destination must never hold a half-finished carry, because the next run --
# `jig task bootstrap`, the repair this design relies on -- reads an existing
# destination as finished work. Each path is staged beside its destination and
# renamed in, so a failure leaves the destination untouched.
test_bootstrap_a_failed_carry_leaves_the_destination_free() {
  bootstrap_setup_nested
  local root
  root=$(pwd -P)/tree
  mkdir -p "$root/wt" "$root/owner/vendor/pkg"
  printf 'v\n' > "$root/owner/vendor/pkg/f"

  (
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck disable=SC2329
    jig_info() { :; }
    # shellcheck disable=SC2329
    jig_warn() { :; }
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"
    # shellcheck disable=SC2329
    profiles_carry() { printf 'php\tvendor\n'; }
    # shellcheck disable=SC2329
    profiles_lock() { :; }
    # shellcheck disable=SC2329
    profiles_install() { :; }
    # shellcheck disable=SC2329
    cfg_list_lines() { :; }
    # a copy that creates something and then fails
    # shellcheck disable=SC2329
    jig_copy_dir() { mkdir -p "$2/partial"; return 1; }
    jig_bootstrap_worktree "$root/owner" "$root/wt" "task start"
  ) >/dev/null 2>&1

  [ ! -e "$root/wt/vendor" ] \
    || fail "a failed carry left its destination in place; the next run would call it finished"
}

# F8, the other half: a carry must not leave a `jig-partial` name anywhere git
# can see, and repeated failures must not pile up. The staging directory is
# cleared on the way in and swept on the way out.
test_bootstrap_a_failed_carry_leaves_no_untracked_remains() {
  bootstrap_setup_nested
  local root
  root=$(pwd -P)/tree
  mkdir -p "$root/wt/.ai" "$root/owner/vendor/pkg"
  printf 'v\n' > "$root/owner/vendor/pkg/f"

  local n=0
  while [ "$n" -lt 3 ]; do
    n=$((n + 1))
    (
      # shellcheck disable=SC2034
      JIG_AI_DIR=.ai
      # shellcheck disable=SC2329
      jig_info() { :; }
      # shellcheck disable=SC2329
      jig_warn() { :; }
      # shellcheck source=/dev/null
      . "$JIG_HOME/scripts/lib/bootstrap.sh"
      # shellcheck disable=SC2329
      profiles_carry() { printf 'php\tvendor\n'; }
      # shellcheck disable=SC2329
      profiles_lock() { :; }
      # shellcheck disable=SC2329
      profiles_install() { :; }
      # shellcheck disable=SC2329
      cfg_list_lines() { :; }
      # shellcheck disable=SC2329
      jig_copy_dir() { mkdir -p "$2/partial"; return 1; }
      jig_bootstrap_worktree "$root/owner" "$root/wt" "task start"
    ) >/dev/null 2>&1
  done

  [ -z "$(find "$root/wt" -name '*jig-partial*' 2>/dev/null)" ] \
    || fail "a carry left a jig-partial path where git would see it"
  [ ! -e "$root/wt/vendor" ] || fail "a failed carry left its destination in place"
  [ -z "$(ls -A "$root/wt/.ai/runtime/bootstrap" 2>/dev/null)" ] \
    || fail "three failed carries piled up in the staging directory"
}

# F12 (P3). A directory that appears at the destination while a large tree is
# being copied would swallow the rename: `mv` moves *into* an existing
# directory, leaving vendor/vendor/ and a destination that looks empty while
# the report says it was carried.
test_bootstrap_leaves_a_destination_that_appeared_mid_carry_alone() {
  bootstrap_setup_nested
  local root
  root=$(pwd -P)/tree
  mkdir -p "$root/wt/.ai" "$root/owner/vendor/pkg"
  printf 'v\n' > "$root/owner/vendor/pkg/f"

  (
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck disable=SC2329
    jig_info() { :; }
    # shellcheck disable=SC2329
    jig_warn() { printf '%s\n' "$*"; }
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"
    # shellcheck disable=SC2329
    profiles_carry() { printf 'php\tvendor\n'; }
    # shellcheck disable=SC2329
    profiles_lock() { :; }
    # shellcheck disable=SC2329
    profiles_install() { :; }
    # shellcheck disable=SC2329
    cfg_list_lines() { :; }
    # a copy that takes long enough for the destination to appear under it
    # shellcheck disable=SC2329
    jig_copy_dir() { mkdir -p "$2"; mkdir -p "$root/wt/vendor"; return 0; }
    jig_bootstrap_worktree "$root/owner" "$root/wt" "task start"
  ) > "$root/out" 2>&1

  grep -q 'appeared in the worktree while it was being carried' "$root/out" \
    || fail "a destination that appeared mid-carry was not reported: $(cat "$root/out")"
  [ ! -e "$root/wt/vendor/vendor" ] \
    || fail "the rename nested the carried tree inside the destination"
}

# F13 (P1). The undo used to report success from its own bookkeeping without
# asking git, which is the one place the rebuilt placement's principle had not
# been applied. `_BOOTSTRAP_MADE` is newline-separated, and an entry whose own
# name holds a newline reaches the undo as two lines that name nothing: every
# guard skipped, nothing removed, and a clean refusal reported over a worktree
# `git worktree remove` refuses for the rest of its life.
#
# The accounting is not what is tested here — a gap in it is the point. The
# undo is driven with a list that does not describe what was placed, and it
# must still say so, because the answer comes from git.
test_bootstrap_take_back_asks_git_rather_than_its_own_list() {
  skip_unless_symlinks
  bootstrap_setup_nested
  local root
  root=$(pwd -P)/tree
  mkdir -p "$root/wt" "$root/owner/libs"
  git -C "$root/wt" init -q .
  git -C "$root/wt" -c user.email=t@e -c user.name=t commit -q --allow-empty -m base
  mkdir -p "$root/wt/.ai/runtime/bootstrap"

  local rc=0
  (
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"

    baseline=$(_bootstrap_dirt "$root/wt")
    # a placement git can see, recorded under a name that does not match it
    ln -s "$root/owner/libs" "$root/wt/stray"
    _bootstrap_take_back "$root/wt" "$root/wt/.ai/runtime/bootstrap" \
      "$root/wt/not-what-was-made" "$baseline"
  ) || rc=$?
  assert_eq 1 "$rc" \
    "the undo reported success while git still saw what the placement left"
}

# --- the nesting backstop: what it must catch, and what it must not ----------
# F14 and F17 were the same defect twice: the backstop told a nested rename from
# a legitimate one by a single inode comparison, and each single form truncated a
# carried tree in the mode the other form survived. The suite could not tell any
# of the forms apart -- every one of them was green -- which is why an unmeasured
# one-liner reached the tree. These three stands discriminate.
#
# _bootstrap_inode is stubbed, because the property under test is not "what does
# this filesystem do" but "what does the backstop conclude when inode reads stop
# discriminating objects". Two stubs are needed: a constant inode reddens the
# positive half alone, a path-derived inode reddens the negative half alone, and
# no single mode reddens both.

# bootstrap_nesting_stand <inode-stub-body> <outfile> — carry `data` (a tree that
# legitimately holds a top-level `data/` of its own name) into a worktree with
# _bootstrap_inode replaced. Mirrors the F12 stand's shape.
bootstrap_nesting_stand() {
  local body="$1" out="$2" root
  root=$(pwd -P)/tree
  rm -rf "$root"
  mkdir -p "$root/wt/.ai" "$root/owner/data/data/inner" "$root/owner/data/other"
  printf 'inner\n' > "$root/owner/data/data/inner/f"
  printf 'other\n' > "$root/owner/data/other/f"
  (
    # shellcheck disable=SC2034
    JIG_AI_DIR=.ai
    # shellcheck disable=SC2329
    jig_info() { printf 'INFO %s\n' "$*"; }
    # shellcheck disable=SC2329
    jig_warn() { printf 'WARN %s\n' "$*"; }
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"
    # shellcheck disable=SC2329
    profiles_carry() { :; }
    # shellcheck disable=SC2329
    profiles_lock() { :; }
    # shellcheck disable=SC2329
    profiles_install() { :; }
    # shellcheck disable=SC2329
    cfg_list_lines() { [ "$1" = worktree.carry ] && printf 'data\n'; return 0; }
    # shellcheck disable=SC2329
    jig_copy_dir() { cp -a "$1" "$2"; }
    eval "$body"
    jig_bootstrap_worktree "$root/owner" "$root/wt" "task bootstrap"
  ) > "$out" 2>&1
  printf '%s\n' "$root"
}

# bootstrap_assert_whole <root> <out> — the carried tree arrived entire and was
# not reported as untouched.
bootstrap_assert_whole() {
  local root="$1" out="$2"
  if grep -q 'without nesting it' "$out"; then
    fail "the backstop fired on a tree that only holds an entry of its own name: $(cat "$out")"
  fi
  assert_eq "inner" "$(cat "$root/wt/data/data/inner/f" 2>/dev/null)" \
    "the carried tree lost the subtree that shares its name"
  assert_eq "other" "$(cat "$root/wt/data/other/f" 2>/dev/null)"
}

# Mode: every path answers the same inode. Reddens the positive half on its own
# (staged and <dst>/data both read alike, so "the object there is the staged one"
# is satisfied by a rename that landed cleanly).
test_bootstrap_backstop_stands_down_when_inodes_do_not_discriminate() {
  bootstrap_setup_nested
  local root out
  out=$(pwd -P)/out
  root=$(bootstrap_nesting_stand '_bootstrap_inode() { printf "%s\n" 4242; }' "$out")
  bootstrap_assert_whole "$root" "$out"
}

# Mode: the inode is a function of the path. Reddens the negative half on its own
# (<dst> and staged sit at different paths, so "<dst> is not the staged object"
# is satisfied by a rename that landed cleanly).
test_bootstrap_backstop_stands_down_when_inodes_follow_the_path() {
  bootstrap_setup_nested
  local root out
  out=$(pwd -P)/out
  # shellcheck disable=SC2016  # the stub body is eval'd inside the stand
  root=$(bootstrap_nesting_stand \
    '_bootstrap_inode() { printf "%s" "$1" | cksum | awk "{print \$1}"; }' "$out")
  bootstrap_assert_whole "$root" "$out"
}

# And the catch itself. The destination is planted in the one window the re-test
# before `mv` cannot close, through the only call that happens inside it, so the
# rename really does nest. With the backstop removed this run reports a carry and
# leaves data/data holding the whole tree; with it, the carry declines and says so.
test_bootstrap_backstop_catches_a_rename_that_really_nested() {
  bootstrap_setup_nested
  local root out
  out=$(pwd -P)/out
  # shellcheck disable=SC2016  # the stub body is eval'd inside the stand
  root=$(bootstrap_nesting_stand '
    _bootstrap_inode() {
      if [ ! -e "$root/planted" ]; then
        : > "$root/planted"
        mkdir -p "$root/wt/data"
      fi
      ls -di "$1" 2>/dev/null | awk "NR==1 {print \$1; exit}"
    }' "$out")
  grep -q 'without nesting it' "$out" \
    || fail "a rename that nested for real was not caught: $(cat "$out")"
  [ ! -e "$root/wt/data/data" ] \
    || fail "the carried tree was left nested inside the destination"
}

# --- share: a directory mirrored, one link per entry -------------------------
# (adr-20261002-a-worktree-shares-a-directory-by-mirroring-it)

test_share_overlap_is_found_inside_around_and_in_another_case() {
  # shellcheck source=/dev/null
  . "$JIG_HOME/scripts/lib/bootstrap.sh"
  local list='packages
nova'
  assert_eq packages "$(_bootstrap_overlap packages/sso "$list")"
  assert_eq nova "$(_bootstrap_overlap Nova "$list")"
  assert_eq packages "$(_bootstrap_overlap packages "$list")"
  assert_eq packages/sso "$(_bootstrap_overlap packages "packages/sso")"
  _bootstrap_overlap vendor "$list" >/dev/null && fail "vendor overlaps nothing shared"
  _bootstrap_overlap packages-old "$list" >/dev/null && fail "a sibling with a common prefix is not inside"
  return 0
}

test_share_links_a_file_entry_only_by_a_symlink() {
  bootstrap_setup_nested
  mkdir -p owner/packages wt
  printf 'readme\n' > owner/packages/README.md
  local rc=0
  (
    # shellcheck source=/dev/null
    . "$JIG_HOME/scripts/lib/bootstrap.sh"
    # shellcheck disable=SC2034
    _JIG_LINK_KIND=junction
    # shellcheck disable=SC2329
    jig_link_detect() { :; }
    _bootstrap_link_entry "$(pwd -P)/owner/packages/README.md" "$(pwd -P)/wt/README.md"
  ) || rc=$?
  assert_eq 2 "$rc" "a file was not refused where only junctions can be made"
  assert_no_file wt/README.md
}

# --- worktree.setup -------------------------------------------------------------

# Under Git Bash a native program the command started hears no signal, so the
# stop ends the Windows process tree first. Git Bash cannot run here: taskkill
# is a stub and the winpid lookup is replaced, and only the call is checked.
# The stop asks the machine, not its name (ADR-0037): with a winpid it calls
# taskkill, and with none — macOS, Linux — it does not.
test_setup_stop_ends_the_windows_tree_under_git_bash() {
  bootstrap_setup_nested
  local bin="$JIG_TEST_TMP.bin" log="$JIG_TEST_TMP.taskkill"
  mkdir -p "$bin"
  # shellcheck disable=SC2016 # the stub expands these, not this shell
  printf '#!/bin/sh\nprintf "%%s|" "$@" >> "%s"; printf "%%s\\n" "$MSYS2_ARG_CONV_EXCL" >> "%s"\n' \
    "$log" "$log" > "$bin/taskkill"
  chmod +x "$bin/taskkill"

  local fake_winpid
  for fake_winpid in 4242 ''; do
    rm -f "$log"
    (
      PATH="$bin:$PATH"
      # shellcheck disable=SC2034
      JIG_AI_DIR=.ai
      # shellcheck disable=SC2329
      jig_info() { :; }
      # shellcheck disable=SC2329
      jig_warn() { :; }
      # shellcheck source=/dev/null
      . "$JIG_HOME/scripts/lib/common.sh"
      # shellcheck source=/dev/null
      . "$JIG_HOME/scripts/lib/bootstrap.sh"
      # shellcheck disable=SC2329
      _jig_winpid() { printf '%s' "$fake_winpid"; }
      sleep 30 &
      _JIG_BOUNDED_PID=$!
      _jig_bounded_stop
      wait "$!" 2>/dev/null
      exit 0
    )
    case "$fake_winpid" in
      4242) assert_eq '/T|/F|/PID|4242|*' "$(cat "$log" 2>/dev/null)" ;;
      *) [ ! -e "$log" ] || fail "taskkill was called with no Windows pid: $(cat "$log")" ;;
    esac
  done
}
