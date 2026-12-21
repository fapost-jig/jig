---
id: adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task
type: adr
status: accepted
date: 2026-12-14
domains:
  - task
  - spec
paths:
  - next/ts/src/core/staging/epics.ts
  - next/ts/src/core/spec/finish.ts
  - next/ts/src/core/task/promote.ts
  - next/ts/src/core/task/start.ts
  - next/ts/src/core/git/carries.ts
summary: On the staging flow an epic is finished by an ordinary task cut from the epic whose base is the base branch, so it lands on staging, is tested and is promoted like any task; how git tells that task from a task of the epic, and when the forge is asked.
reviewed_at: 2026-12-16
---
# An epic reaches the base branch through staging as one finishing task

## Context

On the staging flow (`git.flow: staging`) a task is tested on the staging branch before its work reaches the base
branch. An epic was not: `jig spec ship` opened its final pull request from `finish/<spec>` straight into the base branch,
and merged it there in an unattended run at `merge`. And once an epic's work is on staging, by whatever way, every task of
it is there by ancestry too, so `jig task promote <task>` on a CI runner, which has no workspace to read the task's base
from, would take a part of the epic to the base branch alone.

## Decision

- **The epic is finished by one ordinary task.** `jig task start <id> --finish-epic` cuts its branch from the epic its `Spec:`
  line names and records the base branch as its base. `jig spec epic <spec> --finish` runs on that branch, and `jig task ship`,
  `land` and `promote` carry it like any task: pull request into staging, review, conflict, parking, a fix after a
  failed test, "prepare for prod" by a person or by CI. The epic's other tasks go into the epic, as before.
- **`jig spec ship` opens no final pull request on the staging flow**, at any level and in an unattended run; it names the
  task to ship instead, as `--finish` on any other branch does. `git.flow` is read as written: a fault in the other flow
  settings never sends an epic past staging. An epic that changes the git flow is refused, by `task ship` too: a task that changes the
  flow goes straight into the base, and the epic would go with it. The direct flow does not change.
- **Git says what a branch is to an epic** (`core/staging/epics.ts`). A branch carries an `epic/*` branch of origin when it has a commit of
  the epic's first-parent line above the base: it was cut from the epic, or it merged the epic or a task that was. Only an epic whose
  spec the base still has is asked about: without it the epic is in the base already, also by a squash, or is none of Jig's. It finishes
  the epic when it has the epic's last commit and has removed `.ai/specs/<spec>/`. The removed spec is
  what tells it from a fresh task of the epic, which has all of the epic as well. `ship`, `land`, `promote` and
  `promote --all` ask the same question; a branch that carries an epic and does not finish it is refused, with which of the
  two is missing.
- **In a finishing branch the epic's history is its own work.** The clean-branch rule would call the merges of the epic's tasks
  foreign once their branches are deleted. One thing stays foreign however deep it lies: a commit of staging's
  own first-parent line, merged into the epic, into one of its tasks or into the branch.
- **Where no workspace records a task's base, the forge is asked too**, while origin has an open epic: a pull request from the
  branch into `epic/*`, open or merged, makes it that epic's task. Git cannot tell one cut while the epic was still at
  the base. No answer is a refusal; nothing is guessed from content
  (adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent, "ask ancestry or the forge where a wrong answer is silent").
  A task merged into an epic as a dependency has no such pull request, and its name still promotes it.
- **`promote --all` takes the finishing task** and names each task it leaves to its epic, with why.
- **The finishing task's landing is at `agent.git_staging`**, as any pull request into staging; a promotion stays at `agent.git`.
- **A release epic whose notes the base has outrun is promoted with a warning**, in the output and the pull request. `jig spec ship`
  refuses there; with promotions moving the base each day a refusal would ask for new notes and a new test each time, and
  the merge of a release is a person's anyway.

This narrows earlier decisions and supersedes none. The `final` mode of
adr-20260922-spec-work-ships-by-the-agent-git-level holds on the direct flow; its reason against shipping the finish as a
task, that a task lands where it was cut from, is given up on the staging flow alone, and with it that sentence of ADR-0039.
It answers the question adr-20261111-in-the-staging-flow-a-task-ships-into-the-staging-branch left open: an epic's tasks do
not pass through staging one by one. And
adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent left a task it named by id to be promoted as before,
which now excludes a task of an epic.

## Alternatives

- **A way of its own for the epic** (`spec ship` into staging, then `spec promote`). Landing, its conflicts, review, parking, the
  drift report, a person's buttons and the fix after a failed test all hang on a task and would be made twice.
- **Each task of the epic through staging on its own.** An epic exists because its parts are of no use alone; staging would show
  halves, and each would still wait for the rest.
- **Only a check**: refuse the final pull request until staging has the epic. Nobody would be told how to get it there, and
  a runner would still promote its tasks.
- **A marker for CI**: a branch prefix or a trailer. One more thing to keep true; git has the answer.

## Consequences

- An epic is tested as a whole, at its end. Who wants it on staging earlier merges the epic's branch there by hand with a merge
  commit, as before; the finishing task does not mind.
- The epic branch has to stay on origin until the finishing task is promoted: without it the merges in the branch have no
  owner and the promotion is refused. A commit that reaches the epic after the finishing task was cut has to be merged into it and
  tested again.
- An ordinary task the epic took in by a fast-forward lies on the epic's line and is refused as the epic's, in its own checkout too. Git cannot tell
  it from an epic fast-forwarded into a task, so the refusal is said and the work goes with the epic. One cut from the epic while the epic was still
  at the base, then merged into an ordinary task, is told by nobody and goes with that task, named as a dependency.
- An epic whose branch is not `epic/<spec>` cannot be finished this way; `jig task start --finish-epic` says so.
- A squash of the finishing task into staging is told by content, with that decision's limits. `jig task land` makes a merge commit.
- Jig does not see a pull request a person opens by hand from the epic into the base branch; branch protection is what stops it.

> **Amendment (2026-12-16).** `jig task start --finish-epic` is no longer only the staging flow's: on the direct flow the
> finishing task holds the review of the whole epic, and `jig spec ship` ships the epic from its branch
> (adr-20261216-an-epic-is-finished-only-over-reviewed-work). The task records `finishes_epic`. On the staging flow its
> `jig task ship` refuses, before the commit, an epic carrying work no item's route reviewed while its own class has no
> review.

> **Amendment (2026-12-21).** An epic whose spec the base never had — cut by hand, its spec committed on the epic itself —
> is an open epic too: `core/staging/epics.ts` asks about an `epic/*` branch whose tip has the spec when the base's history
> never touched `.ai/specs/<spec>/`. A spec the base had and removed still says the epic is finished. Such an epic,
> squash-merged into the base while its branch stays, reads as open until that branch is deleted: a branch that still
> carries its commits is then refused as a task of it.
