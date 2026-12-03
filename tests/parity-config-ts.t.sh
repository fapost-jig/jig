# Tests that the TypeScript port of `jig config` (next/ts, task port-config) gives the same answer
# as the bash jig for every recorded `jig config` call, by the parity check (tests/lib/parity.sh,
# conventions/parity.md). The port's own in-process tests are next/ts/test/config-*.test.ts, run by
# tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig config`, which left the checkout with the port: they
# are taken from tests/config.t.sh as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE
# "The bash oracle is the rollback baseline"; neither that file nor scripts/lib/config.sh changed on
# the epic). A recording runs in a private copy of the release copy with that file put back, so a
# machine whose kept recording is gone can take it again. The tests of other files that call
# `jig config` are a share of their own, listed below. The tests that remained in the checkout,
# tests/config-readers.t.sh, call bash readers, never `jig config`.
#
# Everything else is as in tests/parity-context-ts.t.sh: each share is recorded once per key and
# kept (tests/lib/parity-cache.sh), recorded in the C locale, replayed on the port run from the
# checkout's sources, and judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig config` are taken from.
_PCF_BASELINE="v0.51.2:tests/config.t.sh"

# The tests outside tests/config.t.sh that call `jig config`: a sample of the many that set a local
# key before what they test, plus the ones whose subject is a `config` answer.
_PCF_OTHERS="checkout::test_checkout_busy_ttl_is_a_per_clone_setting
doctor::test_doctor_config_keys_names_a_key_the_project_file_does_not_mention
doctor::test_doctor_config_keys_warns_about_a_key_jig_does_not_read
json::test_json_revision_rises_with_every_jig_write_and_not_with_a_read
runenv::test_runenv_config_set_accepts_a_prefix_and_refuses_quotes
runenv::test_runenv_config_set_accepts_a_run_path_with_a_blank"

# The number of shares the baseline's tests are split into.
_PCF_SHARES=3

# _pcf_baseline <file> — write the baseline's tests/config.t.sh to <file>, from the checkout's git.
_pcf_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PCF_BASELINE" > "$1" 2>/dev/null
}

# _pcf_share <k> — the tests of share <k> (0-based) of the baseline's tests/config.t.sh, one
# `config::<test>` per line: every test whose place in the file, counted from 0, leaves <k> divided
# by the shares.
_pcf_share() {
  _pcf_baseline "$JIG_TEST_TMP/config.t.sh" || fail "cannot read $_PCF_BASELINE (is the tag fetched?)"
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$JIG_TEST_TMP/config.t.sh" \
    | awk -v k="$1" -v n="$_PCF_SHARES" '(NR - 1) % n == k { print "config::" $0 }'
}

# _pcf_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested
# run of a private copy of this release copy with the baseline's tests/config.t.sh put back. Returns 0
# only for a complete, clean run, as tests/parity-context-ts.t.sh `_pct_record` does.
_pcf_record() {
  local name="$1" tmproot="$2" list="$3" dir="$4" t args=() rc=0 own
  while IFS= read -r t; do
    if [ -n "$t" ]; then args+=("$t"); fi
  done <<EOT
$list
EOT
  own=$(mktemp -d "$tmproot/jig-parity.$name.XXXXXX") || return 1
  (
    export TMPDIR="$own"
    unset JIG_RECORD JIG_RECORD_DIR JIG_RECORD_TEST JIG_RECORD_ROOT JIG_RECORD_BASE_ENV \
      JIG_RECORDING JIG_RECORDER JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_REPORT JIG_TEST_DURATIONS
    # The copy keeps the release copy's git (tests/run.sh builds its own release copy from the files
    # git lists, an untracked one included) and its symlinks.
    pcache_copy_tree "$JIG_HOME" "$own/src" || exit 1
    _pcf_baseline "$own/src/tests/config.t.sh" || exit 1
    # The tests of other commands' files it records that left the checkout with their own port (doctor, measure: task
    # port-doctor-measure) are put back from the baseline too.
    for f in doctor measure; do
      git -C "$(_nts_root)" cat-file blob "v0.51.2:tests/$f.t.sh" > "$own/src/tests/$f.t.sh" 2> /dev/null || exit 1
    done
    cd "$own/src" || exit 1
    export LC_ALL=C
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" "$own/src/tests/run.sh" "${args[@]}"
  ) > "$JIG_TEST_TMP/record.log" 2>&1 || rc=$?
  case "$own" in
    "$tmproot"/jig-parity."$name".*) rm -rf "$own" ;;
  esac
  [ "$rc" -eq 0 ] && grep -q ' 0 failed, .* 0 not completed$' "$JIG_TEST_TMP/record.log" \
    && ! grep -q '^0 passed,' "$JIG_TEST_TMP/record.log"
}

# _pcf_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pcf_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pcf_parity — the parity check of the kept recording, its output and status in OUT and RC.
_pcf_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --command config \
    --port "$1/scripts/jig-next-ts" --name ts --intended "$2" --report "$JIG_TEST_TMP/report"
}

# _pcf_check <name> <tests, one per line> — take the recording of those tests (kept under <name>),
# replay their `jig config` calls on the TypeScript port; every compared call must be equal or
# intended, with at least one compared.
_pcf_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PCF_BASELINE" 2>/dev/null) || fail "cannot read $_PCF_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pcf_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pcf_parity "$root" "$intended"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pcf_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pcf_parity "$root" "$intended"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pcf_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_config_matches_the_recordings_of_config_share_1() {
  _pcf_check config-share-1 "$(_pcf_share 0)"
}

test_ts_config_matches_the_recordings_of_config_share_2() {
  _pcf_check config-share-2 "$(_pcf_share 1)"
}

test_ts_config_matches_the_recordings_of_config_share_3() {
  _pcf_check config-share-3 "$(_pcf_share 2)"
}

test_ts_config_matches_the_recordings_of_other_files_that_call_it() {
  _pcf_check config-others "$_PCF_OTHERS"
}

# The shares cover every test of the baseline's tests/config.t.sh, each exactly once.
test_ts_config_shares_cover_every_config_test_once() {
  local all shares k
  _pcf_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PCF_BASELINE"
  all=$(grep -c '^test_[A-Za-z0-9_]*()' "$JIG_TEST_TMP/all.t.sh")
  shares=""
  k=0
  while [ "$k" -lt "$_PCF_SHARES" ]; do
    shares="$shares$(_pcf_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | wc -l | tr -d ' ')"
}

# The tests the checkout keeps of `jig config`'s old file call bash readers, never the command: a
# `jig config` call there would be one no share records.
test_ts_config_readers_file_calls_no_config_command() {
  if grep -nE '(^|[^A-Za-z_])jig config( |$)|jig" config' "$JIG_HOME/tests/config-readers.t.sh"; then
    fail "tests/config-readers.t.sh calls jig config; its calls are recorded nowhere"
  fi
  assert_no_file "$JIG_HOME/tests/config.t.sh"
}
