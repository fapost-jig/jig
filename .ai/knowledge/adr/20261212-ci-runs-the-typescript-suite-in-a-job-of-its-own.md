---
id: adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own
type: adr
status: accepted
date: 2026-12-12
domains:
  - verify
paths:
  - .github/workflows/ci.yml
  - next/ts/tools/test.ts
  - next/ts/tools/durations.ts
  - next/ts/test/durations.tsv
  - "next/ts/rollback/**"
  - tests/next-ts.t.sh
  - .github/scripts/ci-ok.sh
  - .ai/verify/shell.map
  - tests/lib/next-ts.sh
summary: Why CI runs the TypeScript suite in a ts job of its own, dealt by time into shares on Linux, macOS and Windows on every run that runs the suite, with ts-checks and a rollback proof that 0.51.2 reads what the port wrote; which shell tests remain and why .github/scripts stay bash.
reviewed_at: 2026-12-16
---
# CI runs the TypeScript suite in a job of its own, on every platform, with a rollback proof

## Context

The stack-migration epic moved every command of Jig to TypeScript under `next/ts/` and deleted the bash
implementation (task delete-bash). Its tests went with it: what the bash suite checked about commands now lives in
`next/ts/test/*.test.ts`, about 170 files run by node's test runner. Until this task that suite reached CI one way only:
`tests/next-ts.t.sh`, a shell test, ran `npm run check` inside the bash runner's `test` and `test-windows` shares. That
had three faults.

- One shell test was one share. Whichever share drew `test_next_ts_checks_pass` ran the whole TypeScript suite while
  the others ran short shell tests, so the slowest share was that one: about 8 minutes on Linux, over 40 on Windows.
- A failure printed its first few blocks. On Windows under Git Bash 46 tests failed and the log showed a handful, so the
  failures could not be fixed one round at a time.
- Windows ran it only where the bash suite ran Windows — main, the nightly run and a dispatch
  (adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour). The rewrite exists for Windows users
  (stack-migration spec, "Goal and problem"); a port that is only proven on Windows after it merged is not proven for
  them.

The spec also asks for a rollback proof ("Which tests run where"; owner, 2026-11-27): a person who installs 1.0 and
goes back with `jig self-update --version 0.51.2` must find their project readable by 0.51.2.

## Decision

- **A `ts` job runs the suite**, on every run whose scope runs the suite (`full`, and not a reuse of a pull request's
  run): two shares on Linux, three on macOS, six on Windows under Git Bash, at most eight at a time off `main`, Windows first
  (the 2026-12-12 amendment of adr-20261016-the-suite-runs-in-shares-on-every-platform). The Windows shares run on every such run,
  pull requests included, not only where the bash suite's Windows signal fires; this amends
  adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour for the TypeScript suite (its amendment of
  2026-12-12). The bash
  `test-windows` shares keep that ADR's rule.
- **`next/ts/tools/test.ts` is the one way the suite is run**, by CI and by `npm test` on a developer's machine. It
  gives a test the environment `tests/run.sh` gives a shell test: HOME of the run's own, no system git configuration,
  a fixed identity, and none of the variables that describe another run (CI, a verify's scope, a Jig process's exports,
  git location variables, secrets).
- **Shares are dealt by time.** `next/ts/test/durations.tsv` holds the seconds each file took on Windows, the slowest
  platform; `--shard i/n` deals the files longest first to the share with the least so far, and a file the table does
  not know costs the table's mean. Every share uploads what its files took (`--durations`, `tools/durations.ts`); the
  table is refreshed from those artifacts when the shares drift apart, by hand, in a pull request.
- **`ts-checks`** runs, once on Linux, what `npm run check` adds to the tests: the type check, schema drift, the bundle
  and the dependency rules.
- **`rollback`** runs `next/ts/rollback/rollback.test.ts` on Linux and on Windows: the port writes a project — tasks
  with a class change, a dependency, priorities, an artifact, local config, a knowledge document — and 0.51.2's own
  dispatcher, checked out from the `v0.51.2` tag, must list the same tasks, queue and config keys, show the same tasks,
  pass its knowledge check and report status. macOS adds nothing to a bash reading files that Linux does not.
- **The three jobs gate like the rest**: `ci-ok` requires them whenever the suite runs, and `release` waits for them.
- **`tests/next-ts.t.sh` stays for a local `jig verify`**, where it is how the TypeScript suite reaches the shell
  runner, and prints every failure. CI skips it (`JIG_TEST_SKIP`) because the `ts` job already ran the suite.
- **The shell tests that remain are the ones whose subject is shell**: the installer and the profile libraries it ships
  (`install`, `globalskill`, `profile-lib`); the CI scripts (`ci-*`, `changelog-check`, `epic-pr-check`,
  `main-green-check`, `red-main`, `release-tag`); the runner itself (`runner`, `run-record`, `fixtures`); the hook
  scenes that drive the shipped launcher through a shell (`notify-hook-ts`, `session-hooks-ts`); the routing evals,
  the repository's knowledge check and the shell lint (`routing`, `repo-knowledge`, `shell-lint`); and `next-ts` above.
- **`.github/scripts/*.sh` stay bash.** The `scope` job decides what a run tests before anything installs Node; the
  scripts are CI's own, never installed in a project, and each has its test under `tests/`. Rewriting them would add a
  Node setup to the job every run waits on and change nothing a user sees.

## Alternatives

- **Keep the suite inside the shell runner and add shares.** The suite is one shell test; more shares do not divide
  it.
- **Windows only where the platform signal fires, as for bash.** The signal reads a diff for line endings and MSYS
  paths in shell; the TypeScript failures this task fixed — a drive letter dropped from a relative link, a `C:\`
  worktree root read as relative, paths compared in two forms — would not have fired it.
- **node's own `--test-shard` alone.** It deals files one by one in name order; on Windows that put 7 minutes in one
  share and 16 in another (run 48984657387). Dealing by time needs a table, which is kept beside the suite.
- **Prove rollback by reading files with a parser of 0.51.2's formats.** It would prove the parser, not 0.51.2; the
  only reader that matters is the version a person goes back to.

## Consequences

- A pull request that runs the suite pays the Windows shares. Their slowest share is the run's wall time on Windows
  and is held to about ten minutes by the share count and the table; when it drifts past, refresh the table or add a
  share.
- A new test file starts at the mean and is dealt correctly once the table is refreshed.
- The rollback test needs the `v0.51.2` tag in the checkout; each job fetches it. When the rollback target changes, the
  tag in the workflow and in `next/ts/test/helpers.ts` changes with it.
- `ci-ok.sh` and its tests, and `tests/ci-workflow.t.sh`, know the three jobs; a new job must be added to both, as
  before.
- On `reuse` the three jobs are skipped, and `ci-reuse.sh` reads only the bash shares of the pull request's run. Reuse is
  inert today (conventions/ci-gating.md); the day it returns, it must also require the pull request's `ts`, `ts-checks`
  and `rollback` to have passed.

> **Amendment (2026-12-16): `os-adapters` runs on Linux alone.** Its files are part of the `ts` suite
> (`test/**/*.test.ts`), which runs them on macOS and Windows on every run that runs the suite; its own macOS leg
> waited minutes for a runner and, on pull requests of specification files only, was abandoned and blocked
> `ci-ok`. It is one Linux job on every run, still required by `ci-ok.sh`. See
> adr-20261216-a-release-pull-request-runs-every-platform.
>
> The same decision revives reuse for a release pull request. The condition named above holds: `ci-reuse.sh`
> counts a pull request's run only when every job outside `CR_PR_SKIPS` succeeded, so its `ts`, `ts-checks` and
> `rollback` must have passed (`tests/ci-reuse.t.sh`, the run whose TypeScript jobs did not pass).

> **Amendment (2026-12-16): two macOS shares, listed first.** The `ts` job now runs two macOS shares, not three, and
> lists them first in its matrix, then Windows, with Linux last: under `max-parallel: 8` the three macOS shares waited
> 3.9–11.5 minutes for a slot behind Windows and Linux on pull requests. The numbers and the price are in the
> 2026-12-16 amendment on the TypeScript suite's macOS shares in adr-20261016-the-suite-runs-in-shares-on-every-platform.

> **Amendment (2026-12-16): a key added after the rollback target.** The rollback proof compares `config keys --json`
> of both versions, and that read lists the keys of the reader that answers: a key added since 0.51.2 is missing from
> 0.51.2's answer by nature. `KEYS_AFTER_BASELINE` in `next/ts/rollback/rollback.test.ts` names such keys
> (`housekeeping.extract_ttl`, adr-20261216-task-metrics-are-captured-at-stage-ends) and drops them from this
> code's answer before the comparison; every other read is still compared whole. 0.51.2 reports an unknown key and
> never refuses it, so rolling back leaves it in the file, unread.

> **Amendment (2026-12-16): more than one key after the rollback target.** `KEYS_AFTER_BASELINE` names every key
> added after 0.51.2, not only the one above: now `housekeeping.extract_ttl` and `autopilot.runner`.

> **Amendment (2026-12-16): a changed test file runs itself locally.** `.ai/verify/shell.map` sends
> `next/ts/test/*.test.ts` to `next-ts::test_next_ts_named_test_files_pass` instead of the whole suite: the test
> runs the type check and the test files the narrowed `jig verify` named, alone (seconds, not the ~9 minutes of
> `npm run check`). The list travels two hops: the shell profile hands its `tests/run.sh` the run's scope
> (`JIG_VERIFY_SCOPE`, `JIG_VERIFY_FILES`, as 0.51.2's `verify.sh` did; ADR-0041's amendment of the same day), and
> `tests/run.sh`, which drops `JIG_VERIFY_FILES` for every test, hands the path on as `JIG_TEST_CHANGED_FILES`. The
> test skips when no list names a test file, which is every CI run: the `ts` job runs the suite there; it skips too
> when every test of the named files skips on this platform, and a named file that was deleted runs the type check
> alone. A source, a
> helper or a fixture of the suite still runs all of it. The line's decision must never be `-`:
> `.github/scripts/ci-scope.sh` reads the same map, and a `-` would make a pull request that changes only a test file
> light, with no `ts` job.
