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
  - .github/scripts/ci-ts-matrix.sh
  - .github/scripts/ci-reuse.sh
  - tests/ci-ts-matrix.t.sh
  - next/ts/tools/affected-tests.ts
summary: Why CI runs the TypeScript suite in a ts job of its own, dealt by time into shares — on Linux alone on a pull request that is not a release, on Linux and Windows on a push to main that releases nothing, on Linux, macOS and Windows everywhere else — with ts-checks and a rollback proof that 0.51.2 reads what the port wrote; which shell tests remain and why .github/scripts stay bash.
reviewed_at: 2027-01-01
---
# CI runs the TypeScript suite in a job of its own, on every platform (on Linux alone for a pull request since 2026-12-16), with a rollback proof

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

> **Amendment (2026-12-25): a key described otherwise.** `config keys --json` also carries each key's description,
> which is the answering reader's own text. `REWORDED` in the same test puts 0.51.2's words back for a key described
> otherwise since (`agent.git_staging`, adr-20261225-the-agent-lands-below-merge-at-the-persons-word) before the comparison.

> **Amendment (2026-12-26): one list of the keys added since.** The rollback proof and the two tests that compare `config` with the
> bash Jig each kept a list of these keys, and `monitor.steps` reached one of the three. `KEYS_AFTER_BASELINE` is now in
> `next/ts/test/baseline-keys.ts`, read by all three; a new key is added there, once.

> **Amendment (2026-12-26): the rollback proof alone reads that list.** The two tests that compared `config` with the bash
> Jig are gone: what they compared is written out in the tests of `config`, and the key rows are compared with 0.51.2 here,
> through `config keys --json`. A key added after 0.51.2 still goes to `next/ts/test/baseline-keys.ts`, once.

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

> **Amendment (2026-12-18): a changed source runs the test files that reach it.** The sentence above, "a source, a
> helper or a fixture of the suite still runs all of it", no longer holds for a source or a helper: under a narrowed
> `jig verify`, `test_next_ts_checks_pass` reads the same `JIG_TEST_CHANGED_FILES` and asks
> `next/ts/tools/affected-tests.ts` which test files reach the changed files — by import, through helpers and
> tools, or by reading a source by path — and runs those with the type check, the schema drift,
> `test/architecture.test.ts`, the bundle and the dependency rules, under the same lock. The walk does not pass
> through the CLI dispatcher (`src/cli/run.ts`, `src/cli/main.ts`, a test's `entryDir`), which imports every command:
> through it most sources reached three quarters of the suite. So a test that drives Jig through `jig <command>` runs
> locally only for its own imports, and CI's `ts` job, which runs the whole suite on every run that tests and gates the
> merge, is what catches a regression only such a test sees (the owner's decision, 2026-12-18). `npm run check` still
> runs for an unscoped run and for every change the graph cannot see: `src/cli/`, a fixture, any other file of the
> package (`package.json`, `tools/`), a path the map sends to the whole `next-ts::` group or to this test, a path it
> does not name, a selection of more than half the suite, and a tool that gives no answer; the log names the path.
> The map is unchanged, so CI's scope is too. Why: every TypeScript task's own `jig verify` ran the ~9-minute suite CI
> runs again, one full run fills a 10-core machine (adr-20260925's amendment of the same day), and four agents' runs
> queued behind each other for half an hour.

> **Amendment (2026-12-21): a generated schema runs the tests of its generator.** `next/ts/schemas/*.json` is no
> longer "any other file of the package": it runs the test files that reach `tools/gen-schemas.ts`, its only reader
> (today `test/schemas.test.ts`), and the whole suite when that generator is missing. Why: every task that added a
> state or config key regenerated a schema and so ran the whole suite locally.

> **Amendment (2026-12-26): a narrowed run never runs the whole suite.** The two amendments above made the whole suite
> the answer for whatever the import graph cannot place, and for a selection of over half the suite. Of the last 60 merges
> whose change reached the suite, 30 of 35 ran it whole, and such a `jig verify` took 20 to 30 minutes on a developer's
> machine while CI's `ts` job ran the same suite again. It also stood against this project's own `verify.full_run: ci`
> (ADR-0041, amendment 2026-10-08), which the shell test bypassed. Now `next/ts/tools/affected-tests.ts` answers with a
> bounded list and the reasons for what it left out, and never with "everything":
>
> - a page, template, profile, adapter, fixture, table, map or `package.json` adds the test files that build its path from
>   the root of the repository or the package (found in the tests' text, so there is no table to keep); a file of `tools/`
>   or a command of `src/cli/` adds the tests that import it; a path with no such test adds none;
> - over half of the suite: only the changed test files and the tests that import or read a changed file directly; still over
>   half: only the changed test files and the tests that read a changed page;
> - a path the tool cannot place, or none of whose tests runs, is printed (`left to CI: <path>: <why>`), and the run's line
>   says `narrowed (<n> of <suite> test files, full set left to CI)`, which `jig verify` counts in its summary. A path that
>   runs a part of its tests is not printed by path: over half of the suite the reached count is printed, and for a source
>   that other tests reach only through the CLI dispatcher the run's line alone says so, as decided on 2026-12-18.
>
> The type check, the schema drift, the architecture test, the bundle and the dependency rules still run every time. An
> unscoped run, `jig verify --full`, CI, and a project whose `verify.full_run` is not `ci` keep the whole check. A selector
> that fails, or answers without its first line, fails the test: it is never read as "nothing to run".
>
> What makes this safe is that a path that reaches `next-ts::` is never `light` for `.github/scripts/ci-scope.sh`, so the
> `ts` job runs the whole suite on every pull request that left something to it. `next/ts/test/affected-tests-here.test.ts` pins
> which test reads which page, and the map holds a line for each. It found two pages with a reader and no line,
> `schemas/json.md` and `schemas/state.md`, whose tests ran nowhere when only the page changed. The price: a regression
> that only an unselected test sees shows up in CI, minutes after the pull request opens, not before it.

> **Amendment (2026-12-16): a pull request runs `ts` on Linux alone.** The TypeScript code is one program for every
> OS, and everything that differs by OS lives in `next/ts/src/core/os/`, held there by `test/architecture.test.ts`
> (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os). So a pull request that is not a release
> runs the whole suite once, on its two Linux shares; the OS layer is checked on every OS where it can differ, by
> `os-adapters` (that ADR's amendment "`os-adapters` runs on macOS and Windows where the OS layer can differ", which
> replaces the earlier amendment of this ADR, "`os-adapters` runs on Linux alone"). A push to `main` or to an epic
> branch, the nightly run, any manual dispatch and a release pull request (scope's `windows` answer is `true`: it
> changes `JIG_VERSION`) run `ts` on all three OSes in the shares above. The platforms and shares are scope's answer,
> not a list in the job: `.github/scripts/ci-ts-matrix.sh <event> <windows>` prints `ts_platforms` (`linux` or
> `all`) and `matrix_ts`, and its tests hold each platform's shares to 1/n..n/n and macOS first. Three second copies
> keep the rule from failing open: `ci-ok.sh` refuses `ts_platforms=linux` on any run but a pull request that is not
> a release, `release` tags only when `ts_platforms` is `all`, and `ci-reuse.sh` reuses a pull request's run only when
> it passed a `ts` share on each of the three OSes (`CR_TS_PREFIX`). Why: on PR #913 GitHub dropped two `ts` macOS
> shares after 15 minutes for want of a runner, and the merge waited on a proof of code that is the same on every OS.
> This narrows the argument of the Context above, "a port that is only proven on Windows after it merged is not
> proven": before the merge the part that can differ by OS is proven on Windows and macOS whenever it changes, and
> the rest is proven there on the push to `main`, before any release is tagged on it. The accepted risk: a break that
> only the whole suite shows on macOS or Windows reaches `main` and is reported by `red-main`.

> **Amendment (2026-12-26): a local run leaves the machine usable.** One test file per core took the whole machine, and a
> narrowed `jig verify` of 222 files at four at a time still 6.9 to 8.0 of 8 cores, other programs included: a file keeps more
> than one core busy through the git, node and sh processes it starts, so a number of files is not a number of cores. Outside CI:
>
> - **a quarter of the cores, one file at least**, in `tools/test.ts` (`concurrencyFor`) and in `tests/run.sh` for its own tests;
>   one table of cores and files holds both, in `test/test-tool.test.ts` and `tests/runner.t.sh`. `--concurrency`, then
>   `JIG_TEST_JOBS`, win over it. `tests/run.sh` exports the number it came to, so a runner a test starts does not take a
>   machine of its own (in CI too: a test there does not see `CI` and would take the local number), and tests of one run that
>   start test files take turns (`_nts_test_files`);
> - **on a Mac, the git behind Apple's `/usr/bin/git`** (`realGitDir`, `_run_real_git_dir`). The shim asks xcrun for the real git
>   at every start: 9.3 ms against 4.0. Git's own exec path goes first on PATH, only when the git found there is the shim
>   and `xcrun -f git` and the exec path name files that exist. It holds git's programs alone; the `bin` beside them would put
>   Apple's python3, make and clang before the person's. A stub or a git of the person's own that comes earlier stays first.
>
> CI sees neither: the same number of files, the same PATH, the same limits. `JIG_TEST_TIMEOUT` is 3600 by default outside CI,
> since the whole suite is one shell test and runs on fewer cores there.
>
> Measured on an 8-core M1 (macOS, 11 files, 109 tests, three runs each in turn, busy cores with 1.4 to 1.6 of other programs in
> them): four files at a time with the shim 5.8 to 5.9 cores, 11.4 to 11.6 s, 39 s of processor time; the new default 3.9 to 4.0
> cores, 12.3 to 12.4 s, 25 s.
>
> Rejected, by the same measurements: `nice` (the person's work on eight threads beside the tests took as long with `nice -n 10`
> as without it); macOS `taskpolicy` (`-c background` moves the tests to the four slow cores and doubles their time,
> `-c utility` gained less than the runs differ); a link to git in a directory of the run's own (git then looks for its other
> programs where Xcode would be). Nothing was found to do about `fseventsd` and Spotlight, at 0.1 to 0.2 of a core each: the events are the repositories the
> tests create in the temporary directory, which Spotlight does not index, and `.metadata_never_index` in a directory was seen to
> change nothing.

> **Amendment (2026-12-26): a push to main leaves macOS to the daily run.** The owner's decision. Three of the last six runs of
> `main` (51950349564, 51962748669, 51969638484) were red only because GitHub gave no macOS runner within 15 minutes; no test
> failed in them. A push to `main` asked for four macOS jobs, two of them the whole suite for 11 to 15 minutes, and the scheduled
> run repeats that suite once a day. So `ci-ts-matrix.sh <event> <windows> <branch>` answers `ts_platforms=linux-windows` for a
> push to `main`. The bash suite's macOS share and `os-adapters` still run there. macOS stays in the push in three cases, and
> whenever GitHub or origin cannot say:
>
> - **The declared version has no release tag on origin.** `release` tags only a run whose `ts_platforms` is `all`. The tag is
>   asked for, not whether this push changes the version: a version whose own push was red is released by a later one.
> - **A `red-main` issue is open.** What mends `main` may be a mend for macOS, and is then proven at once. `red-main.sh` closes the
>   issue on a run of both whole suites on every platform; a push whose bash suite is `selected` leaves it, as before, to the
>   daily run, and until then every push runs macOS.
> - **The last green scheduled run started 36 hours ago or more.** The daily run can fail to come: GitHub drops scheduled runs
>   under load, and keeps one run pending per concurrency group, so a push to `main` that comes while the daily run waits for
>   another takes its place. Nothing reports a run that never ran, so every push does its work until a daily run is green.
>
> `ci-ok.sh` accepts `linux-windows` on a push to `main` alone, so the scheduled run can never lean on itself. `ci-reuse.sh` and
> `ci-nightly-tested.sh` needed no change: the first counts only a pull request's run with macOS shares, the second only scheduled
> runs. A push to an epic keeps every platform, for no scheduled run tests an epic.
>
> The price: a break that only macOS shows, outside the test files the pull request itself changed (`ts-other-os`), is found
> by the next daily run instead of after the merge, and may lie in any of the day's merges; the `red-main` issue lists them. GitHub starts
> the scheduled run hours after its 03:17 UTC (09:10 to 10:31 UTC on the ten days before this).
>
> This narrows what adr-20261016-the-suite-runs-in-shares-on-every-platform, adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os
> and adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows say of a push to `main`: "every platform" there is
> Linux and Windows for `ts`, and macOS once a day.
>
> Rejected: a concurrency group of its own for the scheduled run (it would not help with a run GitHub drops, and a daily run green
> on an older commit could close the issue a newer red push has just opened); Intel macOS runners for these shares (arm64 is what most Macs are, and `main` is where it is proven); more re-runs of
> jobs no runner took (each waits another 15 minutes for the same shortage).

> **Amendment (2026-12-26, second): the rule moves to `ci-macos.sh` and covers every macOS job.** adr-20261226-ordinary-runs-ask-for-no-macos-runner:
> `ci-ts-matrix.sh` takes that script's answer in place of the branch. The bash suite's macOS share and `os-adapters` leave an
> ordinary push to `main` too, and during the pause that ADR describes only an untagged version keeps macOS in a push; an open
> `red-main` issue and a late daily run do not.

> **Amendment (2027-01-01): a field and an action added since.** `task list --json` is no longer compared whole either, as the
> 2026-12-16 amendment on keys said of every read but `config keys`: `NEW_TASK_FIELDS` and `NEW_ACTIONS` in the rollback test
> name the task fields (`route`) and action ids (`switch-to-base`) 0.51.2 does not have. They are for what a reader works out
> as it answers, never for something stored in a project's files.

> **Amendment (2027-01-01, second): the way forward from the rollback target.** The `rollback` job runs every test file of
> `next/ts/rollback/`, and a test that runs the real 0.51.2 belongs there, since it costs more than a file of the suite may
> take. `upgrade-from-bash.test.ts` is the second one: 0.51.2's own `jig upgrade --json` hands the upgrade to this code and
> reads back its data, and the code of its refusal.
