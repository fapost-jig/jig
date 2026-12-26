# Fast tests — Jig's own tests rewritten for TypeScript, step by step

Summary: Jig's test suite moves, file by file alongside ordinary work, from bash-era scenarios that drive the whole CLI
against real git to tests of the core's functions, so that a change is checked locally in minutes by the tests that
exercise it — and every new test is written that way from the first task on, so the problem stops growing.

Depth: deep, with the independent failure hunt — the change touches how all of Jig is tested, and a rewrite of this size
can silently lose checks.

## Idea

The owner, 2026-12-18:

> переход с бэша на ТС не дал прироста скорости для разработки, очередь на верифай как была так и осталась, нагрузка как
> была так и осталась. Тесты локально гоняются полностью в большинстве случаев. мы потратили две недели на переписывание
> и все в пустую

(The move from bash to TypeScript did not speed up development; the verify queue and the load are as they were; tests
run in full locally most of the time.)

> так может сами тесты нужно изменить?

(So maybe the tests themselves need to change?)

> кол-во тестов будет рости, делать сейчас костыль к которому вернемся через месяц не нужно

(The number of tests will grow; a workaround we come back to in a month is not wanted.)

> сейчас это все выглядит как переписать все с нуля. это значит заморозить развитие еще на две недели минимум. у меня в
> бэклоге на сейчас 50 задач, плюс спецификации, некоторые пойдут другим разработчикам

(Rewriting everything at once would freeze development for two more weeks; there are 50 tasks in the backlog, and some
go to other developers.)

> я думаю нужно начать с тестов, и переписывать их шаг за шагом. при этом нужно уже дать агенту команду, новые тесты
> писать по новому. Для этого первой задачей нужно подготовить базу

(Start with the tests and rewrite them step by step; agents must already write new tests the new way; the first task
prepares the base for that.)

> в рабочем коде ускорение видно, но если можно еще ускорить, было бы супер. Меня сейчас раздражает именно разработка
> самого джига.

(The speed-up in the shipped code is visible, more would be welcome; what irritates is developing Jig itself.)

## Goal and problem

- Who is worse off without this, and how: the owner, colleagues and agents developing Jig. Measured on 2026-12-18:
  - local `jig verify` runs before #957 took 1469, 1868 and 1576 s, plus 191–565 s waiting for the clone's verify lock
    (`.ai/runtime/jig.db`, task metrics-verify-runs);
  - the whole TypeScript suite is 7034 s run serially (`next/ts/test/durations.tsv`), 396 files, ~194k lines of tests
    against ~67k lines of source;
  - 302 of 396 test files drive Jig through the CLI dispatcher (`src/cli/run.ts`) against real git repositories:
    `task-promote` runs 56 tests with 3188 git processes in 181 s, `upgrade-merge` 25 tests with 3800 in 75 s,
    `findings-policy` 10 tests with 526 in 42 s (half of it not git); one git process costs ~36 ms on the owner's Mac;
  - #957 (`next/ts/tools/affected-tests.ts`, 2026-12-18) selects tests by import graph and cuts through the dispatcher:
    a source file now reaches 21 test files at the median instead of 306, but the 302 command tests are never selected
    locally — they are left to CI, so a local run is either fast and blind to them or the whole suite.
  - CI did get faster with the port (Windows shards 30–42 min × 10 → 8–11 min × 6; macOS 21–24 → 8–14; Ubuntu
    7–12 → 5). The local loop did not, because the tests were ported one to one from bash.
- What is true when the work is done: a typical change under `next/ts/src` is checked locally in 3 minutes or less,
  type check included, by the tests that exercise it, command behaviour included; the whole suite runs serially in 15
  minutes or less; no test outside the scenario folder drives the CLI; and the time does not grow back as tests are
  added, because a check refuses tests of the old kind.

## Stress test

- Hidden assumptions — "this holds only if …":
  - Most tests can check a core function with git still real but cheap (one repository per file, copied), or with facts
    handed in as data — "and if not?": a domain that cannot be tested that way needs the repository facade (Set aside),
    filed as its own item when the first one meets it.
  - #957 already removed part of the pain — "and if not?": the baseline of Phase 1 shows it, and nothing in the plan
    depends on it.
  - Agents follow a rule they are given by `jig context` — "and if not?": the architecture check refuses the old kind
    regardless.
- The main trade-off: the rewrite is spread over weeks of ordinary work instead of a freeze; old and new tests coexist
  until the list of old files is empty.
- The weakest point: the planted faults are chosen by the agent rewriting the file — a fault set that misses quoting,
  Windows paths, CRLF or hooks lets a deleted bash-era scenario take such a check with it.
- Failure modes — cause, what breaks, the signal that shows it (independent failure hunt, 2026-12-18):
  - The migration runs on a busy main (272 commits in `next/ts/src` in 30 days, 79 in `core/task`); agents copy the
    nearest example, which is old → the old kind grows faster than it shrinks → the ratchet list stops shrinking or the
    count of tests importing `cli/run.ts` rises. Answered by the ratchet and the rule in knowledge from the first task.
  - A test calling a command or core function directly skips `run()`'s `runExec` wrapper (the run's cache of git and
    forge reads, adr-20261212-a-run-remembers-gits-answers-to-reads) → stale-cache bugs become invisible → bugs of the
    "reported the old branch" kind found only end to end. Answered by the test context wrapping `runExec`.
  - Command handlers under `src/cli/` (22 files) and anything every test imports become hubs → `affected-tests.ts`
    answers ALL on the most common edits → the share of narrowed runs answered ALL stays high. Open question.
  - A coverage gate measures lines, not git behaviour → regressions in areas deleted scenarios caught. Answered by the
    owner's gate of the same result (case map, both green, planted faults) and by keeping 1–2 real-git scenarios per
    command; the weakest point above.
  - A per-file time budget recorded on one machine fails on another (Git for Windows 50–100 ms per process, the Mac
    paging) → agents move files into the scenario folder to dodge it → that folder keeps growing. Answered by comparing
    with the mean of recent green runs, and by the ratchet covering the scenario folder too.
  - The guard is dodged without breaking it (git through `node:child_process`, a helper, a subprocess of the bundle) →
    slow tests come back outside the scenario folder → git processes per test outside it creep up. Open question.
  - A shorter verify chain loses the environment `tools/test.ts` gives a test (its own HOME, a fixed identity, no system
    git configuration, dropped variables) → local and CI results disagree. Applies to the Set-aside item.
  - Code reads `.git` from disk outside any git call (`storage/revision.ts`, `checkout/share.ts`,
    `storage/housekeeping.ts`) and 16 files start git by other paths → a facade would need a raw escape hatch. Applies
    to the Set-aside facade.
- Other shapes considered, and why this one:
  - Everything at once — a typed repository facade over all 294 `git(ctx, …)` call sites in 74 files, an in-memory
    model of the repository with contract tests against real git, the core split into "decide" and "do", then every
    test rewritten. Rejected by the owner: it is a rewrite from scratch that freezes development for weeks, with 50
    tasks in the backlog and other developers on main.
  - Narrowing the verify map alone, or letting a local run leave ALL to CI (task local-verify-leaves-all-to-ci).
    Rejected by the owner: a workaround that the growth of the suite overtakes within a month.
  - Recorded git answers per argv (the promise of adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language).
    Rejected: it binds every test to the exact git commands the code runs, so any refactor of the core breaks the
    recordings.

## Scope and non-goals

- In scope: `next/ts/test/**`, its helpers and the checks that hold its shape (`test/architecture.test.ts`, a duration
  budget), the rule of test layers in knowledge, local refactors in `next/ts/src` that a rewritten test needs (a decision
  moved into a pure function), `.ai/verify/shell.map` and `next/ts/tools/affected-tests.ts` where the new tests need them.
- Not doing: a freeze of main or an epic; a repository facade or an in-memory git model up front; changes to installed
  projects or the stock profiles; the shell scenes of the hooks under `tests/`.

## Decisions

- Step by step on main, no epic — rejected: an epic and a rewrite at once, because it freezes development (owner,
  2026-12-18); every item makes verify and CI faster by itself, and other developers keep working on main.
- The first task prepares the base, and from it every new test is of the new kind: the rule in knowledge reaches every
  agent touching `next/ts/test/**` through `jig context`, and a check refuses what breaks it.
- Three layers of tests: a core function on plain data, with no process; a core function with git, one repository per
  file built once and copied; a scenario through the whole CLI, only in a folder of its own and only where the behaviour
  is the CLI's (exit codes, output, the dispatcher). Rejected: tests labelling the command they exercise, because labels
  go stale silently; leaving command behaviour to CI, because that is today's blindness.
- The test context the helpers give wraps the executor in `runExec`, as `run()` does, so the run's cache of git and
  forge reads stays under test.
- A ratchet: today's files that break the new rule are listed, the list may only shrink, and no file joins it.
- A per-file time budget for files of the new kind, failing CI, compared with the mean of recent green runs, not with
  one measurement — rejected: a warning, because warnings stop being read within a week.
- The new tests must show the same result as the old ones, and the old ones are deleted only after that (owner,
  2026-12-18: «новые тесты должны показать тот же результат что и старые, старые удаляются только после этого»). Same
  result means three things, all recorded in the task that rewrites the file: a case map naming, for every case of the
  old file, the new test that checks it or why it is dropped (bash-only plumbing); both old and new green on the same
  commit; and planted faults in the source the file exercises (a flipped condition, a dropped refusal, a changed output
  word, a skipped git write) — every fault the old tests catch, the new tests catch too. Each command keeps one or two
  scenarios with real git. Rejected: coverage no worse as the gate, because a line count does not see behaviour;
  coverage stays an extra signal.
- A test that repeats another one is deleted without a new test in its place, once the one that stays is shown to hold the
  same (owner, 2026-12-26: the list of candidates was shown, «удаляй по списку»). Shown means: every assertion of the
  deleted test names the test that stays and checks it, or why it goes; and one planted fault for each behaviour it checked
  turns both red. A small thing only it held is moved into the test that stays first, and proven the same way. This comes
  before the remaining files are rewritten: what is to be deleted is not worth rewriting.
- A decision a test needs out of the code is moved into a pure function in the same task, locally; no layer is built
  ahead of the tests that need it.
- Targets: a typical source change checked locally in 3 minutes or less, type check included; the whole suite 15
  minutes or less serially; the plain-data layer 60 s or less in all; no file of the new kind over 2 s.
- Task local-verify-leaves-all-to-ci is closed as the workaround this spec replaces; affected-tests-reach-schemas stays
  (small, needed either way). Spec release-trains gains from this one: honest selection makes a reduced CI cheap.

## Open questions

- How a change to a command handler under `src/cli/` or to a helper every test imports avoids an ALL — decides whether
  the 3-minute target holds on the most common edits; answered by the first files of Phase 2.
- How the guard sees git started around it (`node:child_process`, a helper, the bundle) — decides whether the ratchet
  can be dodged; the base task decides whether counting git processes per file in CI is enough.

## Set aside

- A typed repository facade with an in-memory model and contract tests against real git — set aside until a file
  cannot be rewritten without it; then filed as its own item, with the failure hunt's findings (reads of `.git` from
  disk, 16 other git paths, land's rerere replay) as its inputs.
- A shorter verify chain for the TypeScript suite (verify calling Node's runner directly, incremental type check) — set
  aside until the baseline shows the fixed costs; it must keep the environment `tools/test.ts` gives a test.
- Fewer git processes in the shipped code (batched reads: `for-each-ref`, `cat-file --batch`) — set aside: the owner
  would welcome it, but developing Jig is the pain now; a long-lived reader must move the run's generation.
- Test selection by import graph as a feature of the stock node profile for installed projects — set aside until it is
  honest here.
- unexplored: a reduced CI for tasks (spec release-trains) built on the honest selection.

## Assumptions left untested

- Most files can be rewritten without a repository facade — taken at deep; the first file of Phase 2 tests it.
- #957 already shortens typical local runs — taken at deep; the baseline of Phase 1 measures it.
