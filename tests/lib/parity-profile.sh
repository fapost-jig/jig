# The parity check of a stock profile ported to TypeScript (next/ts/src/core/verify/profiles/<name>.ts): the calls the
# baseline's bash tests of that profile make are recorded and replayed on the module (conventions/parity.md). Sourced by
# tests/parity-profile-<name>-ts.t.sh, which names the profile and the tests that stay in bash; never run.
#
# A profile's bash tests run `bash "$JIG_HOME/profiles/<name>/verify.sh"` — or the installed copy, through a variable
# `_<NAME>_VERIFY` (`bash "$_PHP_VERIFY"`) — directly, not `jig`, so the recorder's hook in scripts/jig never sees them. The
# recording therefore takes the baseline's tests/profile-<name>.t.sh (v0.51.2, the bash oracle) into a private copy of the
# release copy and starts each such call through the recorder instead
# (`bash "$JIG_RECORDER" record "$JIG_HOME/profiles/<name>/verify.sh"`): the recorder runs any bash script as the call,
# and keeps it like a jig call. A profile call has no arguments, and every `jig` call a test makes besides (`jig init` to
# set the fixture up, `jig verify --profile <name>`) has some: the replay selects the calls without arguments only, and a
# test whose only calls are `jig` calls is one of the kept. The replay runs next/ts/tools/run-profile.ts, which builds the profile's input from the
# same JIG_VERIFY_* variables and files and runs the module, through a wrapper that names Node by its full path (a test
# cuts PATH down to a few tools).
#
# Every test of the baseline file either makes a call the replay compares, or is named in the profile's kept list and stays
# in the live tests/profile-<name>.t.sh; a replayed test is gone from the live file.
# shellcheck shell=bash

# shellcheck source=next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"
# shellcheck source=parity-cache.sh
. "$JIG_HOME/tests/lib/parity-cache.sh"

# The baseline the bash tests of a profile are taken from.
_PPR_TAG="v0.51.2"

# How a baseline test file is made to record its profile calls; a line of the key, so a change records again.
_PPR_TRANSFORM_VERSION=3

# _ppr_baseline <name> <file> [<stem>] — write the baseline's tests/<stem>.t.sh (default profile-<name>) to <file>, with
# each `bash "$JIG_HOME/profiles/<name>/verify.sh"` and each `bash "$_<NAME>_VERIFY"` started through the recorder, and
# each file a test names with `_run_out .<suffix>` (a JIG_VERIFY_FILES list: tests/profile-go.t.sh) made inside the test's
# directory instead of beside it: the recorder keeps the tree of the test's directory, and a replay finds only what is in it.
_ppr_baseline() {
  local var
  var="_$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')_VERIFY"
  # The last program is literal: $(...) and $JIG_TEST_TMP are words of the test file it rewrites.
  # shellcheck disable=SC2016
  git -C "$(_nts_root)" cat-file blob "$_PPR_TAG:tests/${3:-profile-$1}.t.sh" 2> /dev/null \
    | sed -e "s#bash \"\\\$JIG_HOME/profiles/$1/verify.sh\"#bash \"\${JIG_RECORDER:?}\" record \"\$JIG_HOME/profiles/$1/verify.sh\"#g" \
      -e "s#bash \"\\\$$var\"#bash \"\${JIG_RECORDER:?}\" record \"\$$var\"#g" \
      -e 's#\$(_run_out \(\.[a-z]*\))#"$JIG_TEST_TMP/run-out\1"#g' > "$2"
}

# _ppr_replayed <dir> — the tests under the recording's <dir> (calls/profile-<name>) that made a profile call: a call
# without arguments.
_ppr_replayed() {
  local c
  find "$1" -mindepth 2 -maxdepth 2 -type d 2> /dev/null | while IFS= read -r c; do
    if [ ! -s "$c/argv" ]; then
      c=${c%/*}
      printf '%s\n' "${c##*/}"
    fi
  done | sort -u
}

# _ppr_names <file> — every test of a test file, in file order.
_ppr_names() {
  sed -n 's/^\(test_[A-Za-z0-9_]*\)().*/\1/p' "$1"
}

# _ppr_record <name> <tmp-root> <list> <stem> <dir> — record the profile's baseline tests into <dir>, a nested run of a
# private copy of this release copy with the transformed baseline file tests/<stem>.t.sh put back. 0 only for a complete,
# clean run.
_ppr_record() {
  local name="$1" tmproot="$2" list="$3" stem="$4" dir="$5" t args=() rc=0 own
  while IFS= read -r t; do
    if [ -n "$t" ]; then args+=("$t"); fi
  done <<EOT
$list
EOT
  own=$(mktemp -d "$tmproot/jig-parity.profile-$name.XXXXXX") || return 1
  (
    export TMPDIR="$own"
    unset JIG_RECORD JIG_RECORD_DIR JIG_RECORD_TEST JIG_RECORD_ROOT JIG_RECORD_BASE_ENV \
      JIG_RECORDING JIG_RECORDER JIG_TEST_SHARD JIG_TEST_SKIP JIG_TEST_REPORT JIG_TEST_DURATIONS
    mkdir "$own/src" || exit 1
    (cd "$JIG_HOME" && tar -cf - .) | (cd "$own/src" && tar -xf -) || exit 1
    _ppr_baseline "$name" "$own/src/tests/$stem.t.sh" "$stem" || exit 1
    cd "$own/src" || exit 1
    export LC_ALL=C
    JIG_TEST_JOBS=1 JIG_RECORD="$dir" "$own/src/tests/run.sh" "${args[@]}"
  ) > "$JIG_TEST_TMP/record.log" 2>&1 || rc=$?
  case "$own" in
    "$tmproot"/jig-parity.profile-"$name".*) rm -rf "$own" ;;
  esac
  [ "$rc" -eq 0 ] && grep -q ' 0 failed, .* 0 not completed$' "$JIG_TEST_TMP/record.log" \
    && ! grep -q '^0 passed,' "$JIG_TEST_TMP/record.log"
}

# _ppr_port <root> <name> — the program the replay runs: the module's entry started by this Node, by full path.
_ppr_port() {
  local wrapper="$JIG_TEST_TMP/jig-profile-port"
  printf '#!/bin/sh\nexec %q --no-warnings %q %q "$@"\n' "$(command -v node)" "$1/next/ts/tools/run-profile.ts" "$2" > "$wrapper"
  chmod +x "$wrapper"
  printf '%s\n' "$wrapper"
}

# _ppr_report_diffs <report-dir> — the first lines of each view that differs, for the failure message.
_ppr_report_diffs() {
  local f
  [ -d "$1" ] || return 0
  find "$1" -name '*.diff' -not -path '*/replay/*' | sort | head -20 | while IFS= read -r f; do
    printf '=== %s\n' "${f#"$1"/}"
    head -n 30 "$f"
  done
}

# _ppr_parity <root> <name> <intended> <stem> — the parity check of the kept recording, its output and status in OUT and RC.
# Only the calls with no argument, the profile's, are replayed: a baseline file records the `jig` calls of its tests too
# (`jig init`, `jig verify`; tests/verify.t.sh for shell).
_ppr_parity() {
  run bash "$JIG_HOME/tests/lib/parity.sh" check --recordings "$PCACHE_DIR" --port "$(_ppr_port "$1" "$2")" --name ts \
    --intended "$3" --report "$JIG_TEST_TMP/report" --argv '^$' "$4::"
}

# parity_profile_check <name> <kept> [<stem> <live> <tests>] — record the baseline's tests of profile <name> (kept per
# machine by a key) and replay every call they make on the module; each must be equal or intended. <kept> names, one per
# line, the tests that make no profile call and stay in the live tests/profile-<name>.t.sh; every other test must have made
# a call, and none of them may be left in the live file. A profile whose tests live in another command's file (shell, in
# tests/verify.t.sh) names that file's stem, the live file they were left in, and the tests, one per line, that call the
# profile: only those are recorded, and each must have made a call.
parity_profile_check() {
  local name="$1" kept="$2" stem="${3:-profile-$1}" live="${4:-tests/profile-$1.t.sh}" chosen="${5:-}" root key recdir node tmproot intended blob all list replayed t
  intended="$JIG_HOME/tests/parity/intended.tsv"
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      intended="$JIG_TEST_TMP/intended.tsv"
      cat "$JIG_HOME/tests/parity/intended.tsv" "$JIG_HOME/tests/parity/intended-windows.tsv" > "$intended"
      ;;
  esac
  _nts_need_node
  root=$(_nts_root)
  assert_file "$root/next/ts/tools/run-profile.ts"
  _nts_deps "$root/next/ts"
  _ppr_baseline "$name" "$JIG_TEST_TMP/baseline.t.sh" "$stem" || fail "cannot read $_PPR_TAG:tests/$stem.t.sh (is the tag fetched?)"
  all=$(_ppr_names "$JIG_TEST_TMP/baseline.t.sh")
  [ -n "$all" ] || fail "no test found in $_PPR_TAG:tests/$stem.t.sh"
  if [ -n "$chosen" ]; then
    while IFS= read -r t; do
      [ -n "$t" ] || continue
      grep -qx "$t" <<< "$all" || fail "$t is not a test of $_PPR_TAG:tests/$stem.t.sh"
    done <<< "$chosen"
    all=$(printf '%s\n' "$chosen" | sed '/^$/d')
  fi
  list=$(printf '%s\n' "$all" | sed "s/^/$stem::/")
  recdir="$root/tests/parity/recordings"
  node=$(node --version)
  blob=$(git -C "$root" rev-parse "$_PPR_TAG:tests/$stem.t.sh" 2> /dev/null) || fail "cannot read the baseline blob"
  tmproot=$(dirname "$(dirname "$JIG_TEST_TMP")")
  key=$(pcache_key "$JIG_HOME" "$tmproot" "$list" "node=$node" "baseline=$blob" "transform=$_PPR_TRANSFORM_VERSION")
  pcache_take "$recdir" "profile-$name" "$key" "$JIG_TEST_TMP" _ppr_record "$name" "$tmproot" "$list" "$stem"
  assert_file "$PCACHE_DIR/FORMAT"
  _ppr_parity "$root" "$name" "$intended" "$stem"
  # A kept recording whose world a replay finds taken is recorded once more, as tests/parity-verify-ts.t.sh does.
  if [ "$PCACHE_STATE" = hit ] && printf '%s\n' "$OUT" | grep -q 'path taken'; then
    rm -rf "${PCACHE_DIR:?}"
    pcache_release
    pcache_take "$recdir" "profile-$name" "$key" "$JIG_TEST_TMP" _ppr_record "$name" "$tmproot" "$list" "$stem"
    assert_file "$PCACHE_DIR/FORMAT"
    rm -rf "$JIG_TEST_TMP/report"
    _ppr_parity "$root" "$name" "$intended" "$stem"
  fi
  replayed=$(_ppr_replayed "$PCACHE_DIR/calls/$stem")
  pcache_release
  assert_eq 0 "$RC" "the parity check failed: $(printf '%s\n' "$OUT" | grep -v '^ok' | tail -40)
$(_ppr_report_diffs "$JIG_TEST_TMP/report")"
  assert_contains "$OUT" " 0 differ, "
  assert_contains "$OUT" " 0 errors; 0 stale entries"
  # Each test of the baseline is replayed or kept, never both.
  assert_eq "$(printf '%s\n' "$all" | sort)" "$(printf '%s\n%s\n' "$replayed" "$kept" | sed '/^$/d' | sort)" \
    "every baseline test must make a replayed call or be named as kept"
  # A replayed test is gone from the live file.
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    if grep -q "^$t()" "$JIG_HOME/$live" 2> /dev/null; then fail "$t is replayed but still in $live"; fi
  done <<EOT
$replayed
EOT
}
