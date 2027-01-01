#!/usr/bin/env bash
# Minimal test runner (ARCHITECTURE.md, Scripts layout; decision "A + 1").
#
# Discovers tests/*.t.sh, sources each file and runs every function named
# test_* in its own subshell inside a fresh temporary directory with an
# isolated HOME and deterministic git identity. A test fails when the
# function exits non-zero; assertion helpers live in tests/lib/assert.sh.
#
# Tests run JIG_TEST_JOBS at a time — by default one per CPU in CI and, on a
# person's machine, one per four CPUs (one at least), so that the machine stays
# usable: a test keeps more than one CPU busy through the processes it starts.
# next/ts/tools/test.ts has the same rule for test files, and a run hands its
# number on to the runners its tests start. JIG_TEST_JOBS=1
# runs them one after another, printing each failure's log as it happens.
# In parallel, each test prints its `ok`/`FAIL`/`skip` line when it finishes,
# and the logs of the failures follow the run, in discovery order.
#
# A test that calls `skip "<reason>"` (tests/lib/assert.sh) exits 77. Skip is
# a third outcome, not a pass: it is tallied on its own and never lowers the
# failure count, because a check that quietly stopped running must stay
# visible as something other than green (RULES.md, ADR-0013).
#
# A test killed by a signal is a fourth outcome, `not completed`, and the run
# exits 3 rather than 1. bash reports a child that died on signal N as 128+N,
# so `Killed: 9` arrives as 137, and a worker killed before it could write its
# result leaves none at all. Neither is a failing test, and reading them as one
# cost hours four times in one night with the cause never in the code
# (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). What this
# cannot see is a test that was starved rather than killed and failed in the
# ordinary way; that one still reads as a failure.
#
# JIG_TEST_TIMEOUT=<seconds> is the longest one test may run (default 1800 in CI, 3600 elsewhere; 0 turns the
# limit off; a whole number of at most eight digits, anything else is an error, exit 2). The longest test in
# the CI reports takes 91 s, and the longest one CI skips (next-ts::test_next_ts_checks_pass,
# the whole TypeScript suite) took 1152 s at one file per core on an 8-core Mac and takes longer
# at a quarter of them, so a test over the limit is hung, not slow: on 2026-12-16 a
# Windows share sat 85 minutes in a test the log never named, because a line is printed only
# when a test finishes. One watchdog process serves the whole run (not a `sleep` per test:
# a process is dear under Git Bash); each test's worker records `<pid>\t<seconds>\t<name>`
# in `$RESULTS/<n>.run` and the watchdog looks at those once a second (every five seconds
# for a limit of twenty and more). For a test over the limit it prints at once
# `TIMEOUT <file::test> (running for N s, over JIG_TEST_TIMEOUT=L; stopping it)`, writes that
# line and the test's process tree (`ps -ef`: PID is the second column and PPID the third on
# Linux, macOS and Git Bash) into the test's log, sends TERM to the test's descendants,
# deepest first, then to the test, and after two seconds KILL to what is left — the test's own
# process always, since the worker waits on that process and on nothing else. A test stopped
# so is a **failure** (`FAIL`, exit 1), never `not completed`: a hang can be code, and "run it
# again" (exit 3) would hide it: a dead run is not a pass
# (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass), and a run this limit
# ended is not a dead one but a decided failure.
# The scenes in tests/runner.t.sh that prove the tree stop run on every platform, Git Bash
# included (main's Windows shares), where the hang happened; the test's own process is the
# one that is always stopped.
#
# JIG_TEST_SHARD=<i>/<n> runs one share of the suite. Without a durations table
# (below) a share is every n-th test in discovery order, starting at the i-th, so
# the slow tests of one file spread across shares. JIG_TEST_SKIP=<file::test>[,...]
# reports the named tests as skipped without running them — for a check that says
# nothing new on a given platform; a skip stays visible, never a pass. An entry
# `<file>::` skips every test of that file.
#
# JIG_TEST_DURATIONS=<file> is a table of how long tests took, and with
# JIG_TEST_SHARD it deals the tests to the shares by longest-processing-time:
# longest test first, each to the share with the least work so far (a tie goes to
# the lowest share index), a test costing 2*secs+1 so that the many sub-second
# ones still spread by count. A row is `<rc>\t<secs>\t<file::test>` — what
# JIG_TEST_REPORT writes — or `<secs>\t<file::test>`; a row with a secs that is
# not a non-negative integer, or with no name, is ignored, and a name listed twice
# takes the larger secs. A selected test without a row costs the median (the
# lower one) of the known durations among the selected tests, 1 when none is
# known. The partition is a pure function of the selected tests in discovery
# order, the table and n, so every share computes the same one. When the file is
# missing, unreadable or holds no usable row, the shares are the round-robin ones
# above and a line says so. With a table, each share starts its longest tests
# first; the report and the failure logs stay in discovery order. The run prints
# which partition it used next to `wall:` (`shard: i/n by durations` or
# `by round-robin`).
# A test never sees JIG_TEST_SHARD, JIG_TEST_SKIP, JIG_TEST_DURATIONS or
# JIG_TEST_REPORT: enter_test_env removes them from its environment.
#
# The log of a test that passed is not shown, but for its lines that start with `NOTE: `, which are printed under its `ok`
# line without that word: what a test says about a part it did not cover.
#
# JIG_TEST_REPORT=<file> makes the run write one line per test it ran (its share
# of the selection), in discovery order: `<rc>\t<secs>\t<file::test>`, rc being the
# recorded exit code (0, 1, 77 for a skip, 128 and more for a signal) or `missing`
# for a test that left no result. It is written whole, through a temporary file
# and a rename, before the run's results are removed. A report that cannot be
# written prints a warning on stderr and does not change the run's exit code.
#
# A filter is a substring of `<file>::<test>`; several filters select the union
# of what each selects. `<file>.t.sh::...` and `tests/<file>.t.sh::...` are
# accepted as the same thing as `<file>::...`, in each filter. A non-empty filter
# that selects no test at all (before sharding) is an error, exit 1, and names the
# filter: "0 passed" is not a green run, it is a run that checked nothing. An
# empty argument is no filter; with no filter at all everything is selected.
#
# Usage: tests/run.sh [name-filter ...]
set -u

ROOT=$(cd "$(dirname "$0")/.." && pwd)
# Empty with status 0 when the substitution could not make its pipe (see
# RESULTS below): the run would find no tests and pass with nothing run.
[ -n "$ROOT" ] && [ -f "$ROOT/tests/run.sh" ] \
  || { printf 'tests/run.sh: could not resolve the repository root\n' >&2; exit 1; }
export JIG_HOME="$ROOT"
# scripts/jig is the launcher of the TypeScript port, which is Jig. It needs Node 24.15 or
# later and the dependencies of next/ts in the checkout it sits in; tests/lib/assert.sh's
# jig() makes sure of them before a test's first call.
export JIG_BIN="$ROOT/scripts/jig"

# _run_real_git_dir — on a Mac whose PATH finds Apple's /usr/bin/git, the directory of the git behind it; else exit 1.
# That git is a shim, which looks the real one up through xcrun at every start and costs twice as much. The directory is git's
# own exec path, which holds git's programs and nothing else; next/ts/tools/test.ts (realGitDir) does the same and says why.
_run_real_git_dir() {
  local real dir
  [ "$(uname -s)" = Darwin ] || return 1
  [ "$(command -v git)" = /usr/bin/git ] || return 1
  real=$(/usr/bin/xcrun -f git 2>/dev/null) || return 1
  [ -x "$real" ] || return 1
  dir=$("$real" --exec-path 2>/dev/null) || return 1
  [ -x "$dir/git" ] || return 1
  printf '%s\n' "$dir"
}
# CI keeps the PATH it has. A stub a test puts on PATH goes before this one, as before.
if [ -z "${CI:-}" ] && JIG_RUN_GIT_DIR=$(_run_real_git_dir) && [ -n "$JIG_RUN_GIT_DIR" ]; then
  PATH="$JIG_RUN_GIT_DIR:$PATH"
  export PATH
fi

# Shared only within this run; tests receive independent copies.
# Everything this run creates lives under RESULTS (see below), so one trap removes it.
RESULTS=$(mktemp -d "${TMPDIR:-/tmp}/jig-test-results.XXXXXX") || exit 1
# A command substitution that could not make its pipe is an empty string with
# status 0 in bash 3.2 ("cannot make pipe for command substitution"), so the
# `|| exit 1` above does not see it. Every directory this run makes is checked
# by name as well (run_dir_ok below).
case "$RESULTS" in
  */jig-test-results.?*) [ -d "$RESULTS" ] || exit 1 ;;
  *) printf 'tests/run.sh: could not make the results directory\n' >&2; exit 1 ;;
esac
JIG_TEST_CACHE="$RESULTS/cache"
export JIG_TEST_CACHE
# The paths a narrowed `jig verify` named, for the two tests of tests/next-ts.t.sh that read them: the one that
# runs exactly the named TypeScript test files, and the suite's check, which runs the test files the change reaches
# by import (next/ts/tools/affected-tests.ts); enter_test_env still drops JIG_VERIFY_FILES itself. Set unconditionally: a
# value inherited from an outer run (a test that starts a nested runner) must not leak through when this
# run was not started by a narrowed verify.
JIG_TEST_CHANGED_FILES="${JIG_VERIFY_FILES:-}"
export JIG_TEST_CHANGED_FILES
# Where the `jig verify` that started this run counts its tests for whoever watches it (`jig monitor`): a file
# this runner adds a line to per test, and next/ts/tools/test.ts one per test of the TypeScript suite, which
# runs inside one test here. Set unconditionally, as the list above is: a runner started by a test counts for
# nobody. enter_test_env drops JIG_VERIFY_COUNTS itself.
JIG_TEST_COUNTS="${JIG_VERIFY_COUNTS:-}"
export JIG_TEST_COUNTS

# Sweep what an earlier run could not remove itself (SIGKILL cannot be trapped,
# and earlier versions of this runner left `jig-test.*` directories): this
# runner's own directories in $TMPDIR, untouched for more than a day. A run lasts
# minutes, so nothing alive is that old.
find "${TMPDIR:-/tmp}" -maxdepth 1 -type d \
  \( -name 'jig-test.*' -o -name 'jig-test-cache.*' -o -name 'jig-test-cache-build.*' -o -name 'jig-test-results.*' \) \
  -mtime +0 -exec rm -rf {} + 2>/dev/null || true

# --- the run record, and why this runner takes one ---------------------------
#
# **This is a local decision of this repository's runner, not part of the
# profile contract.** Jig promises one thing to every project it is installed
# in: `jig verify` holds a record the whole clone can see and waits for another
# run (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). It
# promises nothing about anybody's test runner, and it must not — those are
# written by users and jig does not know what they do.
#
# Here the gap that leaves is not hypothetical, and it is one of our own rules
# that opens it. The review skills ask for targeted runs by test name, and a
# targeted run cannot be expressed through `jig verify`: it narrows by changed
# file, never by name. So anyone following that rule reaches for this runner,
# and until now that run was invisible to the record and blind to it. Measured
# on 2026-09-25: a `status::` run — hundreds of tests — collided with a full
# `jig verify` from another worktree, at load average 199, and neither saw the
# other. In this repository the raw runner is not "a named filter during an
# edit", it is the ordinary way to run a targeted set.
#
# The mechanism is the one `jig verify` (the TypeScript port, next/ts/src/core/verify/busy.ts)
# holds and reads, through this runner's own copy of it (tests/lib/run-record.sh), reached in
# a subshell so that nothing it sources reaches the tests: an inherited JIG_PROJECT is
# exactly how a previous change made the suite write its records into the repository being
# verified. `$$` inside that subshell is still this script's
# pid, so the record tracks this runner and a reader's `kill -0` answers for
# it. A tree that is not a jig project — the fixture runners tests/runner.t.sh
# copies and runs — gets no record and waits for nothing.
JIG_RUN_BUSY=""
if [ -f "$ROOT/.ai/config.yaml" ]; then
  JIG_RUN_BUSY=$(
    JIG_PROJECT="$ROOT"
    export JIG_PROJECT
    # shellcheck source=lib/run-record.sh
    . "$ROOT/tests/lib/run-record.sh" || exit 0
    # Its own report line goes to stderr here: this script's stdout is the test
    # log a caller reads.
    _verify_busy_acquire 1>&2 || exit 0
    printf '%s' "${JIG_VERIFY_BUSY:-}"
  ) 2>/dev/null || JIG_RUN_BUSY=""
fi

# _run_keep_busy — keep the record fresh while this runner lives. A reader
# judges it by its mtime against its `ttl:`, and a filtered run here can go on
# for hours: without this, a `jig verify` in another worktree would take the
# clone after thirty minutes and the two sets would run at once. Three
# refreshes within the ttl, at least one a minute; only while the record is
# still this runner's (a run that took it over refreshes its own), and only
# while this runner lives — `kill -0 $$` each round, so a keeper whose runner
# was killed outright stops within one interval instead of holding the clone
# (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
_run_keep_busy() {
  local file="$JIG_RUN_BUSY/busy/run" ttl interval
  ttl=$(sed -n 's/^ttl: //p' "$file" 2>/dev/null | head -n 1)
  case "$ttl" in
    '' | *[!0-9]*) ttl=1800 ;;
  esac
  interval=$((ttl / 3))
  [ "$interval" -le 60 ] || interval=60
  [ "$interval" -ge 1 ] || interval=1
  while kill -0 "$$" 2>/dev/null; do
    sleep "$interval"
    [ "$(sed -n 's/^pid: //p' "$file" 2>/dev/null | head -n 1)" = "$$" ] || return 0
    touch "$file" 2>/dev/null || return 0
  done
}

# Started from this shell, never inside the substitution above (which would
# wait for it), with every stream closed, and disowned so the workers' `wait`
# never waits for it; _run_release_busy ends it by its pid.
JIG_RUN_KEEPER=""
if [ -n "$JIG_RUN_BUSY" ]; then
  _run_keep_busy </dev/null >/dev/null 2>&1 3>&- &
  JIG_RUN_KEEPER=$!
  disown "$JIG_RUN_KEEPER" 2>/dev/null || true
fi

# _run_release_busy — give the record back: one named file, then `rmdir`, which
# refuses a directory that is not empty, after the path is checked to be the one
# jig builds (RULES.md).
_run_release_busy() {
  if [ -n "${JIG_RUN_KEEPER:-}" ]; then
    kill "$JIG_RUN_KEEPER" 2>/dev/null || true
    JIG_RUN_KEEPER=""
  fi
  [ -n "${JIG_RUN_BUSY:-}" ] || return 0
  case "$JIG_RUN_BUSY" in
    */.ai/runtime/verify) ;;
    *) return 0 ;;
  esac
  # Only this runner's own record: one a `jig verify` took over after the ttl
  # ran out carries that run's pid and is its to give back.
  if [ "$(sed -n 's/^pid: //p' "$JIG_RUN_BUSY/busy/run" 2>/dev/null | head -n 1)" = "$$" ]; then
    rm -f "$JIG_RUN_BUSY/busy/run" 2>/dev/null || true
    rmdir "$JIG_RUN_BUSY/busy" 2>/dev/null || true
  fi
  JIG_RUN_BUSY=""
  return 0
}

# The watchdog of JIG_TEST_TIMEOUT (see the header). Its pid, while it runs.
JIG_RUN_WATCHDOG=""
_run_stop_watchdog() {
  if [ -n "${JIG_RUN_WATCHDOG:-}" ]; then
    kill "$JIG_RUN_WATCHDOG" 2>/dev/null || true
    JIG_RUN_WATCHDOG=""
  fi
}

trap 'rm -rf "$JIG_TEST_CACHE" "$RESULTS"; _run_release_busy; _run_stop_watchdog' EXIT

# The framework the tests install from is a release: a copy-mode project takes
# released code only (adr-20261106-copy-mode-projects-take-released-code-only),
# and this checkout is on a branch. So JIG_HOME is a copy of it, made a git
# repository of its own with one commit tagged v<JIG_VERSION> — the same bytes,
# released. A test about unreleased code builds its own source or asks for
# --unreleased.
#
# What is copied is what git would see: tracked files and untracked ones that
# are not ignored, as they stand in the working tree. Nothing ignored comes
# along (.ai/runtime, .ai/workspace, nested worktrees under .claude/worktrees),
# and links are made after every file, because Git Bash makes a link by copying
# its target and refuses one whose target is not there yet.
#
# A tree that is not the framework — the fixture runners tests/runner.t.sh
# builds hold a copy of this script and declare no version — is used as it
# is. The version is scripts/VERSION's, or, in a tree from before that file,
# scripts/lib/version.sh's.
_run_release_home() {
  local home="$RESULTS/home" version list f
  if [ -f "$ROOT/scripts/VERSION" ]; then
    version=$(tr -d '\r' < "$ROOT/scripts/VERSION" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' | head -n 1) || return 1
  elif [ -f "$ROOT/scripts/lib/version.sh" ]; then
    version=$(sed -n 's/^JIG_VERSION="\([^"]*\)".*/\1/p' "$ROOT/scripts/lib/version.sh") || return 1
  else
    printf '%s\n' "$ROOT"
    return 0
  fi
  [ -n "$version" ] || return 1
  mkdir "$home" || return 1
  list="$RESULTS/home.files"
  (
    cd "$ROOT" || exit 1
    # -z: a name git would quote (core.quotePath) is read as it is on disk.
    git ls-files -z --cached --others --exclude-standard > "$list.all" || exit 1
    : > "$list"
    : > "$list.links"
    while IFS= read -r -d '' f; do
      # The reader agents (adr-20261208-a-reviewer-starts-as-jigs-reader-agent) are left out of the release copy, with
      # the links to them: nothing the bash tests here prove is about them, and the port's placing of them is held by
      # its own tests (next/ts/test/init.test.ts, upgrade.test.ts).
      case "$f" in adapters/*/agents/* | .claude/agents/* | .codex/agents/*) continue ;; esac
      if [ -L "$f" ]; then
        printf '%s\n' "$f" >> "$list.links"
      elif [ -f "$f" ]; then
        printf '%s\n' "$f" >> "$list"
      fi
    done < "$list.all"
    tar -cf - -T "$list" | (cd "$home" && tar -xf -) || exit 1
    while IFS= read -r f; do
      mkdir -p "$home/$(dirname "$f")" && ln -s "$(readlink "$f")" "$home/$f" || exit 1
    done < "$list.links"
  ) >/dev/null || return 1
  # The release is committed with the git configuration the tests see (no
  # system file, a HOME of its own; enter_test_env below), not the person's:
  # a global excludes file that ignores, say, `.gitignore` would leave the
  # file out of the commit, and every test would find the release dirty.
  mkdir "$RESULTS/home-git" || return 1
  _run_home_git() {
    HOME="$RESULTS/home-git" GIT_CONFIG_NOSYSTEM=1 \
      git -C "$home" -c user.name=jig-tests -c user.email=tests@jig.invalid "$@"
  }
  {
    _run_home_git init -q . && _run_home_git symbolic-ref HEAD refs/heads/main \
      && _run_home_git add -A \
      && _run_home_git commit -q --no-verify -m "release $version" \
      && _run_home_git tag -a "v$version" -m "v$version"
  } >/dev/null 2>&1 || return 1
  # The launcher of the copy starts the port from the copy's own next/ts, and node_modules is not tracked, so
  # the copy has none. The checkout's, when it has them installed, are copied in (52 MB, beside the minutes
  # the run takes) after the commit above, which they are no part of; without them the first test that runs
  # jig installs them in the copy (tests/lib/assert.sh, jig).
  if [ -f "$ROOT/next/ts/node_modules/.package-lock.json" ] && [ -d "$home/next/ts" ] \
    && [ ! "$ROOT/next/ts/package-lock.json" -nt "$ROOT/next/ts/node_modules/.package-lock.json" ]; then
    cp -R "$ROOT/next/ts/node_modules" "$home/next/ts/node_modules" >/dev/null 2>&1 || rm -rf "$home/next/ts/node_modules"
  fi
  # As a manifest records it: `cd && pwd` folds the `//` a TMPDIR ending in
  # `/` leaves, and tests compare recorded sources with this path.
  (cd "$home" && pwd)
}
# No automatic maintenance after a git command, in the release copy below and in every test: git 2.47 and later run
# `git maintenance run --auto --detach` after a commit, and the child still writes into .git when the next command clones,
# copies or removes the repository. The fixture cache then failed to build, with no word of why. The TypeScript tests do the
# same (NO_GIT_MAINTENANCE, next/ts/test/helpers.ts).
export GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=maintenance.auto GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=gc.auto GIT_CONFIG_VALUE_1=0

JIG_HOME=$(_run_release_home) && [ -n "$JIG_HOME" ] \
  || { printf 'tests/run.sh: could not build the release copy of the framework\n' >&2; exit 1; }
# The code under test runs from the copy too: a plain `jig upgrade` reads from
# the checkout the running jig belongs to (upgrade_source), and that must be the
# released one. The copy is this working tree's bytes, taken as the run starts.
JIG_BIN="$JIG_HOME/scripts/jig"
export JIG_HOME JIG_BIN
# An interrupted parallel run must not leave its workers running, and must give
# the record back on the way out.
trap '_run_stop_running_tests; kill $(jobs -p) 2>/dev/null; _run_release_busy; _run_stop_watchdog; exit 130' INT TERM

# Each filter is normalised on its own: `context.t.sh::test_x` and
# `tests/context.t.sh::test_x` name the same tests as `context::test_x`: the file
# part is the file's name, written either way. An empty argument is no filter.
filters=()
given_filters=()
nfilters=0
for given_filter in "$@"; do
  [ -n "$given_filter" ] || continue
  filter=${given_filter#tests/}
  case "$filter" in
    *.t.sh::*) filter="${filter%%.t.sh::*}::${filter#*.t.sh::}" ;;
    *.t.sh) filter=${filter%.t.sh} ;;
  esac
  # A filter that was nothing but that decoration names no test; it must not turn
  # into "no filter" and run everything.
  if [ -z "$filter" ]; then
    printf 'tests/run.sh: no test matched %s\n' "$given_filter" >&2
    exit 1
  fi
  filters[nfilters]=$filter
  given_filters[nfilters]=$given_filter
  nfilters=$((nfilters + 1))
done

shard_i=1
shard_n=1
if [ -n "${JIG_TEST_SHARD:-}" ]; then
  shard_i=${JIG_TEST_SHARD%%/*}
  shard_n=${JIG_TEST_SHARD#*/}
  case "$shard_i:$shard_n" in
    # Nine digits and more are refused too: `[ -lt ]` on a number past the
    # integer range fails as an error, which reads as "not less" and let it by.
    *[!0-9:]* | :* | *: | 0* | *:0* | ?????????*:* | *:?????????*) shard_n=0 ;;
  esac
  if [ "$JIG_TEST_SHARD" = "$shard_i" ] || [ "$shard_n" -lt 1 ] || [ "$shard_i" -gt "$shard_n" ]; then
    printf 'tests/run.sh: JIG_TEST_SHARD must be <i>/<n> with 1 <= i <= n: %s\n' "$JIG_TEST_SHARD" >&2
    exit 2
  fi
fi
skip_list=",${JIG_TEST_SKIP:-},"

jobs="${JIG_TEST_JOBS:-}"
if [ -z "$jobs" ]; then
  jobs=$(getconf _NPROCESSORS_ONLN 2>/dev/null) || jobs=1
  case "${CI:-}:$jobs" in
    :[1-9] | :[1-9][0-9] | :[1-9][0-9][0-9])
      jobs=$((jobs / 4))
      [ "$jobs" -ge 1 ] || jobs=1
      ;;
  esac
fi
case "$jobs" in
  '' | *[!0-9]* | 0*)
    printf 'tests/run.sh: JIG_TEST_JOBS must be a positive integer: %s\n' "$jobs" >&2
    exit 2
    ;;
esac

timeout_secs="${JIG_TEST_TIMEOUT:-}"
if [ -z "$timeout_secs" ]; then
  timeout_secs=1800
  # The whole TypeScript suite is one test here, on a part of the cores; CI skips that test.
  [ -n "${CI:-}" ] || timeout_secs=3600
fi
case "$timeout_secs" in
  *[!0-9]* | ?????????*)
    printf 'tests/run.sh: JIG_TEST_TIMEOUT must be a number of seconds (a whole number of at most eight digits, 0 to turn the limit off): %s\n' "$timeout_secs" >&2
    exit 2
    ;;
esac

# What one run may take is decided once, where it starts: a runner one of its tests starts (tools/test.ts, a copy of this
# script) reads the same numbers instead of taking a machine of its own. In CI too: a test does not see CI
# (enter_test_env), and what it starts would take a developer's numbers.
export JIG_TEST_JOBS="$jobs" JIG_TEST_TIMEOUT="$timeout_secs"

list_tests() {
  # Print function names starting with test_ defined in a test file.
  bash -c '
    . "$1"; . "$2"
    declare -F | awk "{print \$3}" | grep "^test_" || true
  ' _ "$ROOT/tests/lib/assert.sh" "$1"
}

# run_dir_ok <path> — whether <path> is a directory this run made under
# RESULTS. A test directory is checked before anything enters or removes it:
# when the machine ran out of file descriptors, `tmp=$(mktemp -d ...)` came back
# empty with status 0 (see RESULTS above), `cd ""` stayed where the runner was
# started, the test wrote its fixture there, and `rm -rf "$tmp" "$tmp".*`
# became `rm -rf "" .*` — a `jig verify` lost its worktree's .git and .ai.
run_dir_ok() {
  case "$1" in
    "$RESULTS"/?*) [ -d "$1" ] ;;
    *) return 1 ;;
  esac
}

# enter_test_env <dir> — what every test runs inside, and what the fixture
# cache is built inside: <dir> as working directory and HOME, git reading no
# system config, a fixed identity, and the assertion helpers.
enter_test_env() {
  run_dir_ok "$1" || exit 1
  cd "$1" || exit 1
  export HOME="$1"
  export JIG_TEST_TMP="$1"
  # No test ever uses this machine's name in a run token: the dead-run sweep of
  # one test would end the planted or live processes of another that runs beside
  # it. A name of its own per test keeps every sweep inside its own test
  # (next/ts/src/core/verify/verify.ts reads it).
  JIG_VERIFY_RUN_HOST="t$(printf '%s' "$1" | cksum | tr -d ' ')"
  export JIG_VERIFY_RUN_HOST
  # A test's `mktemp "${TMPDIR:-/tmp}/..."` — and jig's own — lands beside the test's
  # directory, not in the machine's $TMPDIR: hundreds of call sites in tests/ made a
  # directory there and never removed it (4600+ `jig-*` directories at once, each a
  # git repository for fseventsd and Spotlight to walk). Beside, not inside: the test
  # directory is often the repository under test and must not list it.
  mkdir -p "$1.tmpdir" || exit 1
  export TMPDIR="$1.tmpdir"
  export GIT_CONFIG_NOSYSTEM=1
  # What shapes and records the run itself — which tests it takes, how it deals the
  # shares, where it writes its report — is not a test's. A test that starts a
  # runner of its own (tests/runner.t.sh, tests/ci-run-tests.t.sh) inherited CI's
  # durations table and dealt its fixture by it instead of round-robin
  # (task flaky-runner-shard-skip); a test that wants one sets it itself.
  # JIG_TEST_JOBS and JIG_TEST_TIMEOUT stay: they are machine limits, not dealing, and every run sets both.
  unset JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_DURATIONS JIG_TEST_REPORT
  # A run started by a narrowed `jig verify` carries the scope it was given,
  # and CI sets CI: neither describes the project a test builds. A test that
  # runs a profile directly inherited JIG_VERIFY_FILES naming this
  # repository's changes and took the scoped path (ADR-0041).
  # JIG_VERIFY_BUSY_HELD says that the `jig verify` above answers for this
  # clone's run record, and JIG_VERIFY_ENV_HELD the record of a shared container; a
  # test builds its own project and must queue on its own.
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED JIG_VERIFY_MAPPED_ALL JIG_VERIFY_BASE JIG_VERIFY_FULL_RUN JIG_VERIFY_EXPLAIN JIG_VERIFY_COVERED JIG_VERIFY_CHECKS JIG_VERIFY_BUSY_HELD JIG_VERIFY_ENV_HELD JIG_VERIFY_COUNTS CI
  # The runtime's own session id names a checkout record when nothing else
  # does (adr-20260924-a-checkout-records-what-is-happening-in-it), so a suite
  # run from inside an agent session would write records a CI run does not —
  # the `run_no_tools` failure again, where a test passed on the maintainer's
  # machine for a reason that was not in the repository. A test that wants one
  # sets the variable itself.
  unset CLAUDE_CODE_SESSION_ID
  # The output layer's overrides (next/ts/src/core/output.ts): JIG_TERMINAL=1
  # exported in a developer's shell would turn every report a test reads into
  # the terminal form, and the suite's assertions are written against the
  # plain one. A test that wants a form or a colour sets them itself.
  unset JIG_TERMINAL NO_COLOR
  # Every test builds its own repository under <dir> and expects git to find
  # it there. A suite started from a shell that names another repository — a
  # git hook, a `GIT_DIR=... bash tests/run.sh` — would run every test against
  # that one instead. The same list jig_clear_git_location_env clears, and for
  # the same reason: what git acts on is decided by where you are, not by what
  # you inherited. GIT_CONFIG_NOSYSTEM above is configuration, not location,
  # and is set on purpose.
  unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR \
    GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES \
    GIT_INDEX_FILE GIT_NAMESPACE \
    GIT_CEILING_DIRECTORIES GIT_DISCOVERY_ACROSS_FILESYSTEM
  # What a jig process exports about itself and the project it runs in: the
  # dispatcher's JIG_SELF and JIG_LIB, jig_require_repo's JIG_PROJECT, verify's
  # JIG_RUN_EXEC and JIG_VERIFY_RUN_TOKEN to the profile, a gate hook's
  # JIG_TASK_ID, JIG_TASK_DIR, JIG_GATE and JIG_BASE. A suite started by
  # `jig verify` inherits them, and a jig call a test makes outside any
  # repository then read the revision of the clone the suite runs in through
  # the inherited JIG_PROJECT (task parity-host-leak: `config keys --json` in
  # an empty directory read the host clone's revision). A test that needs one
  # sets it itself.
  unset JIG_PROJECT JIG_SELF JIG_LIB JIG_RUN_EXEC JIG_VERIFY_RUN_TOKEN \
    JIG_TASK_ID JIG_TASK_DIR JIG_GATE JIG_BASE
  export GIT_AUTHOR_NAME=jig GIT_AUTHOR_EMAIL=jig@test
  export GIT_COMMITTER_NAME=jig GIT_COMMITTER_EMAIL=jig@test
  # A variable that looks like a secret (a developer's GH_TOKEN, an API key) is
  # not inherited by any test: a stub that logs `env` into the test's tree, or a
  # failure log that prints it, would otherwise carry the secret. A test that
  # needs a token sets a fake one itself.
  local secret_name
  while IFS= read -r secret_name; do
    case "$secret_name" in
      *[Tt][Oo][Kk][Ee][Nn]* | *[Ss][Ee][Cc][Rr][Ee][Tt]* | *[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]* \
        | *[Pp][Aa][Ss][Ss][Ww][Dd]* | *[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]* \
        | *[Aa][Pp][Ii]_[Kk][Ee][Yy]* | *[Aa][Cc][Cc][Ee][Ss][Ss]_[Kk][Ee][Yy]* | *_[Kk][Ee][Yy] \
        | *_[Pp][Aa][Tt])
        unset "$secret_name" ;;
    esac
  done < <(compgen -e)
  # shellcheck disable=SC1090,SC1091
  . "$ROOT/tests/lib/assert.sh"
}

# _run_test_body <dir> <file> <name> — what a test's own subshell does: leave the
# runner's descriptors, enter the test's environment, source the file, run it.
_run_test_body() {
  # The runner's descriptors are the runner's: 3 is the semaphore, 4 is the
  # list of tests, and a test reading from 4 would move the offset the
  # dispatch loop reads from — every inherited descriptor shares it.
  exec 3>&- 4<&-
  enter_test_env "$1"
  # shellcheck disable=SC1090
  . "$2"
  "$3"
}

# count_test <pass|fail> [<name>] — one test more for whoever watches the run, and after a `fail` a line
# `failed <seconds since the epoch> <name>`, the name in one line. Only a file that is there, and never the
# run's concern: a count that cannot be written changes nothing.
count_test() {
  local line="$1" name
  if [ -n "$JIG_TEST_COUNTS" ] && [ -f "$JIG_TEST_COUNTS" ]; then
    if [ "$1" = fail ]; then
      name=${2//[[:cntrl:]]/ }
      line="fail
failed $(date +%s) ${name:0:200}"
    fi
    { printf '%s\n' "$line" >> "$JIG_TEST_COUNTS"; } 2>/dev/null || true
  fi
}

# run_test <index> <file> <name> <full> — run one test, record its exit code,
# seconds and log under $RESULTS, and print its line. Everything the line
# reports has finished by the time it is printed: bash 3.2 does not restart a
# write interrupted by SIGCHLD ("write error: Interrupted system call"), so no
# child of this shell is still running when it writes.
run_test() {
  local idx="$1" file="$2" name="$3" full="$4" tmp rc=0 start tpid
  case "$skip_list" in
    *",$full,"* | *",${full%%::*}::,"*)
      printf '77\t0\t%s\n' "$full" > "$RESULTS/$idx.result"
      printf 'SKIP: JIG_TEST_SKIP\n' > "$RESULTS/$idx.log"
      printf 'skip %s (JIG_TEST_SKIP)\n' "$full"
      return 0
      ;;
  esac
  # Inside the run's own results directory, not beside it: the run's EXIT/INT/TERM
  # trap removes that directory, so a test killed with its worker leaves nothing
  # behind (6832 `jig-test.*` directories once piled up in $TMPDIR this way).
  tmp=$(mktemp -d "$RESULTS/test.XXXXXX") || return 1
  # No result is written: a test that never started is not completed, and the
  # run says so instead of passing or failing it.
  if ! run_dir_ok "$tmp"; then
    printf 'tests/run.sh: could not make a directory for %s\n' "$full" >&2
    return 1
  fi
  start=$SECONDS
  # In the background, and waited on by its pid alone, so that the watchdog
  # (JIG_TEST_TIMEOUT) can stop a hung test and this worker still finds out.
  #
  # The test runs as a command of `||`, as it always did: bash then ignores
  # `set -e` in everything it runs, and the suite was written under that (a
  # failing `cp` in a fixture step does not end a test; one that did would
  # change every test, not the runner). It is a function of its own so that the
  # test stays in the one process this worker waits on, and the watchdog, which
  # always stops that process, is what holds the worker until the test is gone.
  ( _run_test_body "$tmp" "$file" "$name" || exit $? ) >"$RESULTS/$idx.log" 2>&1 &
  tpid=$!
  # What the watchdog reads (with no limit there is no watchdog, and nothing reads it).
  printf '%s\t%s\t%s\n' "$tpid" "$SECONDS" "$full" > "$RESULTS/$idx.run.tmp" \
    && mv "$RESULTS/$idx.run.tmp" "$RESULTS/$idx.run"
  # stderr: a test the watchdog stopped is announced by bash 3.2 as "Terminated: 15".
  wait "$tpid" 2>/dev/null || rc=$?
  rm -f "$RESULTS/$idx.run"
  # What the watchdog wrote is appended here, after the wait returned, not by the
  # watchdog while the test could still write: the test's descriptor on the log
  # shares its offset with the processes it started, and a late write of theirs
  # would land over text appended earlier. The test's own process is gone by now
  # (the watchdog always stops it); one that outlived both signals can still
  # write, and nothing here prevents that.
  if [ -f "$RESULTS/$idx.timeout" ]; then
    rc=1
    cat "$RESULTS/$idx.timeout" >> "$RESULTS/$idx.log"
  fi
  printf '%s\t%s\t%s\n' "$rc" "$((SECONDS - start))" "$full" > "$RESULTS/$idx.result"
  # The test's directory and every sibling it made beside it ($JIG_TEST_TMP.out,
  # .src, .tmpdir ...): the suffix after the random part is the test's own.
  rm -rf "$tmp" "$tmp".*
  if [ "$rc" -eq 0 ]; then
    count_test pass
    # A passed test's log is not shown, but for what it says of its own coverage: its `NOTE: ` lines. In one write, so that no
    # other worker's line lands between them.
    local notes
    notes=$(sed -n 's/^NOTE: /     /p' "$RESULTS/$idx.log")
    printf 'ok   %s\n%s' "$full" "${notes:+$notes
}"
  elif [ "$rc" -eq 77 ]; then
    # The reason is the last SKIP: line, not the first: a test may print one
    # while probing several capabilities before settling on the one it acts on.
    local reason
    reason=$(sed -n 's/^SKIP: //p' "$RESULTS/$idx.log" | tail -n 1)
    printf 'skip %s (%s)\n' "$full" "$reason"
  elif [ "$rc" -ge 128 ]; then
    printf 'KILLED %s (signal %s)\n' "$full" "$((rc - 128))"
  else
    count_test fail "$full"
    printf 'FAIL %s\n' "$full"
    [ "$jobs" -gt 1 ] || sed 's/^/     | /' "$RESULTS/$idx.log"
  fi
  return 0
}

# Discovery first, so that the order is fixed before anything runs. The list
# is read back on descriptor 4, never on stdin, which the tests inherit.
list="$RESULTS/list"
selected="$RESULTS/selected"
: > "$selected"
seq=0
fhit=()
k=0
while [ "$k" -lt "$nfilters" ]; do
  fhit[k]=0
  k=$((k + 1))
done
# A file bash cannot parse is a broken suite, never an empty one: sourcing it
# stops at the error, the tests after it vanish from discovery and the run
# stayed green (a test file once never ran on macOS bash 3.2). The parse is
# checked by the same `bash` that lists the tests.
unparsed=0
for file in "$ROOT"/tests/*.t.sh; do
  [ -e "$file" ] || continue
  base=$(basename "$file" .t.sh)
  if ! parse_err=$(bash -n "$file" 2>&1); then
    printf 'tests/run.sh: cannot parse tests/%s.t.sh:\n%s\n' "$base" "$parse_err" >&2
    unparsed=1
    continue
  fi
  for name in $(list_tests "$file"); do
    full="$base::$name"
    if [ "$nfilters" -gt 0 ]; then
      pick=0
      k=0
      while [ "$k" -lt "$nfilters" ]; do
        case "$full" in
          *"${filters[$k]}"*) pick=1; fhit[k]=1 ;;
        esac
        k=$((k + 1))
      done
      [ "$pick" -eq 1 ] || continue
    fi
    seq=$((seq + 1))
    printf '%s\t%s\t%s\t%s\n' "$seq" "$file" "$name" "$full" >> "$selected"
  done
done

[ "$unparsed" -eq 0 ] || exit 1

# Counted before the shard is applied: a share that happens to hold none of the
# selected tests is an ordinary run, a filter that names no test is a mistake.
bad=0
k=0
while [ "$k" -lt "$nfilters" ]; do
  if [ "${fhit[$k]}" -eq 0 ]; then
    printf 'tests/run.sh: no test matched %s\n' "${given_filters[$k]}" >&2
    bad=1
  fi
  k=$((k + 1))
done
[ "$bad" -eq 0 ] || exit 1

t=$(printf '\t')

# Which tests this run takes, and in what order it starts them (see the header,
# JIG_TEST_DURATIONS). Pass 1 attaches a duration to every selected test and says
# whether the table is usable; the sort puts the longest first, ties in discovery
# order; pass 2 deals them out (longest-processing-time, or round-robin by
# discovery position) and keeps this run's share; the last pass numbers that
# share in discovery order, which is the order the report and the logs keep.
durations="${JIG_TEST_DURATIONS:-}"
awk -F "$t" -v table="$durations" -v modefile="$RESULTS/mode" -v skip="$skip_list" '
  BEGIN {
    rows = 0
    if (table != "") {
      while ((getline row < table) > 0) {
        sub(/\r$/, "", row)
        nf = split(row, f, "\t")
        if (nf == 2) { s = f[1]; nm = f[2] }
        else if (nf >= 3) { s = f[2]; nm = f[3] }
        else continue
        if (s !~ /^[0-9]+$/ || length(s) > 9 || nm == "") continue
        s += 0
        if (!(nm in dur) || s > dur[nm]) dur[nm] = s
        rows++
      }
      close(table)
    }
  }
  { n++; sq[n] = $1; fl[n] = $2; nmx[n] = $3; fu[n] = $4 }
  END {
    # Median (the lower one) of the known durations, by counting each distinct
    # value: there are few of them, a sort of every test would be quadratic here.
    known = 0; nd = 0
    for (i = 1; i <= n; i++) {
      if (!(fu[i] in dur)) continue
      v = dur[fu[i]]; known++
      if (!(v in cnt)) { cnt[v] = 0; nd++; dv[nd] = v }
      cnt[v]++
    }
    med = 1
    if (known > 0) {
      for (i = 2; i <= nd; i++) {
        x = dv[i]; j = i - 1
        while (j >= 1 && dv[j] > x) { dv[j + 1] = dv[j]; j-- }
        dv[j + 1] = x
      }
      want = int((known + 1) / 2); acc = 0
      for (i = 1; i <= nd; i++) { acc += cnt[dv[i]]; if (acc >= want) { med = dv[i]; break } }
    }
    print (rows > 0 ? "lpt" : "rr") > modefile
    for (i = 1; i <= n; i++) {
      d = 0
      if (rows > 0) d = (fu[i] in dur) ? dur[fu[i]] : med
      # A test JIG_TEST_SKIP names, alone or with its file, costs nothing, whatever the table measured when it ran.
      fp = fu[i]; sub(/::.*/, "::", fp)
      if (index(skip, "," fu[i] ",") || index(skip, "," fp ",")) d = 0
      printf "%d\t%s\t%s\t%s\t%s\n", d, sq[i], fl[i], nmx[i], fu[i]
    }
  }
' "$selected" > "$RESULTS/timed" || exit 1
mode=rr
IFS= read -r mode < "$RESULTS/mode"
sort -t "$t" -k1,1nr -k2,2n "$RESULTS/timed" > "$RESULTS/timed.sorted" || exit 1
use_lpt=0
if [ "$mode" = lpt ]; then use_lpt=1; fi
awk -F "$t" -v n="$shard_n" -v me="$shard_i" -v lpt="$use_lpt" '
  BEGIN { for (j = 1; j <= n; j++) load[j] = 0 }
  {
    if (lpt) {
      best = 1
      for (j = 2; j <= n; j++) if (load[j] < load[best]) best = j
      load[best] += 2 * $1 + 1
    } else {
      best = ($2 - 1) % n + 1
    }
    if (best == me) printf "%s\t%s\t%s\t%s\t%s\n", $2, $3, $4, $5, $1
  }
' "$RESULTS/timed.sorted" > "$RESULTS/share" || exit 1
sort -t "$t" -k1,1n "$RESULTS/share" \
  | awk -F "$t" -v list="$list" -v timed="$list.timed" -v totalfile="$RESULTS/total" '
      BEGIN { printf "" > list; printf "" > timed }
      {
        printf "%d\t%s\t%s\t%s\n", NR, $2, $3, $4 >> list
        printf "%d\t%s\t%s\t%s\t%s\n", NR, $2, $3, $4, $5 >> timed
      }
      END { print NR > totalfile }
    ' || exit 1
IFS= read -r total < "$RESULTS/total"
case "$total" in '' | *[!0-9]*) total=0 ;; esac
# What is started first: the longest tests, when there is a table; ties and
# every test of a run without one in discovery order.
dispatch="$RESULTS/dispatch"
sort -t "$t" -k5,5nr -k1,1n "$list.timed" | cut -f 1-4 > "$dispatch" || exit 1

if [ -n "${JIG_TEST_SHARD:-}" ]; then
  if [ "$mode" = lpt ]; then
    shard_by="by durations"
  else
    shard_by="by round-robin"
    if [ -n "$durations" ]; then
      printf 'tests/run.sh: JIG_TEST_DURATIONS %s is missing, unreadable or has no usable row; sharding by round-robin\n' "$durations"
    fi
  fi
fi

# _run_descendants <pid> — the processes under <pid>, deepest first, one pid
# per line, from `ps -ef` (PID is the second column, PPID the third).
_run_descendants() {
  ps -ef 2>/dev/null | awk -v root="$1" '
    $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ { n++; pid[n] = $2; par[n] = $3 }
    END {
      depth[root] = 0
      do {
        grew = 0
        for (i = 1; i <= n; i++)
          if (!(pid[i] in depth) && (par[i] in depth)) { depth[pid[i]] = depth[par[i]] + 1; grew = 1 }
      } while (grew)
      for (p in depth) if (p != root) print depth[p], p
    }' | sort -rn | awk '{ print $2 }'
}

# _run_stop_running_tests — what the INT/TERM trap does first: stops every process
# under this runner, deepest first — the workers, the tests and whatever the tests
# started. A test runs as a background job, which bash starts with SIGINT ignored,
# and the trap's `kill $(jobs -p)` reaches only this shell's own children: without
# this a Ctrl-C leaves what a test started running. The whole tree, not the tests
# the `<n>.run` files name: a test can start, and start its own children, before
# its worker has written that file, and a signal in that moment would miss it.
_run_stop_running_tests() {
  local p
  # shellcheck disable=SC2046 # a list of pids
  for p in $(_run_descendants "$$"); do kill -TERM "$p" 2>/dev/null || true; done
}

# _run_nap <seconds> — a sleep that a TERM to the process stops at once: the
# watchdog's, which would otherwise leave its `sleep` running for up to five
# seconds after the run is over.
JIG_NAP=""
_run_nap() {
  sleep "$1" >/dev/null 2>&1 &
  JIG_NAP=$!
  wait "$JIG_NAP" 2>/dev/null || true
  JIG_NAP=""
}

# _run_stop_test <pid> <path of the test's files without suffix> <file::test> <seconds>
# — what the watchdog does to a test over the limit. The marker comes first,
# whole, so that the worker that finds the test gone also finds the reason.
_run_stop_test() {
  local pid="$1" base="$2" full="$3" ran="$4" kids p line
  kids=$(_run_descendants "$pid" | tr '\n' ' ')
  line="TIMEOUT $full (running for $ran s, over JIG_TEST_TIMEOUT=$timeout_secs; stopping it)"
  {
    printf '%s\n' "$line"
    printf 'processes of the test when the limit was reached (ps -ef):\n'
    ps -ef 2>/dev/null | awk -v set=" $pid $kids" 'NR == 1 || index(set, " " $2 " ")'
  } > "$base.timeout.tmp" 2>/dev/null
  mv "$base.timeout.tmp" "$base.timeout" 2>/dev/null || return 0
  printf '%s\n' "$line"
  # shellcheck disable=SC2086 # a list of pids
  for p in $kids $pid; do kill -TERM "$p" 2>/dev/null || true; done
  _run_nap 2
  # shellcheck disable=SC2086
  for p in $kids $pid; do
    if kill -0 "$p" 2>/dev/null; then kill -KILL "$p" 2>/dev/null || true; fi
  done
}

# _run_watchdog — one for the whole run: looks at the tests that are running,
# and stops one that is over JIG_TEST_TIMEOUT. Ends with the run: when the
# runner is gone or the results directory is.
_run_watchdog() {
  local interval=1 f pid started full ran
  if [ "$timeout_secs" -ge 20 ]; then interval=5; fi
  trap 'if [ -n "$JIG_NAP" ]; then kill "$JIG_NAP" 2>/dev/null; fi; exit 0' TERM
  while kill -0 "$$" 2>/dev/null && [ -d "$RESULTS" ]; do
    _run_nap "$interval"
    for f in "$RESULTS"/*.run; do
      [ -f "$f" ] || continue
      IFS="$t" read -r pid started full < "$f" || continue
      case "$pid$started" in '' | *[!0-9]*) continue ;; esac
      [ ! -f "${f%.run}.timeout" ] || continue
      ran=$((SECONDS - started))
      [ "$ran" -gt "$timeout_secs" ] || continue
      # A test can end between this check and the signals, and its pid be taken by
      # another process: the window is a few milliseconds, against a limit of
      # minutes, and the worker records the test as failed either way.
      kill -0 "$pid" 2>/dev/null || continue
      _run_stop_test "$pid" "${f%.run}" "$full" "$ran"
    done
  done
}

# Started from this shell, disowned like the keeper above so the workers' `wait`
# never waits for it, with stdin and the runner's descriptors closed; it keeps
# stdout, where its TIMEOUT lines go. _run_stop_watchdog ends it by its pid.
if [ "$timeout_secs" -gt 0 ]; then
  _run_watchdog </dev/null 3>&- 4<&- &
  JIG_RUN_WATCHDOG=$!
  disown "$JIG_RUN_WATCHDOG" 2>/dev/null || true
fi

start_all=$SECONDS

if [ "$jobs" -eq 1 ]; then
  while IFS="$t" read -r -u 4 idx file name full; do
    run_test "$idx" "$file" "$name" "$full"
  done 4< "$dispatch"
else
  # The shared fixture is built before any test starts (fixture_cache_prepare
  # explains what two tests building it at once would do).
  cache_dir=$(mktemp -d "$RESULTS/cache-build.XXXXXX") || exit 1
  if ! run_dir_ok "$cache_dir"; then
    printf 'tests/run.sh: could not make a directory for the fixture cache\n' >&2
    exit 1
  fi
  if ! (
    enter_test_env "$cache_dir"
    fixture_cache_prepare
  ) >"$RESULTS/cache.log" 2>&1; then
    printf 'tests/run.sh: could not build the fixture cache\n' >&2
    sed 's/^/     | /' "$RESULTS/cache.log" >&2
    rm -rf "$cache_dir" "$cache_dir".*
    exit 1
  fi
  rm -rf "$cache_dir" "$cache_dir".*

  # A FIFO holding one token per worker: a test starts by taking one and gives
  # it back when it ends. Plain bash 3.2 — `wait -n` does not exist there — and
  # it hands the next test to whichever worker frees up first, so one slow file
  # does not hold back a whole share of the suite.
  fifo=$(mktemp -u "${TMPDIR:-/tmp}/jig-test-slots.XXXXXX")
  mkfifo "$fifo" || exit 1
  exec 3<>"$fifo"
  rm -f "$fifo"
  i=0
  while [ "$i" -lt "$jobs" ]; do
    printf '.\n' >&3
    i=$((i + 1))
  done
  while IFS="$t" read -r -u 4 idx file name full; do
    read -r -u 3 _
    ( run_test "$idx" "$file" "$name" "$full"; printf '.\n' >&3 ) &
  done 4< "$dispatch"
  wait
  exec 3>&-
fi

pass=0
fail=0
skip=0
dead=0
: > "$RESULTS/report"
while IFS="$t" read -r -u 4 idx file name full; do
  rc=missing
  secs=0
  if [ -f "$RESULTS/$idx.result" ]; then
    IFS="$t" read -r rc secs _ < "$RESULTS/$idx.result" || true
  fi
  printf '%s\t%s\t%s\n' "${rc:-missing}" "${secs:-0}" "$full" >> "$RESULTS/report"
  case "$rc" in
    0) pass=$((pass + 1)) ;;
    77) skip=$((skip + 1)) ;;
    # No result file at all, or an empty one: the worker was killed before it
    # could write its code. The test neither passed nor failed, and it is the
    # case an overloaded machine produces most often. A torn write that happens
    # to leave a valid-looking number is not detectable here and reads as that
    # number — the same honest limit as a starved test that failed normally.
    missing | '')
      dead=$((dead + 1))
      printf '\nNOT COMPLETED %s (no result: the worker did not finish)\n' "$full"
      ;;
    *[!0-9]*)
      fail=$((fail + 1))
      if [ "$jobs" -gt 1 ]; then
        printf '\nFAIL %s\n' "$full"
        sed 's/^/     | /' "$RESULTS/$idx.log" 2>/dev/null
      fi
      ;;
    *)
      if [ "$rc" -ge 128 ]; then
        dead=$((dead + 1))
        printf '\nNOT COMPLETED %s (killed by signal %s)\n' "$full" "$((rc - 128))"
        sed 's/^/     | /' "$RESULTS/$idx.log" 2>/dev/null
      else
        fail=$((fail + 1))
        if [ "$jobs" -gt 1 ]; then
          printf '\nFAIL %s\n' "$full"
          sed 's/^/     | /' "$RESULTS/$idx.log" 2>/dev/null
        fi
      fi
      ;;
  esac
done 4< "$list"

# JIG_TEST_REPORT: written whole or not at all, while the results still exist.
if [ -n "${JIG_TEST_REPORT:-}" ]; then
  report_tmp="$JIG_TEST_REPORT.tmp.$$"
  if cp "$RESULTS/report" "$report_tmp" 2>/dev/null && mv "$report_tmp" "$JIG_TEST_REPORT" 2>/dev/null; then
    :
  else
    rm -f "$report_tmp" 2>/dev/null
    printf 'tests/run.sh: warning: could not write JIG_TEST_REPORT %s\n' "$JIG_TEST_REPORT" >&2
  fi
fi

# Where the time went: the slowest tests, to the second. Collected before it is
# printed, so no child is alive during the writes (see run_test).
if [ "$total" -gt 0 ]; then
  slowest=$(cat "$RESULTS"/*.result 2>/dev/null | sort -t "$t" -k2,2nr | head -n 5)
  printf '\nslowest:\n'
  while IFS="$t" read -r _ secs full; do
    [ -n "$full" ] || continue
    printf '  %4ss  %s\n' "$secs" "$full"
  done <<EOF
$slowest
EOF
  printf 'wall: %ss, %s job(s)\n' "$((SECONDS - start_all))" "$jobs"
  [ -z "${JIG_TEST_SHARD:-}" ] || printf 'shard: %s/%s %s\n' "$shard_i" "$shard_n" "$shard_by"
fi

printf '\n%d passed, %d failed, %d skipped, %d not completed\n' \
  "$pass" "$fail" "$skip" "$dead"
# Not completed outranks failed: a run something was killed in is not evidence,
# so the failures in it cannot be trusted either. Exit 3 means "run it again".
if [ "$dead" -gt 0 ]; then
  printf 'tests/run.sh: the run did not finish, so it neither passed nor failed\n'
  exit 3
fi
[ "$fail" -eq 0 ]
