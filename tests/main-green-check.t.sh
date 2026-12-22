# Tests for `.github/scripts/main-green-check.sh` (task release-pr-runs-full-ci).
# shellcheck shell=bash
#
# Modelled on tests/changelog-check.t.sh: no network, and `gh` is a stub on
# PATH that answers what mg_gh was given and logs how it was called. The
# script reads the repository the caller stands in, so every test builds a
# fixture repo under its own tmp dir and runs the script there (mg_check),
# with the commit before the change as the base. A release asks origin for its
# tags, so a release test gives the repo a bare origin (mg_origin); a test of an
# unchanged version gets none, so asking origin there would turn it red.
# Helpers are prefixed mg_.

# --- fixture builders --------------------------------------------------------

# mg_new_repo <dir> <version> — a fresh git repo declaring <version> in
# scripts/VERSION and repeating it as JIG_VERSION in scripts/lib/version.sh;
# prints nothing.
mg_new_repo() {
  local dir="$1" version="$2"
  mkdir -p "$dir"
  (
    cd "$dir" || exit 1
    fixture_repo
    mkdir -p scripts/lib
    printf '%s\n' "$version" > scripts/VERSION
    printf 'JIG_VERSION="%s"\n' "$version" > scripts/lib/version.sh
    git add scripts/VERSION scripts/lib/version.sh
    git commit -q -m "version $version"
  )
}

# mg_declare <dir> <version> — commit <version> in both files on top.
mg_declare() {
  (
    cd "$1" || exit 1
    printf '%s\n' "$2" > scripts/VERSION
    printf 'JIG_VERSION="%s"\n' "$2" > scripts/lib/version.sh
    git add scripts/VERSION scripts/lib/version.sh
    git commit -q -m "version $2"
  )
}

# mg_origin <dir> — a bare repo beside <dir> as its origin, holding main and
# any tags; prints nothing.
mg_origin() {
  local bare="$1.origin.git"
  git init -q --bare "$bare" || fail "mg_origin: cannot create $bare"
  git -C "$bare" symbolic-ref HEAD refs/heads/main || fail "mg_origin: cannot point $bare at main"
  (cd "$1" && git remote add origin "$bare" && git push -q origin main --tags) \
    || fail "mg_origin: cannot push $1 to $bare"
}

# mg_tag <dir> <tag> <commit> — an annotated tag on <commit>, pushed to origin.
mg_tag() {
  (cd "$1" && git tag -a "$2" -m "Jig ${2#v}" "$3" && git push -q origin "$2") \
    || fail "mg_tag: cannot tag $3 as $2 and push it"
}

# mg_gh <rc> [answer] — a stub `gh` that prints <answer> and exits <rc>; every
# call is appended to $PWD/gh.log. `\n` in <answer> separates runs, newest
# first. The stub ignores --jq: <answer> is what the filter would print.
mg_gh() {
  mkdir -p "$PWD/stub-bin"
  cat > "$PWD/stub-bin/gh" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/gh.log"
printf '%b' "${2:-}"
exit $1
STUB
  chmod +x "$PWD/stub-bin/gh"
}

# mg_check <dir> <base> — run the script under test in <dir>, the way the
# `changelog` job does.
mg_check() {
  local stub="$PWD/stub-bin"
  (cd "$1" && PATH="$stub:$PATH" GITHUB_REPOSITORY=example/jig \
    "$JIG_HOME/.github/scripts/main-green-check.sh" "$2")
}

# mg_check_without_slug <dir> <base> — mg_check, with GITHUB_REPOSITORY unset.
mg_check_without_slug() {
  local stub="$PWD/stub-bin"
  (cd "$1" && unset GITHUB_REPOSITORY && PATH="$stub:$PATH" \
    "$JIG_HOME/.github/scripts/main-green-check.sh" "$2")
}

# --- a pull request that releases nothing --------------------------------------

# The version stays what the base declares — even one with no tag yet. After a
# release is declared and main goes red, every pull request carries that
# untagged version, the one repairing main included; refusing them would lock
# main red.
test_main_green_check_unchanged_version_asks_nothing() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  (cd "$repo" && printf 'fix\n' > fix.txt && git add fix.txt && git commit -q -m fix)
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/9"

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "a pull request that keeps the version releases nothing: $OUT"
  assert_contains "$OUT" "JIG_VERSION stays 0.2.0, this pull request releases nothing"
  assert_no_file "$PWD/gh.log" "GitHub must not be asked when nothing is released"
}

# A base from before scripts/VERSION declares its version in version.sh
# alone; the change that adds scripts/VERSION with the same version releases
# nothing.
test_main_green_check_base_without_scripts_version_reads_version_sh() {
  local repo="$PWD/repo" base
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo && mkdir -p scripts/lib \
    && printf 'JIG_VERSION="0.2.0"\n' > scripts/lib/version.sh \
    && git add scripts/lib/version.sh && git commit -q -m "version 0.2.0")
  base=$(git -C "$repo" rev-parse HEAD)
  (cd "$repo" && printf '0.2.0\n' > scripts/VERSION && git add scripts/VERSION && git commit -q -m "scripts/VERSION")
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/9"

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "moving the version to scripts/VERSION releases nothing: $OUT"
  assert_contains "$OUT" "JIG_VERSION stays 0.2.0, this pull request releases nothing"
  assert_no_file "$PWD/gh.log" "GitHub must not be asked when nothing is released"
}

# --- a release ---------------------------------------------------------------

test_main_green_check_green_main_passes() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "success https://github.com/example/jig/actions/runs/1"

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "a release onto a green main passes: $OUT"
  assert_contains "$OUT" "main is green (https://github.com/example/jig/actions/runs/1), 0.3.0 can be released"
  # The question asked is the completed runs of ci on main.
  assert_file_contains "$PWD/gh.log" "repos/example/jig/actions/workflows/ci.yml/runs"
  assert_file_contains "$PWD/gh.log" "branch=main"
  assert_file_contains "$PWD/gh.log" "status=completed"
}

test_main_green_check_red_main_fails_with_the_run() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "a release onto a red main must be refused: $OUT"
  assert_contains "$OUT" "main is red (failure): https://github.com/example/jig/actions/runs/2; fix it first"
  assert_contains "$OUT" "releases 0.3.0"
}

# A run somebody cancelled gave no verdict on main: the one before it decides.
test_main_green_check_looks_past_a_cancelled_run() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "cancelled https://github.com/example/jig/actions/runs/3\nsuccess https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "a cancelled run is looked past: $OUT"
  assert_contains "$OUT" "main is green (https://github.com/example/jig/actions/runs/2), 0.3.0 can be released"
  # The stub ignores the query and the filter, so both are held here: one run,
  # or only the first of them, would leave nothing to look past.
  assert_file_contains "$PWD/gh.log" "per_page=20"
  assert_file_contains "$PWD/gh.log" '\.workflow_runs\[\] |'
}

test_main_green_check_cancelled_then_failure_fails() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "cancelled https://github.com/example/jig/actions/runs/3\nfailure https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "a red run behind a cancelled one must be refused: $OUT"
  assert_contains "$OUT" "main is red (failure): https://github.com/example/jig/actions/runs/2; fix it first"
}

# A timed-out run is a verdict: it does not give way to an older green one.
test_main_green_check_timed_out_main_fails() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "timed_out https://github.com/example/jig/actions/runs/5\nsuccess https://github.com/example/jig/actions/runs/4"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "a timed-out main run is not green: $OUT"
  assert_contains "$OUT" "main is red (timed_out): https://github.com/example/jig/actions/runs/5"
}

test_main_green_check_only_cancelled_runs_fail() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "cancelled https://github.com/example/jig/actions/runs/3\ncancelled https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "runs without a verdict must not pass a release: $OUT"
  assert_contains "$OUT" "the last 2 completed ci runs of main ended without a verdict (cancelled, skipped or neutral); re-run this job"
}

# Every run without a verdict gives way, not only a cancelled one: a skipped,
# a neutral and one with no conclusion (jq prints `none` for it) all do.
test_main_green_check_looks_past_every_run_without_a_verdict() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "skipped https://github.com/example/jig/actions/runs/6\nneutral https://github.com/example/jig/actions/runs/5\nnone https://github.com/example/jig/actions/runs/4\nfailure https://github.com/example/jig/actions/runs/3"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "a red run behind runs without a verdict must be refused: $OUT"
  assert_contains "$OUT" "main is red (failure): https://github.com/example/jig/actions/runs/3; fix it first"
  # The filter names a run without a conclusion `none`, the word looked past.
  assert_file_contains "$PWD/gh.log" '\.conclusion // "none"'
}

# A version already tagged releases nothing: a main to epic sync pull request
# whose epic base still declares the older version, red main or not.
test_main_green_check_tagged_version_passes_without_asking() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_tag "$repo" v0.3.0 "$base"
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "a tagged version releases nothing: $OUT"
  assert_contains "$OUT" "v0.3.0 is already released, this pull request releases nothing"
  assert_no_file "$PWD/gh.log" "GitHub must not be asked when nothing is released"
}

test_main_green_check_other_tag_still_refuses() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_tag "$repo" v0.2.0 "$base"
  mg_tag "$repo" v0.30.0 "$base"
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/2"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "another version's tag releases nothing of this one: $OUT"
  assert_contains "$OUT" "main is red (failure)"
}

# A base with no version file at all: the version appears, so it is declared.
test_main_green_check_first_version_is_a_release() {
  local repo="$PWD/repo" base
  mkdir -p "$repo"
  (cd "$repo" && fixture_repo)
  base=$(git -C "$repo" rev-parse HEAD)
  (cd "$repo" && mkdir -p scripts/lib && printf 'JIG_VERSION="0.1.0"\n' > scripts/lib/version.sh \
    && git add scripts/lib/version.sh && git commit -q -m "version 0.1.0")
  mg_origin "$repo"
  mg_gh 0 "failure https://github.com/example/jig/actions/runs/4"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "a first version onto a red main must be refused: $OUT"
  assert_contains "$OUT" "main is red (failure)"
}

test_main_green_check_no_completed_run_passes() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.1.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.2.0
  mg_gh 0 ""

  run mg_check "$repo" "$base"
  assert_eq 0 "$RC" "a main with no completed run has nothing to wait for: $OUT"
  assert_contains "$OUT" "main has no completed ci run yet"
}

# --- unmeasurable refuses ----------------------------------------------------------

test_main_green_check_github_unreachable_fails() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 1

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "an unanswered question must not pass a release: $OUT"
  assert_contains "$OUT" "cannot read the CI runs of main; re-run this job"
}

test_main_green_check_tags_unreadable_fails() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  (cd "$repo" && git remote add origin "$PWD/../no-such-origin.git")
  mg_declare "$repo" 0.3.0
  mg_gh 0 "success https://github.com/example/jig/actions/runs/1"

  run mg_check "$repo" "$base"
  [ "$RC" != 0 ] || fail "tags that cannot be listed must not pass a release: $OUT"
  assert_contains "$OUT" "cannot list the tags of origin; re-run this job"
}

test_main_green_check_unknown_base_fails() {
  local repo="$PWD/repo"
  mg_new_repo "$repo" 0.2.0
  mg_gh 0 "success https://github.com/example/jig/actions/runs/1"

  run mg_check "$repo" ffffffffffffffffffffffffffffffffffffffff
  [ "$RC" != 0 ] || fail "a base that cannot be read must not pass: $OUT"
  assert_contains "$OUT" "cannot read the base commit ffffffffffffffffffffffffffffffffffffffff"
}

test_main_green_check_without_a_base_fails() {
  local repo="$PWD/repo"
  mg_new_repo "$repo" 0.2.0
  mg_gh 0 "success https://github.com/example/jig/actions/runs/1"

  run mg_check "$repo" ""
  [ "$RC" != 0 ] || fail "without a base there is nothing to compare: $OUT"
  assert_contains "$OUT" "usage: main-green-check.sh <base-commit>"
}

test_main_green_check_without_repository_slug_fails() {
  local repo="$PWD/repo" base
  mg_new_repo "$repo" 0.2.0
  base=$(git -C "$repo" rev-parse HEAD)
  mg_origin "$repo"
  mg_declare "$repo" 0.3.0
  mg_gh 0 "success https://github.com/example/jig/actions/runs/1"

  run mg_check_without_slug "$repo" "$base"
  [ "$RC" != 0 ] || fail "without GITHUB_REPOSITORY there is no one to ask: $OUT"
  assert_contains "$OUT" "GITHUB_REPOSITORY is not set"
}
