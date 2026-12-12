# Assertion helpers and fixtures for tests/*.t.sh. Sourced by tests/run.sh
# inside each test's subshell; every helper exits 1 on failure.
# shellcheck shell=bash

# The port needs Node and the locked dependencies of next/ts (see jig below); the helpers that
# check for them, and the lock that keeps parallel tests from installing them at once, are shared
# with the tests of the port itself.
# shellcheck source=next-ts.sh
. "${BASH_SOURCE[0]%/*}/next-ts.sh"

# --- fixtures ----------------------------------------------------------------

# Create an empty git repository in the current (temporary) directory with
# one commit on branch main. Prints nothing.
fixture_repo() {
  git init -q .
  git symbolic-ref HEAD refs/heads/main
  printf '# fixture\n' > README.md
  git add README.md
  git commit -q -m "init"
}

# _fixture_source <dir> — print the framework source a copy-mode install reads. A release carries the
# bundle scripts/jig.mjs, which a copy-mode project runs, and `jig init` refuses a source without it.
# JIG_HOME is the release copy of this checkout, which has none (the bundle is built, and ignored by
# git), and it is also the home of JIG_BIN, so no bundle may be put into it: its launcher would start
# the bundle instead of the sources under test. The install reads a clone of it with a placeholder
# bundle instead: the placeholder is ignored by the copied .gitignore, so the clone stays a clean
# release at its tag. A JIG_HOME with no port (the stub of tests/runner.t.sh) or with a bundle is used
# as it is. The clone is built once into <dir>, a directory of the caller's.
_fixture_source() {
  local src="$1/source"
  if [ ! -f "$JIG_HOME/next/ts/src/cli/main.ts" ] || [ -f "$JIG_HOME/scripts/jig.mjs" ]; then
    printf '%s\n' "$JIG_HOME"
    return 0
  fi
  if [ ! -f "$src/scripts/jig.mjs" ]; then
    mkdir -p "$1" || return 1
    # A leftover half-built clone is the caller's own: only under the runner's cache or temp directory.
    case "$src" in
      "${JIG_TEST_CACHE:-/nonexistent}"/?*|"${JIG_TEST_TMP:-}".source/?*) rm -rf "$src" ;;
      *) [ ! -e "$src" ] || return 1 ;;
    esac
    git clone -q "$JIG_HOME" "$src" >/dev/null 2>&1 || return 1
    printf '// bundle placeholder\n' > "$src/scripts/jig.mjs" || return 1
  fi
  printf '%s\n' "$src"
}

# A default copy-mode install for tests of commands other than init/upgrade.
# Cache only preparation, never results; the runner discards it after each run.
# cp (not hard links) isolates both the installed files and Git state per test.
fixture_jig_repo() {
  local src
  if [ -z "${JIG_TEST_CACHE:-}" ]; then
    src=$(_fixture_source "${JIG_TEST_TMP}.source") && [ -n "$src" ] || return 1
    fixture_repo && jig init --from "$src" >/dev/null
    return $?
  fi
  fixture_cache_prepare || return 1
  cp -R "$JIG_TEST_CACHE/installed/." .
}

# fixture_cache_prepare — build the cached install fixture_jig_repo copies, once
# per runner invocation. Lazy when tests run one at a time; a parallel runner
# calls it before it starts any test, because two tests building it at once
# would both miss `ready`, and the second `mv` would put its build *inside* the
# first one's — a fixture corrupted without an error.
fixture_cache_prepare() {
  local seed="$JIG_TEST_CACHE/installed" build src
  [ ! -f "$JIG_TEST_CACHE/ready" ] || return 0
  mkdir -p "$JIG_TEST_CACHE" || return 1
  src=$(_fixture_source "$JIG_TEST_CACHE/source-home") && [ -n "$src" ] || return 1
  build=$(mktemp -d "$JIG_TEST_CACHE/build.XXXXXX") || return 1
  # An empty result with status 0 is a substitution that never ran (tests/run.sh,
  # run_dir_ok): `cd ""` would build the fixture where the caller stands.
  [ -n "$build" ] && [ -d "$build" ] || return 1
  (
    cd "$build" || exit 1
    fixture_repo && jig init --from "$src" >/dev/null
  ) || return 1
  mv "$build" "$seed" || return 1
  touch "$JIG_TEST_CACHE/ready" || return 1
}

# _jig_port_ready — make sure the launcher JIG_BIN can start the port, once in a process: Node 22.18
# or later is on PATH (the test fails saying so when it is not), and the checkout the launcher sits in
# has its dependencies installed. node_modules is not tracked, so a release copy of the framework
# (tests/run.sh) has the checkout's copied in when the checkout has them, and installs them here
# otherwise, under the lock of tests/lib/next-ts.sh, which parallel tests share. Nothing is done for a
# launcher with no port beside it (the stub of a fixture runner), or one with the bundle beside it
# (a release carries scripts/jig.mjs, and needs no dependencies).
_jig_port_ready() {
  local home ts
  [ -z "${_JIG_PORT_READY:-}" ] || return 0
  home=${JIG_BIN%/*/*}
  ts="$home/next/ts"
  if [ -f "$ts/src/cli/main.ts" ] && [ ! -f "$home/scripts/jig.mjs" ]; then
    _nts_need_node
    _nts_deps "$ts"
  fi
  _JIG_PORT_READY=1
}

# Run jig from the framework source checkout: the TypeScript port, through its launcher.
jig() {
  _jig_port_ready
  "$JIG_BIN" "$@"
}

# Run jig from the copy installed into the current project.
jig_installed() { ".ai/scripts/jig" "$@"; }

# path_without_jig [prepend-dir] — this run's PATH with every directory that
# holds an executable `jig` left out, optionally with <prepend-dir> first. A
# copy-mode install whose recorded source is gone reads from the global jig
# (upgrade_source), so a test about "no source anywhere" must not find a
# maintainer's real ~/.local/bin/jig — CI has none, and the same assertion
# would pass there and fail on a laptop.
path_without_jig() {
  local prepend="${1:-}" dir out="" IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || continue
    [ -x "$dir/jig" ] && continue
    out="$out:$dir"
  done
  out="${out#:}"
  if [ -n "$prepend" ]; then
    printf '%s:%s\n' "$prepend" "$out"
  else
    printf '%s\n' "$out"
  fi
}

# jig_installed_without_global ... — jig_installed with no global jig on PATH.
jig_installed_without_global() { env PATH="$(path_without_jig)" ".ai/scripts/jig" "$@"; }

# --- directory-link stubs (Windows Git Bash simulation) -----------------------
#
# On Windows Git Bash `ln -s` silently copies instead of linking, so
# jig_link_detect/jig_link_dir (common.sh) and install.sh's
# _install_symlinks_work never see a real symlink there and fall back to an
# NTFS junction or a physical PATH entry. Neither code path runs naturally on
# macOS/Linux, so tests simulate the Windows toolchain with stubs on PATH.
# Callers build the stub dir(s) they need, then prepend them to PATH only for
# the one invocation under test (conventions/shell.md: "a test decides its
# own environment") -- never for the fixture setup that runs before it.

# stub_ln_copy_dir -- prints a directory holding an `ln` that, for
# `-s TARGET LINK`, copies TARGET to LINK (an empty directory when TARGET
# does not exist) and exits 0, instead of linking. Any other invocation falls
# through to the real `ln`, resolved once here, before this directory is ever
# put on PATH. Side of $JIG_TEST_TMP, never inside it, so it never shows up
# in a `git status` a test asserts on (same reason install.t.sh's gitstub
# dir and _run_out live beside the test directory, not in it).
stub_ln_copy_dir() {
  local dir="${JIG_TEST_TMP}.lnstub" real_ln
  real_ln=$(command -v ln) || fail "stub_ln_copy_dir: no real ln on PATH to wrap"
  mkdir -p "$dir"
  cat > "$dir/ln" <<STUB
#!/bin/sh
if [ "\$1" = "-s" ]; then
  target="\$2"
  link="\$3"
  if [ -d "\$target" ]; then
    cp -R "\$target" "\$link"
  elif [ -e "\$target" ]; then
    cp "\$target" "\$link"
  else
    mkdir -p "\$link"
  fi
  exit 0
fi
exec "$real_ln" "\$@"
STUB
  chmod +x "$dir/ln"
  printf '%s\n' "$dir"
}

# stub_junction_dir -- prints a directory holding `cmd` and `cygpath` stubs
# that simulate an NTFS junction (_jig_junction, common.sh) with a real
# symlink: `cygpath -w X` prints X unchanged (these tests only ever pass
# already-POSIX paths through it), and `cmd /c mklink /J LINK TARGET` makes a
# real symlink at LINK with the true `ln`, resolved once here before any stub
# reaches PATH -- so it works even when this directory is combined with
# stub_ln_copy_dir's, whose own `ln -s` copies. bash reads a symlink as a
# link (`-L`), which is what a real junction would give jig_link_detect too.
# Combine with stub_ln_copy_dir on PATH (that one first) to reproduce a
# machine where plain `ln -s` copies but a junction is available.
stub_junction_dir() {
  local dir="${JIG_TEST_TMP}.junctionstub" real_ln
  real_ln=$(command -v ln) || fail "stub_junction_dir: no real ln on PATH to wrap"
  mkdir -p "$dir"
  cat > "$dir/cygpath" <<'STUB'
#!/bin/sh
shift
printf '%s\n' "$1"
STUB
  chmod +x "$dir/cygpath"
  cat > "$dir/cmd" <<STUB
#!/bin/sh
# \$1=/c \$2=mklink \$3=/J \$4=link \$5=target
"$real_ln" -s "\$5" "\$4"
STUB
  chmod +x "$dir/cmd"
  printf '%s\n' "$dir"
}

# stub_git_env_log_dir <log-file> — a directory holding a `git` that appends
# one line per invocation to <log-file> — the env vars a network call must
# carry so it never sits waiting for a credential prompt
# (fetch-never-waits-for-a-prompt: GIT_TERMINAL_PROMPT, GIT_SSH_COMMAND) plus
# the arguments it was called with — then execs the real git (resolved once
# here, before this directory is ever put on PATH), so whatever is under test
# still gets a working git and a real local fixture remote. `<unset>` for a
# var this wrapper's own shell never saw, so a test can tell "not passed"
# from "passed empty".
stub_git_env_log_dir() {
  local dir="${JIG_TEST_TMP}.gitstub" real_git log="$1"
  real_git=$(command -v git) || fail "stub_git_env_log_dir: no real git on PATH to wrap"
  mkdir -p "$dir"
  cat > "$dir/git" <<STUB
#!/bin/sh
printf 'TERMINAL_PROMPT=%s SSH_COMMAND=%s ARGS=%s\n' \
  "\${GIT_TERMINAL_PROMPT-<unset>}" "\${GIT_SSH_COMMAND-<unset>}" "\$*" >> "$log"
exec "$real_git" "\$@"
STUB
  chmod +x "$dir/git"
  printf '%s\n' "$dir"
}

# --- assertions --------------------------------------------------------------

fail() { printf 'ASSERT FAIL: %s\n' "$*"; exit 1; }

# skip <reason> — mark the running test skipped rather than passed or
# failed: print "SKIP: <reason>" and exit 77, the code tests/run.sh treats
# as a skip. A skip is not a pass (RULES.md, ADR-0013): it must stay
# distinguishable in the tally, the same invariant verify.sh already
# applies to a profile's exit code 2.
skip() {
  printf 'SKIP: %s\n' "$1"
  exit 77
}

# skip_unless_readonly_dirs — skip the calling test unless `chmod 555` on a
# directory actually blocks creating a file inside it on this filesystem.
# Windows/MSYS was seen to ignore the read-only bit for a directory owned by
# the running user, so a negative-path test that depends on the write
# failing must confirm the guarantee itself rather than assume POSIX
# permission semantics everywhere.
skip_unless_readonly_dirs() {
  local dir blocked=0
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-ro-check.XXXXXX") || return 1
  # Checked by name too, here and in every probe below: out of descriptors the
  # substitution is empty with status 0, and the probe would run in the test's
  # own directory (tests/run.sh, run_dir_ok).
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  chmod 555 "$dir"
  ( : > "$dir/probe" ) 2>/dev/null || blocked=1
  chmod 755 "$dir"
  rm -rf "$dir"
  [ "$blocked" -eq 1 ] || skip "chmod 555 does not make a directory read-only here"
}

# skip_unless_sha256_repos — skip the calling test unless this git can create a
# repository whose object names are SHA-256. The format is optional and was
# experimental for several releases, so a test that needs one asks git whether
# it can make one rather than reading a version number.
skip_unless_sha256_repos() {
  local dir made=0
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-sha256-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  if ( cd "$dir" && git init -q --object-format=sha256 . ) >/dev/null 2>&1; then
    made=1
  fi
  rm -rf "$dir"
  [ "$made" -eq 1 ] || skip "this git cannot create a SHA-256 repository"
}

# skip_unless_unreadable_files — skip the calling test unless `chmod 000` on a
# file actually blocks reading it. The same two gaps as a read-only directory:
# root reads anyway, and Git Bash on NTFS keeps the file readable.
skip_unless_unreadable_files() {
  local dir blocked=0
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-unreadable-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  printf 'probe\n' > "$dir/probe"
  chmod 000 "$dir/probe"
  cat "$dir/probe" >/dev/null 2>&1 || blocked=1
  chmod 644 "$dir/probe"
  rm -rf "$dir"
  [ "$blocked" -eq 1 ] || skip "chmod 000 does not make a file unreadable here"
}

# skip_unless_control_char_names — skip the calling test unless a file name
# containing a tab round-trips through `git status --porcelain`, which
# quotes such names as "bad\tname". NTFS under MSYS maps a tab in a file
# name to a private-use Unicode character instead of keeping the byte, so a
# test that plants a tab and expects to see it quoted back must confirm
# this filesystem can represent it at all.
skip_unless_control_char_names() {
  local dir name status
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-ctrl-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  name=$(printf 'bad\tname')
  status=$(
    cd "$dir" || exit 1
    git init -q .
    : > "$name" 2>/dev/null
    git status --porcelain 2>/dev/null
  )
  rm -rf "$dir"
  case "$status" in
    *'bad\tname'*) ;;
    *) skip "this filesystem cannot represent a tab in a file name" ;;
  esac
}

# skip_unless_ntfs_forbidden_names — skip the calling test unless a file name
# holding the bytes NTFS forbids (< > : " | ? *) can be made and git hashes it
# by its name: on Windows MSYS stores them as other characters, and native git
# cannot open such a path.
skip_unless_ntfs_forbidden_names() {
  local dir name id
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-ntfs-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  name='a<b>c:d"e|f?g*h'
  id=$(
    cd "$dir" || exit 1
    printf 'x\n' > "$name" 2>/dev/null || exit 1
    git hash-object --no-filters -- "$name" 2>/dev/null
  ) || id=""
  rm -rf "$dir"
  [ -n "$id" ] || skip "this filesystem or git cannot carry < > : \" | ? * in a file name"
}

# skip_unless_non_ascii_names — skip the calling test unless a file name
# holding a byte above 0x7F round-trips through git. The name is built from
# octal escapes so this file stays pure ASCII, the way the tests that use it
# do; a filesystem or a git that cannot carry it back unchanged cannot host a
# test about how such a name is printed.
skip_unless_non_ascii_names() {
  local dir name listed
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-utf8-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  name=$(printf 'caf\303\251.sh')
  listed=$(
    cd "$dir" || exit 1
    git init -q .
    : > "$name" 2>/dev/null
    git add -A 2>/dev/null
    git -c core.quotePath=false diff --cached --name-only 2>/dev/null
  )
  rm -rf "$dir"
  [ "$listed" = "$name" ] ||
    skip "this filesystem cannot represent a non-ASCII file name"
}

# skip_unless_symlinks — skip the calling test unless `ln -s` makes a real
# symbolic link here. Git Bash on Windows copies instead, by default. A test
# that is about symbolic links themselves (link mode, a link the test plants)
# has nothing to check without them; a test that merely *uses* a link as a
# fixture should build its fixture another way rather than skip.
skip_unless_symlinks() {
  local dir linked=0
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-symlink-check.XXXXXX") || return 1
  [ -n "$dir" ] && [ -d "$dir" ] || return 1
  mkdir "$dir/target"
  if ln -s "$dir/target" "$dir/link" 2>/dev/null && [ -L "$dir/link" ]; then
    linked=1
  fi
  rm -rf "$dir"
  [ "$linked" -eq 1 ] || skip "symbolic links cannot be made here"
}

# skip_unless_link_simulation — skip the calling test unless stubs on PATH can
# stand for "this machine cannot link": real `ln -s` must work (the junction
# stub makes its "junction" with it) and no real `cmd` may be reachable, or a
# genuine junction gets made instead. On Windows the cases these tests
# simulate are the real machine, and other tests exercise them for real.
skip_unless_link_simulation() {
  skip_unless_symlinks
  if command -v cmd >/dev/null 2>&1; then
    skip "cmd is on PATH, so link failures cannot be simulated here"
  fi
}

assert_eq() {
  # assert_eq <expected> <actual> [message]
  [ "$1" = "$2" ] || fail "${3:-values differ}: expected [$1] got [$2]"
}

assert_contains() {
  # assert_contains <haystack> <needle> [message]
  case "$1" in *"$2"*) ;; *) fail "${3:-missing substring}: [$2] not in [$1]" ;; esac
}

assert_not_contains() {
  case "$1" in *"$2"*) fail "${3:-unexpected substring}: [$2] found in [$1]" ;; esac
}

assert_file() { [ -f "$1" ] || fail "${2:-expected file}: $1"; }
assert_no_file() { [ ! -e "$1" ] || fail "${2:-unexpected path}: $1"; }
assert_dir() { [ -d "$1" ] || fail "${2:-expected directory}: $1"; }
assert_symlink() { [ -L "$1" ] || fail "${2:-expected symlink}: $1"; }

assert_file_contains() {
  # assert_file_contains <file> <substring>
  assert_file "$1"
  grep -q -- "$2" "$1" || fail "file $1 does not contain [$2]"
}

assert_exit() {
  # assert_exit <code> <command...> — run command, compare its exit code.
  local expected="$1" actual
  shift
  set +e
  "$@" >/dev/null 2>&1
  actual=$?
  set -e
  [ "$actual" -eq "$expected" ] || fail "exit code: expected $expected got $actual for: $*"
}

# Run a command, capture stdout+stderr into OUT and exit code into RC without
# failing the test. Usage: run cmd args...; then assert on $OUT / $RC.
#
# Captured through a file, never a pipe. bash 3.2 does not restart a write
# that SIGCHLD interrupts: a jig command whose own child exits while the pipe
# it writes to is full loses the line it was writing, with "printf: write
# error: Interrupted system call". Under load that happened to a test, which
# then missed a line it asserted on. A write to a regular file does not block,
# so nothing interrupts it. The command still runs in a subshell, as it did
# inside $(...), so an `exit` or a `cd` in it cannot reach the test.
run() {
  local out
  out=$(_run_out)
  set +e
  ( "$@" ) >"$out" 2>&1
  RC=$?
  set -e
  OUT=$(cat "$out")
  rm -f "$out"
  export OUT RC
}

# _run_out [suffix] — the file run() and its variants capture into: beside the
# test's directory, never inside it, since that directory is often the
# repository under test and `git status` would list the file. tests/run.sh
# removes it with the directory.
_run_out() {
  if [ -n "${JIG_TEST_TMP:-}" ]; then
    printf '%s.out%s\n' "$JIG_TEST_TMP" "${1:-}"
  else
    mktemp "${TMPDIR:-/tmp}/jig-run-out.XXXXXX"
  fi
}
