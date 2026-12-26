---
id: adr-20261216-a-release-pull-request-runs-every-platform
type: adr
status: accepted
date: 2026-12-16
domains:
  - verify
paths:
  - .github/workflows/ci.yml
  - .github/scripts/ci-windows.sh
  - .github/scripts/ci-matrix.sh
  - .github/scripts/release-lib.sh
summary: Why a pull request that changes JIG_VERSION runs the bash suite on every platform so main reuses it, why the bash suite is capped at 4 Linux, 1 macOS and 3 Windows shares, and why os-adapters ran on Linux alone for a day before it ran on macOS and Windows again where the OS layer can differ.
reviewed_at: 2026-12-26
---
# A release pull request runs every platform, CI holds macOS to four jobs, and os-adapters ran on Linux alone

## Context

On 15 December 2026 the full run on `main` after the release pull request #879 (run 49561755845) held 31
jobs, six of them on macOS: `os-adapters` one, the bash suite two, the TypeScript suite (`ts`) three. The
account gets about five macOS runners at once, so `ts macos-latest 1/3` waited 7.1 minutes for one and
ended the run; `os-adapters (macos-latest)` waited 5.1 minutes for 0.4 minutes of work. On #880 and #881,
pull requests of specification files only, the macOS `os-adapters` job never got a runner, was abandoned
after 15 minutes, and `ci-ok` blocked the merge of a change no test can see.

The release itself ran the whole suite twice: on its pull request, then on the push to `main`. Since the
2026-11-25 amendments of adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour and
adr-20261110-a-pull-request-runs-the-tests-its-change-reaches no pull request runs the bash suite on macOS or
Windows, "a release pull request is no exception", and `.github/scripts/ci-reuse.sh` reuses a pull request's
run only when it holds a Linux, a macOS and a Windows share. The reuse of
adr-20261027-main-is-not-retested-when-a-pull-request-tested-its-tree therefore never fired.

The share ceilings of `.github/scripts/ci-matrix.sh` (4 Linux, 4 macOS, 10 Windows) date from when the bash
suite was the whole of Jig's tests. Since adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own it is
the CI scripts and the launcher: two macOS shares of 2–2.6 minutes, six Windows shares of 2–4 minutes, while
the `ts` Windows shares take 8–13.5 minutes and decide the run's length.

## Decision

1. **A pull request that changes `JIG_VERSION` runs the bash suite on every platform.**
   `.github/scripts/ci-windows.sh` is given the pull request's base (the first parent of the merge CI checks
   out) and answers `windows` when `release_version_changed` (`.github/scripts/release-lib.sh`, the check
   `ci-scope.sh` already made) says the version changes; `ci-matrix.sh` is given that answer and keeps macOS
   in a `full` pull request's matrix when it is `true`. The push to `main` that merges the release then finds
   a run of the whole suite on every platform and reuses it (or narrows from it,
   adr-20261118-main-tests-what-changed-since-a-full-pull-request-run), and `release` tags on that proof. The
   rule "a change of `JIG_VERSION` runs the whole suite" is unchanged: it now runs on the pull request.
   Every other pull request is as before: Linux alone for a `full` bash suite, no Windows bash shares.
2. **The bash suite's ceilings are 4 Linux, 1 macOS and 3 Windows shares.** With `ts`'s three macOS shares a
   run holds at most four macOS jobs, under the account's five. Three Windows shares of about 5–8 minutes stay
   under the `ts` Windows shares.
3. **`os-adapters` is one job on Linux**, still on every run, with no `needs:` and no `if:`, and still
   required by `ci-ok.sh`. On macOS and Windows its files (`next/ts/test/os/*.test.ts`,
   `next/ts/test/architecture.test.ts`) run inside the `ts` job, whose suite is `test/**/*.test.ts`
   (`next/ts/tools/test.ts`), on every run that runs the suite. A run that runs no suite — a `light`
   scope — changed no code, so there is nothing platform-specific for those files to find, with one exception:
   a pull request into a base listed in `.github/scripts/ci-untested-base.sh` is `light` whatever it changes.
   It runs them on Linux only; the push that merges it into the epic runs `ts` on every platform. This
   amends adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os and the 2026-11-30 amendment
   of adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language.

## Alternatives

- **Skip `os-adapters` on a light scope through `needs: scope` and an `if:`.** Rejected: a skipped matrix job
  is reported under its unexpanded name, `ci-ok.sh` would need a second rule for it, and on a full pull request
  a skipped job keeps `ci-reuse.sh` from counting the run. One Linux job of about 15 seconds costs nothing.
- **Tag the release from the pull request's run directly, with no run on `main`.** Rejected: the reuse and
  narrowing rules already decide when a pull request's run proves `main`'s tree; they only lacked a run that
  qualified.
- **Drop the macOS bash share altogether.** Rejected: the BSD halves of the portability helpers run nowhere
  else.
- **Two Windows shares.** Rejected: about 8–12 minutes each, as long as the `ts` shares, so the critical path
  would grow on the first slow runner.

## Consequences

- A release pull request takes longer — the bash suite on macOS and on three Windows shares beside the `ts`
  shares — and its merge runs no suite when the pull request was up to date with `main`, which
  `jig task ship` already demands of a release (`notes_through`). A release costs one run of the suite.
- A full run holds at most four macOS jobs and 25 jobs in all, down from six and 31.
- A break that only macOS's or Windows's OS adapters show cannot pass a run whose scope is `light` because
  `light` means no code changed, except on a pull request into a base `ci-untested-base.sh` lists, which is
  `light` whatever it changes: there such a break shows on the push into the epic, not on the pull request.
  The stack-migration epic, the one such base, reached `main` on 14 December 2026.
- `release_version_changed` lives in `release-lib.sh`; `ci-scope.sh` and `ci-windows.sh` both call it, so the
  two never disagree about what a release is.

> **Amendment (2026-12-16): `ts` has two macOS shares.** Point 2 counted three; the TypeScript suite now runs two macOS
> shares, so with the bash suite's one a run holds at most three macOS jobs, not four (see the 2026-12-16 amendment on
> the TypeScript suite's macOS shares in adr-20261016-the-suite-runs-in-shares-on-every-platform).

> **Amendment (2026-12-16, second): `os-adapters` leaves Linux where the OS layer can differ, and a pull request runs
> `ts` on Linux alone.** Decision 3 is replaced: `os-adapters` runs on Linux on every run, and on macOS and Windows on
> every run but a pull request that is not a release and leaves the OS layer alone (the rule, its paths and its second
> copy are adr-20261130's amendment "`os-adapters` runs on macOS and Windows where the OS layer can differ"); it now
> `needs: scope` for its matrix, with no `if:`, so it is skipped only when `scope` fails, which `ci-ok` fails on
> anyway. On a pull request that is not a release `ts` runs only its Linux shares (adr-20261212, amendment "a pull
> request runs `ts` on Linux alone"). The macOS count changes with it: such a pull request holds no macOS job at all
> unless its suite is `selected` (one bash share) or it changes the OS layer (one `os-adapters` job), down from three;
> a run on every platform — a push to `main` or to an epic, the nightly run, a dispatch, a release pull request —
> holds at most four (two `ts`, one bash, one `os-adapters`), under the account's five. A light pull request,
> specification files only, takes no macOS runner, as Decision 3 meant; a light pull request into a base listed in
> `ci-untested-base.sh` that changes the OS layer runs its tests on all three OSes again.

> **Amendment (2026-12-26): what a push to main holds.** A push to `main` that releases nothing, while `main` is green, runs `ts`
> on Linux and Windows alone, so it holds two macOS jobs, not four: the bash suite's one and `os-adapters`. The push of a version
> not yet tagged runs every platform or reuses the release pull request's run, as above
> (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, "a push to main leaves macOS to the daily run").

> **Amendment (2026-12-26, second): the macOS counts above are those of runs that ask for macOS.** An ordinary push to `main`
> holds none, and neither does a pull request that is not a release during the pause
> (adr-20261226-ordinary-runs-ask-for-no-macos-runner).
