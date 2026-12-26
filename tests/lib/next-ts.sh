# Shared by the tests that run the TypeScript port (tests/next-ts.t.sh, tests/notify-hook-ts.t.sh,
# tests/session-hooks-ts.t.sh):
# the checkout's Node, the lock on next/ts and the install of its locked dependencies. Sourced by a
# test file, never run.
# shellcheck shell=bash

# _nts_root — the checkout under test. The runner tests a release copy of the framework (JIG_HOME),
# which has no node_modules; the dependencies are installed once, in the checkout itself, and
# survive the run.
_nts_root() {
  printf '%s\n' "${ROOT:-$JIG_HOME}"
}

# _nts_named_test_paths <list-file> — the paths of the suite's test files (next/ts/test/**/*.test.ts) a list of
# changed paths names, as written there and once each, whether or not the file still exists. Helpers, sources,
# the rollback tests and prose are not named. CR line ends are tolerated; a missing or empty list prints nothing.
_nts_named_test_paths() {
  local line
  [ -f "$1" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      next/ts/test/*.test.ts) printf '%s\n' "$line" ;;
    esac
  done < "$1" | sort -u
}

# _nts_full_run <root> — the project's verify.full_run, as `jig verify` resolves it (`ci` or `local`); fails when it cannot be read.
_nts_full_run() {
  (cd "$1" && node scripts/jig config keys --json) | node -e '
    const keys = JSON.parse(require("node:fs").readFileSync(0, "utf8")).data.keys;
    const value = keys.find((k) => k.key === "verify.full_run").value;
    if (value !== "ci" && value !== "local") process.exit(1);
    console.log(value);' 2>/dev/null
}

# _nts_checks_selection <root> <list-file> [<verify.full_run>] — what test_next_ts_checks_pass runs of the suite. The first line
# is the kind of answer:
#   ALL <why>      the whole check: no list (an unscoped run, `jig verify --full`, CI), or a project that does not leave its
#                  full set to CI (the third argument is not `ci`);
#   BROKEN <why>   next/ts/tools/affected-tests.ts failed or gave no answer. The caller fails: a green run on a selection
#                  nobody made would be read as a proof, and the whole suite is CI's to run, not a fallback here;
#   SOME <n> <of>  the selection: n of the suite's test files. Lines `left <path>: <why>` follow, what is left to CI, then the
#                  test files relative to <root>/next/ts, without the ones the list names itself (they are in n):
#                  test_next_ts_named_test_files_pass runs those in the same run.
_nts_checks_selection() {
  local root="$1" list="$2" full_run="${3:-ci}" got rc=0 of left files named line n=0
  if [ -z "$list" ] || [ ! -f "$list" ]; then
    printf 'ALL no narrowed jig verify named files\n'
    return 0
  fi
  if [ "$full_run" != ci ]; then
    printf 'ALL verify.full_run is %s: no CI run is said to run the full set\n' "$full_run"
    return 0
  fi
  got=$(node "$root/next/ts/tools/affected-tests.ts" "$list" 2>&1) || rc=$?
  if [ "$rc" -ne 0 ]; then
    printf 'BROKEN next/ts/tools/affected-tests.ts exited %s: %s\n' "$rc" "$(printf '%s\n' "$got" | grep -m 1 -E '^([A-Za-z]*Error|affected-tests):')"
    return 0
  fi
  of=$(printf '%s\n' "$got" | sed -n '1s/^suite \([1-9][0-9]*\)$/\1/p')
  if [ -z "$of" ]; then
    printf 'BROKEN next/ts/tools/affected-tests.ts gave no answer\n'
    return 0
  fi
  left=$(printf '%s\n' "$got" | sed -n '/^left /p')
  # The file names hold no blanks: the named ones as one word list, each between blanks.
  named=" $(_nts_named_test_files "$root" "$list" | tr '\n' ' ')"
  files=""
  while IFS= read -r line; do
    case "$line" in
      test/*) ;;
      *) continue ;;
    esac
    n=$((n + 1))
    case "$named" in
      *" $line "*) ;;
      *) files="$files$line
" ;;
    esac
  done <<EOF
$got
EOF
  printf 'SOME %s %s\n' "$n" "$of"
  [ -z "$left" ] || printf '%s\n' "$left"
  printf '%s' "$files"
}

# _nts_selection_notes <selection> — the NOTE: lines of a `SOME` answer: each path left to CI, then the count. The last line has
# the shape `jig verify` counts (`<what>: … (…, full set left to CI)`, core/verify/verify.ts countLeftToCi), so its summary says
# that a check left its full set to CI.
_nts_selection_notes() {
  local first="${1%%
*}"
  printf '%s\n' "$1" | sed -n 's/^left /NOTE: left to CI: /p'
  printf 'NOTE: next-ts: TypeScript suite: narrowed (%s test files, full set left to CI)\n' \
    "$(printf '%s\n' "${first#SOME }" | sed 's/ / of /')"
}

# _nts_named_test_files <root> <list-file> — of _nts_named_test_paths, the files that exist under <root>, relative
# to <root>/next/ts (test/flat.test.ts, test/os/files.test.ts): a deleted file is not named.
_nts_named_test_files() {
  local root="$1" line paths
  paths=$(_nts_named_test_paths "$2")
  while IFS= read -r line; do
    if [ -n "$line" ] && [ -f "$root/$line" ]; then printf '%s\n' "${line#next/ts/}"; fi
  done <<EOF
$paths
EOF
}

# _nts_named_outcome <log> — what node's spec reporter says a run of named test files did, from its summary
# (`ℹ pass N`, `ℹ skipped N`): `ran` when a test passed, `skipped` when none passed and some were skipped (a file
# whose tests skip on this platform), `none` when the run ran no test at all or printed no summary.
_nts_named_outcome() {
  local pass skipped
  pass=$(sed -n 's/^ℹ pass \([0-9][0-9]*\).*/\1/p' "$1" | tail -n 1)
  skipped=$(sed -n 's/^ℹ skipped \([0-9][0-9]*\).*/\1/p' "$1" | tail -n 1)
  if [ -n "$pass" ] && [ "$pass" -gt 0 ]; then
    printf 'ran\n'
  elif [ -n "$skipped" ] && [ "$skipped" -gt 0 ]; then
    printf 'skipped\n'
  else
    printf 'none\n'
  fi
}

# _nts_stub_docker <bin-dir> — a `docker` in <bin-dir> that answers at once and says nothing, so that a scene whose port
# asks where the project's checks run (core/verify/runenv.ts, `docker ps` when docker is on PATH, as soon as CI is unset)
# never waits on the machine's own docker. A slow one is a silent edit hook, not a check: the port gives that question five
# seconds (core/editcheck/placement.ts), and Windows runners, which carry Docker, went past them under parallel workers.
_nts_stub_docker() {
  printf '#!/bin/sh\nexit 0\n' > "$1/docker"
  chmod +x "$1/docker"
}

# _nts_need_node — fail, saying why, unless Node 24.15 or later and npm are on PATH.
_nts_need_node() {
  local v major minor rest
  command -v node >/dev/null 2>&1 \
    || fail "node was not found: the TypeScript skeleton needs Node 24.15 or later (https://nodejs.org)"
  command -v npm >/dev/null 2>&1 \
    || fail "npm was not found: it comes with Node 24.15 or later (https://nodejs.org)"
  v=$(node -p 'process.versions.node') || fail "node does not run"
  major=${v%%.*}
  rest=${v#*.}
  minor=${rest%%.*}
  if [ "$major" -lt 24 ] || { [ "$major" -eq 24 ] && [ "$minor" -lt 15 ]; } \
    || { [ "$major" -eq 25 ] && [ "$minor" -lt 7 ]; }; then
    fail "Node $v is too old: the TypeScript skeleton needs Node 24.15 or later (25.7 on the 25 line)"
  fi
}

# _nts_lock_take <dir> — claim <dir>/.check.lock for this test: a file made by exclusive create
# (`set -C`, the claim of jig_claim_file in scripts/lib/common.sh) that holds the holder's pid.
# The lock stands for everything that changes next/ts in place: the install replaces node_modules
# and `npm run check` builds dist/. `jig verify` has its own lock, which a direct
# `tests/run.sh next-ts::` in the same checkout does not take; this one is taken by both.
# A lock whose pid is gone is stale: it is removed and claimed once more. A live holder fails the
# test at once, naming its pid: no waiting, so no loop to hang. The window between a claim and the
# pid reaching the file is read as a live holder, never as a stale lock.
_nts_lock_take() {
  _nts_lock_try "$1" && return 0
  fail "next/ts is in use by another run (pid ${_NTS_LOCK_HOLDER:-unknown}, lock $1/.check.lock); wait for it, or remove the lock if that run is gone"
}

# _nts_lock_try <dir> — _nts_lock_take without failing: exit 0 with the lock claimed, or 1 with
# _NTS_LOCK_HOLDER naming the live holder. Called as a plain command, never in a subshell: the pid
# it writes must be this test's own shell.
# A stale lock is removed only under a claim of its own, <lock>.clear.<the dead pid>, made by exclusive create too, and only
# while the lock still names that pid: two tests that both found the holder gone would otherwise both get the lock, the
# second by removing the first one's. A test killed in that instant leaves the claim, and the stale lock then stays for a
# person to remove, as _nts_lock_take says.
_nts_lock_try() {
  local lock="$1/.check.lock" pid holder clear
  # The pid of this test's own subshell: `$$` is the runner's shell, which outlives the test, and
  # bash 3.2 has no BASHPID. A simple command's child is forked by this shell itself, so its PPID is
  # this shell; inside `$(...)` it would be the substitution's subshell, gone at once.
  sh -c 'echo $PPID' > "$JIG_TEST_TMP/lock.pid" || fail "cannot tell this test's pid"
  read -r pid < "$JIG_TEST_TMP/lock.pid" || fail "cannot tell this test's pid"
  _NTS_LOCK_PID="$pid"
  _NTS_LOCK_HOLDER=""
  if ( set -C; printf '%s\n' "$pid" > "$lock" ) 2>/dev/null; then
    return 0
  fi
  holder=$(cat "$lock" 2>/dev/null) || holder=""
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    clear="$lock.clear.$holder"
    if ( set -C; printf '%s\n' "$pid" > "$clear" ) 2>/dev/null; then
      if [ "$(cat "$lock" 2>/dev/null)" = "$holder" ]; then rm -f "$lock"; fi
      rm -f "$clear"
    fi
    if ( set -C; printf '%s\n' "$pid" > "$lock" ) 2>/dev/null; then
      return 0
    fi
    holder=$(cat "$lock" 2>/dev/null) || holder=""
  fi
  _NTS_LOCK_HOLDER=$holder
  return 1
}

# _nts_lock_release <dir> — give the lock back, if it is still this test's own.
# The test library has no cleanup hook, so every path out of a locked section calls this first.
_nts_lock_release() {
  local lock="$1/.check.lock" holder
  holder=$(cat "$lock" 2>/dev/null) || return 0
  [ "$holder" != "${_NTS_LOCK_PID:-}" ] || rm -f "$lock"
}

# _nts_install <dir> — `npm ci` of the locked dependencies, unless node_modules is there and not older
# than the lockfile. Without scripts: no package of the skeleton may run code when it is installed.
# Called with the lock held. The install goes to a staging directory beside node_modules, which
# `npm ci` would otherwise delete first and rebuild in place while a reader (a launcher test, a
# bundle) looks at it; the finished tree is then swapped in by rename, so a reader sees the old
# tree, or the new one, and no half of either (apart from the instant between the two renames).
# Returns non-zero, with the log's tail printed, when the install fails.
_nts_install() {
  local dir="$1" log="$JIG_TEST_TMP/npm-ci.log" stage="$1/.deps.stage" old="$1/.deps.old" f
  if [ -f "$dir/node_modules/.package-lock.json" ] \
     && [ ! "$dir/package-lock.json" -nt "$dir/node_modules/.package-lock.json" ]; then
    return 0
  fi
  # Leftovers of a run that was killed: the lock is ours, so nobody is using them.
  rm -rf "$stage" "$old"
  mkdir "$stage" || return 1
  for f in package.json package-lock.json .npmrc; do
    if [ -f "$dir/$f" ]; then cp "$dir/$f" "$stage/$f" || return 1; fi
  done
  if ! (cd "$stage" && npm ci --ignore-scripts --no-audit --no-fund) > "$log" 2>&1; then
    tail -n 30 "$log"
    rm -rf "$stage"
    return 1
  fi
  if [ -e "$dir/node_modules" ]; then mv "$dir/node_modules" "$old" || { rm -rf "$stage"; return 1; }; fi
  if ! mv "$stage/node_modules" "$dir/node_modules"; then
    [ ! -e "$old" ] || mv "$old" "$dir/node_modules"
    rm -rf "$stage"
    return 1
  fi
  rm -rf "$old" "$stage"
}

# _nts_deps <dir> — make sure <dir>/node_modules holds the locked dependencies, for a test that only
# reads them (it runs the port from the checkout's sources). When they are current nothing is taken.
# Otherwise the lock is claimed to install them; a live holder is waited for, once a second, for up
# to 600 s, because the holder is another test of the same run installing or checking the very same
# tree, and failing at once would make two tests of one run on a fresh machine fail each other. The
# wait is bounded, so it cannot hang a run.
_nts_deps() {
  local dir="$1" waited=0
  while :; do
    if [ -f "$dir/node_modules/.package-lock.json" ] \
       && [ ! "$dir/package-lock.json" -nt "$dir/node_modules/.package-lock.json" ]; then
      return 0
    fi
    if _nts_lock_try "$dir"; then
      break
    fi
    [ "$waited" -lt 600 ] || fail "next/ts stayed locked for 600 s ($dir/.check.lock); its dependencies were not installed"
    sleep 1
    waited=$((waited + 1))
  done
  if ! _nts_install "$dir"; then
    _nts_lock_release "$dir"
    fail "npm ci failed in $dir"
  fi
  _nts_lock_release "$dir"
}

# _nts_test_files <file>... — run these test files of the package in the current directory. How many at once is tools/test.ts's
# to say, from the JIG_TEST_JOBS tests/run.sh hands its tests. Two tests of one run that both start test files take turns, or the
# run would take twice what it was given: the turn is a lock (_nts_lock_try) in the run's own directory, which goes with the run.
# The wait has no limit of its own, since a holder that is gone loses the lock and JIG_TEST_TIMEOUT ends one that hangs.
_nts_test_files() {
  local turn rc=0
  : "${JIG_TEST_CACHE:?next-ts: test files are started by a test of tests/run.sh}"
  turn="${JIG_TEST_CACHE%/*}"
  if [ $# -eq 0 ]; then
    printf 'next-ts: no test file was named, and tools/test.ts without one runs the whole suite\n' >&2
    return 1
  fi
  until _nts_lock_try "$turn"; do sleep 1; done
  node tools/test.ts "$@" || rc=$?
  _nts_lock_release "$turn"
  return "$rc"
}
