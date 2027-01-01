---
id: adr-20270101-state-files-stay-text
type: adr
status: accepted
date: 2027-01-01
domains:
  - task
  - scripts
paths:
  - schemas/state.md
  - next/ts/src/core/storage/state.ts
  - next/ts/src/core/storage/tasks.ts
  - next/ts/src/core/storage/queue.ts
  - next/ts/src/core/os/sqlite.ts
summary: Why task state, the ledgers, the journals and the queue stay text files rather than SQLite, with the measured speed and lost writes, and what would reopen the question.
reviewed_at: 2027-01-01
---
# Jig's state files stay text; SQLite keeps only the metrics

## Context

The stack-migration spec left open whether task state, the ledgers and journals, and the queue should move, perhaps to `node:sqlite`.
Measured 2027-01-01 on macOS, 104 tasks, three runs each, on a busy machine:
- **Speed.** Reading these files took 48–70 ms of about 1.3 s in `jig status`, 12–26 ms of 0.7 s in `task list`, 20–26 ms of 0.7 s in `queue next`.
- **Lost writes.** Two `task finding add` at once both answered `F1` and kept one line, 6 times of 6. Two `task set` of different keys both exited 0 and lost one, 10 times of 12. No case from real work is known, and the files could not show one.
- **Past defects.** The clone revision twice lost raises (Git Bash's `mv`, uutils' `mkdir`). A SQLite transaction would have prevented those too; an exclusive create fixed them. The CRLF fault was in the manifest, which git tracks.

## Decision

**No state file changes format.** `jig.db` stays the store of metrics only. A lost write is fixed where the file is written, not by a new format.

## Alternatives

- **All state in SQLite.** Saves at most 2–5% of a command. About 79 of 373 source files read `state` and 21 write it. Jig 0.51.2 could not read it, and that promise has no end date. A person could not open or repair it in an editor. SQLite's write-ahead log does not work on network folders, and copying a live database can damage it.
- **Only the queue or the ledgers.** The same costs for the part that a guarded write already fixes. `jig.db` also showed that one worktree's schema change stops older builds from writing: a metric can be skipped, a task's state cannot.
- **JSON files.** The same lost writes, and 0.51.2 could not read them.

## Consequences

- Parallel writers of one task can still lose a write until the writers are guarded, so reviewers keep recording one after the other.
- **What reopens this:** state reads pass a quarter of `jig status` in a real clone; writes are still lost after the writers are guarded; or a feature needs a query across tasks that `jig.db` cannot serve. Moving a file 0.51.2 reads also needs the owner to end the rollback promise first.

> **Amendment (2027-01-01).** The writers are guarded
> (adr-20270101-a-task-file-is-changed-under-an-operating-system-lock). The files stay text; `.write.lock` is an empty
> file the system locks, not a store.
