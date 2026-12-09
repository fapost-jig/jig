#!/usr/bin/env bash
# release-tag.sh — tag a Jig release when JIG_VERSION is new (ADR-0033; task
# release-v0.1.0). Run by the `release` job of .github/workflows/ci.yml after
# the tests passed on a push to main, in the root of the checkout to tag.
#
# A release is an annotated tag v<JIG_VERSION> on a commit that declares that
# version. This script is the one place that decides whether to create it:
#
#   - a release of this version already exists → nothing to do, exit 0. That
#     is every merge that did not bump the version, wherever the tag points.
#     "This version" is compared as numbers, so a v01.0.0 left by hand counts
#     as v1.0.0 and no second tag for the same release is ever made;
#   - the version is not major.minor.patch written without leading zeros, or
#     lower than the newest release    → fail, no tag;
#   - otherwise                          → create the tag and push it. A
#     rejected push fails; an existing tag is never moved or deleted.
#
# Where the tag goes: on HEAD, or, with --bundle <file>, on a release commit
# whose parent is HEAD and whose one change is that file added as
# scripts/jig.mjs, the bundle of the TypeScript Jig (adr-20261209-a-release-
# carries-the-bundle-on-a-commit-of-its-own). main is protected and the
# bundle is not tracked there, so the release commit sits beside main: the
# tag holds it, and only the tag is pushed. It is made without touching the
# work tree, the index or any branch. A tree of the port (one that has
# next/ts/src/cli/main.ts) is never tagged without its bundle.
#
# It lives under .github/ rather than scripts/ because `jig init` copies
# scripts/ into every project, and releasing is this repository's business
# only. The release rules are the ones the installer and `jig self-update`
# use, sourced from scripts/lib/common.sh rather than copied.
#
# Usage: .github/scripts/release-tag.sh [--dry-run] [--bundle <file>]
set -eu
set -o pipefail

_release_die() { printf 'release: error: %s\n' "$*" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE_LIB="$(cd "$SCRIPT_DIR/../../scripts/lib" && pwd)"
# shellcheck source=../../scripts/lib/common.sh
. "$RELEASE_LIB/common.sh"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

_RELEASE_USAGE="usage: release-tag.sh [--dry-run] [--bundle <file>]"

# _release_commit <repo> <head> <bundle> <version> — a commit whose parent is
# <head> and whose tree is <head>'s with <bundle> added as scripts/jig.mjs
# (mode 100755); prints its id. A private index file keeps the repository's
# own index, work tree and branches as they were.
_release_commit() {
  local repo="$1" head="$2" bundle="$3" version="$4" index blob tree commit rc=0
  index=$(mktemp "${TMPDIR:-/tmp}/jig-release-index.XXXXXX") || return 1
  rm -f "$index"
  {
    blob=$(git -C "$repo" hash-object -w -- "$bundle") &&
      GIT_INDEX_FILE=$index git -C "$repo" read-tree "$head" &&
      GIT_INDEX_FILE=$index git -C "$repo" update-index --add --cacheinfo "100755,$blob,scripts/jig.mjs" &&
      tree=$(GIT_INDEX_FILE=$index git -C "$repo" write-tree) &&
      commit=$(git -C "$repo" commit-tree "$tree" -p "$head" \
        -m "Release $version" \
        -m "The bundle of the TypeScript Jig, scripts/jig.mjs, built from $head.")
  } || rc=1
  rm -f "$index"
  [ "$rc" = 0 ] || return 1
  printf '%s\n' "$commit"
}

main() {
  local dry=0 bundle="" repo version tag remote_tags existing newest newest_version head target where
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1; shift ;;
      --bundle)
        [ $# -ge 2 ] && [ -n "$2" ] || _release_die "--bundle needs a file ($_RELEASE_USAGE)"
        bundle=$2
        shift 2 ;;
      *) _release_die "unknown argument: $1 ($_RELEASE_USAGE)" ;;
    esac
  done
  [ -z "$bundle" ] || [ -f "$bundle" ] || _release_die "the bundle is not a file: $bundle"

  # The repository being tagged is the one the caller stands in, not the one
  # this script was read from: in CI they are the same checkout, in tests the
  # script is run against a fixture.
  repo=$(git rev-parse --show-toplevel 2>/dev/null) \
    || _release_die "not inside a git repository"

  version=$(jig_declared_version "$repo") \
    || _release_die "cannot read a single JIG_VERSION=\"...\" line from scripts/lib/version.sh"
  jig_release_version "v$version" >/dev/null \
    || _release_die "JIG_VERSION $version is not major.minor.patch"
  # The shared helpers read 01.0.0 as 1.0.0, which is right for comparing and
  # wrong for naming: a tag v01.0.0 beside v1.0.0 would be two tags for one
  # release. The version that becomes a tag name is written canonically.
  case "$version" in
    0[0-9]* | *.0[0-9]*)
      _release_die "JIG_VERSION $version has a leading zero; write the release version without one" ;;
  esac
  tag="v$version"

  # Tags come from the remote, not the checkout: actions/checkout fetches one
  # commit and no tags, and the remote is where a release has to exist.
  remote_tags=$(git -C "$repo" ls-remote --tags origin 2>/dev/null) \
    || _release_die "cannot list the tags of origin"

  # Already released means a release tag with the same version number, not
  # the same spelling (release_existing_tag, release-lib.sh): a tag name
  # compared as a string would miss v01.0.0 and publish v1.0.0 as a second
  # tag for one release.
  if existing=$(release_existing_tag "$version" "$remote_tags"); then
    printf 'release: %s already exists, nothing to do\n' "$existing"
    return 0
  fi

  if newest=$(printf '%s\n' "$remote_tags" | jig_newest_release); then
    newest_version=$(jig_release_version "$newest")
    if jig_version_newer "$newest_version" "$version"; then
      _release_die "JIG_VERSION $version is lower than the latest release $newest; a version never goes back"
    fi
  fi

  head=$(git -C "$repo" rev-parse HEAD) || _release_die "cannot read HEAD"

  if [ -z "$bundle" ] && git -C "$repo" cat-file -e "$head:next/ts/src/cli/main.ts" 2>/dev/null; then
    _release_die "$tag carries the TypeScript port; give its bundle with --bundle <file> (npm run bundle in next/ts)"
  fi
  where=$head
  [ -z "$bundle" ] || where="$head plus scripts/jig.mjs"

  if [ "$dry" = 1 ]; then
    printf 'release: would create %s at %s\n' "$tag" "$where"
    return 0
  fi

  target=$head
  if [ -n "$bundle" ]; then
    target=$(_release_commit "$repo" "$head" "$bundle" "$version") \
      || _release_die "could not make the release commit with $bundle"
    where="$target (HEAD $head plus scripts/jig.mjs)"
  fi

  git -C "$repo" tag -a "$tag" -m "Jig $version" "$target" \
    || _release_die "could not create tag $tag"
  if ! git -C "$repo" push origin "refs/tags/$tag"; then
    # Only the local tag this run just made is removed, so a rerun starts
    # clean; whatever the remote holds is left exactly as it is.
    git -C "$repo" tag -d "$tag" >/dev/null 2>&1 || true
    _release_die "could not push $tag to origin; nothing was changed there"
  fi
  printf 'release: %s created at %s\n' "$tag" "$where"
}

main "$@"
