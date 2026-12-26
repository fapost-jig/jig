---
id: adr-20261217-ci-re-runs-a-job-no-runner-took
type: adr
status: accepted
date: 2026-12-17
domains:
  - verify
paths:
  - .github/workflows/ci-rerun.yml
  - .github/scripts/ci-rerun.sh
  - .github/scripts/red-main.sh
summary: Why a ci run whose only failures are jobs GitHub never gave a runner is re-run once by the ci-rerun workflow, and why a job that ran and failed never is.
reviewed_at: 2026-12-26
---
# A `ci` run whose only failures are jobs GitHub never gave a runner is re-run once, automatically

## Context

On 16 and 17 December 2026 `main` was red in most of its runs, and no code had caused it. Every one of
the 26 macOS jobs cancelled in 80 runs of `ci` (`ts`, `os-adapters`, the shell suite) had no runner
name, no step, and GitHub's own annotation "The job was not acquired by Runner of type hosted even
after multiple attempts", with a notice about capacity on macOS arm64. GitHub cancels such a job
fifteen minutes after it was queued, whatever `timeout-minutes` says (`ts` has 30). `ci-ok` fails on a
job that never started, as it must (conventions/ci-gating.md: a runner that never started looks
identical to a skip nobody decided), so `main` went red, `red-main` opened its issue, and a release
waited (`main-green-check` refuses a release pull request onto a red `main`) until a person re-ran the
failed jobs by hand.

## Decision

A separate workflow, `.github/workflows/ci-rerun.yml`, runs on `workflow_run` when a `ci` run
completes, and asks `.github/scripts/ci-rerun.sh` whether to run `gh run rerun <id> --failed`. The
script says yes only when all of these hold:

- the run's conclusion is `failure` (a run a newer push cancelled is `cancelled` and is left alone);
- it is the run's first attempt: one automatic re-run, never more;
- the run's commit is still the tip of its branch, read from the repository (a re-run restarts
  `release` too, and must not tag a commit `main` has moved past; a fork's branch answers 404 and is
  not re-run);
- every job of that attempt that did not succeed, `ci-ok` apart, was cancelled with no step, no runner
  and the annotation above, and there is at least one.

A job that ran a step and failed, or was cancelled after it started, is never re-run: a retry must not
hide a test that fails on code. `ci-ok` still fails on a job that never started. `red-main` asks the
same script (without `--apply`) and opens no issue for a run that will be re-run; the re-run reports as
any run does. A question GitHub did not answer is never a yes.

## Alternatives

- **A longer `timeout-minutes`, more shares, or shares by duration.** Rejected: the cutoff is GitHub's
  wait for a runner, not our limit; nothing of ours ran.
- **Fewer macOS jobs on `main`, or Intel macOS runners.** Rejected for now: it narrows what `main` tests
  on macOS (adr-20261212, adr-20261016), and nothing showed the Intel pool to be freer.
- **Read a never-started job as green in `ci-ok`.** Rejected: that is the green over nothing
  conventions/ci-gating.md exists to prevent.
- **Re-run inside `ci` itself.** Impossible: a run cannot be re-run while it is in progress.
- **Two automatic re-runs.** Rejected: a re-run made with the workflow token may raise no new
  `workflow_run` event, so a chain of two cannot be relied on, and `red-main` would stay silent on a
  second attempt waiting for a re-run that never comes.

## Consequences

- A `workflow_run` workflow runs from the default branch, so `ci-rerun.yml` and the script can be proved
  only on `main` after they merge; the script's tests (`tests/ci-rerun.t.sh`) stub GitHub.
- `ci-rerun.yml` holds `actions: write`; it checks out the default branch and runs no code of a pull
  request.
- A second attempt that fails the same way is red and reported: capacity that does not come back in
  fifteen minutes is a person's to see.
- `tests/red-main.t.sh` stubs the same GitHub calls as `tests/ci-rerun.t.sh`; a change to what the
  script asks changes both, and `.ai/verify/shell.map` runs `red-main::` when the script changes.

> **Amendment (2026-12-22): a pull request's macOS share runs on Intel.** "Intel macOS runners" was rejected
> above because nothing showed that pool to be freer. On 2026-12-22 it was: pull request #995 lost its one
> macOS job (`macos-latest 1/1 (selected)`) six times in two and a half hours, each time cancelled unstarted, and in a
> probe started in that shortage `macos-15-intel` had a runner in 5 seconds and passed the tests it was
> given, while `macos-15` and `macos-26` on arm64 were still queued a minute and a half later
> (`macos-26-intel` had a runner in 10 seconds too, and failed those tests for a reason nobody looked into).
> So `ci-matrix.sh` gives a pull request that is not a release `macos-15-intel` for its `selected` share.
>
> What stays on `macos-latest`: `main`, the nightly run, a dispatch, a push to an epic and a release pull
> request, because `ci-reuse.sh` counts a macOS share by that name and because arm64 is what most Macs are.
> So do a pull request's `os-adapters` and `ts-other-os` legs, which run only when it changes the OS layer or
> a TypeScript test file. Those runs can still wait on the same shortage. The price: a break only arm64 shows
> appears on `main` and not on the pull request. Undoing it is one value, `CM_PR_MACOS`.
>
> Homebrew builds no bottle of shellcheck for macOS on Intel, and the probe above left that step out: on the first
> real run (51146282153) `brew install shellcheck` compiled it from source for over 21 minutes before any test. An Intel
> runner therefore takes shellcheck's released binary at a pinned version and checksum; arm64 keeps Homebrew. A tool
> the macOS share needs later has to be checked for an Intel bottle first.

> **Amendment (2026-12-26): fewer macOS jobs on `main`.** Rejected above "for now"; the re-run did not make up for the shortage: of
> three runs of `main` red for want of a runner, one was re-run and got none again, and two were not re-run, for `main` had moved
> on. The owner took the two `ts` macOS shares out of an ordinary push
> to `main` (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, "a push to main leaves macOS to the daily run"). The
> re-run stays for the macOS jobs that are left.

> **Amendment (2026-12-26, second): ordinary runs ask for no macOS runner at all.** adr-20261226-ordinary-runs-ask-for-no-macos-runner
> pauses the macOS jobs of pull requests, so the `macos-15-intel` share above is planned by none until the pause ends. The re-run
> stays for the runs that keep macOS.
