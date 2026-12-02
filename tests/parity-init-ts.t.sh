# Tests that the TypeScript port of `jig init` (next/ts/src/core/install, task port-init) gives the same answer as the
# bash jig for every recorded `jig init` call, by the parity check (tests/lib/parity.sh, conventions/parity.md). The
# port's own in-process tests are next/ts/test/init-*.test.ts, run by tests/next-ts.t.sh (`npm run check`).
#
# The calls come from the bash tests of `jig init`, which left the checkout with the port: they are taken from
# tests/init.t.sh as it is at the baseline tag v0.51.2 (the bash oracle, ARCHITECTURE "The bash oracle is the rollback
# baseline"), put back into a private copy of the release copy for the recording, so a machine whose kept recording is
# gone can take it again. Only the calls of `jig init` are replayed (`--argv`): a test that runs `jig status` or `jig
# upgrade` after it keeps those in bash. tests/init.t.sh keeps the tests a replay cannot hold to the port
# (_PIT_UNREPLAYABLE); tests/manifest.t.sh, tests/section.t.sh and tests/adapters.t.sh stay whole, since `jig upgrade`,
# `jig status` and `jig doctor` still call the bash library they test.
#
# The shares are fixed by the baseline's test list, in file order, dealt out round by round; an unreplayable test stays
# in its share for the recording, so that no key of another share moves, and is left out of the replay only.
#
# The replay runs the port through a one-line wrapper that names Node by its full path, as tests/parity-verify-ts.t.sh
# does. Everything else is as in tests/parity-spec-ts.t.sh: each share is recorded once per key and kept
# (tests/lib/parity-cache.sh), recorded in the C locale, and judged against tests/parity/intended.tsv.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=lib/parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of `jig init` are taken from.
_PIT_BASELINE="v0.51.2:tests/init.t.sh"

# The tests the replay cannot hold to the port, kept in tests/init.t.sh: one name per line, each group behind a comment
# line that says why.
_PIT_UNREPLAYABLE="
# A stub \`ln\` that copies on PATH stands in for Git Bash: the port makes its links through the file system, not \`ln\`,
# so the stub does not reach it. next/ts/test/init-*.test.ts covers the refusal with the probe answering no.
test_init_link_mode_refuses_before_writing_when_symlinks_copy
# The call runs a project's installed copy of jig, or a framework copy's own dispatcher, with no --from: the source is
# the copy the dispatcher belongs to, which a port run from the checkout cannot stand in for.
test_init_via_installed_copy_without_from_dies
test_init_self_install_writes_dot_source
"

# The number of shares the tests are dealt into.
_PIT_SHARES=8

# _pit_baseline <file> — write the baseline's tests/init.t.sh to <file>, from the checkout's git.
_pit_baseline() {
  git -C "$(_nts_root)" cat-file blob "$_PIT_BASELINE" > "$1" 2> /dev/null
}

# _pit_names <file> — the tests of a tests/init.t.sh, one name per line, in file order.
_pit_names() {
  awk '/^test_[A-Za-z0-9_]*\(\)/ { name = $1; sub(/\(\).*/, "", name); print name }' "$1"
}

# _pit_unreplayable — the unreplayable tests, one name per line.
_pit_unreplayable() {
  printf '%s\n' "$_PIT_UNREPLAYABLE" | sed -e '/^$/d' -e '/^#/d'
}

# _pit_share <k> — the tests of share <k> (0-based), one `init::<test>` per line, the unreplayable ones included.
_pit_share() {
  _pit_baseline "$JIG_TEST_TMP/init.t.sh" || fail "cannot read $_PIT_BASELINE (is the tag fetched?)"
  _pit_names "$JIG_TEST_TMP/init.t.sh" \
    | awk -v k="$1" -v n="$_PIT_SHARES" '(NR - 1) % n == k { print "init::" $0 }'
}

# _pit_replayed <tests, one per line> — those the replay holds to the port: the list without the unreplayable ones.
_pit_replayed() {
  printf '%s\n' "$1" | grep -vxF -f <(_pit_unreplayable | sed 's/^/init::/') | sed '/^$/d' || true
}

# _pit_record <name> <tmp-root> <tests, one per line> <dir> — record those tests into <dir>, a nested run of a private
# copy of this release copy with the baseline's tests/init.t.sh put back. Returns 0 only for a complete, clean run.
_pit_record() {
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
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
    _pit_baseline "$own/src/tests/init.t.sh" || exit 1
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

# _pit_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_pit_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _pit_port <root> — the program the replay runs: a wrapper that starts the launcher with this Node, by full path.
_pit_port() {
  local wrapper="$JIG_TEST_TMP/jig-port"
  printf '#!/bin/sh\nexec %q %q "$@"\n' "$(command -v node)" "$1/scripts/jig-next-ts" > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _pit_parity <root> <intended> <replayed tests> — the parity check of the kept recording, its output and status in OUT
# and RC.
_pit_parity() {
  local root="$1" intended="$2" t only=()
  while IFS= read -r t; do
    if [ -n "$t" ]; then only+=("$t"); fi
  done <<EOT
$3
EOT
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --argv '^init( |$)' \
    --port "$(_pit_port "$root")" --name ts --intended "$intended" --report "$JIG_TEST_TMP/report" \
    "${only[@]}"
}

# _pit_check <name> <tests, one per line> — take the recording of those tests (kept under <name>), replay their calls of
# `jig init` on the TypeScript port, but the unreplayable tests'; every compared call must be equal or intended, with at
# least one compared.
_pit_check() {
  local name="$1" list="$2" root key recdir node tmproot intended blob replayed
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  [ -n "$list" ] || fail "no test selected"
  replayed=$(_pit_replayed "$list")
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/scripts/jig-next-ts"
  _nts_deps "$root/next/ts"
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PIT_BASELINE" 2> /dev/null) || fail "cannot read $_PIT_BASELINE (is the tag fetched?)"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  # The baseline's test file is not in the release copy, so its blob is a line of the key.
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob")
  pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pit_record "$name" "$tmproot" "$list"
  assert_file "$PCACHE_DIR/FORMAT"
  _pit_parity "$root" "$intended" "$replayed"
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "$name" "$key" "$JIG_TEST_TMP" _pit_record "$name" "$tmproot" "$list"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _pit_parity "$root" "$intended" "$replayed"
  fi
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_pit_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
}

test_ts_init_matches_the_recordings_of_init_share_1() {
  _pit_check init-share-1 "$(_pit_share 0)"
}

test_ts_init_matches_the_recordings_of_init_share_2() {
  _pit_check init-share-2 "$(_pit_share 1)"
}

test_ts_init_matches_the_recordings_of_init_share_3() {
  _pit_check init-share-3 "$(_pit_share 2)"
}

test_ts_init_matches_the_recordings_of_init_share_4() {
  _pit_check init-share-4 "$(_pit_share 3)"
}

test_ts_init_matches_the_recordings_of_init_share_5() {
  _pit_check init-share-5 "$(_pit_share 4)"
}

test_ts_init_matches_the_recordings_of_init_share_6() {
  _pit_check init-share-6 "$(_pit_share 5)"
}

test_ts_init_matches_the_recordings_of_init_share_7() {
  _pit_check init-share-7 "$(_pit_share 6)"
}

test_ts_init_matches_the_recordings_of_init_share_8() {
  _pit_check init-share-8 "$(_pit_share 7)"
}

# Every test of the baseline is in exactly one share; tests/init.t.sh keeps the unreplayable ones and no other test of
# the baseline.
test_ts_init_shares_cover_every_test_once() {
  local all shares k kept left
  _pit_baseline "$JIG_TEST_TMP/all.t.sh" || fail "cannot read $_PIT_BASELINE"
  all=$(_pit_names "$JIG_TEST_TMP/all.t.sh" | sort)
  [ "$(printf '%s\n' "$all" | wc -l | tr -d ' ')" -gt 80 ] || fail "only $(printf '%s\n' "$all" | wc -l) tests found in $_PIT_BASELINE"
  shares=""
  k=0
  while [ "$k" -lt "$_PIT_SHARES" ]; do
    shares="$shares$(_pit_share "$k")
"
    k=$((k + 1))
  done
  assert_eq "$all" "$(printf '%s' "$shares" | sed '/^$/d' | sed 's/^init:://' | sort)"
  kept=$(_pit_unreplayable | sort)
  left=$(_pit_names "$JIG_HOME/tests/init.t.sh" | grep -xF -f <(printf '%s\n' "$all") | sort || true)
  assert_eq "$kept" "$left" "tests/init.t.sh holds a test a share replays, or lost an unreplayable one"
}
