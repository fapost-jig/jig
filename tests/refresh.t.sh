# Tests for the two readers `jig refresh` shares with `jig status`: jig_origin_fetched_at and
# jig_origin_counts (scripts/lib/common.sh). The tests of `jig refresh` itself left with its port
# (next/ts, task port-owntree): tests/parity-writes-ts.t.sh replays their recordings.
# shellcheck shell=bash

# _rf_repo — an installed project, everything committed on main, with a bare `origin.git`
# holding main and a second clone `other/` to move origin from. The bare repository and the
# clone are excluded from git's view, so that a clean checkout reads clean.
_rf_repo() {
  fixture_jig_repo
  printf 'one\n' > shared.txt
  git add -A >/dev/null
  git commit -q -m "shared"
  printf 'origin.git/\nother/\n' >> .git/info/exclude
  git clone -q --bare . origin.git
  git remote add origin "$PWD/origin.git"
  git fetch -q origin
  git clone -q origin.git other
}

# _rf_advance [file] — origin's main gains a commit that rewrites <file> (shared.txt) and
# adds fresh.txt.
_rf_advance() {
  local f="${1:-shared.txt}"
  (
    cd other || exit 1
    printf 'two\n' > "$f"
    printf 'new\n' > fresh.txt
    git add -A >/dev/null
    git -c user.name=t -c user.email=t@t commit -q -m "origin moves"
    git push -q origin HEAD:main
  )
}

# --- the readers it shares with status ------------------------------------------

test_origin_fetched_at_ignores_an_empty_fetch_head() {
  _rf_repo
  # Only a failed fetch shows: an empty FETCH_HEAD says nothing.
  : > .git/FETCH_HEAD
  JIG_PROJECT="$PWD"
  . "$JIG_HOME/scripts/lib/common.sh"
  if jig_origin_fetched_at >/dev/null; then
    fail "an empty FETCH_HEAD was read as a fetch"
  fi
  printf 'abc\t\tbranch main of origin\n' > .git/FETCH_HEAD
  touch -t 202601020304.05 .git/FETCH_HEAD
  assert_eq "$(TZ=UTC jig_utc_from_epoch "$(jig_file_mtime .git/FETCH_HEAD)")" "$(jig_origin_fetched_at)"
  # An empty, newer one in a worktree does not hide it.
  git worktree add -q "$PWD/wt" -b wtb
  printf 'wt/\n' >> .git/info/exclude
  : > .git/worktrees/wt/FETCH_HEAD
  assert_eq "$(jig_utc_from_epoch "$(jig_file_mtime .git/FETCH_HEAD)")" "$(jig_origin_fetched_at)"
  # A non-empty newer one in a worktree wins.
  printf 'abc\t\tbranch main of origin\n' > .git/worktrees/wt/FETCH_HEAD
  touch -t 202602030405.06 .git/worktrees/wt/FETCH_HEAD
  assert_eq "$(jig_utc_from_epoch "$(jig_file_mtime .git/worktrees/wt/FETCH_HEAD)")" "$(jig_origin_fetched_at)"
}

test_origin_counts_are_behind_and_ahead_or_nothing() {
  _rf_repo
  # shellcheck disable=SC2034 # read by common.sh, sourced next
  JIG_PROJECT="$PWD"
  . "$JIG_HOME/scripts/lib/common.sh"
  assert_eq "0 0" "$(jig_origin_counts main)"
  _rf_advance
  git fetch -q origin
  assert_eq "1 0" "$(jig_origin_counts main)"
  printf 'l\n' > l.txt
  git add l.txt
  git commit -q -m l
  assert_eq "1 1" "$(jig_origin_counts main)"
  if jig_origin_counts nope >/dev/null; then fail "a missing branch has counts"; fi
}
