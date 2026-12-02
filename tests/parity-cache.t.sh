# Tests for tests/lib/parity-cache.sh: the key a kept parity recording is stored under, and the
# take that records only when the key is new
# (adr-20261130-parity-recordings-are-kept-per-machine-by-a-key).
# shellcheck shell=bash

# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# _pc_home — a git work tree of sources, committed, in $JIG_TEST_TMP/home.
_pc_home() {
  local f
  mkdir -p "$JIG_TEST_TMP/home"
  (
    cd "$JIG_TEST_TMP/home" || exit 1
    git init -q .
    for f in scripts/jig scripts/lib/x.sh templates/t.md next/ts/a.ts docs/a.mdx .ai/k.md \
      tests/run.sh tests/lib/recorder.sh tests/lib/assert.sh tests/foo.t.sh tests/bar.t.sh; do
      mkdir -p "$(dirname "$f")"
      printf '%s\n' "$f" > "$f"
    done
    git add -A
    git -c user.name=t -c user.email=t@t.invalid commit -q -m sources
  )
}

# _pc_change <file> — change a file of the fixture home and commit it, as a source change.
_pc_change() {
  printf 'changed\n' >> "$JIG_TEST_TMP/home/$1"
  git -C "$JIG_TEST_TMP/home" add -A
  git -C "$JIG_TEST_TMP/home" -c user.name=t -c user.email=t@t.invalid commit -q -m change
}

# _pc_key [<list>] [<tmp-root>] [<line>...] — the key of the fixture home for a list.
_pc_key() {
  local list="${1:-foo::test_a}" tmproot="${2:-/tmp/a}"
  shift $(($# < 2 ? $# : 2))
  pcache_key "$JIG_TEST_TMP/home" "$tmproot" "$list" "$@"
}

# _pc_record <dir> — a recorder that counts its runs and writes a recording's FORMAT.
_pc_record() {
  printf 'x\n' >> "$JIG_TEST_TMP/count"
  printf 'jig-recording 3\n' > "$1/FORMAT"
}

_pc_fail() {
  return 1
}

test_key_is_the_same_for_the_same_sources_and_list() {
  _pc_home
  assert_eq "$(_pc_key)" "$(_pc_key)"
}

test_key_changes_when_a_script_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change scripts/lib/x.sh
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_a_template_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change templates/t.md
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_the_runner_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change tests/run.sh
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_the_recorder_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change tests/lib/recorder.sh
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_a_listed_test_file_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change tests/foo.t.sh
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_the_list_changes() {
  _pc_home
  [ "$(_pc_key foo::test_a)" != "$(_pc_key foo::test_b)" ] || fail "the key did not change"
}

test_key_changes_when_the_tmp_root_changes() {
  _pc_home
  [ "$(_pc_key foo::test_a /tmp/a)" != "$(_pc_key foo::test_a /tmp/b)" ] || fail "the key did not change"
}

test_key_changes_when_the_path_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  PATH="$JIG_TEST_TMP/bin:$PATH"
  [ "$before" != "$(_pc_key)" ] || fail "the key did not change"
}

test_key_changes_when_an_extra_line_changes() {
  _pc_home
  [ "$(_pc_key foo::test_a /tmp/a node=v22.1.0)" != "$(_pc_key foo::test_a /tmp/a node=v22.2.0)" ] \
    || fail "the key did not change"
  [ "$(_pc_key foo::test_a /tmp/a)" != "$(_pc_key foo::test_a /tmp/a node=v22.1.0)" ] \
    || fail "the key did not change"
}

test_key_stays_when_next_docs_or_knowledge_change() {
  _pc_home
  local before f
  before=$(_pc_key)
  for f in next/ts/a.ts docs/a.mdx .ai/k.md; do
    _pc_change "$f"
  done
  assert_eq "$before" "$(_pc_key)"
}

test_key_stays_when_a_test_file_outside_the_list_changes() {
  _pc_home
  local before
  before=$(_pc_key)
  _pc_change tests/bar.t.sh
  assert_eq "$before" "$(_pc_key)"
}

test_a_hit_never_runs_the_recorder() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq stored "$PCACHE_STATE"
  pcache_release
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq hit "$PCACHE_STATE"
  assert_eq "$root/share/$key" "$PCACHE_DIR"
  assert_eq 1 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
}

test_a_miss_records_and_keeps_the_recording() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_eq "$root/share/$key" "$PCACHE_DIR"
  assert_eq "$key" "$(cat "$root/share/$key/key")"
  assert_file "$root/share/$key/FORMAT"
  assert_eq "$key" "$(ls "$root/share")" "only the entry is left in the share's directory"
}

test_a_failing_recorder_keeps_nothing() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_fail
  assert_eq uncached "$PCACHE_STATE"
  assert_no_file "$root/share/$key"
  assert_dir "$PCACHE_DIR"
  pcache_release
  assert_no_file "$PCACHE_DIR"
}

test_a_recorder_that_writes_no_format_keeps_nothing() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" true
  assert_eq uncached "$PCACHE_STATE"
  assert_no_file "$root/share/$key"
}

test_release_keeps_a_stored_recording() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  assert_file "$root/share/$key/FORMAT"
}

test_an_entry_without_its_key_file_is_recorded_again() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  mkdir -p "$root/share/$key"
  printf 'jig-recording 3\n' > "$root/share/$key/FORMAT"
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_eq 1 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
  assert_eq "$key" "$(cat "$root/share/$key/key")"
}

test_a_new_key_replaces_the_old_key_of_the_same_name_only() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" old new
  old=$(_pc_key)
  pcache_take "$root" share "$old" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  pcache_take "$root" other "$old" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  _pc_change scripts/jig
  new=$(_pc_key)
  pcache_take "$root" share "$new" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_no_file "$root/share/$old"
  assert_file "$root/share/$new/key"
  assert_file "$root/other/$old/key"
}

test_take_claims_the_name_until_it_is_released() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_file "$root/share.lock"
  assert_eq "$PCACHE_LOCK_PID" "$(cat "$root/share.lock")"
  pcache_release
  assert_no_file "$root/share.lock"
  assert_file "$root/share/$key/FORMAT"
}

test_a_name_held_by_a_live_run_is_recorded_privately() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  mkdir -p "$root"
  # The runner's shell outlives this test, so its pid is a live holder.
  printf '%s\n' "$$" > "$root/share.lock"
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq uncached "$PCACHE_STATE"
  assert_eq 1 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
  assert_file "$PCACHE_DIR/FORMAT"
  assert_no_file "$root/share/$key"
  assert_eq "$$" "$(cat "$root/share.lock")"
  pcache_release
  assert_no_file "$PCACHE_DIR"
  assert_eq "$$" "$(cat "$root/share.lock")" "the lock of another run is left alone"
}

test_a_name_held_by_a_live_run_is_not_read_from_the_entry() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  printf '%s\n' "$$" > "$root/share.lock"
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq uncached "$PCACHE_STATE"
  assert_eq 2 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
  assert_file "$root/share/$key/FORMAT"
}

test_a_stale_lock_is_taken_over() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key dead
  key=$(_pc_key)
  mkdir -p "$root"
  sleep 0 &
  dead=$!
  wait "$dead"
  printf '%s\n' "$dead" > "$root/share.lock"
  pcache_take "$root" share "$key" "$JIG_TEST_TMP/scratch" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_eq "$PCACHE_LOCK_PID" "$(cat "$root/share.lock")"
  pcache_release
  assert_no_file "$root/share.lock"
}

test_prune_leaves_the_locks_of_other_names() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" old new
  old=$(_pc_key)
  mkdir -p "$root"
  printf '%s\n' "$$" > "$root/other.lock"
  pcache_take "$root" share "$old" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  _pc_change scripts/jig
  new=$(_pc_key)
  pcache_take "$root" share "$new" "$JIG_TEST_TMP/scratch" _pc_record
  pcache_release
  assert_file "$root/other.lock"
}

# _pc_flaky_tar <dir> <failures> — a `tar` in <dir> whose first <failures> extractions die before
# reading anything (a reader killed, or never forked, on a loaded machine); every other call is the
# real tar. Put <dir> first on PATH.
_pc_flaky_tar() {
  local real
  real=$(command -v tar)
  mkdir -p "$1"
  printf '0\n' > "$1/count"
  cat > "$1/tar" <<EOF2
#!/bin/sh
case "\$1" in
  -xf)
    n=\$(cat "$1/count")
    printf '%s\\n' \$((n + 1)) > "$1/count"
    if [ "\$n" -lt $2 ]; then exit 1; fi
    ;;
esac
exec "$real" "\$@"
EOF2
  chmod +x "$1/tar"
}

test_copy_tree_takes_a_copy_again_after_its_reader_dies() {
  mkdir -p "$JIG_TEST_TMP/src/a"
  printf 'x\n' > "$JIG_TEST_TMP/src/a/f"
  _pc_flaky_tar "$JIG_TEST_TMP/bin" 2
  PATH="$JIG_TEST_TMP/bin:$PATH" pcache_copy_tree "$JIG_TEST_TMP/src" "$JIG_TEST_TMP/dst" 2> "$JIG_TEST_TMP/err" \
    || fail "the third try should have copied: $(cat "$JIG_TEST_TMP/err")"
  assert_eq x "$(cat "$JIG_TEST_TMP/dst/a/f")"
  assert_eq 3 "$(cat "$JIG_TEST_TMP/bin/count")"
}

test_copy_tree_gives_up_after_three_tries() {
  mkdir -p "$JIG_TEST_TMP/src"
  : > "$JIG_TEST_TMP/src/f"
  _pc_flaky_tar "$JIG_TEST_TMP/bin" 9
  if PATH="$JIG_TEST_TMP/bin:$PATH" pcache_copy_tree "$JIG_TEST_TMP/src" "$JIG_TEST_TMP/dst" 2>/dev/null; then
    fail "a copy that never succeeds must fail"
  fi
  assert_eq 3 "$(cat "$JIG_TEST_TMP/bin/count")"
}
