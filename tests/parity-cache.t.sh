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

# _pc_key [<list>] [<tmp-root>] — the key of the fixture home for a list.
_pc_key() {
  pcache_key "$JIG_TEST_TMP/home" "${2:-/tmp/a}" "${1:-foo::test_a}"
}

# _pc_record <dir> — a recorder that counts its runs and writes a recording's FORMAT.
_pc_record() {
  printf 'x\n' >> "$JIG_TEST_TMP/count"
  printf 'jig-recording 2\n' > "$1/FORMAT"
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
  pcache_take "$root" share "$key" _pc_record
  assert_eq stored "$PCACHE_STATE"
  pcache_take "$root" share "$key" _pc_record
  assert_eq hit "$PCACHE_STATE"
  assert_eq "$root/share/$key" "$PCACHE_DIR"
  assert_eq 1 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
}

test_a_miss_records_and_keeps_the_recording() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" _pc_record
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
  pcache_take "$root" share "$key" _pc_fail
  assert_eq uncached "$PCACHE_STATE"
  assert_no_file "$root/share/$key"
  assert_dir "$PCACHE_DIR"
  pcache_drop
  assert_no_file "$PCACHE_DIR"
}

test_a_recorder_that_writes_no_format_keeps_nothing() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" true
  assert_eq uncached "$PCACHE_STATE"
  assert_no_file "$root/share/$key"
}

test_drop_keeps_a_stored_recording() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  pcache_take "$root" share "$key" _pc_record
  pcache_drop
  assert_file "$root/share/$key/FORMAT"
}

test_an_entry_without_its_key_file_is_recorded_again() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" key
  key=$(_pc_key)
  mkdir -p "$root/share/$key"
  printf 'jig-recording 2\n' > "$root/share/$key/FORMAT"
  pcache_take "$root" share "$key" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_eq 1 "$(wc -l < "$JIG_TEST_TMP/count" | tr -d ' ')"
  assert_eq "$key" "$(cat "$root/share/$key/key")"
}

test_a_new_key_replaces_the_old_key_of_the_same_name_only() {
  _pc_home
  local root="$JIG_TEST_TMP/rec" old new
  old=$(_pc_key)
  pcache_take "$root" share "$old" _pc_record
  pcache_take "$root" other "$old" _pc_record
  _pc_change scripts/jig
  new=$(_pc_key)
  pcache_take "$root" share "$new" _pc_record
  assert_eq stored "$PCACHE_STATE"
  assert_no_file "$root/share/$old"
  assert_file "$root/share/$new/key"
  assert_file "$root/other/$old/key"
}
