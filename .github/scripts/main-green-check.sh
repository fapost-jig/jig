#!/usr/bin/env bash
# main-green-check.sh — refuse a pull request that releases a version while CI
# on main is red. Run by the `changelog` job of .github/workflows/ci.yml, in
# the root of the checkout, after changelog-check.sh.
#
# Why: a version is released by the `release` job on main, and that job runs
# only when every job of main's run passed (ADR-0034). 0.36.0 was declared by
# #319 and never tagged: main was already red on Windows, so the run after the
# merge skipped `release`, and the documentation site, built from main, showed
# a version nobody could install. A pull request that raises JIG_VERSION into
# a red main is a release that will not happen, so it is refused until main is
# fixed.
#
# It turns itself on only when the pull request changes JIG_VERSION against
# its base; every other pull request passes without asking origin or GitHub
# anything. Not, as changelog-check.sh does, whenever the declared version has
# no tag: after a release is declared and main goes red, that is every pull
# request, the one that repairs main included, and the check would lock main
# red. The pull request that changes the version is the one that declares a
# release.
#
# A version already tagged on origin releases nothing, so it passes without
# asking GitHub, as changelog-check.sh answers for the same version. A pull
# request that brings main into an epic is the usual case: the epic's base
# still declares the older version, and the change of JIG_VERSION it shows is
# a release that happened already.
#
# What counts is the latest run of the `ci` workflow on main that finished
# with a verdict — push, nightly or manual alike. A run that was cancelled (on
# main a newer push replaces the run still waiting), skipped, neutral or left
# without a conclusion said nothing about main and is looked past, as
# ci-nightly-tested.sh does. Any other conclusion but success is red, a
# time-out included. So is a run that failed only because GitHub gave a job
# no runner: ci-ok fails on such a job
# (conventions/ci-gating.md), and ci-rerun re-runs it once. While it re-runs
# the run is not completed, so it drops out of this listing; a second failure
# of the kind is red and reported
# (adr-20261217-ci-re-runs-a-job-no-runner-took). Telling it apart would need
# checks: read, which this job does not have.
#
# A run still in progress is not waited for and does not refuse: its answer is
# unknown, a refusal on it would clear only by someone re-running this job by
# hand, and the code this pull request carries is tested by its own run (on
# Linux alone; main tests the release on every platform before it is tagged).
# A light run counts as a run: on a push, ci-scope.sh measures from the last
# successful run, so a light run can only follow a green one.
#
# The check answers when the pull request's CI runs, not when it merges: a main
# that turns red after this job passed does not stop the merge. That is the
# residual risk, and the `release` job skipping on main is where it surfaces.
#
# Unmeasurable refuses: when origin or GitHub cannot be asked, or none of the
# runs listed carries a verdict, the job fails with the reason, and a re-run
# of it answers again.
#
# Environment: GITHUB_REPOSITORY (owner/name; set by Actions) and GH_TOKEN for
# `gh`.
#
# Usage: .github/scripts/main-green-check.sh <base-commit>
set -eu
set -o pipefail

_main_green_die() { printf 'main-green-check: error: %s\n' "$*" >&2; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=release-lib.sh
. "$SCRIPT_DIR/release-lib.sh"

main() {
  local base="${1:-}" repo version before remote_tags existing slug answer
  local conclusion url count=0 verdict="" verdict_url=""
  [ $# -eq 1 ] && [ -n "$base" ] \
    || _main_green_die "usage: main-green-check.sh <base-commit>"

  repo=$(git rev-parse --show-toplevel 2>/dev/null) \
    || _main_green_die "not inside a git repository"
  release_declared_version "$repo" || _main_green_die "$RELEASE_VERSION_WHY"
  version=$RELEASE_VERSION

  # actions/checkout fetches one commit, so the base is fetched when it is
  # missing. A base that cannot be read refuses: unmeasurable is not a pass.
  git -C "$repo" cat-file -e "$base^{commit}" 2>/dev/null \
    || git -C "$repo" fetch -q --depth=1 origin "$base" 2>/dev/null \
    || _main_green_die "cannot read the base commit $base"
  before=$(release_version_at "$repo" "$base")

  if [ "$before" = "$version" ]; then
    printf 'main-green-check: JIG_VERSION stays %s, this pull request releases nothing\n' "$version"
    return 0
  fi

  remote_tags=$(git -C "$repo" ls-remote --tags origin 2>/dev/null) \
    || _main_green_die "cannot list the tags of origin; re-run this job"
  if existing=$(release_existing_tag "$version" "$remote_tags"); then
    printf 'main-green-check: %s is already released, this pull request releases nothing\n' "$existing"
    return 0
  fi

  slug="${GITHUB_REPOSITORY:-}"
  [ -n "$slug" ] || _main_green_die "GITHUB_REPOSITORY is not set; cannot ask GitHub about main"

  # One line per completed run, newest first: `<conclusion> <url>`.
  answer=$(gh api -X GET "repos/$slug/actions/workflows/ci.yml/runs" \
    -f branch=main -f status=completed -f per_page=20 \
    --jq '.workflow_runs[] | "\(.conclusion // "none") \(.html_url)"' 2>/dev/null) \
    || _main_green_die "cannot read the CI runs of main; re-run this job"

  if [ -z "$answer" ]; then
    printf 'main-green-check: main has no completed ci run yet, nothing to wait for\n'
    return 0
  fi

  while read -r conclusion url; do
    [ -n "$conclusion" ] || continue
    count=$((count + 1))
    case "$conclusion" in cancelled | skipped | neutral | none) continue ;; esac
    verdict=$conclusion
    verdict_url=$url
    break
  done <<EOF
$answer
EOF

  [ -n "$verdict" ] \
    || _main_green_die "the last $count completed ci runs of main ended without a verdict (cancelled, skipped or neutral); re-run this job"
  [ "$verdict" = success ] \
    || _main_green_die "main is red ($verdict): $verdict_url; fix it first. This pull request releases $version, and a red main gets no tag."

  printf 'main-green-check: main is green (%s), %s can be released\n' "$verdict_url" "$version"
}

main "$@"
