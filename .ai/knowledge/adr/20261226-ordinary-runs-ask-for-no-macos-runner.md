---
id: adr-20261226-ordinary-runs-ask-for-no-macos-runner
type: adr
status: accepted
date: 2026-12-26
domains:
  - verify
paths:
  - .github/scripts/ci-macos.sh
  - tests/ci-macos.t.sh
  - .github/workflows/ci.yml
  - .github/scripts/ci-ok.sh
  - .github/scripts/ci-ts-matrix.sh
  - .github/scripts/ci-matrix.sh
  - .github/scripts/ci-os-adapters.sh
  - .github/scripts/ci-ts-other-os.sh
summary: "Why, while GitHub is short of macOS runners, a pull request that is not a release and a push to main ask for none: one answer from ci-macos.sh for all four jobs with a macOS leg, which runs keep macOS, how a release still cannot be tagged without it, what is found later for it, and when CI_MACOS_PAUSED goes back to 0."
---
# Ordinary runs ask for no macOS runner while GitHub is short of them

## Context

GitHub cancels a job that no hosted runner took within 15 minutes, and `ci-ok` fails on it. Seven failed runs of `main` between
2026-12-24 and 26 (51564083599, 51910440013, 51944827129, 51950349564, 51962748669, 51962763038, 51969638484) had only such
jobs, all on macOS; no test had failed. The automatic re-run (adr-20261217-ci-re-runs-a-job-no-runner-took) waits for the same
runners, and leaving the two `ts` shares to the daily run (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, "a push
to main leaves macOS to the daily run") was not enough: in each red run that decision was made on, the bash suite's share or
`os-adapters` had gone without a runner too.

The owner, 2026-12-26: a fault in our code is mended; for a shortage at GitHub the macOS checks are switched off for a time, and
the whole suite is then run on a Mac by hand at least once, on one of the pull requests.

## Decision

- **One script answers for the whole run.** `.github/scripts/ci-macos.sh <event> <windows> <branch>` prints `macos=<true|false>`.
  `scope` asks it once, before the light and the full run part, and hands the answer to the four scripts that plan a macOS
  job: `ci-ts-matrix.sh`, `ci-matrix.sh`, `ci-os-adapters.sh` and `ci-ts-other-os.sh`. `false` takes macOS out of each and
  leaves Linux and Windows as they were; `true` lets each apply the rule it had. When the script fails, the answer is `true`.
- **While `CI_MACOS_PAUSED` is 1**, a pull request that is not a release and a push to `main` get `false`. The scheduled run,
  a dispatch, a push to an epic and a release pull request get `true`.
- **A push to `main` whose version has no release tag on origin gets `true`**, and so does one where that cannot be told.
  `release` needs `macos` and `ts_platforms` of every platform, and waits for `os-adapters`, which it did not before.
- **`release` runs only when no job it waits for was cancelled.** `!cancelled() && !failure()` passes over a job that no runner took:
  its result is `cancelled`, and the run itself goes on. In run 51962748669 the macOS jobs were cancelled at 14:57 and the
  tag step ran at 15:04, so a new version would have been tagged without macOS.
- **The other two exceptions of a push do not hold during the pause**: an open `red-main` issue, and a last green daily run
  36 hours old. Both come true in the shortage itself. The daily run gets no runner, every push then asks for one, and
  `main` stays red until GitHub has spare Macs. An open issue is closed by the next green daily run.
- **`ci-ok.sh` holds every plan to the answer**: `false` anywhere but on those two kinds of run is refused, and so are shares of
  the bash suite, `ts`, `os-adapters` or `ts-other-os` that disagree with it.

## When the pause ends

Set `CI_MACOS_PAUSED=0` when the scheduled run has been green on its first attempt five days in a row. The notes task of each
release looks at it (`CONTRIBUTING.md`). Pull requests then get their macOS jobs back, the bash suite's share on
`macos-15-intel` included. A push to `main` keeps leaving macOS to the daily run, all of it and not `ts` alone, with all three exceptions
in force: the pull request has run its macOS checks before the merge, and the reasons for `ts` hold for the short jobs too.

> **Amendment (2026-12-27): the pause ends before its five days, and the switch stays.** The owner set `CI_MACOS_PAUSED=0` on the
> last pull request before a release, after one daily run that was green on its first attempt: everything has to pass on a Mac before
> the release, and not in the daily run after it. That pull request runs the whole suite on macOS by a manual dispatch of `ci` on its
> branch, since its own macOS jobs hold `ts` to the test files it changes. When the shortage comes back, set the switch to 1; the five
> days are then the rule again, unless the owner says otherwise.

## Consequences

- A break that only macOS shows is found by the daily run, not on the pull request, and a daily run that got no runner twice
  does not find it either. No version is tagged before a run of every platform is green, so it cannot reach a release.
- So the whole suite is run on a Mac by hand (`tests/run.sh`, and `npm run check` in `next/ts`): once on the first pull request
  that joins several tasks after this one, and again when the daily run has had no runner for days.
- A re-run hides no failed test: `ci-rerun.sh` re-runs a job only when no runner ever took it.

## Alternatives

- **Intel runners for `os-adapters` and `ts-other-os` too**, as the bash suite's share on a pull request has them. They came in
  seconds during one shortage, on one probe; the owner chose the pause. The first thing to try if it lasts.
- **More automatic re-runs.** Each waits another 15 minutes for the same runners.
- **A macOS job allowed to fail.** `ci-ok` would then pass over a job that never ran, which
  convention-ci-gating forbids: a real failure would look the same.
