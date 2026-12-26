---
id: adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows
type: adr
status: accepted
date: 2026-12-21
domains:
  - verify
paths:
  - .github/scripts/ci-ts-other-os.sh
  - tests/ci-ts-other-os.t.sh
  - .github/workflows/ci.yml
  - .github/scripts/ci-ok.sh
  - .github/scripts/ci-ts-matrix.sh
summary: "Why a pull request that is not a release runs the test files it adds or changes on macOS and Windows in a ts-other-os job decided by scope, why it has no if: but a no-op Linux leg, how ci-ok holds the list to the diff, and why source changes do not select tests there."
reviewed_at: 2026-12-26
---
# A pull request runs the test files it adds or changes on macOS and Windows

## Context

Since the 2026-12-16 amendment "a pull request runs `ts` on Linux alone" of
adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, a pull request that is not a release runs the
TypeScript suite on its two Linux shares, and `os-adapters` runs on macOS and Windows only when the pull request
changes the OS layer. The accepted risk was named there: a break only the whole suite shows on macOS or Windows
reaches `main` and is reported by `red-main`.

It happened. PR #972 (fast-tests Phase 2) rewrote `upgrade-finish.test.ts`, merged green, and turned `main` red on
Windows (`upgrade-finish.test.ts:52`, run 50457648817); a hotfix repaired it. The break was in the test file the
pull request wrote, not in the code under test. Phase 3 of the fast-tests spec rewrites about 300 test files, and
each pull request of it is the same chance.

The owner's decision of 2026-12-21: on a pull request, macOS and Windows run only the test files the pull request
itself adds or modifies; not the files `next/ts/tools/affected-tests.ts` selects for a source change, since a change
to a shared module reaches hundreds of files and the Windows job would grow past ten minutes; and a pull request
with no such file starts no new work. Measured on `main`: a runner's setup is about 15–20 s, a test file about 8 s
on Windows and 3 s on macOS, and a pull request's Linux `ts` takes 3.5–5.5 minutes, so one to five files fit
inside it.

## Decision

- **A job `ts-other-os` runs the pull request's own test files on macOS and Windows.** On a pull request that is
  not a release (scope's `windows` is not `true`) and whose scope is `full`, the paths of its own diff
  (`git diff --no-renames --diff-filter=d --name-only HEAD^1 HEAD` of the merge checkout: added and modified files,
  a rename under its new path, deleted files left out) that match `next/ts/test/*.test.ts` — `test/os/` included,
  helpers, fixtures, sources and `next/ts/rollback/rollback.test.ts` not — run through `node tools/test.ts <files>`
  on `macos-latest` and `windows-latest`, with the `ts` job's setup (the `v0.51.2` tag, Node 24.15, Defender paused,
  `npm ci --ignore-scripts`) and without its shares, durations or artifacts. An empty list on those legs fails the
  step: `tools/test.ts` with no file runs the whole suite.
- **Scope decides it.** `.github/scripts/ci-ts-other-os.sh <event> <full> <windows> <base>` prints `ts_other_os`
  (`none` or `macos-windows`), `ts_other_os_tests` (the files, relative to `next/ts`, sorted) and
  `matrix_ts_other_os`. A push, the nightly run, a dispatch, a light run and a release pull request answer `none`:
  the whole suite runs on every platform there, or no suite runs. What it cannot tell — no base, git failing, a test
  path git prints in C quotes or whose name holds a character outside `[A-Za-z0-9._/-]` — is an error that fails
  `scope`, never `none`.
- **No `if:`; with nothing to run, one Linux leg says so.** On `none` the matrix is one `ubuntu-latest` leg whose
  only step prints that there is nothing to run. The owner's "starts no new work" is kept for macOS and Windows; the
  Linux leg exists because a skipped matrix job reports under its unexpanded name as `skipped`, and
  `ci-reuse.sh` counts a release pull request's run only when every job outside `CR_PR_SKIPS` succeeded, so a
  skipped `ts-other-os` on every release pull request would end reuse.
- **`ci-ok` holds it.** `ci-ok.sh` requires `ts-other-os` on every run, and on a full pull request that is not a
  release recomputes the list from `git diff HEAD^1 HEAD` with its own copy of the path rule: scope's answer must be
  `macos-windows` exactly when the list is not empty, and its list must equal it. Anywhere else it must be `none`
  with an empty list. `tests/ci-ok.t.sh` holds the two copies of the path rule to one answer.
- **This narrows the 2026-12-16 amendment of adr-20261212**; its text is not edited. `ts` itself still runs on
  Linux alone on such a pull request, and everything else that amendment says stands.
- **It changes two macOS counts.** The 2026-12-16 amendment of adr-20261216-a-release-pull-request-runs-every-platform
  ("such a pull request holds no macOS job at all" unless its bash suite is `selected` or it changes the OS layer) and
  the last amendment of adr-20261016-the-suite-runs-in-shares-on-every-platform ("a pull request that is not a
  release, at most two" macOS jobs) no longer hold: such a pull request that adds or changes a test file also holds
  the `ts-other-os` macOS leg, so at most three macOS jobs (a bash `selected` share, `os-adapters`, `ts-other-os`),
  still under the account's five runners. A release, a push, the nightly run and a dispatch keep their counts: the
  job is a Linux leg there. `conventions/ci-gating.md` and the header of `.github/scripts/ci-matrix.sh` carry the
  new count.

## Alternatives

- **Add macOS and Windows entries to the `ts` matrix.** One job would then mean two things: the whole suite in
  shares and a pull request's files. `ts_platforms`, `CR_TS_PREFIX` in `ci-reuse.sh` and the `ts-durations-*`
  artifacts all read `ts` as the whole suite, and each would need an exception.
- **A new job with an `if:` that skips it when there is nothing to run.** Closest to "no new work", but the skipped
  job on every release pull request ends reuse of its run (above), unless `ci-reuse.sh` learned to recognise the
  skipped job's unexpanded name.
- **Also run the test files `affected-tests` selects for the source changes.** Rejected by the owner: a shared module
  reaches hundreds of files.
- **Run the whole suite on macOS and Windows for every pull request again.** What the 2026-12-16 amendment ended:
  macOS shares waited for runners and were dropped after 15 minutes (PR #913).

## Consequences

- A pull request that writes test files waits for a macOS and a Windows runner: setup took 15–16 s on macOS and
  22–32 s on Windows in the `ts` job of main run 50527819911, and a file takes 11 s at the median on Windows
  (`next/ts/test/durations.tsv`), so one to five files end well inside the Linux `ts` (4–5.5 minutes), unless a
  runner is slow to come. A release, a push and the nightly run are unchanged.
- A pull request that rewrites hundreds of test files at once runs them all on one Windows runner, unsharded, under
  the job's 30-minute limit; such a pull request should be split, or the job given shares then.
- A test file broken on macOS or Windows by a change to the code it tests, not to itself, still reaches `main`
  first, as before; `red-main` reports it.
- Every run carries one more job: on most runs a Linux leg of a few seconds.
- A test file whose name holds a space or another character outside `[A-Za-z0-9._/-]` fails `scope`; it must be
  renamed.

> **Amendment (2026-12-26): on a push to `main` the whole suite runs on macOS once a day.** "The whole suite runs on every platform
> there" no longer holds for an ordinary push to `main`, which leaves macOS to the scheduled run
> (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, "a push to main leaves macOS to the daily run"). `ts-other-os` still
> answers `none` there: the pull request has run its own test files on macOS before the merge.

> **Amendment (2026-12-26, second): on Windows alone during the macOS pause.** `ts_other_os` is then `windows`, and the files are
> not run on macOS before the merge (adr-20261226-ordinary-runs-ask-for-no-macos-runner).
