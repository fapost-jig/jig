---
id: adr-20261218-jig-tests-are-written-in-three-layers
type: adr
status: accepted
date: 2026-12-18
domains: []
paths:
  - "next/ts/test/**"
  - next/ts/tools/test-layers.ts
  - next/ts/tools/budget.ts
  - next/ts/tools/git-count.ts
  - .github/workflows/ci.yml
summary: Why Jig's tests are written in three test layers with real git on a repository built once per file (replacing adr-20261126's recorded answers), why the old kind is held by a ratchet compared with the base in CI, why the 2 s budget is judged on Linux against the run's speed, why git started around the kit is seen by the budget and only measured by a count, and the baseline of 2026-12-18.
reviewed_at: 2026-12-26
---
# Jig's tests are written in three test layers, the old kind is held by a ratchet that only shrinks, and a file of the new kind gets two seconds

## Context

Moving Jig from bash to TypeScript did not make developing Jig faster. The verify queue and the load stayed as they were
(owner, 2026-12-18, spec fast-tests), because the tests were ported from bash one to one. The baseline, measured on
2026-12-18:

- **Local `jig verify`** (`.ai/runtime/jig.db`, task metrics-verify-runs, before #957): 1469, 1868 and 1576 s, plus
  191–565 s waiting for the clone's verify lock. Narrowed runs of a few files took 25–30 s.
  `tools/affected-tests.ts` (#957) selects tests by import graph but cuts through the dispatcher: a change to the core
  leaves the command tests to CI, and a change under `src/cli/` or `tools/` runs the whole suite.
- **The whole TypeScript suite, serially** (the `ts-durations-*` artifacts of the green `main` runs 50360175838,
  50342501657 and 50320079946): 1047–1100 s on Linux, 2625–2805 s on macOS, 8269–10410 s on Windows. That is 400 files.
  `next/ts/test/durations.tsv`, an older Windows run, sums to 7034 s.
- **Git processes per test** (`tools/git-count.ts`):

  | File | Tests | Git processes | Per test | Time |
  |---|---|---|---|---|
  | `upgrade-merge` | 25 | 3801 | 152 | 36.7 s |
  | `task-receipt` | 13 | 1656 | 127 | 30.8 s |
  | `status-git-calls` | 6 | 719 | 120 | 17.4 s |
  | `spec-done-command` | 17 | 169 | 10 | 2.9 s |

  The spec adds `task-promote`: 3188 processes over 56 tests in 181 s. One git process costs about 36 ms on the owner's Mac.
- **What reaches the dispatcher.** 302 of the 400 test files reach the dispatcher (`src/cli/run.ts`) through their
  imports. Most do so only because `task-helpers.ts`, `fixture-helpers.ts` and `config-helpers.ts` import it.
  `node:child_process` is reachable from 378 files, through `helpers.ts`.

The owner ruled out rewriting everything at once, because it would freeze development for weeks with 50 tasks in the
backlog. The owner asked for the tests to be rewritten step by step, and for agents to write new tests the new way from the
first task on.

## Decision

1. **Three test layers** ("layer" here is a layer of tests, not a profile layer of `jig verify`). (1) A function of the core on data. (2) A function of the core with git: one repository per file,
   built once and copied per test, through `coreCtx` of `next/ts/test/kit.ts`. That context wraps its executor in `runExec`
   as `run()` does, pins the clock, fakes the forge, and records the git processes it started. (3) A scenario through the
   whole CLI, only in `next/ts/test/scenario/`, and only for behaviour that is the CLI's. convention-test-layers is the
   practice.
2. **The kit holds the helpers without the dispatcher.** `forge`, `execWith`, `gitEnv`, `git`, `writeFile`, `readFile`,
   `PINNED_NOW`, `prototype`, `copyProject` and `commitAll` moved to `kit.ts`. `task-helpers.ts` and `fixture-helpers.ts`
   re-export them, so no file of the old kind changed. `test/kit.test.ts` checks the re-exports in the text of the two
   modules, without importing them.
3. **The static guard** (`tools/test-layers.ts`, held by `test/test-layers.test.ts` on every run of the suite) has two
   rules for a test file outside `test/scenario/`. First, no value of `src/cli/run.ts` or `src/cli/main.ts` may be
   reachable through its imports, followed through `test/`, `tools/` and `src/cli/`. Second, the file may not itself
   import `exec` from `src/core/exec.ts` or anything from `src/core/os/process.ts`. The tests of the executor are exempt
   by name.
4. **The ratchet.** `next/ts/test/ratchet.tsv` lists the files of the old kind as `<file>\t<tests>\t<reason>`, one line per
   reason a file has. On 2026-12-18 it held 300 dispatcher lines, 39 executor lines and 15 slow lines. A slow file is one
   that reaches neither rule and takes over 1.5 s as the mean on Linux of the three runs above. In-tree, the test holds
   three things: every violator is listed, no listed file stopped being one, and every listed count equals the file's
   count of `test(`/`it(` call sites. Against the base, CI's `ts-checks` checks out two commits and runs
   `node tools/test-layers.ts --base` with the base's list, refusing a new line or a higher count. That is how "no file
   joins" is held, since the list itself cannot know what it held before.
5. **The time budget** is 2 s per file not on the list, scenarios included. A `ts` share on Linux downloads the Linux
   durations of the last three green push runs of `main` that kept them, at most eight runs looked at. A failed download is
   an empty history, never a red share. `node tools/budget.ts` then judges the share: each file's time is divided by the
   run's speed, which is the median of the share's ratios to the history's means over files of at least 0.5 s, needs five
   such files, and is never below 1. A file over 2 s fails the share. Listed files are not judged. macOS and Windows keep
   their durations but are not judged.
6. **Git started around the kit is seen by the budget, not gated by a count.** A test or helper can start git through
   `node:child_process`, `proc` of `helpers.ts`, or a bundle child. That git costs time, and the budget sees time: the time
   of a file's top-level tests and suites, a suite's hooks included, as `tools/durations.ts` sums it. Work at the top level
   of a module, in a top-level `before`, or in the body of a `describe` is not counted, so a file builds its repository
   inside a test or a suite's hook (`repoOnce` builds it in the first test that asks for a copy).
   `tools/git-count.ts` measures git processes per file (a preload that patches `node:child_process`) but gates nothing.
   This answers the open question of spec fast-tests: counting git processes per file in CI is not needed as a gate.
7. **A file of the old kind is deleted only when the new tests show the same result** (owner, 2026-12-18): a case map,
   both green on one tree, and parity on planted faults. Coverage is an extra signal, not the gate.

## Alternatives

- **Recorded answers instead of real git** (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language,
  "One executor": "Tests replace it with recorded answers; a small set of integration tests runs the real `git`").
  Rejected by spec fast-tests: a recording binds every test to the exact git command lines the code runs, so any refactor
  of the core breaks the recordings. This ADR replaces that sentence: the core is tested with real git on a repository
  built once per file (test layer 2) or on data with no git (test layer 1). adr-20261126 carries an amendment naming
  this ADR.

- **A static ban on `node:child_process` for files of the new kind.** Rejected. It is reachable through `helpers.ts`
  (`tmpDir` sits next to `proc`), so 378 of 400 files would be listed, pure tests among them. The list would stop
  meaning "drives the CLI".
- **A git-process count per file as the gate** (a preload in every CI share). Rejected as a gate. It misses grandchildren
  (the bundle, the bash Jig), and its numbers differ by platform where tests skip, so a list derived from it would differ
  by platform. It is kept as a measurement.
- **A budget against one measurement.** Rejected. A loaded runner turns it red.
- **A budget against the mean of history plus this run.** Rejected. A pull request that makes a file 1→5 s passes at a
  mean of 1.8 s, and `main` turns red a run or two later, on somebody else's change.
- **The budget judged on every platform.** Rejected. Windows starts a process at 50–100 ms, so 2 s there is a different
  budget. Linux runs on every pull request, so it is the one platform where a regression is caught before the merge.
- **"Slow" from 2 s.** Rejected. Replaying the three runs put `profile-jvm-scenarios` (mean 2.0 s) over the budget in one
  of them. Four files sit between 1.6 and 2.0 s, and listing them keeps runner noise from failing `main`.
- **Leaving command behaviour to CI, or labelling tests with the command they exercise** (spec fast-tests). Rejected
  there.

## Consequences

- A new test outside `test/scenario/` that imports `task-helpers.ts` (or anything reaching the dispatcher) fails
  `test/test-layers.test.ts` with a message that names the kit and this convention. So does a new test in a listed file.
- An agent fixing a command needs a test of the core (layer 1 or 2) or a short scenario. Sometimes the decision has to
  move into a pure function first. That is the price of the rule, paid in the task that needs it.
- A listed file is rewritten under its own name, or replaced and deleted. It cannot be renamed while listed.
- The count of a listed file is of `test(`/`it(` call sites. A row added to a table that a loop turns into tests moves no
  count, so that growth is held by the rule and by review, not by the check.
- The budget depends on `ts-durations-ubuntu-latest-*` artifacts of `main`, kept 14 days. With none, the run's speed is
  1, and the budget is judged on the raw times.
- convention-ci-gating's row on the TypeScript suite names the two steps, the budget in `ts` and the ratchet in
  `ts-checks`.
- The first file rewritten, `spec-list-text.test.ts`, went from 11 tests, 26 git processes and about 1 s to
  `spec-list.test.ts` and `scenario/spec.test.ts`: 18 tests, 8 + 11 git processes, about 0.6 + 0.8 s. That is no faster
  in sum, because the scenario pays for loading the CLI. The gain is in the heavy files of Phase 2.

## Amendment (2026-12-26): a repeated test goes without a new one

Decision 7 speaks of a file that is rewritten. A test that repeats a test which stays is deleted with no new test in its
place, on the same evidence: every assertion of it names the one that stays, or why it goes, and each planted fault, one for
each behaviour it checked, turns the one that stays red. What only the deleted test held is moved into the one that stays
first. A test no planted fault turns red holds nothing; it is shown to the owner, not deleted on that ground alone
(tasks tests-drop-redundant and tests-drop-redundant-b; convention-test-layers is the practice).

## Amendment (2026-12-19)

adr-20261219-the-time-budget-judges-what-a-change-writes changes decision 5 and the budget
half of decision 6. A file over 2 s among the files of its share no longer fails the share: the same code gave different
verdicts (`land-gates` 2.4 s on `main` run 50461944111, `test-layers` 2.1 s on 50465789565, both green on a rerun, neither
touched by its push). Only the test files a pull request adds or modifies are judged, each timed after the share as three copies side
by side, after a warm-up, in two rounds, against 2 s, the number restated from the calibration of GitHub's runners. The other files are reported. `tools/budget.ts`,
the `ts` job and convention-test-layers follow it.

## Amendment (2026-12-19): loops and scenarios are counted, the list has a version

- The count now sees the tests a loop generates over an array literal or a top-level constant of the file (nested loops
  multiply), and refuses a loop it cannot count in a listed file and in a scenario. So the consequence that a row added to
  a table is "held by the rule and by review, not by the check" no longer holds for tables written as literals.
- Scenarios are held at two tests per file. A file over the limit is listed under the computed reason `scenarios`, which
  the list holds like the others and the time budget still judges: a scenario never leaves the budget for the list.
- The list carries a format version (`# version: 2`). A change of how tests are counted would otherwise read as growth
  against the base's list, since the same file counts higher; against a base of an older version the check compares only
  the lines that version knew, and the committed list must carry the current version so the line cannot be dropped.
- `next/ts/src/**` is added to the convention's paths, so an agent that changes the core gets the practice before it writes
  its first test.
