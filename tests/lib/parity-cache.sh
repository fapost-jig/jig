# Kept parity recordings: a recording of the bash jig is machine-local (it carries this machine's
# HOME and temp directories) and costs minutes to take, so it is kept under a key and taken anew
# only when the key changes (adr-20261130-parity-recordings-are-kept-per-machine-by-a-key).
# Sourced by test files, never run.
# shellcheck shell=bash

# The first line of every key, so a change to how keys are made starts every recording over.
# 3 drops recordings taken under `jig verify`, which could carry the host clone's revision
# (task parity-host-leak).
_PCACHE_SCHEMA="jig-parity-recordings 3"

# pcache_sources_key <home> [<tests/x.t.sh>...] — a hash of the bash sources in <home>, a git work
# tree with everything committed (the runner's release copy is one). Every tracked file counts but
# the ones a recording cannot depend on: next/, docs/, .ai/ and .github/, and under tests/ all but
# the runner, the assertion and recorder libraries and the test files named. A file left out by
# mistake would serve a recording of other code, which no test notices; a file kept by mistake only
# costs one recording, so the list errs towards keeping. The line of a file is its mode, blob and
# path from the index, so a symlink counts by its target.
pcache_sources_key() {
  local home="$1"
  shift
  local keep
  keep=$(printf '%s\n' "$@")
  git -C "$home" -c core.quotePath=false ls-files -s \
    | KEEP="$keep" awk -F'\t' '
        BEGIN { n = split(ENVIRON["KEEP"], k, "\n"); for (i = 1; i <= n; i++) if (k[i] != "") want[k[i]] = 1 }
        {
          p = substr($0, index($0, "\t") + 1)
          if (p ~ /^(next|docs|\.ai|\.github)\//) next
          if (p ~ /^tests\// && !(p == "tests/run.sh" || p == "tests/lib/assert.sh" \
              || p == "tests/lib/recorder.sh" || (p in want))) next
          print
        }' \
    | git hash-object --stdin
}

# pcache_key <home> <tmp-root> <list> [<line>...] — the key of a recording: <list> is the
# tests/run.sh filters (`<file>::<test>`, one per line) it records. The key names what the recording
# depends on: the sources, the operating system, the machine's temp directory (recorded paths hang
# off it), the locale the nested run is given, the list itself, and the environment the replay
# reuses (PATH, git and bash versions). Each extra argument is one more line of it, for what only
# the caller knows (the version of the port's runtime).
pcache_key() {
  local home="$1" tmproot="$2" list="$3" files f
  shift 3
  files=$(printf '%s\n' "$list" | sed -n 's/^\([^:][^:]*\)::.*/tests\/\1.t.sh/p' | sort -u)
  local args=()
  while IFS= read -r f; do
    if [ -n "$f" ]; then args+=("$f"); fi
  done <<EOT
$files
EOT
  {
    printf '%s\n' "$_PCACHE_SCHEMA"
    printf 'sources=%s\n' "$(pcache_sources_key "$home" ${args[@]+"${args[@]}"})"
    printf 'os=%s\n' "$(uname -s)"
    printf 'tmp=%s\n' "$tmproot"
    printf 'locale=C\n'
    printf 'path=%s\n' "$PATH"
    printf 'git=%s\n' "$(git --version)"
    printf 'bash=%s\n' "$BASH_VERSION"
    for f in "$@"; do
      printf '%s\n' "$f"
    done
    printf '%s\n' "$list"
  } | git hash-object --stdin
}

# _pcache_claim <lock> <scratch> — take the lock file of a name by exclusive create, holding the pid
# of this test's own shell (as tests/lib/next-ts.sh `_nts_lock_try` does; called as a plain command,
# never in a subshell, or the pid is the substitution's). A lock whose holder is gone is stale: it
# is removed and claimed once more. Returns 0 with PCACHE_LOCK and PCACHE_LOCK_PID set, or 1 when a
# live run holds it.
_pcache_claim() {
  local lock="$1" scratch="$2" pid holder
  # A simple command's child is forked by this shell itself, so its PPID is this shell; `$$` is the
  # runner's shell and bash 3.2 has no BASHPID.
  sh -c 'echo $PPID' > "$scratch/pcache.pid" || return 1
  read -r pid < "$scratch/pcache.pid" || return 1
  if ( set -C; printf '%s\n' "$pid" > "$lock" ) 2>/dev/null; then
    PCACHE_LOCK="$lock"
    PCACHE_LOCK_PID="$pid"
    return 0
  fi
  holder=$(cat "$lock" 2>/dev/null) || holder=""
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    rm -f "$lock"
    if ( set -C; printf '%s\n' "$pid" > "$lock" ) 2>/dev/null; then
      PCACHE_LOCK="$lock"
      PCACHE_LOCK_PID="$pid"
      return 0
    fi
  fi
  return 1
}

# pcache_take <root> <name> <key> <scratch> <command> [args...] — sets PCACHE_DIR to a recording of
# <name> for <key> and PCACHE_STATE to how it came: `hit` (kept, <command> not run), `stored`
# (<command> recorded it into a directory it was given as its last argument, and it is kept now) or
# `uncached` (<command> failed or recorded nothing, or another run holds the name: the directory,
# made under <scratch>, is for this run only). Call it as a plain command, not in $(...), or the
# globals are lost, and call pcache_release when done with the recording.
# An entry counts only with its `key` file, written last, so a run killed half way leaves nothing
# that can be taken for a recording. Taking a new key removes the name's other entries.
# The entries are shared by every run in the checkout, so a run claims the name (`<root>/<name>.lock`)
# before it looks at the entry, and holds it until pcache_release. A run that finds the name held by
# a live run does not wait: it records into a private directory and never touches the entry.
pcache_take() {
  local root="$1" name="$2" key="$3" scratch="$4" entry staging
  shift 4
  entry="$root/$name/$key"
  PCACHE_LOCK=""
  PCACHE_LOCK_PID=""
  mkdir -p "$root" "$scratch" || return 1
  if ! _pcache_claim "$root/$name.lock" "$scratch"; then
    staging=$(mktemp -d "$scratch/rec.XXXXXX") || return 1
    "$@" "$staging" || true
    PCACHE_DIR="$staging"
    PCACHE_STATE=uncached
    return 0
  fi
  if [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; then
    PCACHE_DIR="$entry"
    PCACHE_STATE=hit
    return 0
  fi
  mkdir -p "$root/$name" || return 1
  staging=$(mktemp -d "$root/$name/.new.XXXXXX") || return 1
  if "$@" "$staging" && [ -f "$staging/FORMAT" ]; then
    printf '%s\n' "$key" > "$staging/key"
    # An entry without a valid key is what is left of a killed run or by hand: it is replaced.
    if [ -e "$entry" ] && ! { [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; }; then
      rm -rf "$entry"
    fi
    if [ ! -e "$entry" ]; then
      mv "$staging" "$entry" 2>/dev/null || true
    fi
    if [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; then
      rm -rf "$staging"
      PCACHE_DIR="$entry"
      PCACHE_STATE=stored
      _pcache_prune "$root/$name" "$key"
      return 0
    fi
  fi
  PCACHE_DIR="$staging"
  PCACHE_STATE=uncached
}

# _pcache_prune <name-dir> <key> — remove the entries of an older key and the staging directories
# a day old (a run killed mid-recording leaves one); a young staging directory may be a run still
# recording.
_pcache_prune() {
  local dir="$1" key="$2" e
  for e in "$dir"/*; do
    if [ -e "$e" ] && [ "${e##*/}" != "$key" ]; then
      rm -rf "$e"
    fi
  done
  find "$dir" -maxdepth 1 -name '.new.*' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
}

# pcache_release — remove the recording of this run when it was not kept, and give the name's lock
# back if this run holds it (the pid in the file is this run's own).
pcache_release() {
  local holder
  if [ "${PCACHE_STATE:-}" = uncached ] && [ -n "${PCACHE_DIR:-}" ]; then
    rm -rf "$PCACHE_DIR"
  fi
  if [ -n "${PCACHE_LOCK:-}" ]; then
    holder=$(cat "$PCACHE_LOCK" 2>/dev/null) || holder=""
    if [ "$holder" = "${PCACHE_LOCK_PID:-}" ]; then
      rm -f "$PCACHE_LOCK"
    fi
  fi
  PCACHE_LOCK=""
  PCACHE_LOCK_PID=""
}

# pcache_copy_tree <src> <dst> — <dst>, a directory that must not exist yet, made a copy of <src> for
# a nested recording run. A copy whose reading side dies (`tar: Write error`) is what a loaded
# machine does to a pipeline — a fork refused, a process killed — and not a fault of the recording,
# so <dst> is removed and the copy taken again, three tries in all; the errors of every try reach
# stderr. Returns non-zero when the third fails.
pcache_copy_tree() {
  local src="$1" dst="$2" try=1
  while :; do
    if mkdir "$dst" && (cd "$src" && tar -cf - .) | (cd "$dst" && tar -xf -); then
      return 0
    fi
    [ "$try" -lt 3 ] || return 1
    try=$((try + 1))
    rm -rf "$dst"
    sleep 1
  done
}
