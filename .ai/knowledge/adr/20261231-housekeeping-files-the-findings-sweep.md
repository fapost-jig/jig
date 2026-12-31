---
id: adr-20261231-housekeeping-files-the-findings-sweep
type: adr
status: accepted
date: 2026-12-31
domains:
  - housekeeping
  - task
paths:
  - next/ts/src/core/housekeeping/sweep.ts
  - next/ts/src/core/task/ledger.ts
  - next/ts/src/core/task/close.ts
summary: Why housekeeping files one findings-sweep task, outside the queue, from the deferred findings of purged tasks, why finding set reaches a purged task, and why closing a sweep only reminds.
reviewed_at: 2026-12-31
---
# Housekeeping files one task that sweeps the deferred findings, and `finding set` reaches a task that left the workspace

## Context

adr-20261217-only-p0-and-p1-block-a-ship defers a P2 or P3 "for one sweep" and leaves the sweep and taking a fixed
finding off the list to a later task. Nothing filed one, and most deferred findings belong to tasks housekeeping has
moved to the trash, whose ledger `jig task finding set` could not reach. The owner asked that such findings be fixed in
one pass from time to time, and that Jig file that task itself.

## Decision

- **`jig housekeeping` files the sweep**, after it has judged every task, under its lock and only in the clone's main
  checkout (`core/housekeeping/sweep.ts`). A failure is a warning, never the run's. `--dry-run` writes nothing: it reads
  an existing metrics store of this schema as it is (no migration, no import of the old journal) and prints
  `would file`; with no such store it says nothing of a sweep.
- **What it takes**: `deferred` findings in the metrics store of tasks that left the workspace and are recorded
  `consolidated`. A task still in the workspace is never taken: `consolidated` does not prove its code landed.
- **When**: ten such findings, or one deferred thirty days ago. It takes at most fifteen, the oldest first. The numbers
  are constants; there is no setting.
- **The task** is `findings-sweep-<date>`, with no class and **not in the queue**, so no autopilot takes it and no
  advice changes; a person queues or starts it. Its `task.md` carries the line `Sweep: deferred findings`, the rules of
  the pass and one line per finding.
- **One at a time**: while a task in the workspace with that line is `active` or `ready`, none is filed. One that was
  abandoned or archived holds the next back for thirty days, unless its abandon reason names another sweep, which is
  this one filed again: a task in the workspace with that line, or a purged one with `findings-sweep` in its id. The
  day is `abandoned_at`, else `archived_at`, else `updated_at` (`task set` writes no `abandoned_at`); with none that
  reads as a date, the pause holds.
- **`jig task finding set` reaches a purged task**: with no workspace, `closed` and `dismissed` (with a reason) are
  recorded over a `deferred` finding's row in the metrics store, keeping every other field. No other status is, and a
  store that does not take the write, or cannot be read, fails the command and says so.
- **Closing a sweep only reminds**: `task set … status consolidated` and `task merge-pr` print the listed findings
  still `deferred` with the commands. Nothing is refused and nothing is recorded by the script: the findings are recorded
  after the merge, because a resolved P2 or P3 is never reopened and a dropped pull request would lose it.

This lifts the reason adr-20261029-a-ship-hands-open-findings-to-one-triage-task gave against housekeeping ("derives
state; it does not create work") and keeps its choice for a task a script files: not started and not queued.

## Alternatives

- **A line in `jig status` instead of a task**: the owner asked for Jig to file the task.
- **File it at ship**: a task would appear in the middle of somebody's work; housekeeping already runs once a day under a lock.
- **A command for the outcomes, a gate on the knowledge decision, or housekeeping closing the findings after the sweep
  closes**: more states for what a reminder and the next sweep already cover.
- **Queue the sweep with a priority**: it would stop a running autopilot set (`jig-autopilot` §7), and in a project that
  sets no priorities it would come first.
- **P2 first**: with a steady supply of P2s, P3s would never be taken.
- **Settings for the numbers, or a switch**: nobody would fill them in; abandoning a sweep is the switch, for thirty days.

## Consequences

- Deferred findings get fixed without anyone remembering them, where housekeeping runs and sees landed tasks. A project
  where a merge is not seen keeps its closed tasks in the workspace and gets no sweep; `jig task findings --deferred`
  still lists them.
- A finding that was fixed but not recorded stays `deferred`, and a later sweep reads it again and dismisses it.
- The metrics store is now the only record of what happened to a purged task's finding, and
  `housekeeping.extract_ttl` still deletes it with its row.
- A sweep whose `Sweep:` line was deleted is not recognised: a second may be filed, and its close reminds of nothing.
- Reverting leaves the filed sweeps as ordinary tasks and the recorded statuses readable by older Jig; no format changes.
