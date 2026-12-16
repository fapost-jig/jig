# release-lib.sh — shared "does a release of this version already exist"
# check, used by both .github/scripts/release-tag.sh (which tags a release
# on a push to main) and .github/scripts/epic-pr-check.sh (which refuses to
# let an epic merge into main when its version was already released while
# the epic was in flight). Kept as one function so the two scripts can never
# disagree on what "already released" means.
#
# Also the one reader of the version a checkout declares, for every script
# here: scripts/VERSION, which scripts/lib/version.sh repeats (0.51.2's upgrade
# reads that file of a newer source).
#
# It sources nothing: the release rules every script here needs are below as
# this file's own code, under the names they had in the bash Jig's common.sh
# (which is gone), as install.sh carries its own, so a script under .github/
# never reaches into the libraries a project installs (tests/release-tag.t.sh
# holds that). The rules are the installer's and `jig self-update`'s, and the
# notes check is `jig task ship`'s.
#
# Usage: . release-lib.sh
# shellcheck shell=bash

# _release_version_file_value — the version the text of a scripts/VERSION on
# stdin declares: its one non-blank line, blanks around it dropped, free of
# quotes and blanks. Fails for anything else.
_release_version_file_value() {
  local found
  found=$(tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d') || return 1
  case "$found" in
    '' | *'
'* | *[[:space:]]* | *'"'*) return 1 ;;
  esac
  printf '%s\n' "$found"
}

# _release_version_sh_value — the version the text of a scripts/lib/version.sh
# on stdin declares: its one JIG_VERSION="..." line, as jig_declared_version
# reads it. Fails for none or several.
_release_version_sh_value() {
  local found
  found=$(sed -n 's/^JIG_VERSION="\([^" ]\{1,\}\)"[[:space:]]*$/\1/p') || return 1
  case "$found" in
    '' | *'
'*) return 1 ;;
  esac
  printf '%s\n' "$found"
}

# release_declared_version <repo> — set RELEASE_VERSION to the version the
# checkout <repo> declares in scripts/VERSION and return 0. While
# scripts/lib/version.sh is there too, it must declare the same version: the
# bash fallback and Jig 0.51.2 read that file, so a release that raised one of
# the two would install as two versions. A checkout from before scripts/VERSION
# is read from version.sh alone. On failure RELEASE_VERSION is empty,
# RELEASE_VERSION_WHY says why, and the status is 1.
# shellcheck disable=SC2034 # RELEASE_VERSION_WHY is read by the caller
release_declared_version() {
  local repo="$1" file="$1/scripts/VERSION" sh="$1/scripts/lib/version.sh" sh_version
  RELEASE_VERSION=""
  RELEASE_VERSION_WHY=""
  if [ ! -f "$file" ]; then
    if [ -f "$sh" ] && RELEASE_VERSION=$(_release_version_sh_value < "$sh"); then
      return 0
    fi
    RELEASE_VERSION=""
    RELEASE_VERSION_WHY="cannot read a single JIG_VERSION=\"...\" line from scripts/lib/version.sh, and there is no scripts/VERSION"
    return 1
  fi
  if ! RELEASE_VERSION=$(_release_version_file_value < "$file"); then
    RELEASE_VERSION=""
    RELEASE_VERSION_WHY="cannot read a single version line from scripts/VERSION"
    return 1
  fi
  [ -f "$sh" ] || return 0
  if ! sh_version=$(_release_version_sh_value < "$sh"); then
    RELEASE_VERSION_WHY="scripts/VERSION declares $RELEASE_VERSION, but scripts/lib/version.sh has no single JIG_VERSION=\"...\" line; write JIG_VERSION=\"$RELEASE_VERSION\" there"
    RELEASE_VERSION=""
    return 1
  fi
  if [ "$sh_version" != "$RELEASE_VERSION" ]; then
    RELEASE_VERSION_WHY="scripts/VERSION declares $RELEASE_VERSION, but scripts/lib/version.sh declares $sh_version; a release raises both"
    RELEASE_VERSION=""
    return 1
  fi
  return 0
}

# release_version_at <repo> <commit> — the version <commit> of <repo>
# declares: its scripts/VERSION, or for a commit from before that file, its
# scripts/lib/version.sh. Prints nothing when it declares none.
release_version_at() {
  local text
  if text=$(git -C "$1" show "$2:scripts/VERSION" 2>/dev/null); then
    printf '%s\n' "$text" | _release_version_file_value || true
    return 0
  fi
  text=$(git -C "$1" show "$2:scripts/lib/version.sh" 2>/dev/null) || return 0
  printf '%s\n' "$text" | _release_version_sh_value || true
}

# release_version_changed <base> — whether the change sets another version: the
# version <base> and HEAD declare (scripts/VERSION, else version.sh) differ, or
# the JIG_VERSION line scripts/lib/version.sh repeats changes. Adding
# scripts/VERSION with the version the base already declared releases
# nothing. A version or a diff that cannot be read counts as a change: the
# caller then treats the change as a release (ci-scope.sh answers `full`,
# ci-windows.sh runs Windows). Reads the repository of the current directory.
release_version_changed() {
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

# release_existing_tag <version> <remote_tags> — print the name of the
# release tag in <remote_tags> (the output of `git ls-remote --tags origin`,
# or a plain list of tag names, one per line) whose version equals <version>
# and return 0; print nothing and return 1 when none does.
#
# "Equals" is numeric, not lexical: a tag name compared as a string would
# miss v01.0.0 when asked about 1.0.0, and publish v1.0.0 as a second tag for
# the same release.
release_existing_tag() {
  local version="$1" remote_tags="$2" line ref ref_version
  while IFS= read -r line; do
    ref=${line##*refs/tags/}
    ref=${ref%'^{}'}
    ref_version=$(jig_release_version "$ref") || continue
    if ! jig_version_newer "$ref_version" "$version" \
       && ! jig_version_newer "$version" "$ref_version"; then
      printf '%s\n' "$ref"
      return 0
    fi
  done <<EOF
$remote_tags
EOF
  return 1
}

# --- the release rules ------------------------------------------------------

# jig_release_version <tag> — the `X.Y.Z` of release tag `vX.Y.Z`. Prints
# nothing and fails for anything else: a pre-release suffix, a stray tag, a
# version with more or fewer than three fields.
jig_release_version() {
  local v a b c rest
  case "$1" in
    v*) v="${1#v}" ;;
    *) return 1 ;;
  esac
  case "$v" in
    '' | *[!0-9.]* | .* | *. | *..*) return 1 ;;
  esac
  IFS=. read -r a b c rest <<EOF
$v
EOF
  if [ -z "$a" ] || [ -z "$b" ] || [ -z "$c" ] || [ -n "$rest" ]; then
    return 1
  fi
  printf '%s\n' "$v"
}

# jig_version_newer <a> <b> — true when release version <a> (`X.Y.Z`, or
# `X.Y.Z+<build>`, ordered by its `X.Y.Z`) is
# strictly newer than <b>, comparing each field as a number: 0.10.0 is newer
# than 0.9.0. False for equal versions and for anything that is not three
# numeric fields, so an unparsable version never reads as an upgrade.
jig_version_newer() {
  local a1 a2 a3 b1 b2 b3 a="${1%%+*}" b="${2%%+*}"
  # A `+<build>` part (unreleased code, `X.Y.Z+<sha>`) takes no part in the
  # order, as in semver: it is compared by the release number it was built on
  # (adr-20261106-copy-mode-projects-take-released-code-only).
  jig_release_version "v$a" >/dev/null || return 1
  jig_release_version "v$b" >/dev/null || return 1
  IFS=. read -r a1 a2 a3 <<EOF
$a
EOF
  IFS=. read -r b1 b2 b3 <<EOF
$b
EOF
  # 10#: a field with a leading zero is still decimal, not octal.
  a1=$((10#$a1)); a2=$((10#$a2)); a3=$((10#$a3))
  b1=$((10#$b1)); b2=$((10#$b2)); b3=$((10#$b3))
  if [ "$a1" -ne "$b1" ]; then [ "$a1" -gt "$b1" ]; return; fi
  if [ "$a2" -ne "$b2" ]; then [ "$a2" -gt "$b2" ]; return; fi
  [ "$a3" -gt "$b3" ]
}

# jig_newest_release — read tag names on stdin, one per line, and print the
# newest release tag (`vX.Y.Z`). Accepts `git tag` names and `git ls-remote
# --tags` lines alike: a `refs/tags/` prefix and the `^{}` of a peeled
# annotated tag are stripped. Fails, printing nothing, when no line is a
# release tag.
jig_newest_release() {
  local line tag v best="" best_v=""
  while IFS= read -r line; do
    tag=${line##*refs/tags/}
    tag=${tag%'^{}'}
    v=$(jig_release_version "$tag") || continue
    if [ -z "$best_v" ] || jig_version_newer "$v" "$best_v"; then
      best="$tag"
      best_v="$v"
    fi
  done
  [ -n "$best" ] || return 1
  printf '%s\n' "$best"
}

# jig_release_notes_through <from> [<head>] — the commit this branch's release notes say
# they describe: the newest `Release-Notes-Through: <sha>` trailer among the
# commits <from>..<head> (HEAD unless a pull request's head is named), resolved to a full sha, or as written when it does not
# resolve; nothing when no commit carries one. The newest wins: notes brought up
# to date after the base moved are a later commit with a later trailer
# (adr-20261112-release-notes-name-the-commit-they-describe).
jig_release_notes_through() {
  local v full
  v=$(git -C "$JIG_PROJECT" log --format=%B "$1..${2:-HEAD}" 2>/dev/null \
    | awk 'found == "" && /^Release-Notes-Through:[[:space:]]*[0-9a-fA-F]+[[:space:]]*$/ {
        sub(/^Release-Notes-Through:[[:space:]]*/, ""); sub(/[[:space:]]*$/, ""); found = $0
      }
      END { if (found != "") print found }')
  [ -n "$v" ] || return 0
  if full=$(git -C "$JIG_PROJECT" rev-parse --verify --quiet "$v^{commit}" 2>/dev/null); then
    printf '%s\n' "$full"
  else
    printf '%s\n' "$v"
  fi
}

# jig_release_notes_gap <tip> [<head>] — why the release notes on <head> (HEAD
# unless a pull request's head is named) do not describe
# everything up to <tip> (the base's freshest commit), or nothing when they do.
# Reads git only, no network: the callers fetch, each its own way (a ship as
# the clone's account, CI with its checkout's token). The answer is the same
# question everywhere — every commit the release will carry into the base was
# seen by whoever wrote the notes — so `task ship`, `spec ship` and CI's
# changelog check can never disagree about it.
jig_release_notes_gap() {
  local tip="$1" through n list
  through=$(jig_release_notes_through "$tip" "${2:-HEAD}")
  if [ -z "$through" ]; then
    printf 'none of its commits names the commit its release notes describe; once the notes cover %s, record that commit in a Release-Notes-Through: trailer (jig task set <task> notes_through <sha> adds it to the next ship)\n' \
      "$(git -C "$JIG_PROJECT" rev-parse --short "$tip" 2>/dev/null || printf '%s' "$tip")"
    return 0
  fi
  if ! git -C "$JIG_PROJECT" cat-file -e "$through^{commit}" 2>/dev/null; then
    printf 'Release-Notes-Through names %s, which is not a commit here\n' "$through"
    return 0
  fi
  if ! git -C "$JIG_PROJECT" merge-base --is-ancestor "$through" "$tip" 2>/dev/null; then
    printf 'Release-Notes-Through names %s, which is not on the base (%s)\n' \
      "$(git -C "$JIG_PROJECT" rev-parse --short "$through")" "$tip"
    return 0
  fi
  n=$(git -C "$JIG_PROJECT" rev-list --count "$through..$tip" 2>/dev/null) || n=0
  [ "$n" -gt 0 ] || return 0
  list=$(git -C "$JIG_PROJECT" log --first-parent --format='  %h %s' "$through..$tip" 2>/dev/null | awk 'NR <= 5')
  printf '%s commit(s) reached the base after the commit the release notes describe (%s):\n%s\ndescribe them in the notes, record the new tip of the base as Release-Notes-Through, and run again\n' \
    "$n" "$(git -C "$JIG_PROJECT" rev-parse --short "$through")" "$list"
}
