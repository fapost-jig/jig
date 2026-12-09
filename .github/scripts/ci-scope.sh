#!/usr/bin/env bash
# ci-scope.sh — decide how much of CI a change needs (ADR-0041 as amended).
# Run by the `scope` job of .github/workflows/ci.yml in the root of the
# checkout, with the commit the change is measured from: for a pull request the
# first parent of the merge commit CI checks out — its base branch as it is now,
# not where the branch started — or for a push the commit ci-green-base.sh
# names: the newest successful run on the branch in the pushed history.
#
# Prints one line, `full`, `selected` or `light`, and why:
#
#   - light: every changed path affects no test — the project map
#     (.ai/verify/shell.map, the one `jig verify` reads) decides it `-`, or
#     the map names no line for it and it is documentation (*.md, docs/,
#     .ai/knowledge/, .ai/specs/). CI then checks the knowledge only;
#   - selected: the change reaches some tests and the shell profile can name
#     them all (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches).
#     The line ends in the tests/run.sh filters; with CI_SCOPE_FILTERS set
#     they are also written to that file, one per line;
#   - full: anything else, and every case where the change cannot be measured —
#     no base, a base of zeros (a new branch), a base not in the history, a
#     failing diff, an empty change, a map that does not parse.
#
# The tests are named by the shell profile itself, through the explain
# protocol `jig verify --explain` uses (adr-20260925-verify-explain-plans),
# with the inputs `jig verify` gives it — but without `verify.full_run: ci`:
# locally that setting defers an ALL to CI, and CI is where it was deferred
# to. Any ALL is therefore `full`, and so is a plan this script cannot read.
# Some paths are `full` whatever the map and the profile say: anything under
# .github/, the test harness (tests/run.sh, tests/lib/), what decides the
# selection itself (the map, the shell profile, scripts/lib/verify.sh and
# profile.sh — a change there would otherwise choose its own tests and those
# of every pull request after it), and a change of JIG_VERSION, because a
# release is tested whole.
#
# A selection always includes CI_KNOWLEDGE_TEST, the check of this
# repository's own knowledge: a `full` run ran it, the `knowledge` job runs
# only on a light one, and a change to code can break a document's `paths`.
#
# Documentation for a path the map does not name is a subset of the shell
# profile's own rules: where the two disagree, this script runs more, never
# less. A path under .github/ is always full: a change to CI is checked by
# CI, whatever the map says for local runs.
#
# It lives under .github/ rather than scripts/ because `jig init` copies
# scripts/ into every project, and this is this repository's CI only.
#
# Usage: .github/scripts/ci-scope.sh <base-commit>
set -eu
set -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

MAP=".ai/verify/shell.map"
CI_PROFILE_DIR="$SCRIPT_DIR/../../profiles/shell"
CI_PROFILE="$CI_PROFILE_DIR/verify.sh"
CI_KNOWLEDGE_TEST="repo-knowledge::test_real_repository_knowledge_passes_with_no_failures"
# Temporary files, removed by the EXIT trap; script-global for that reason.
CI_SCOPE_TMP=""
CI_SCOPE_BASE=""

# --- copied from scripts/lib/verify.sh, verbatim -------------------------------
# The map is read as `jig verify` reads it. Nothing here sources scripts/lib:
# tests/ci-scope.t.sh holds each copy equal to verify.sh's while that library
# lives.

# _verify_map_check <map> — validate a project map before anything uses it.
# Prints `<line>: <reason>` for the first bad line and exits 1; exits 0 when
# every line is usable. A line is `<glob> <decision>...` where the decision is
# `-`, `ALL`, or one or more filters; `-` and `ALL` stand alone. Checked as a
# whole, not only the lines a run happens to match: a line that is wrong today
# narrows the wrong way the day a path starts matching it.
_verify_map_check() {
  local map="$1" line n=0 glob rest tok count special
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    # A map saved on Windows ends its lines in CR; the filter must not.
    line=${line//$'\r'/}
    line=${line%%#*}
    # Word splitting must not expand a glob against the working directory.
    set -f
    # shellcheck disable=SC2086
    set -- $line
    set +f
    [ $# -gt 0 ] || continue
    glob="$1"
    shift
    [ $# -gt 0 ] || { printf '%d: no decision for %s\n' "$n" "$glob"; return 1; }
    count=$#
    special=0
    for tok in "$@"; do
      case "$tok" in
        -|ALL) special=1 ;;
      esac
    done
    if [ "$special" = 1 ] && [ "$count" -gt 1 ]; then
      rest="$*"
      printf "%d: '-' and 'ALL' stand alone: %s\n" "$n" "$rest"
      return 1
    fi
  done < "$map"
  return 0
}

# _verify_map_apply <map> <files> — one `<path><TAB><decision>` line per path
# in <files>: the tokens of the first map line whose glob matches, or `?` when
# none does. Globs follow `detect`: `**` and `*` both match across `/`, and a
# glob is matched against the path string, never the filesystem. Run only on
# a map _verify_map_check accepted.
_verify_map_apply() {
  local map="$1" files="$2" path line glob decision found
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    found=0
    while IFS= read -r line || [ -n "$line" ]; do
      line=${line//$'\r'/}
      line=${line%%#*}
      # Word splitting must not expand a glob against the working directory.
      set -f
      # shellcheck disable=SC2086
      set -- $line
      set +f
      [ $# -gt 0 ] || continue
      glob=${1//\*\*/*}
      shift
      # shellcheck disable=SC2254
      case "$path" in
        $glob) decision="$*"; found=1; break ;;
      esac
    done < "$map"
    [ "$found" = 1 ] || decision='?'
    printf '%s\t%s\n' "$path" "$decision"
  done < "$files"
}

# _ci_checks <profile-dir> — the profile's own check table as `jig verify`
# hands it down with no layer over it (profiles_check_handdown of
# scripts/lib/profiles.sh), read from its profile.yaml: a `<role><TAB>listed
# <TAB>` row for each role of the first `checks: [...]` (one pair of double
# quotes off), then a `<role><TAB><field><TAB>
# <value>` row for each `checks.<role>.<field>:` line in file order, the value
# as written with its comment and outer blanks off. Nothing for a profile
# without such lines. tests/ci-scope.t.sh holds it equal to
# profiles_check_handdown for the shell profile while that library lives.
_ci_checks() {
  local file="$1/profile.yaml"
  [ -f "$file" ] || return 0
  awk '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    { sub(/\r$/, "") }
    /^checks:/ {
      if (seen++) next
      v = $0; sub(/^checks:/, "", v); sub(/#.*/, "", v); v = trim(v)
      if (v ~ /^\[.*\]$/) {
        v = substr(v, 2, length(v) - 2)
        n = split(v, items, ",")
        for (i = 1; i <= n; i++) { r = trim(items[i]); if (r ~ /^".*"$/) r = substr(r, 2, length(r) - 2); if (r != "") listed = listed r "\tlisted\t\n" }
      }
      next
    }
    match($0, /^checks\.[a-z0-9_-]+\.[a-z]+:/) {
      key = substr($0, 8, RLENGTH - 8); v = substr($0, RLENGTH + 1)
      sub(/#.*/, "", v)
      dot = index(key, ".")
      rows = rows substr(key, 1, dot - 1) "\t" substr(key, dot + 1) "\t" trim(v) "\n"
    }
    END { if (rows != "") printf "%s%s", listed, rows }
  ' "$file"
}

_scope() {
  printf '%s (%s)\n' "$1" "$2"
  exit 0
}

# _select <files> <mapped> <all> — the shell profile's plan for tests/run.sh,
# as filters one per line on stdout; status 1 when the plan is a full set,
# names no test, or cannot be read. <all> is a scratch file of main's (this
# runs in a subshell, where a registration for the EXIT trap would be lost).
# Runs in the root of the checkout, as `jig verify` runs a profile.
_select() {
  local files="$1" mapped="$2" all="$3" plan line l filters
  [ -f "$CI_PROFILE" ] || return 1
  # Every tracked file a changed function may be called from, decided by the
  # map as `jig verify` decides them (_verify_map_apply).
  { git ls-files -co --exclude-standard \
      | grep -v -e '^tests/' -e '^docs/' -e '\.mdx\{0,1\}$' || true; } > "$all.list"
  if [ -f "$MAP" ]; then
    _verify_map_apply "$MAP" "$all.list" > "$all"
  else
    : > "$all"
  fi
  # The profile's check table, handed down as `jig verify` hands it
  # (_ci_checks): without it the profile's checks cannot build their command
  # lines and the plan would name no test.
  _ci_checks "$CI_PROFILE_DIR" > "$all.checks" || return 1
  plan=$(JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed JIG_VERIFY_FILES="$files" \
    JIG_VERIFY_BASE="$CI_SCOPE_BASE" JIG_VERIFY_FULL_RUN=local \
    JIG_VERIFY_MAPPED="$mapped" JIG_VERIFY_MAPPED_ALL="$all" \
    JIG_VERIFY_CHECKS="$all.checks" \
    bash "$CI_PROFILE" 2>/dev/null) || return 1
  line=""
  while IFS= read -r l; do
    case "$l" in "PLAN shell: tests (tests/run.sh): "*) line=$l ;; esac
  done <<EOF
$plan
EOF
  case "$line" in
    "PLAN shell: tests (tests/run.sh): filtered (test filters: "*")") ;;
    *) return 1 ;;
  esac
  filters=${line#"PLAN shell: tests (tests/run.sh): filtered (test filters: "}
  filters=${filters%)}
  [ -n "$filters" ] || return 1
  # A filter is a test name or a prefix of one; anything else is a plan this
  # script does not understand.
  case "$filters" in *[!A-Za-z0-9_:,.-]*) return 1 ;; esac
  { printf '%s\n' "$filters" | tr ',' '\n'; printf '%s\n' "$CI_KNOWLEDGE_TEST"; } \
    | sed '/^$/d' | LC_ALL=C sort -u
}

# _version_changed <base> — whether the change sets another version: the
# version <base> and HEAD declare (scripts/VERSION, else version.sh) differ, or
# the JIG_VERSION line scripts/lib/version.sh repeats changes. Adding
# scripts/VERSION with the version the base already declared releases
# nothing. A version or a diff that cannot be read counts as a change: the
# answer is then `full`.
_version_changed() {
  local diff before now
  before=$(release_version_at . "$1")
  now=$(release_version_at . HEAD)
  if [ -z "$before" ] || [ -z "$now" ]; then
    diff=$(git diff "$1" HEAD -- scripts/VERSION 2>/dev/null) || return 0
    [ -z "$diff" ] || return 0
  elif [ "$before" != "$now" ]; then
    return 0
  fi
  diff=$(git diff "$1" HEAD -- scripts/lib/version.sh 2>/dev/null) || return 0
  case "$diff" in *$'\n'[-+]JIG_VERSION=*) return 0 ;; esac
  return 1
}

main() {
  local base="${1:-}" files mapped all path decision why="" filters
  [ $# -le 1 ] || { printf 'usage: ci-scope.sh <base-commit>\n' >&2; exit 2; }

  case "$base" in
    '') _scope full "no base commit" ;;
    *[!0]*) ;;
    *) _scope full "new branch, nothing to compare with" ;;
  esac
  git cat-file -e "$base^{commit}" 2>/dev/null || _scope full "base $base is not in the history"

  files=$(mktemp "${TMPDIR:-/tmp}/ci-scope-files.XXXXXX")
  mapped=$(mktemp "${TMPDIR:-/tmp}/ci-scope-mapped.XXXXXX")
  all=$(mktemp "${TMPDIR:-/tmp}/ci-scope-all.XXXXXX")
  CI_SCOPE_TMP="$files $mapped $all $all.list $all.checks"
  CI_SCOPE_BASE="$base"
  # shellcheck disable=SC2086 # a list of mktemp paths, split on purpose
  trap 'rm -f $CI_SCOPE_TMP' EXIT

  git diff --name-only "$base" HEAD > "$files" 2>/dev/null || _scope full "cannot diff $base"
  [ -s "$files" ] || _scope full "no changed files"

  if [ -f "$MAP" ]; then
    _verify_map_check "$MAP" > /dev/null 2>&1 || _scope full "$MAP does not parse"
    _verify_map_apply "$MAP" "$files" > "$mapped"
  else
    while IFS= read -r path; do
      printf '%s\t?\n' "$path"
    done < "$files" > "$mapped"
  fi

  while IFS="$(printf '\t')" read -r path decision; do
    [ -n "$path" ] || continue
    case "$path" in
      .github/*) _scope full "$path changes CI" ;;
      tests/run.sh | tests/lib/*) _scope full "$path changes the test harness" ;;
      .ai/verify/* | profiles/shell/* | scripts/lib/verify.sh | scripts/lib/profile.sh)
        _scope full "$path decides which tests run"
        ;;
    esac
    case "$decision" in
      -) continue ;;
      '?')
        case "$path" in
          *.md | docs/* | .ai/knowledge/* | .ai/specs/*) continue ;;
        esac
        [ -n "$why" ] || why="$path may affect tests"
        ;;
      *) [ -n "$why" ] || why="$path maps to $decision" ;;
    esac
  done < "$mapped"

  [ -n "$why" ] || _scope light "$(wc -l < "$files" | tr -d ' ') changed files affect no test"
  ! _version_changed "$base" || _scope full "JIG_VERSION changes; a release is tested whole"
  filters=$(_select "$files" "$mapped" "$all") || _scope full "$why"
  if [ -n "${CI_SCOPE_FILTERS:-}" ]; then
    printf '%s\n' "$filters" > "$CI_SCOPE_FILTERS"
  fi
  _scope selected "$why; tests: $(printf '%s\n' "$filters" | paste -sd' ' -)"
}

main "$@"
