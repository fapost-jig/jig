---
id: adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own
type: adr
status: accepted
date: 2026-12-09
domains:
  - install
paths:
  - .github/scripts/release-tag.sh
  - .github/workflows/ci.yml
  - install.sh
  - install.ps1
  - scripts/jig
  - scripts/jig.cmd
  - next/ts/src/core/doctor/doctor.ts
  - next/ts/test/jig-launcher.test.ts
summary: Why a release tag sits on a commit on top of main that adds the bundle as scripts/jig.mjs, why the launcher keeps Node's compile cache outside every tracked tree, and how jig doctor names the engine.
reviewed_at: 2026-12-26
---
# A release tag sits on a commit of its own on top of `main` that adds the TypeScript Jig's bundle as `scripts/jig.mjs`; the launcher keeps Node's compile cache of it outside every tracked tree, and `jig doctor` names the engine the launcher chose

## Context

`scripts/jig` runs the TypeScript port where `jig.mjs` lies beside it, and hands the run to the bash Jig elsewhere
(adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback). No installation had the bundle: the installer clones a
release tag, `next/ts/dist/` is not tracked, and a copy-mode project copies the source's `scripts/`. So every real
installation still ran bash.

Three facts constrain where the bundle can come from:

- `main` is protected: CI cannot commit to it.
- The bundle is built, about 3 MB, never minified (spec PR #682); a branch that tracked it would carry a new copy with
  every change of the port.
- Every path that obtains a version already goes through a release tag: `install.sh`/`install.ps1` (`git clone
  --branch vX`), `jig self-update`, and a copy-mode `init`/`upgrade` from a version directory (which copies all of
  `scripts/`).

Node 22.1+ can keep a compiled module between runs (`module.enableCompileCache`). Measured on Node 26.9 with the
bundle, the gain is 30 to 40 ms a call (`jig version` 0.07 s to 0.04 s). The call caches only what is compiled after
it: inside a one-file bundle it caches nothing, since the bundle is compiled before its first line runs.

## Decision

1. **The release job builds the bundle and tags a release commit.** `.github/scripts/release-tag.sh --bundle <file>`
   makes a commit whose parent is `HEAD` of `main` and whose one change is `<file>` added as `scripts/jig.mjs` (mode
   100755). It uses a private index and `git commit-tree`, so the work tree, the index and every branch stay as they
   were. The annotated tag `v<JIG_VERSION>` goes on that commit, and only the tag is pushed.
   - The `release` job runs `npm ci --ignore-scripts`, `npm run bundle` and `npm run check-deps` in `next/ts` first,
     on every run, so a release never meets a build it has not seen work.
   - A tree of the port (one that has `next/ts/src/cli/main.ts`) is never tagged without `--bundle`.
   - An older tree is tagged on `HEAD` as before (ADR-0034).
   - `scripts/jig.mjs` is ignored by git in this repository: only a release commit carries it.
2. **Installations get it through the tag.** The installer's clone of the tag has it, so the global `jig` runs the
   port. `jig init` and `jig upgrade` in copy mode copy it into `.ai/scripts/` with the rest of `scripts/`, and the
   manifest tracks it.
   - `install.sh` refuses a release tag of a tree of the port that has no `scripts/jig.mjs`: such a tag was not made by
     the release job. `install.ps1` installs through `install.sh` and so refuses it too.
   - A branch (the development channel) and a release without the port are exempt: they run bash.
3. **The launcher switches on the compile cache, just before it imports the bundle.** The directory is chosen as
   follows:
   - `<root>/cache` when the bundle lies in a release's version directory of the machine-wide install
     (`<root>/versions/X.Y.Z/scripts`; a directory that only happens to be named `versions` does not count);
   - otherwise `jig/compile-cache` under Jig's per-user cache directory, as the rest of Jig names it:
     `$XDG_CACHE_HOME` when it is an absolute path (as the XDG specification asks), else `~/.cache` (on Windows
     `%USERPROFILE%\.cache` when there is no `HOME`).

   It is never a directory inside a version's checkout or a project's tree. Sources are not cached. A Node without the
   call, a refusal and a throw are all silent: the run goes on uncached. `install.ps1 -Uninstall` removes
   `<root>\cache` when it holds only Node's own folders.
4. **`jig doctor` names the engine the launcher chose, and only that.**
   - When the launcher starts the port, it records `globalThis.jigLauncher = { engine: "bundle" | "sources", entry }`.
     This is not an environment variable, so no program the port starts inherits it. The port's doctor reports
     `ok engine: port (<engine>: <entry>)`.
   - When the launcher hands the run to bash (its shell part, its JavaScript part for an old Node, `jig.cmd`), it puts
     the reason in `JIG_ENGINE`. `scripts/jig-bash` keeps the reason and unsets the variable as it starts, and its
     doctor warns `engine: bash (<reason>)` with a fix.
   - A run not started by the launcher (`jig-bash` or `jig-next-ts` directly: the test runner, the parity replays,
     development) reports no engine.

   `JIG_ENGINE` selects nothing. The variable that the port-becomes-jig ADR rejected was a key a person sets to choose
   the engine; this one is the launcher's report.

## Alternatives

- **The bundle as a release asset the installer downloads.** Rejected: a second network path and integrity check
  beside the clone, and copy mode, `self-update` and a rollback would each need code to fetch it. The release commit
  gives all of them the file through what they already do.
- **Track the bundle on `main` (or the epic).** Rejected: every change of the port would carry a 3 MB built file into
  history and review, and a branch's bundle could lag behind its sources.
- **Build the bundle in the installer.** Rejected: the installer would need npm, the dependencies and the network.
- **`module.enableCompileCache` at the start of `jig.mjs`**, as first asked. Rejected after measuring: it cached
  nothing (0.07 s both ways), for the reason given in the context.
- **The compile cache beside the bundle.** Rejected: in a version directory it makes the checkout dirty, and the
  installer and `self-update` refuse a dirty checkout. In a project it would be the tracked tree.
- **Doctor reports an engine for every run, `jig-bash` and `jig-next-ts` included.** Rejected: every bash test of
  doctor and every parity replay of it would change by a line that says nothing about the code under test.

## Consequences

- A fresh install runs the port, and so does a copy-mode project initialised or upgraded from it. Bash runs where
  there is no Node new enough, where a copy has no bundle (`--unreleased` from a framework checkout), and in a
  development checkout without `npm ci`.
- A release tag is not on `main`'s history: `git describe` on `main` does not reach it. The `jig-release` skill
  therefore finds the last release as the newest tag that is on the default branch or whose commit's parent is, which
  holds for a tag on the branch (a root commit included) and for one on a release commit beside it. `ls-remote`, `tag --points-at`, `clone --branch` and
  `vX..main` work as before, and pushing a tag starts no CI run.
- A checkout of `main` is no longer at its release tag after a release, so `jig version` there reports
  `X.Y.Z+<sha>` and a copy-mode `init` from it needs `--unreleased`. That is true of it: the release is the tag,
  whose `scripts/` has the bundle `main` lacks. The installer and `self-update` install the tag.
- Every copy-mode upgrade commits the bundle to the project, about 3 MB (around 0.5 MB packed): the price of the
  unminified bundle.
- `.gitattributes` (`* text=auto eol=lf`) keeps the bundle LF in every checkout, so the upgrade hash does not drift on
  Windows.
- The smoke steps of CI build the bundle into the source's `scripts/` and check that `jig doctor` (and `jig.cmd
  doctor` on Windows) names the port from the bundle.
- The bundle stays readable: the compile cache, not minification, saves the start-up time.

> **Amendment (2026-12-26): the `release` job no longer builds the bundle on every push to main.** It runs only where `ts` ran on
> every platform, and an ordinary push leaves macOS out (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, "a push to
> main leaves macOS to the daily run"). The reason of decision 1 still holds: `ts-checks` builds the bundle and checks its
> dependencies on every run that tests, and `release` builds it on the scheduled run and on the push of a version not yet tagged.
