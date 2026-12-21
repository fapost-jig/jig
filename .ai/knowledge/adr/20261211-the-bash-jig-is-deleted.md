---
id: adr-20261211-the-bash-jig-is-deleted
type: adr
status: accepted
date: 2026-12-11
domains:
  - install
  - verify
paths:
  - scripts/jig
  - scripts/jig.cmd
  - "scripts/lib/**"
  - "profiles/**"
  - tests/run.sh
  - tests/lib/run-record.sh
  - next/ts/src/core/install/handoff.ts
  - next/ts/src/core/verify/profile-run.ts
  - next/ts/src/core/storage/framework.ts
  - .github/scripts/ci-shell-plan.sh
  - scripts/package.json
summary: Why the bash Jig is deleted, why scripts/lib keeps version.sh, globalskill.sh and profile.sh, and what Jig needs to run without it.
supersedes: adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback
reviewed_at: 2026-12-14
---
# The bash Jig is deleted: Jig needs Node 22.18 or later, and `scripts/lib` keeps only the three files read from outside this repository

## Context

The cut-over of spec `stack-migration` (adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback) went in parts:
releases carry the bundle, the hooks start only the port, the version left `scripts/lib/version.sh`, the installer and
the release script stopped sourcing `scripts/lib`, parity ran its last time and was retired
(adr-20261210-parity-is-retired-after-its-last-run), and every bash test scenario became a test of the port or was
written off with a reason (the ledger of tasks `bash-tests-to-ts-*`). What was left of bash was the code itself —
`scripts/jig-bash`, `scripts/lib/*.sh`, the stock `profiles/*/verify.sh` — the launchers' fallback to it, the port's
second launcher `scripts/jig-next-ts`, and the bash tests of the libraries.

Three readers of `scripts/lib` live outside this repository and cannot be changed, because they are Jig 0.51.2 or a
person's own code:

- **0.51.2's `jig upgrade`** reads a newer source's version from `<source>/scripts/lib/version.sh`
  (`_upgrade_source_version`); without the file it takes the source for its own version, never hands the upgrade to
  the source's `scripts/jig`, and installs the newer tree with 0.51.2's code. Its jig-upgrade skill runs
  `.ai/scripts/jig upgrade`, the project's copy of 0.51.2, so this is the ordinary path of a copy-mode project.
- **0.51.2's `jig self-update`** sources `scripts/lib/globalskill.sh` of the release it moved to
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment for task machine-upgrade-0512).
- **A project's own profile** — or its edited copy of a stock one — sources
  `$(dirname "$0")/../../scripts/lib/profile.sh`, the compatibility path
  adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language promised.

## Decision

1. **Deleted:** `scripts/jig-bash`, `scripts/jig-next-ts`, `scripts/jig-next-ts.cmd`, every `scripts/lib/*.sh` but the
   three below, the twelve stock `profiles/*/verify.sh` (each profile runs as its TypeScript module), and the bash
   tests whose scenarios the port's tests hold.
2. **`scripts/lib` keeps `version.sh`, `globalskill.sh` and `profile.sh`**, each read by one reader above and each
   self-contained: it sources nothing, so it works copied alone. `version.sh` is a one-line mirror of
   `scripts/VERSION`, kept equal by the release scripts (`.github/scripts/release-lib.sh`); the port reads it only
   from a source that has no `scripts/VERSION` (0.51.2), never in preference to it. It left the files a release
   raises (`VERSION_FILES`), since `scripts/VERSION` is the declaration.
3. **Jig needs Node 22.18 or later.** The launchers (`scripts/jig`, both parts, and `scripts/jig.cmd`) run the port
   or fail: with no Node they heal the machine's root as before and otherwise name the installer; with a Node too old
   the same; with neither the bundle nor a framework checkout's installed dependencies they name `npm ci
   --ignore-scripts` in `next/ts` (a checkout) or the installer (a copy). Every failure is `jig: error: …` and exit 1.
   `jig version` alone still answers `jig X.Y.Z` from `scripts/VERSION` on every path where the port cannot start,
   which 0.51.2's `self-update` probe needs. `jig.cmd` keeps its head byte for byte up to the line that ends the
   port's run (cmd.exe re-reads it by offset); only the lines after it changed. The hooks stay silent and exit 0
   where the launcher fails.
4. **A stock profile is its module.** A profile whose name has a module runs it when no `verify.sh` is installed, or
   when the installed one still hashes to its line in `.ai/manifest` (an unedited leftover of an older install).
   An installed `verify.sh` that differs from its manifest line, or has none, is the project's script and runs
   through the compatibility path. `jig upgrade` deletes an unedited leftover with its manifest line and keeps an
   edited one (`keep-orphaned-modified`), as for any file a source no longer ships. The comparison with the source's
   bytes is gone: the source has no `verify.sh` to compare with.
5. **The port reads no bash file to run.** Its local config keys are the registry's (`core/config/registry.ts`), no
   longer `scripts/lib/config.sh`'s; `jig upgrade` hands a run to a newer source's `scripts/jig` when the source has
   the port (`scripts/jig.mjs` or `next/ts/src/cli/main.ts`), and to nothing for a source without it.
6. **The bash that stays** is the launchers' shell part, the three runtime hooks, the installers, the CI scripts under
   `.github/scripts`, the test runner and its tests, and the three files above — POSIX sh or bash 3.2, as
   `conventions/shell.md` says. The test runner takes its run record from its own copy, `tests/lib/run-record.sh`, in
   the format the port's `jig verify` reads (`core/verify/busy.ts`), and runs the port as `jig`. CI's scope script asks
   which tests a change reaches through `.github/scripts/ci-shell-plan.sh`, its own copy of the former shell
   profile's script; future: it asks the port instead (task ci-ts-suite).
7. **Comments that name the bash function a piece of the port was ported from stay** as history: the bash is in tag
   v0.51.2. A comment that describes what the code does now is kept true.

## Alternatives

- **Delete all of `scripts/lib`.** Rejected: 0.51.2 copy-mode projects would upgrade to 1.0 with 0.51.2's code, a
  machine on 0.51.2 without Node would never get one, and every project's own profile would break.
- **Keep the bash Jig as a fallback for machines without Node.** Rejected: two engines are two codes to keep equal,
  which is what the cut-over set out to end; the installers place Node where it is missing, and the launchers heal a
  root that lacks it.
- **Keep the stock `verify.sh` files beside the modules.** Rejected: a link-mode project would see a `verify.sh` with
  no manifest line and could not tell it from its own; and the scripts would go stale beside the modules nobody
  compares them with any more.
- **Keep `scripts/lib/manifest.sh` and its tests.** Rejected: nothing outside bash read it; its scenarios moved to a
  test of the port's manifest readers (`next/ts/test/manifest-readers.test.ts`).

## Consequences

- A machine without a Node 22.18 or later that the launchers cannot heal runs only `jig version`; the error names
  the command that fixes it.
- A 0.51.2 copy-mode project still upgrades through 0.51.2's hand-off to the new source's `scripts/jig`. Under `--json`
  the port keeps 0.51.2's contract for a run handed to it so (`JIG_UPGRADE_JSON_DATA`, `_JIG_JSON_CODES`): the data
  object alone on stdout, which 0.51.2 puts in its own envelope, and a refusal's code marker on stderr, which 0.51.2
  reads and strips. `next/ts/test/upgrade-handoff.test.ts` ran 0.51.2's own upgrade from the tag against this tree until the
  test-layer rewrite (task tests-upgrade, 2026-12-19) dropped that process run for its cost; the port's side of the contract is held by
  `next/ts/test/scenario/upgrade-land.test.ts`, and bringing the real 0.51.2 run back within the time budget is a deferred finding. Once
  upgraded, its `.ai/scripts/lib/` holds the three files and the rest are deleted as files the source no longer has.
- `tests/profile-lib.t.sh` and `tests/globalskill.t.sh` stay with the libraries they test; the ledger of
  `bash-tests-to-ts` marked `profile-lib.t.sh` to go, on the assumption that `profile.sh` went too.
- The TypeScript storage oracle keeps reading `scripts/lib` at tag v0.51.2 (rollback), with the clock section it lays
  over that baseline kept as a test fixture.
- This supersedes adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback, whose last part this was.

## Amendment (2026-12-14, task launcher-old-node): an old Node looks for a newer one

Decision 3 treated a Node too old for the port as no Node at all, and looked only at the first `node` on PATH. A version
manager's PATH often holds several, the oldest first, and every call failed although a usable Node stood behind it. In a
`"type": "module"` project Node 14 to 18 did not even get to the message: their ES module loader crashes on a file with no
extension before its first line.

- **`scripts/package.json` says `"type": "commonjs"`** and ships into every project with the rest of `scripts/`. Nothing
  inside the launcher could fix the crash, and a flag or another entry file would change every ordinary start.
- **The JavaScript part is ES5**, checks the version before it loads anything, and hides `import()` in a string, so a Node
  of any age that parses it gets to the one clear line. It must stay so; a test parses it as ES5.
- **The search runs only once the first Node has found itself too old**: the root's `runtime/`, then the other `node`s on
  PATH in order, and only then the download or the refusal. Asking for the version in the shell part was rejected: it adds
  20 to 35 ms to every call. The price falls on the old-Node case: the old Node stays as the parent of the run, passing
  signals, and each older `node` before the good one costs one `node --version`.
- **A first `node` that cannot run at all still ends the call**, since the shell part has already become it.
- `jig.cmd` gets all this from the same file; its head is untouched.
