---
id: adr-20270101-a-task-file-is-changed-under-an-operating-system-lock
type: adr
status: accepted
date: 2027-01-01
domains:
  - task
paths:
  - next/ts/src/core/storage/taskchange.ts
  - next/ts/src/core/os/sqlite.ts
  - next/ts/src/core/storage/tasks.ts
  - next/ts/src/core/storage/state.ts
  - next/ts/src/core/task/write.ts
summary: Why findings, state and task documents are changed under an operating system lock on .write.lock, journals are appended to, and when a busy lock refuses a command or lets it write with a warning.
---
# A task file is changed under an operating system lock

## Context

Two `jig task finding add` at once both answered `F1` and kept one line; two `task set` of different keys lost one
(adr-20270101-state-files-stay-text). A whole finding, a P0 included, could be lost while both commands reported
success. The files were read, changed and moved into place with nothing between the read and the move.

## Decision

- **`findings`, `state` and the task's documents are changed in one place**, `core/storage/taskchange.ts`: under a lock
  of the operating system on the empty `.write.lock` of the task's folder, the file is read again, changed and moved
  into place. The entry is synchronous: no git, no network, no waiting under it. A command that reads with git writes
  at the end and checks under the lock that what it looked at is still there.
- **The journals and `gate-answers` are appended to** (`O_APPEND`, a newline first after a torn line), with no lock.
- **The lock** is SQLite's: `BEGIN IMMEDIATE` on `.write.lock` with `PRAGMA journal_mode = MEMORY`, so nothing appears
  beside it and the file stays empty. The system frees it when the process ends. The right to write the file is asked
  with `access()` first, since SQLite grants two processes the "lock" of a read-only file. While it is held, the
  process never opens `.write.lock` through `fs`: on macOS and Linux closing such a handle drops the lock.
- **Held longer than 2 seconds:** a command that has done nothing it could not repeat is refused `write-busy`. Any
  other writes all the same and warns: a pause request is out of the queue, a stash made or applied, a branch or a
  commit exists, and refusing would leave the person part way. That is the default; a writer names itself to be
  refused. Where the file cannot be locked (no right, damaged, a file system without locks) every write goes on, with
  the warning.
- **Asked again under the lock** is whatever two kept writes could together break: a finding's status and severity;
  class against the hotfix route, executor fields of a started task, the status of an archived one, the knowledge
  decision against closing; no unresolved P0 or P1 before `task ship` and `spec ship` commit; the ledger a re-sign
  looked at; the state a `--revision` write was built from; that a task is not paused yet, or still paused with the
  same stash.

## Why a waiting lock now, when the revision and queue ADRs rejected one

They rejected a lock that is a file: it needs a stale rule (pid, ttl), waiting for it is a `sleep` loop, and a writer
killed inside it blocks every other until the ttl. A lock of the operating system has none of the three: there is no
stale state, the wait is the system's own, and a killed writer's lock is freed at once. The revision counter still
has no lock, and its ADR's words about that stand. Claims stay files created exclusively
(adr-20261023-a-claim-is-an-exclusive-create); this lock is the one exception, and it claims nothing.

## Alternatives

- **Compare before the move and retry.** No new state, but the window between the comparison and the move stays.
- **A file with a pid and a lifetime.** It can outlive its process; any rule for taking it back either locks the task
  or takes the lock from a live writer.
- **Keep the ledgers in SQLite.** Rejected in adr-20270101-state-files-stay-text.
- **Always refuse when busy.** After a step that cannot be repeated it loses the pause request or leaves a resume
  half done.

## Consequences

- A new writer of a task file goes through `changeTask`; `test/task-write-door.test.ts` fails until a file that writes
  one otherwise has a reason listed.
- Not guarded: `waivers`, the `Spec:` line of `task.md`, the context ledger, the repair count of `autopilot repair`,
  and `status ready` does not ask the findings again; `task ship` is the barrier.
- An older Jig on the same clone knows no lock: an old and a new command can still lose a write.
- On a network file system an append is not atomic, and the lock may not hold.
