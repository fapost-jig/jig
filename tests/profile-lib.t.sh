# Tests for scripts/lib/profile.sh, the shared library every language
# profile sources (adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify; profiles-scope-and-languages
# design.md D3). Tested directly, one function at a time, without any
# installed project or profile: a bare `bash -c` sources the library exactly
# the way a profile's verify.sh does
# (`. "$(dirname "$0")/../../scripts/lib/profile.sh"`), and each test drives
# one function's contract in isolation.
# shellcheck shell=bash
# Every `_lib_run` call below intentionally passes a single-quoted script
# containing $VAR references meant to expand inside the harness's inner
# `bash -c`, not at this call site (same pattern as profiles_harness in
# tests/profiles.t.sh).
# shellcheck disable=SC2016

# _lib_run <script> — run <script> after sourcing the library, in its own
# subshell (same shape as profiles_harness in tests/profiles.t.sh:
# `run bash -c '...'"$1"`). The caller exports whatever JIG_VERIFY_* the
# library reads *before* this runs, never embeds them in <script>, so a
# snippet stays a plain function-call sequence.
_lib_run() {
  run bash -c '. "$JIG_HOME/scripts/lib/profile.sh"; '"$1"
}

# _lib_file <path>... — a changed-file list, one per line, written beside the
# test's own directory (never inside it, so it never shows up in a
# `git status` a test asserts on — same reason _run_out in
# tests/lib/assert.sh lives beside $JIG_TEST_TMP, not inside it). Prints the
# file's path.
_lib_file() {
  local f="${JIG_TEST_TMP}.libfiles" p
  : > "$f"
  for p in "$@"; do printf '%s\n' "$p" >> "$f"; done
  printf '%s\n' "$f"
}

# _lib_map <line>... — a JIG_VERIFY_MAPPED file; each <line> is
# "<path><TAB><decision>" (build it with $'...' so the tab is real, e.g.
# $'a.py\tfilterA'). Prints the file's path.
_lib_map() {
  local f="${JIG_TEST_TMP}.libmap" l
  : > "$f"
  for l in "$@"; do printf '%s\n' "$l" >> "$f"; done
  printf '%s\n' "$f"
}

# --- jp_begin / jp_scoped ----------------------------------------------------

test_profile_lib_jp_begin_unscoped_by_default() {
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; if jp_scoped; then echo SCOPED_YES; else echo SCOPED_NO; fi'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "SCOPED_NO"
}

test_profile_lib_jp_begin_scoped_when_scope_changed_and_files_file_exists() {
  local files
  files=$(_lib_file "a.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; if jp_scoped; then echo SCOPED_YES; else echo SCOPED_NO; fi'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC"
  assert_contains "$OUT" "SCOPED_YES"
}

test_profile_lib_jp_begin_unscoped_when_files_file_is_missing() {
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="${JIG_TEST_TMP}.does-not-exist"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; if jp_scoped; then echo SCOPED_YES; else echo SCOPED_NO; fi'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_contains "$OUT" "SCOPED_NO"
}

test_profile_lib_jp_begin_unscoped_when_scope_is_not_changed() {
  local files
  files=$(_lib_file "a.py")
  JIG_VERIFY_SCOPE=full
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; if jp_scoped; then echo SCOPED_YES; else echo SCOPED_NO; fi'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_contains "$OUT" "SCOPED_NO"
}

# --- jp_changed ---------------------------------------------------------------

test_profile_lib_jp_changed_no_extension_lists_existing_changed_files() {
  : > a.py
  : > b.txt
  local files
  files=$(_lib_file "a.py" "b.txt" "missing.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC"
  assert_contains "$OUT" "a.py"
  assert_contains "$OUT" "b.txt"
  assert_not_contains "$OUT" "missing.py"
}

test_profile_lib_jp_changed_filters_by_extension() {
  : > a.py
  : > b.txt
  local files
  files=$(_lib_file "a.py" "b.txt")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed py'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_contains "$OUT" "a.py"
  assert_not_contains "$OUT" "b.txt"
}

test_profile_lib_jp_changed_skips_deleted_files() {
  : > a.py
  local files
  files=$(_lib_file "a.py" "gone.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_contains "$OUT" "a.py"
  assert_not_contains "$OUT" "gone.py"
}

test_profile_lib_jp_changed_unscoped_prints_nothing() {
  : > a.py
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

# --- jp_changed_any -----------------------------------------------------------

test_profile_lib_jp_changed_any_matches_a_deleted_path() {
  local files
  files=$(_lib_file "deleted.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed_any "*.py"'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC"
}

test_profile_lib_jp_changed_any_returns_1_without_a_match() {
  local files
  files=$(_lib_file "a.txt")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed_any "*.py"'
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 1 "$RC"
}

test_profile_lib_jp_changed_any_unscoped_returns_1() {
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run 'jp_begin test; jp_changed_any "*"'
  assert_eq 1 "$RC"
}

# --- jp_decide -----------------------------------------------------------------

test_profile_lib_jp_decide_no_map_uses_builtin_fn_for_every_path() {
  local files
  files=$(_lib_file "a.py" "b.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    _t_fn() { printf "seen-%s\n" "$1"; }
    jp_begin test
    jp_decide _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC"
  assert_eq "$(printf 'seen-a.py\nseen-b.py')" "$OUT"
}

test_profile_lib_jp_decide_unscoped_prints_nothing() {
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    _t_fn() { printf "seen-%s\n" "$1"; }
    jp_begin test
    jp_decide _t_fn
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

# Per-path map decisions win over the builtin; `?` falls back to it; `-`
# excludes the path entirely (ADR-0041 map protocol).
test_profile_lib_jp_decide_map_per_path_and_question_mark_falls_back_to_builtin() {
  local files map
  files=$(_lib_file "a.py" "b.py" "c.py")
  map=$(_lib_map $'a.py\tfilterA' $'b.py\t?' $'c.py\t-')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { printf "builtin-%s\n" "$1"; }
    jp_begin test
    jp_decide _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "$(printf 'builtin-b.py\nfilterA')" "$OUT"
}

# Splitting a map row starts no process. A subshell costs 12-19 ms under Git
# Bash, and `IFS="$(printf '\t')"` in the loop's condition started one per row.
test_profile_lib_jp_decide_reads_a_map_row_without_a_subshell() {
  local files map log="${JIG_TEST_TMP}.tabcalls"
  files=$(_lib_file "a.py" "b.py" "c.py")
  map=$(_lib_map $'a.py\t?' $'b.py\t?' $'c.py\t?')
  : > "$log"
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    printf() {
      if [ "$1" = "\t" ]; then echo tab >> "'"$log"'"; fi
      builtin printf "$@"
    }
    _t_fn() { echo "t-$1"; }
    jp_begin test
    jp_decide _t_fn
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq 0 "$RC" "$OUT"
  assert_eq "$(printf 't-a.py\nt-b.py\nt-c.py')" "$OUT"
  assert_eq "" "$(cat "$log")" "a subshell was started to name the tab"
}

test_profile_lib_jp_decide_all_wins_over_every_other_decision() {
  local files map
  files=$(_lib_file "a.py" "b.py")
  map=$(_lib_map $'a.py\t-' $'b.py\tALL')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { printf "x-%s\n" "$1"; }
    jp_begin test
    jp_decide _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "ALL" "$OUT"
}

test_profile_lib_jp_decide_dedups_repeated_filters() {
  local files map
  files=$(_lib_file "a.py" "b.py")
  map=$(_lib_map $'a.py\tsame::' $'b.py\tsame::')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { :; }
    jp_begin test
    jp_decide _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "same::" "$OUT"
}

# A map decision is a hand-edited string: `for tok in $decision` must not
# pathname-expand it against files that happen to sit in the project root
# (same bug class as the shell profile's own map-decision test).
test_profile_lib_jp_decide_glob_token_in_map_is_not_expanded_against_files() {
  : > a1
  : > a2
  local files map
  files=$(_lib_file "trigger.py")
  map=$(_lib_map $'trigger.py\ta*')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { :; }
    jp_begin test
    jp_decide _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "a*" "$OUT"
}

# --- jp_path_matches --------------------------------------------------------
# Regression coverage for the bug this function was extracted to fix: a
# profile's own always-ALL glob list (e.g. "config/*") used to be split with
# `for g in $LIST` and pathname expansion left on, so a glob word was
# silently replaced by whatever it expanded to against the files that
# happen to sit on disk — never the pattern the profile author wrote. A
# sibling file matching the pattern made the expansion "succeed" (to that
# sibling alone), which then failed to match the actually-changed path,
# including a path that no longer exists (deleted) or one nested deeper
# than the glob's expansion would ever reach. jp_path_matches now splits
# the list with `set -f`, so the comparison is always against the literal
# pattern, regardless of what is on disk.

test_profile_lib_jp_path_matches_deleted_path_not_masked_by_sibling_on_disk() {
  mkdir -p config
  : > config/database.php
  # config/app.php is never created: the changed path was deleted. Old bug:
  # `config/*` expanded to "config/database.php" (the only sibling on disk)
  # before being compared, so a deleted file could never match its own
  # always-ALL glob.
  _lib_run 'jp_path_matches "config/app.php" "composer.json config/*"'
  assert_eq 0 "$RC"
}

test_profile_lib_jp_path_matches_nested_path_not_masked_by_sibling_on_disk() {
  mkdir -p config
  : > config/app.php
  # Old bug: `config/*` expanded via real pathname globbing, which does not
  # cross `/`, so it only ever matched config/app.php (a direct child) —
  # never a path nested one level deeper, regardless of the case pattern's
  # own `*`-crosses-`/` semantics (jp_changed_any's own doc comment).
  _lib_run 'jp_path_matches "config/nested/extra.php" "config/*"'
  assert_eq 0 "$RC"
}

test_profile_lib_jp_path_matches_no_match_returns_1() {
  mkdir -p config
  : > config/app.php
  _lib_run 'jp_path_matches "src/App.php" "config/*"'
  assert_eq 1 "$RC"
}

# --- jp_first_missing -----------------------------------------------------------

test_profile_lib_jp_first_missing_returns_1_when_everything_exists() {
  : > a.txt
  : > b.txt
  _lib_run 'jp_first_missing a.txt b.txt'
  assert_eq 1 "$RC"
  assert_eq "" "$OUT"
}

test_profile_lib_jp_first_missing_reports_the_first_gap() {
  : > a.txt
  _lib_run 'jp_first_missing a.txt gone.txt also-gone.txt'
  assert_eq 0 "$RC"
  assert_eq "gone.txt" "$OUT"
}

# --- jp_files --------------------------------------------------------------------

test_profile_lib_jp_files_inside_git_excludes_ignored_files() {
  fixture_repo
  printf 'tracked\n' > tracked.txt
  git add tracked.txt
  git commit -q -m "add tracked"
  printf 'untracked\n' > untracked.txt
  printf 'ignored.txt\n' >> .gitignore
  printf 'ignored\n' > ignored.txt
  _lib_run 'jp_files'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "tracked.txt"
  assert_contains "$OUT" "untracked.txt"
  assert_not_contains "$OUT" "ignored.txt"
}

# One git per call: a profile that looks for tests by name calls jp_files once
# per changed source, and a program costs 50-100 ms on Windows.
test_profile_lib_jp_files_inside_git_starts_git_once() {
  local log="${JIG_TEST_TMP}.gitcalls"
  fixture_repo
  printf 'x\n' > plain.py
  : > "$log"
  _lib_run '
    git() { echo "$*" >> "'"$log"'"; command git "$@"; }
    jp_files
  '
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "plain.py"
  assert_eq "ls-files -co --exclude-standard" "$(cat "$log")"
}

# git lists a tracked file that is gone from the disk. The last one of the list
# used to end a caller under `set -e`.
test_profile_lib_jp_files_last_file_gone_from_the_disk_does_not_end_the_caller() {
  fixture_repo
  printf 'x\n' > a.py
  printf 'x\n' > zz-last.py
  git add a.py zz-last.py
  rm zz-last.py
  _lib_run '
    set -eu
    set -o pipefail
    jp_files
    echo reached-the-next-line
  '
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "a.py"
  assert_not_contains "$OUT" "zz-last.py"
  assert_contains "$OUT" "reached-the-next-line"
}

# A listing that failed inside a repository is no files: a walk of the disk
# would name what git ignores.
test_profile_lib_jp_files_failed_listing_inside_git_is_empty() {
  fixture_repo
  printf 'ignored.txt\n' > .gitignore
  printf 'ignored\n' > ignored.txt
  printf 'junk\n' > .git/index
  _lib_run 'jp_files'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "" "$OUT"
}

# A reader that stops early kills the loop that writes, never jp_files itself,
# so under pipefail a match still reads as a match. The loop runs in a subshell
# for this; git is a stand-in whose list is far longer than a pipe buffer.
test_profile_lib_jp_files_a_reader_that_stops_early_is_not_a_failure() {
  local list="${JIG_TEST_TMP}.longlist" i=0
  fixture_repo
  : > a-file-with-a-long-name-that-fills-the-pipe-buffer-quickly.txt
  : > "$list"
  while [ "$i" -lt 3000 ]; do
    printf 'a-file-with-a-long-name-that-fills-the-pipe-buffer-quickly.txt\n' >> "$list"
    i=$((i + 1))
  done
  _lib_run '
    set -eu
    set -o pipefail
    git() { if [ "$1" = ls-files ]; then cat "'"$list"'"; else command git "$@"; fi; }
    if jp_files 2>/dev/null | grep -q "^a-file"; then echo FOUND; else echo MISSED; fi
  '
  assert_eq 0 "$RC" "$OUT"
  assert_eq "FOUND" "$OUT"
}

test_profile_lib_jp_files_outside_git_prunes_dependency_dirs() {
  mkdir -p .venv/lib node_modules/pkg
  printf 'x\n' > .venv/lib/inside.py
  printf 'y\n' > node_modules/pkg/inside.js
  printf 'z\n' > plain.py
  _lib_run 'jp_files'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "plain.py"
  assert_not_contains "$OUT" ".venv/lib/inside.py"
  assert_not_contains "$OUT" "node_modules/pkg/inside.js"
}

# --- jp_version --------------------------------------------------------------------

test_profile_lib_jp_version_unknown_when_tool_fails_silently() {
  cat > failing-tool <<'EOF'
#!/usr/bin/env bash
exit 1
EOF
  chmod +x failing-tool
  _lib_run 'jp_version ./failing-tool --version'
  assert_eq 0 "$RC"
  assert_eq "unknown" "$OUT"
}

test_profile_lib_jp_version_unknown_when_tool_does_not_exist() {
  _lib_run 'jp_version ./does-not-exist --version'
  assert_eq 0 "$RC"
  assert_eq "unknown" "$OUT"
}

test_profile_lib_jp_version_prints_only_the_first_line() {
  cat > tool-with-version <<'EOF'
#!/usr/bin/env bash
printf 'mytool 1.2.3\nextra line\n'
EOF
  chmod +x tool-with-version
  _lib_run 'jp_version ./tool-with-version --version'
  assert_eq 0 "$RC"
  assert_eq "mytool 1.2.3" "$OUT"
}

# --- jp_end ------------------------------------------------------------------------

test_profile_lib_jp_end_exits_2_when_nothing_ran() {
  _lib_run 'jp_begin test; jp_end'
  assert_eq 2 "$RC"
}

test_profile_lib_jp_end_exits_0_after_only_passes() {
  _lib_run 'jp_begin test; jp_pass foo >/dev/null; jp_end'
  assert_eq 0 "$RC"
}

test_profile_lib_jp_end_exits_1_after_a_failure() {
  _lib_run 'jp_begin test; jp_pass foo >/dev/null; jp_fail bar >/dev/null; jp_end'
  assert_eq 1 "$RC"
}

# --- jp_decide_cause -----------------------------------------------------------
# The path a profile names when it has to run everything. "changed paths
# require the full set" named nothing, so a person could not tell their
# package.json from a class no test happens to be named after.

test_profile_lib_jp_decide_cause_names_the_first_path_answered_all() {
  local files
  files=$(_lib_file "a.py" "b.py" "c.py" "d.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  # Under the same options a profile sets, and with more than one ALL, so a
  # reader that stopped early would leave the writer with SIGPIPE and
  # pipefail would read that as a failure (conventions/shell.md).
  _lib_run '
    set -eu
    set -o pipefail
    _t_fn() { case "$1" in b.py|c.py|d.py) printf "ALL\n" ;; *) printf "t-%s\n" "$1" ;; esac; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC" "$OUT"
  assert_eq "b.py" "$OUT"
}

test_profile_lib_jp_decide_cause_is_empty_when_nothing_forces_the_full_set() {
  local files
  files=$(_lib_file "a.py" "b.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    set -eu
    set -o pipefail
    _t_fn() { printf "t-%s\n" "$1"; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC" "$OUT"
  assert_eq "" "$OUT"
}

# A project's own map saying ALL is a line its author wrote; attributing it to
# a rule of the profile's would be a wrong explanation, so nothing is named.
test_profile_lib_jp_decide_cause_does_not_name_a_path_the_map_widened() {
  local files map
  files=$(_lib_file "a.py")
  map=$(_lib_map $'a.py\tALL')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { printf "t-%s\n" "$1"; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "" "$OUT"
}

# `?` hands the path back to the builtin, so a builtin ALL there is named.
test_profile_lib_jp_decide_cause_names_a_question_mark_path_the_builtin_widened() {
  local files map
  files=$(_lib_file "a.py" "b.py")
  map=$(_lib_map $'a.py\t-' $'b.py\t?')
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    _t_fn() { case "$1" in b.py) printf "ALL\n" ;; *) printf "t-%s\n" "$1" ;; esac; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq "b.py" "$OUT"
}

test_profile_lib_jp_decide_cause_unscoped_prints_nothing() {
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    _t_fn() { printf "ALL\n"; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

# --- jp_plan_selection's reason ------------------------------------------------

test_profile_lib_jp_plan_selection_uses_the_reason_it_is_given_for_all() {
  local files
  files=$(_lib_file "a.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    jp_begin test
    jp_plan_selection mycheck ALL "test files" "a.py can affect any test"
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq "PLAN test: mycheck: full (a.py can affect any test)" "$OUT"
}

# The argument is optional so that the ten profiles calling this with three
# arguments keep the wording they had.
test_profile_lib_jp_plan_selection_without_a_reason_keeps_the_old_wording() {
  local files
  files=$(_lib_file "a.py")
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    jp_begin test
    jp_plan_selection mycheck ALL "test files"
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq "PLAN test: mycheck: full (changed paths require the full set)" "$OUT"
}

# A change that touches thousands of files — a formatting sweep, a vendored
# directory — with a rule that answers ALL for each of them. The answer is the
# first path, so the rule is asked once and the profile goes on to its next
# line. It used to be asked for all 1200 paths, a subshell each, and the list of
# them was longer than a pipe buffer: a reader that stopped early left the
# writer with SIGPIPE, which pipefail reads as a failure
# (conventions/shell.md). The count is what keeps that list from coming back.
test_profile_lib_jp_decide_cause_asks_the_rule_only_until_the_first_all() {
  local files i log="${JIG_TEST_TMP}.rulecalls"
  files="${JIG_TEST_TMP}.libfiles-long"
  : > "$files"
  : > "$log"
  i=0
  while [ "$i" -lt 1200 ]; do
    printf 'src/a/deliberately/long/directory/path/that/pads/each/line/well/past/a/few/bytes/module_%04d.py\n' \
      "$i" >> "$files"
    i=$((i + 1))
  done
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  _lib_run '
    set -eu
    set -o pipefail
    _t_fn() { echo "$1" >> "'"$log"'"; printf "ALL\n"; }
    jp_begin test
    jp_decide_cause _t_fn
    printf "reached-the-next-line\n"
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC" "$OUT"
  assert_eq "$(printf '%s\nreached-the-next-line' "src/a/deliberately/long/directory/path/that/pads/each/line/well/past/a/few/bytes/module_0000.py")" "$OUT"
  assert_eq "src/a/deliberately/long/directory/path/that/pads/each/line/well/past/a/few/bytes/module_0000.py" "$(cat "$log")"
}

# The same stop on the other branch: `?` rows of a map.
test_profile_lib_jp_decide_cause_with_a_map_stops_at_the_first_all() {
  local files map log="${JIG_TEST_TMP}.rulecalls-map"
  files=$(_lib_file "a.py" "b.py" "c.py")
  map=$(_lib_map $'a.py\t-' $'b.py\t?' $'c.py\t?')
  : > "$log"
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$files"
  JIG_VERIFY_MAPPED="$map"
  export JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  _lib_run '
    set -eu
    set -o pipefail
    _t_fn() { echo "$1" >> "'"$log"'"; printf "ALL\n"; }
    jp_begin test
    jp_decide_cause _t_fn
  '
  unset JIG_VERIFY_SCOPE JIG_VERIFY_FILES JIG_VERIFY_MAPPED
  assert_eq 0 "$RC" "$OUT"
  assert_eq "b.py" "$OUT"
  assert_eq "b.py" "$(cat "$log")"
}

# --- jp_check_cmd --------------------------------------------------------------

# _lib_checks <row>... — a JIG_VERIFY_CHECKS file and the variable pointing at
# it; each <row> is "<role> <field> <value>" with a blank between role and
# field, and between field and value (the value may hold blanks and glob
# characters; `-` stands for no value). Rows are written TAB-separated, the
# way `jig verify` writes them.
_lib_checks() {
  local f="${JIG_TEST_TMP}.libchecks" row role field value
  : > "$f"
  for row in "$@"; do
    role=${row%% *}
    row=${row#* }
    field=${row%% *}
    value=${row#"$field"}
    value=${value# }
    [ "$value" != "-" ] || value=""
    printf '%s\t%s\t%s\n' "$role" "$field" "$value" >> "$f"
  done
  JIG_VERIFY_CHECKS="$f"
  export JIG_VERIFY_CHECKS
}

# _lib_cmd <script> — run <script> with JP_CMD printed one argument per line,
# between `[` and `]` so an argument with blanks is plain to see.
_lib_cmd() {
  _lib_run 'set -euo pipefail; jp_begin t; '"$1"'; for a in ${JP_CMD[@]+"${JP_CMD[@]}"}; do printf "[%s]\n" "$a"; done'
}

test_profile_lib_jp_check_cmd_full_uses_the_default_command_and_no_arguments() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests listed -"
  _lib_cmd 'jp_check_cmd tests "x" full phpunit --colors'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[phpunit]
[--colors]" "$OUT"
}

test_profile_lib_jp_check_cmd_the_table_command_replaces_the_default() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests command composer" "tests full validate --strict"
  _lib_cmd 'jp_check_cmd tests "x" full phpunit'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[composer]
[validate]
[--strict]" "$OUT"
}

test_profile_lib_jp_check_cmd_narrowed_selection_goes_at_the_end() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "static listed -" "static narrowed analyse --no-progress {selection}"
  _lib_cmd 'jp_check_cmd static "x" narrowed phpstan -- a.php b.php'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[phpstan]
[analyse]
[--no-progress]
[a.php]
[b.php]" "$OUT"
}

test_profile_lib_jp_check_cmd_narrowed_selection_goes_in_the_middle() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "lint narrowed clippy --all-targets {selection} -- -D warnings"
  _lib_cmd 'jp_check_cmd lint "x" narrowed cargo -- -p one -p two'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[cargo]
[clippy]
[--all-targets]
[-p]
[one]
[-p]
[two]
[--]
[-D]
[warnings]" "$OUT"
}

test_profile_lib_jp_check_cmd_narrowed_selection_goes_before_the_goal() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests narrowed {selection} test"
  _lib_cmd 'jp_check_cmd tests "x" narrowed mvn -- -pl a,b -am'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[mvn]
[-pl]
[a,b]
[-am]
[test]" "$OUT"
}

test_profile_lib_jp_check_cmd_narrowed_selection_can_replace_the_full_target() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "static full vet ./..." "static narrowed vet {selection}"
  _lib_cmd 'jp_check_cmd static "x" narrowed go -- ./a ./b'
  assert_eq "[go]
[vet]
[./a]
[./b]" "$OUT"
  _lib_cmd 'jp_check_cmd static "x" full go'
  assert_eq "[go]
[vet]
[./...]" "$OUT"
}

test_profile_lib_jp_check_cmd_a_selection_item_with_a_blank_stays_one_argument() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests narrowed {selection}"
  _lib_cmd 'jp_check_cmd tests "x" narrowed runner -- "dir with space/a test.php" b.php'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[runner]
[dir with space/a test.php]
[b.php]" "$OUT"
}

test_profile_lib_jp_check_cmd_an_empty_selection_drops_the_token() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests narrowed run {selection}"
  _lib_cmd 'jp_check_cmd tests "x" narrowed runner --'
  assert_eq "[runner]
[run]" "$OUT"
}

test_profile_lib_jp_check_cmd_empty_list_is_no_words() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests full []"
  _lib_cmd 'jp_check_cmd tests "x" full phpunit'
  assert_eq "[phpunit]" "$OUT"
}

test_profile_lib_jp_check_cmd_never_globs_table_words() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests full --filter=*.php **/*.sh [ab]?"
  mkdir -p globdir && : > globdir/a.php
  _lib_cmd 'cd globdir; jp_check_cmd tests "x" full runner'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[runner]
[--filter=*.php]
[**/*.sh]
[[ab]?]" "$OUT"
}

test_profile_lib_jp_check_cmd_is_independent_of_ifs_and_noglob_state() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests narrowed a {selection}"
  _lib_cmd 'IFS=,; jp_check_cmd tests "x" narrowed "my tool" -- "p q"'
  assert_eq "[my tool]
[a]
[p q]" "$OUT"
  _lib_run 'set -f; jp_begin t; jp_check_cmd tests "x" narrowed tool -- x; case $- in *f*) echo NOGLOB_KEPT;; esac'
  assert_contains "$OUT" "NOGLOB_KEPT"
}

test_profile_lib_jp_check_cmd_a_role_the_table_lacks_fails_loudly() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "other listed -"
  _lib_run 'jp_begin demo; jp_check_cmd tests "phpunit" full phpunit && echo RAN || echo "RC=$?"'
  assert_contains "$OUT" "demo: phpunit: fail (profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml)"
  assert_contains "$OUT" "RC=1"
  assert_not_contains "$OUT" "skip (scope:"
}

test_profile_lib_jp_check_cmd_no_table_at_all_fails_loudly() {
  unset JIG_VERIFY_EXPLAIN JIG_VERIFY_CHECKS
  _lib_run 'jp_begin demo; jp_check_cmd tests "phpunit" full phpunit || echo "RC=$?"'
  assert_contains "$OUT" "fail (profile.yaml names no check 'tests'"
  assert_contains "$OUT" "RC=1"
  JIG_VERIFY_CHECKS="${JIG_TEST_TMP}.no-such-file"
  export JIG_VERIFY_CHECKS
  _lib_run 'jp_begin demo; jp_check_cmd tests "phpunit" full phpunit || echo "RC=$?"'
  assert_contains "$OUT" "RC=1"
}

test_profile_lib_jp_check_cmd_narrowed_without_a_narrowed_field_fails_loudly() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests listed -" "tests full -x"
  _lib_run 'jp_begin demo; jp_check_cmd tests "phpunit" narrowed phpunit -- a || echo "RC=$?"'
  assert_contains "$OUT" "demo: phpunit: fail (profile.yaml has no checks.tests.narrowed; carry your edits onto the stock profile's new profile.yaml)"
  assert_contains "$OUT" "RC=1"
  assert_not_contains "$OUT" "skip (scope:"
}

test_profile_lib_jp_check_cmd_under_explain_prints_a_plan_line() {
  JIG_VERIFY_EXPLAIN=1
  export JIG_VERIFY_EXPLAIN
  _lib_checks "other listed -"
  _lib_run 'jp_begin demo; jp_check_cmd tests "phpunit" full phpunit || echo "RC=$?"'
  assert_contains "$OUT" "PLAN demo: phpunit: skip (profile.yaml names no check 'tests'"
  assert_contains "$OUT" "RC=1"
  unset JIG_VERIFY_EXPLAIN
}

test_profile_lib_jp_check_cmd_runs_through_jp_run() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests narrowed --only {selection}"
  _lib_run 'jp_begin demo; jp_check_cmd tests "echoer" narrowed echo -- "a b" c && jp_run echoer "n" "${JP_CMD[@]}"'
  assert_contains "$OUT" "--only a b c"
  assert_contains "$OUT" "demo: echoer: pass (n)"
}

# --- a dropped check (adr-20261118-a-layer-overrides-its-bases-checks-by-role) ---

test_profile_lib_jp_covered_a_dropped_role_prints_a_scoped_skip_and_returns_0() {
  unset JIG_VERIFY_EXPLAIN JIG_VERIFY_COVERED
  _lib_checks "tests listed -" "lint listed -" "lint drop warehouse"
  _lib_run 'jp_begin php; jp_covered lint "lint (phpcs)" && echo "RC=0"; jp_covered tests "tests (phpunit)" || echo "RC=$?"'
  assert_eq "php: lint (phpcs): skip (scope: dropped by warehouse, php:lint)
RC=0
RC=1" "$OUT"
}

test_profile_lib_jp_covered_a_dropped_role_is_a_plan_skip_under_explain() {
  JIG_VERIFY_EXPLAIN=1
  export JIG_VERIFY_EXPLAIN
  unset JIG_VERIFY_COVERED
  _lib_checks "lint listed -" "lint drop warehouse"
  _lib_run 'jp_begin php; jp_covered lint "lint (phpcs)"'
  unset JIG_VERIFY_EXPLAIN
  assert_eq 0 "$RC" "$OUT"
  assert_eq "PLAN php: lint (phpcs): skip (scope: dropped by warehouse, php:lint)" "$OUT"
}

test_profile_lib_jp_covered_a_cover_wins_over_a_drop_and_no_table_drops_nothing() {
  unset JIG_VERIFY_EXPLAIN
  JIG_VERIFY_COVERED="lint=laravel"
  export JIG_VERIFY_COVERED
  _lib_checks "lint listed -" "lint drop warehouse"
  _lib_run 'jp_begin php; jp_covered lint "lint (phpcs)"'
  assert_eq "php: lint (phpcs): skip (scope: covered by laravel, php:lint)" "$OUT"
  unset JIG_VERIFY_COVERED JIG_VERIFY_CHECKS
  _lib_run 'jp_begin php; jp_covered lint "lint (phpcs)" || echo "RC=$?"'
  assert_eq "RC=1" "$OUT"
}

test_profile_lib_jp_check_cmd_a_dropped_role_prints_the_skip_and_returns_1() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests listed -" "tests full --x" "tests drop warehouse"
  _lib_run 'jp_begin php; jp_check_cmd tests "tests (phpunit)" full phpunit || echo "RC=$?"; echo "JP_CMD=${JP_CMD[*]-unset}"'
  assert_eq "php: tests (phpunit): skip (scope: dropped by warehouse, php:tests)
RC=1
JP_CMD=unset" "$OUT"

  JIG_VERIFY_EXPLAIN=1
  export JIG_VERIFY_EXPLAIN
  _lib_run 'jp_begin php; jp_check_cmd tests "tests (phpunit)" full phpunit || echo "RC=$?"'
  unset JIG_VERIFY_EXPLAIN
  assert_eq "PLAN php: tests (phpunit): skip (scope: dropped by warehouse, php:tests)
RC=1" "$OUT"
}

test_profile_lib_jp_check_cmd_drops_only_the_role_the_row_names() {
  unset JIG_VERIFY_EXPLAIN
  _lib_checks "tests listed -" "lint listed -" "lint drop warehouse" "tests full --x"
  _lib_cmd 'jp_check_cmd tests "x" full phpunit'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "[phpunit]
[--x]" "$OUT"
}
