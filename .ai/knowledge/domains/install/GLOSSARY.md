---
id: glossary-install
type: glossary
status: active
summary: "Terms for installation: framework-owned, copy and link mode, manifest, drift, pending, keep-modified."
domains:
  - install
topics: []
load: domain
paths:
  - scripts/lib/init.sh
  - scripts/lib/upgrade.sh
  - scripts/lib/manifest.sh
  - "adapters/**"
  - install.sh
  - scripts/lib/self-update.sh
  - .github/scripts/release-tag.sh
  - scripts/lib/section.sh
reviewed_at: 2026-11-06
---
# Install glossary

## Framework-owned

A path the framework installs and `upgrade` may replace. The complement is
project-owned: created once and never overwritten, however far it has drifted from the
template. The split is the whole safety story of `upgrade` (ADR-0003). It is per path with
one exception, the Marked section below, which is framework-owned text inside a
project-owned file.

## Copy mode / link mode

The two install modes recorded as `jig.mode` in `.ai/manifest`. **Copy**: files are copied
into the project and hashed, so drift is detectable per path. **Link**: framework paths
are relative symlinks into the source checkout, `jig.source` is `.`, and the manifest has
no hash lines — used when developing the framework against itself.

## Marked section

The region of a project's `AGENTS.md` between `<!-- jig:begin -->` and `<!-- jig:end -->`:
framework-owned text inside a project-owned file, and the only such region there is.
`jig upgrade` replaces it while it still hashes to the manifest's `instructions.section`
record, and keeps it otherwise. `jig init` is the only command that starts tracking one,
and only when the region is byte for byte what jig itself would write — upgrade never
adopts, and a record `init` already holds is carried forward, never re-derived, so a
re-run cannot re-baseline a section a human edited. Parsed by `scripts/lib/section.sh`
(adr-20260924-jig-owns-a-marked-section-of-the-instructions).
Informal synonyms: the Jig section, the managed block.

## Manifest

`.ai/manifest`: a header (`jig.version`, `jig.source`, `jig.mode`, `installed_at`,
`adapters`, and `instructions.section` once a marked section is tracked) and, in copy
mode, one hash line per installed path. Maintained by `init` and
`upgrade`, never edited by hand. `init` chooses `jig.source`; `upgrade` writes it only for a
source it actually installed from, or to return a project carrying unreleased code to a release
(adr-20260922-upgrade-records-the-source-it-installed-from, as amended).
`jig.source` is `.` (the project is its own source), `global` (the Global framework of whichever
machine reads it) or, for any other checkout, its path — never one person's install path for the
global framework, because the file is committed
(adr-20261029-the-manifest-names-the-global-framework-not-its-path).

## Drift

A framework-owned path whose current hash differs from the manifest (**modified**) or that
is gone (**missing**). Reported by `jig status`. Drift is about paths the manifest already
knows; it says nothing about source files that were never installed.

## Pending

A framework-owned item the source provides now and the project does not have yet — a new
skill, a newly activated profile. `jig upgrade --dry-run` lists it as `install` or `link`.
Distinct from drift: pending is "not installed yet", drift is "installed and changed".

## Keep-modified

The upgrade outcome for a file the user edited: the new version is not written, the
project's copy stays. It is the reason `upgrade` is safe to run and the reason an
installed `verify.sh` may be older than the framework that calls it. A file the user did
not edit but an earlier run already placed is not this — it is **already-placed**, and
telling the two apart is what makes an interrupted upgrade repeatable
(adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back).

## Already-placed

The upgrade outcome for a file that already holds exactly the bytes the run would install,
whoever placed it: the manifest records the staged hash and nothing is written. Counted in
`kept`, like every other outcome that writes no file, and reported only when the manifest
did not already agree — which is exactly when the run reconciled something. It is not
pending: the file is current.

The content is the predicate, not a record of progress, because a record can be lost, go
stale or arrive from somebody else's clone. That is what makes repeating `jig upgrade` the
way to finish an interrupted one, and why nothing is rolled back
(adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back).

## Hash space

The pair of decisions `git hash-object` takes from wherever it runs — the repository's
object format (SHA-1 or SHA-256 names) and its clean filters — which together decide
whether identical bytes hash equal. `upgrade` compares a project against a staging tree in
`$TMPDIR`, so both sides are computed the same way or the comparison is meaningless:
`jig_hash` and `jig_hash_list` pass `--no-filters` and the project's own git directory
(`jig_hash_git_dir`), whatever directory the files live in. `--no-filters` answers the
filters and not the object format, so both halves are needed
(adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back).

## Global framework

The framework checkout behind the `jig` that `PATH` selects: the current version directory,
`~/.local/share/jig/versions/<X.Y.Z>`, when installed by `install.sh`
(adr-20261208-the-machine-wide-install-keeps-one-directory-per-version), a developer's own clone
otherwise. `jig self-update` moves it; a
project's installed copy is unaffected until `upgrade` (ADR-0033). `status`, `self-update` and
`upgrade` find it the same way (`jig_global_executable`, `jig_global_source`); a plain `upgrade`
reads from it when neither the running jig nor the manifest's recorded source is a checkout here.

## Release tag

An annotated tag `v<major>.<minor>.<patch>`, digits only, on a commit whose `JIG_VERSION` is
the same version. Anything else — a pre-release suffix, a stray tag — is not a release. Only the
CI `release` job creates one, always without leading zeros (ADR-0034).

## Update channel

What a global framework follows. Release tags are the default channel; `main` is the
development channel, installed only with `--ref main` (ADR-0033).

## Released source / unreleased source

A framework checkout is a **released source** when it is the top of a git checkout of its own and
its HEAD carries the release tag of the version it declares and it has no uncommitted change,
untracked files included (`jig_source_released`; `jig_source_release` is the tag half alone, the
cheap question `jig status` and `jig --version` ask). Everything else is an **unreleased source**:
a branch or detached HEAD past the tag, a checkout at the tag with local changes, a raised version
not yet tagged, a copy without git. A copy-mode `init` or `upgrade` takes released sources only, unless
`--unreleased` names the code on purpose
(adr-20261106-copy-mode-projects-take-released-code-only).

## Build version

`X.Y.Z+<short sha>` (`X.Y.Z+unknown` without git): how unreleased code is named, by
`jig_source_version`. What a project records when it takes files is `jig_source_taken_version`,
which adds `.dirty` for a checkout with local changes (`X.Y.Z+<sha>.dirty`, at a tag or past one). It appears in `jig --version` run from a framework checkout, in `jig status`,
and in `.ai/manifest` of a project installed with `--unreleased`. It is ordered by its `X.Y.Z`
(`jig_version_newer`, `jig_version_core`); `scripts/VERSION` (and the `scripts/lib/version.sh` that repeats it) always holds the plain number.
