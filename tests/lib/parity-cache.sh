# Kept parity recordings: a recording of the bash jig is machine-local (it carries this machine's
# HOME and temp directories) and costs minutes to take, so it is kept under a key and taken anew
# only when the key changes (adr-20261130-parity-recordings-are-kept-per-machine-by-a-key).
# Sourced by test files, never run.
# shellcheck shell=bash

# The first line of every key, so a change to how keys are made starts every recording over.
_PCACHE_SCHEMA="jig-parity-recordings 1"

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

# pcache_key <home> <tmp-root> <list> — the key of a recording: <list> is the tests/run.sh filters
# (`<file>::<test>`, one per line) it records. The key names what the recording depends on: the
# sources, the operating system, the machine's temp directory (recorded paths hang off it), the
# locale the nested run is given and the list itself.
pcache_key() {
  local home="$1" tmproot="$2" list="$3" files f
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
    printf '%s\n' "$list"
  } | git hash-object --stdin
}

# pcache_take <root> <name> <key> <command> [args...] — sets PCACHE_DIR to a recording of <name>
# for <key> and PCACHE_STATE to how it came: `hit` (kept, <command> not run), `stored` (<command>
# recorded it into a directory it was given as its last argument, and it is kept now) or
# `uncached` (<command> failed or recorded nothing: the directory is for this run only, and
# pcache_drop removes it). Call it as a plain command, not in $(...), or the globals are lost.
# An entry counts only with its `key` file, written last, so a run killed half way leaves nothing
# that can be taken for a recording. Taking a new key removes the name's other entries.
pcache_take() {
  local root="$1" name="$2" key="$3" entry staging
  shift 3
  entry="$root/$name/$key"
  if [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; then
    PCACHE_DIR="$entry"
    PCACHE_STATE=hit
    return 0
  fi
  mkdir -p "$root/$name" || return 1
  staging=$(mktemp -d "$root/$name/.new.XXXXXX") || return 1
  if "$@" "$staging" && [ -f "$staging/FORMAT" ]; then
    printf '%s\n' "$key" > "$staging/key"
    # A concurrent run of the same share in this checkout may have stored the entry first: its
    # entry stays, and `mv` onto an existing directory would put ours inside it.
    # An entry without a valid key is what is left of a killed run or by hand: it is replaced.
    if [ -e "$entry" ] && ! { [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; }; then
      rm -rf "$entry"
    fi
    if [ ! -e "$entry" ]; then
      mv "$staging" "$entry" 2>/dev/null || true
    fi
    if [ -f "$entry/key" ] && [ "$(cat "$entry/key" 2>/dev/null)" = "$key" ]; then
      # Either ours was moved (nothing is left) or another run's entry won, and `mv` may have
      # put ours inside it.
      rm -rf "$staging" "${entry:?}/${staging##*/}"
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

# pcache_drop — remove the recording of this run when it was not kept.
pcache_drop() {
  if [ "${PCACHE_STATE:-}" = uncached ] && [ -n "${PCACHE_DIR:-}" ]; then
    rm -rf "$PCACHE_DIR"
  fi
}
