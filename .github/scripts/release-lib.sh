# release-lib.sh — shared "does a release of this version already exist"
# check, used by both .github/scripts/release-tag.sh (which tags a release
# on a push to main) and .github/scripts/epic-pr-check.sh (which refuses to
# let an epic merge into main when its version was already released while
# the epic was in flight). Kept as one function so the two scripts can never
# disagree on what "already released" means.
#
# Also the one reader of the version a checkout declares, for every script
# here: scripts/VERSION, which scripts/lib/version.sh repeats while bash lives.
#
# release_existing_tag requires scripts/lib/common.sh to already be sourced,
# for jig_release_version and jig_version_newer; the version readers need
# nothing.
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
