# The run record tests/run.sh takes while it runs: the runner's own copy of the record that `jig verify`
# (the TypeScript port) also reads and writes, so a filtered runner and a `jig verify` in another worktree of
# one clone queue on each other instead of running two test sets at once
# (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
#
# The port's module for the same record is next/ts/src/core/verify/busy.ts (busyClaim, busyHolder, busyWait,
# busyRelease, busyRefresh, busyAcquire). The two agree on the directory, the file name and the fields, and
# each must see the other's record:
#   - the directory is `<main checkout of the clone>/.ai/runtime/verify`, the file `busy/run` in it, created
#     exclusively (the claim, adr-20261023-a-claim-is-an-exclusive-create);
#   - the body is `checkout: <project>`, `pid: <pid>`, `ttl: <seconds>` and `since: <epoch seconds>` lines,
#     and here `by: tests/run.sh`, which says that the holder is this runner and not a `jig verify`; a holder may
#     add `tests:` lines while it runs (next/ts/src/core/verify/counts.ts), and a reader takes fields by name;
#   - a record is live while its holder's pid answers `kill -0` and its mtime is within its own `ttl:` (the
#     reader's ttl only serves a record without one); a holder refreshes the mtime while it lives;
#   - `verify.busy_ttl` (local file first, then the project's, default 30m, `0` is off) and `CI` set switch
#     the mechanism off.
# tests/run-record.t.sh tests this file; next/ts/test/verify-busy.test.ts tests the port's side.
#
# Sourced by tests/run.sh in a subshell of its own, so that nothing here reaches the tests: an inherited
# JIG_PROJECT is how an earlier change made the suite write its records into the repository being verified.
# Only what the runner reaches is here: the clone's own record. The record of a shared environment, which
# `jig verify` also holds when its checks run in a container, is not the runner's.
#
# Needs JIG_PROJECT (the project root) and nothing else; JIG_AI_DIR defaults to `.ai`.
# shellcheck shell=bash

: "${JIG_AI_DIR:=.ai}"

# _rr_info <message> — a note to stderr, the way every jig command words one.
_rr_info() { [ -n "${JIG_QUIET:-}" ] || printf 'jig: %s\n' "$*" >&2; }

# jig_claim_file <path> — create <path>, empty, only if nothing is there: exit 0 when this process created
# it and 1 when it already existed (or could not be made). It is bash's own noclobber, an open with O_EXCL,
# so no external tool decides it: uutils' `mkdir`, the default on Ubuntu 25.10 and later, returns success to
# both of two processes making one directory (110 of 300 races, measured on ubuntu:26.04), which is why
# `mkdir` is not a claim anywhere. Git Bash maps O_EXCL to CREATE_NEW, which is as exclusive.
jig_claim_file() {
  ( set -C; : > "$1" ) 2>/dev/null
}

# jig_file_mtime <file> — the file's mtime in seconds since the epoch, or nothing (status 1). The BSD-then-GNU
# pair, chosen on the value and never on the exit status: `stat -f '%m' <file>` under GNU coreutils does not
# simply fail, `-f` means --file-system there, so `%m` is read as a file operand, which errors, and then the
# real file prints a file-system block on stdout. The command exits non-zero, so `cmd && return 0` would fall
# through to the GNU form and append the real mtime to that block; the caller would hold several lines where
# it expected a number, reject them, and read the holder as gone: on Linux and in Git Bash the record would
# never be seen as live and nothing would wait for anything.
jig_file_mtime() {
  local out
  out=$(stat -f '%m' "$1" 2>/dev/null) || out=""
  case "$out" in
    '' | *[!0-9]*) out=$(stat -c '%Y' "$1" 2>/dev/null) || out="" ;;
  esac
  case "$out" in
    '' | *[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$out"
}

# _rr_ago <seconds> — a short "40s"/"12m"/"3h" for a message (jig_checkout_ago). Whole units only.
_rr_ago() {
  local s="$1"
  if [ "$s" -lt 60 ]; then
    printf '%ds\n' "$s"
    return 0
  fi
  if [ "$s" -lt 3600 ]; then
    printf '%dm\n' $((s / 60))
    return 0
  fi
  printf '%dh\n' $((s / 3600))
}

# _rr_duration_seconds <duration> — `7d`, `12h`, `30m`, `20s` as seconds; a bare number is days. Non-zero
# with nothing printed for anything else (jig_duration_seconds, which dies where this fails).
_rr_duration_seconds() {
  local d="$1" n unit
  n=${d%[dhms]}
  unit=${d#"$n"}
  case "$n" in '' | *[!0-9]*) return 1 ;; esac
  case "$unit" in
    d | '') printf '%d\n' $((10#$n * 86400)) ;;
    h) printf '%d\n' $((10#$n * 3600)) ;;
    m) printf '%d\n' $((10#$n * 60)) ;;
    s) printf '%d\n' $((10#$n)) ;;
  esac
}

# _rr_clone_root — the main checkout of the clone JIG_PROJECT belongs to (jig_config_clone_root). A worktree
# answers with the checkout it was added from, so every worktree of a clone shares one record. Read from
# git's own files, no git process: a worktree's `.git` is a file naming its git directory, and that
# directory's `commondir` names the shared one. Anything else — a main checkout, a submodule (no commondir),
# a separate git dir or a bare repository (common dir not named .git) — answers JIG_PROJECT itself.
_rr_clone_root() {
  local line="" gitdir root
  if [ -f "$JIG_PROJECT/.git" ]; then
    IFS= read -r line < "$JIG_PROJECT/.git" || [ -n "$line" ] || line=""
    gitdir=${line#gitdir: }
    if [ -n "$gitdir" ] && [ "$gitdir" != "$line" ]; then
      root=$(
        common="" here=""
        cd "$JIG_PROJECT" 2>/dev/null || exit 1
        cd "$gitdir" 2>/dev/null || exit 1
        [ -f commondir ] || exit 1
        IFS= read -r common < commondir || [ -n "$common" ] || exit 1
        cd "$common" 2>/dev/null || exit 1
        # No `case` here: bash 3.2 misparses its `)` inside `$( )`.
        here=$(pwd -P)
        [ "${here##*/}" = .git ] || exit 1
        cd .. && pwd -P
      ) && { printf '%s\n' "$root"; return 0; }
    fi
  fi
  printf '%s\n' "$JIG_PROJECT"
}

# _rr_config_value <file> <key> — the value of the first `<key>: <value>` line of a flat YAML file, a trailing
# comment and the spaces around the value dropped; nothing (status 1) when no line sets the key.
_rr_config_value() {
  local line re="^${2}:[[:space:]]*"
  [ -f "$1" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    [[ $line =~ $re ]] || continue
    line=${line#"${BASH_REMATCH[0]}"}
    line=${line%%#*}
    line=${line%"${line##*[![:space:]]}"}
    printf '%s\n' "$line"
    return 0
  done < "$1"
  return 1
}

# jig_verify_busy_dir — where the record lives, or nothing.
#
# The clone's main checkout: what is being protected belongs to no checkout, the CPU is one per clone, and
# eight runs were in eight different worktrees.
jig_verify_busy_dir() {
  local root
  root=$(_rr_clone_root) || return 1
  [ -n "$root" ] || return 1
  printf '%s/%s/runtime/verify\n' "$root" "$JIG_AI_DIR"
}

# jig_verify_busy_ttl — how long a record still counts, in seconds. `0` switches the whole mechanism off. The
# key is read as `cfg` reads it: the clone's local file (in the main checkout), then the project's config; an
# empty value falls through. A mistyped value leaves the default of 30 minutes standing rather than taking the
# run down.
jig_verify_busy_ttl() {
  local raw="" seconds
  raw=$(_rr_config_value "$(_rr_clone_root)/$JIG_AI_DIR/config.local.yaml" verify.busy_ttl) || raw=""
  [ -n "$raw" ] || raw=$(_rr_config_value "$JIG_PROJECT/$JIG_AI_DIR/config.yaml" verify.busy_ttl) || raw=""
  [ -n "$raw" ] || raw=30m
  seconds=$(_rr_duration_seconds "$raw" 2>/dev/null) || seconds=""
  case "$seconds" in
    '' | *[!0-9]*) seconds=1800 ;;
  esac
  printf '%s\n' "$seconds"
}

# _jig_verify_busy_value <file> <key> — the first `<key>: <value>` line, read by the shell alone. The CR is
# stripped explicitly because `read` keeps one where sed would not, and this record may be written under
# Windows.
_jig_verify_busy_value() {
  local file="$1" key="$2" line
  [ -f "$file" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      "$key: "*)
        printf '%s\n' "${line#"$key": }"
        return 0
        ;;
    esac
  done < "$file"
  return 1
}

# jig_verify_busy_holder <dir> <ttl> — "<age in seconds> <checkout>" when a live run holds the record, nothing
# when none does.
#
# Two independent tests, and the record is live only when both pass:
#
#   1. `kill -0 <pid>`: a run killed by the sandbox gives the clone back at the next poll.
#   2. the record's mtime is within the ttl: the backstop for when (1) is wrong (another user's process reads
#      as dead, a recycled pid reads as alive). A run that lives longer than its ttl refreshes the mtime while
#      it lives, so (2) measures the time since its last sign of life, not since it began.
#
# The age printed is from the record's `since:` line when it has one (when the run began), else from the
# mtime. The ttl is the holder's: the `ttl:` line the record carries beats <ttl>, which only serves records
# written by older versions. A record with no readable pid falls back to the ttl alone.
jig_verify_busy_holder() {
  local dir="$1" ttl="$2" file mtime now age pid checkout own since
  file="$dir/busy/run"
  [ -f "$file" ] || return 1
  mtime=$(jig_file_mtime "$file") || return 1
  case "$mtime" in
    '' | *[!0-9]*) return 1 ;;
  esac
  now=$(date +%s) # real clock: against a file mtime
  if [ "$now" -lt "$mtime" ]; then age=0; else age=$((now - mtime)); fi
  own=$(_jig_verify_busy_value "$file" ttl) || own=""
  case "$own" in
    '' | *[!0-9]*) ;;
    *) ttl=$own ;;
  esac
  [ "$age" -le "$ttl" ] || return 1
  pid=$(_jig_verify_busy_value "$file" pid) || pid=""
  case "$pid" in
    '' | *[!0-9]*) ;;
    "$$") return 1 ;;
    *) kill -0 "$pid" 2>/dev/null || return 1 ;;
  esac
  since=$(_jig_verify_busy_value "$file" since) || since=""
  case "$since" in
    '' | *[!0-9]*) ;;
    *) if [ "$since" -le "$now" ]; then age=$((now - since)); fi ;;
  esac
  checkout=$(_jig_verify_busy_value "$file" checkout) || checkout=""
  [ -n "$checkout" ] || checkout="another checkout"
  printf '%s %s\n' "$age" "$checkout"
}

# _verify_busy_claim <dir> [<ttl>] — take the record, or fail. <ttl> is the holder's verify.busy_ttl in
# seconds, written into the record.
#
# Creating `busy/run` exclusively is the claim; `busy/` is only its container. Atomicity is the whole point:
# with a plain flag file, eight waiters wake together when the holder leaves and produce the eight
# simultaneous sets again. The kernel is the arbiter, so the reclaim of an expired record races safely too.
#
# The body is written straight into the claimed directory rather than through a temporary: only the claimant
# can write there, a reader that catches a partial file falls back to the ttl, and a leftover temporary would
# make `rmdir` refuse for good.
_verify_busy_claim() {
  local dir="$1" ttl="${2:-}"
  mkdir -p "$dir/busy" 2>/dev/null || return 1
  jig_claim_file "$dir/busy/run" || return 1
  # `ttl:` is the holder's own verify.busy_ttl: how long a waiter with another setting must believe this
  # record. `since:` is when the run began: the record's mtime is refreshed while the holder lives, so only
  # this line still says how long the holder has been at it.
  { printf 'checkout: %s\npid: %s\n' "$JIG_PROJECT" "$$"
    if [ -n "$ttl" ]; then printf 'ttl: %s\n' "$ttl"; fi
    printf 'since: %s\n' "$(date +%s)" # real clock: compared with file mtimes
    printf 'by: tests/run.sh\n'
  } > "$dir/busy/run" 2>/dev/null || {
    rm -f "$dir/busy/run" 2>/dev/null || true
    rmdir "$dir/busy" 2>/dev/null || true
    return 1
  }
  return 0
}

# _verify_busy_release <dir> [own] — give the record back. With `own` (a run's own release at exit) the
# record goes only when its pid is this run's: a record another run took over after this one's ttl ran out is
# that run's to give back. Taking over a dead or expired record passes no `own`.
#
# One named file removed, then `rmdir`, which refuses a directory that is not empty. No `rm -rf` on a computed
# path anywhere, and the path is checked to be the one this code builds before anything is deleted.
_verify_busy_release() {
  local dir="$1" mode="${2:-}" pid
  [ -n "$dir" ] || return 0
  case "$dir" in
    */"$JIG_AI_DIR"/runtime/verify) ;;
    *) return 0 ;;
  esac
  if [ "$mode" = own ]; then
    pid=$(_jig_verify_busy_value "$dir/busy/run" pid) || pid=""
    [ "$pid" = "$$" ] || return 0
  fi
  rm -f "$dir/busy/run" 2>/dev/null || true
  rmdir "$dir/busy" 2>/dev/null || true
  return 0
}

# _verify_busy_wait <dir> <ttl> — take the record in <dir>, waiting while a live run holds it. Returns 0 with
# JIG_VERIFY_TAKEN=1 when the record is ours, and 0 with JIG_VERIFY_TAKEN=0 when it could not be taken and the
# run goes on without it. Prints one line to stdout when a wait happened; the waiting itself goes to stderr.
_verify_busy_wait() {
  local dir="$1" ttl="$2" holder age checkout="" waited=0 announced=0 said=0 ago futile=0
  JIG_VERIFY_TAKEN=0
  while :; do
    if _verify_busy_claim "$dir" "$ttl"; then
      JIG_VERIFY_TAKEN=1
      if [ "$waited" -gt 0 ]; then
        printf 'verify: waited %s for the run in %s\n' "$(_rr_ago "$waited")" "$checkout"
      fi
      return 0
    fi
    holder=$(jig_verify_busy_holder "$dir" "$ttl") || holder=""
    if [ -z "$holder" ]; then
      # Nobody live is behind the record: take it back, by the two bounded deletions above, and let the loop
      # claim it. The exclusive create of `busy/run` still decides between two reclaimers.
      _verify_busy_release "$dir"
      # Neither claiming nor reclaiming worked, and nobody is holding it: the filesystem is answering no, not
      # another run. A few attempts allow for losing the reclaim race to a neighbour; after that, go on
      # anyway. A record that cannot be taken is a missed serialisation, and spinning here would be a new way
      # to hang.
      futile=$((futile + 1))
      if [ "$futile" -ge 5 ]; then
        _rr_info "verify: cannot take the run record in $dir; running without it"
        return 0
      fi
      continue
    fi
    futile=0
    age=${holder%% *}
    checkout=${holder#* }
    ago=$(_rr_ago "$age")
    if [ "$announced" = 0 ]; then
      announced=1
      _rr_info "verify: another run holds this clone (in $checkout, started $ago ago); waiting for it"
      _rr_info "  two sets at once make both slower than running them in turn;" \
        "set verify.busy_ttl: 0 in .ai/config.local.yaml never to wait"
    elif [ $((waited - said)) -ge 60 ]; then
      said="$waited"
      _rr_info "verify: still waiting ($(_rr_ago "$waited"))"
    fi
    sleep 2
    waited=$((waited + 2))
  done
}

# _verify_busy_acquire — hold the clone for this run, waiting while another has it. Sets JIG_VERIFY_BUSY to the
# directory when the record is ours, so the caller can give it back.
#
# Nothing here may fail the runner. Every path that cannot answer gives up and lets the run go ahead: a record
# that cannot be taken is a missed serialisation, while a refusal would be a new way to break.
_verify_busy_acquire() {
  local dir ttl

  # CI parallelism is deliberate and each job has a machine of its own: the mechanism is off there rather than
  # queueing jobs meant to run at once.
  [ -z "${CI:-}" ] || return 0

  ttl=$(jig_verify_busy_ttl)
  [ "$ttl" -gt 0 ] || return 0
  dir=$(jig_verify_busy_dir) || return 0
  [ -n "$dir" ] || return 0

  # A run started by one that answers for this clone's record must not wait: one that holds it, which this would wait
  # for for ever, or one that went beside its holder (verify.test_files_skip_wait).
  [ "${JIG_VERIFY_BUSY_HELD:-}" != "$dir" ] || return 0
  # A directory that cannot be made at all — a read-only clone root, a permission the agent does not have — is
  # not a reason to refuse to run.
  mkdir -p "$dir" 2>/dev/null || return 0
  _verify_busy_wait "$dir" "$ttl"
  if [ "$JIG_VERIFY_TAKEN" = 1 ]; then
    # shellcheck disable=SC2034 # read by the script that sources this file
    JIG_VERIFY_BUSY="$dir"
    export JIG_VERIFY_BUSY_HELD="$dir"
  fi
  return 0
}
