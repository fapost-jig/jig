---
id: adr-0008-workspace-per-checkout-atomic-state
type: adr
status: accepted
date: 2026-09-08
domains: [workspace, lifecycle]
paths:
  - schemas/state.md
summary: Why a workspace belongs to its checkout and state is written atomically without locks.
reviewed_at: 2027-01-01
---
# ADR-0008: Task workspaces are per checkout; state writes are atomic, last-write-wins

## Context

Spec §33 left two questions for Phase 2. Git worktrees give one repository several
checkouts, and `.ai/workspace/` lives inside each; a task started in one worktree is
invisible from another. Separately, two agent sessions may run on the same task and
write the same `state` file.

## Decision

- **A workspace belongs to the checkout it was created in.** No cross-worktree lookup,
  no shared location under the common git dir. `jig task current` resolves the task by
  matching the checkout's current branch against `branch:` in local state files.
  Housekeeping runs per checkout and only sees that checkout's workspaces.
- **`state` is written atomically** (`state.tmp.$$` then `mv`) with **last-write-wins**
  semantics. No lock file. Every write goes through `jig task set`, which rewrites the
  whole file from the current on-disk content plus the one changed key, so concurrent
  writers can lose a field update but never corrupt the file.
- Script-owned keys (`task_id`, `branch`, `created_at`, `updated_at`) are refused by
  `task set`.

## Alternatives

- **Workspace under `git rev-parse --git-common-dir`** — rejected: moves task data out
  of the `.ai/` tree, breaks the "everything in the project" model and the gitignore
  rule, and worktrees usually map to distinct branches and tasks anyway.
- **Lock file for state** — rejected for now: adds a stale-lock failure mode for a race
  that produces at worst a lost single-field update; revisit if it shows up in practice.

## Consequences

- A worktree removed with `git worktree remove` takes its workspaces with it; nothing
  to clean.
- Two sessions on one task in one checkout must coordinate through the branch and
  the task artifacts, not through state locking.

> **Amendment (2026-09-11).** One named exception to "no cross-worktree lookup": a worktree
> made by `jig task start --worktree` borrows exactly one workspace, through a link to the
> task's workspace in the checkout where it was filed (ADR-0029). The link is given at
> creation, not looked up, and the workspace still belongs to that checkout — housekeeping
> and trash act there only. Where a task's branch is checked out is read from
> `git worktree list`, which reads git's data, not another checkout's `.ai/`. The
> consequence above about `git worktree remove` taking the workspaces with it still holds
> for a workspace filed inside a worktree. That is why housekeeping never removes a
> worktree that holds one.

> **Amendment (2026-09-16).** A second named exception, and the only one that is looked up
> rather than given: every checkout reads `.ai/config.local.yaml` from the main checkout of
> its clone, found through git's own `.git` and `commondir` files (ADR-0038). It is a setting
> of the clone, not task data, and it is only read — nothing is written, moved or owned
> through that path. Workspaces stay exactly as above: no lookup, no shared location.

> **Amendment (2026-09-25).** A third named exception, and the first that **writes**: state
> that belongs to the clone rather than to any checkout lives in the main checkout's
> gitignored `.ai/runtime/`, reached the same way the second exception reads
> `.ai/config.local.yaml` — through git's own `.git` and `commondir` files
> (`jig_config_clone_root`). Two things use it: the live status page, which has been written
> there since 2026-09-22 (adr-20260922-the-status-page-stays-current-without-a-server), and
> `jig verify`'s run record
> (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). The test that admits
> something here is not "is it convenient" but **whose it is**: one page per clone and one
> test run per clone are facts about the clone, because the reader and the CPU are one for
> all its worktrees, whereas a workspace is a fact about the checkout that filed it.
> Everything such a path holds is gitignored, derived, and rebuilt if it is lost; nothing
> here is task data, and workspaces stay exactly as above — no lookup, no shared location.
>
> This is narrower than it looks, and the case that shows the line is
> adr-20260924-a-checkout-records-what-is-happening-in-it, which considered a shared
> per-clone directory for *its* record and rejected it. That record answers "what is
> happening in **this checkout**", so a shared home would have made it answer the wrong
> question. The rejection is about the record's subject, not about the location, and it
> stands.

> **Amendment (2026-09-25).** The first exception widens from one workspace to the whole
> `.ai/workspace/tasks/` directory (ADR-0029 as amended). It is still *given at creation, not
> looked up*, so the rule this ADR is about — no checkout reaches into another's `.ai/` to find
> something — is untouched, and the rejected alternative of a shared location under the common git
> dir stays rejected: the directory is the filing checkout's, in its own `.ai/` tree. What changes
> is the consequence recorded above. "A worktree removed with `git worktree remove` takes its
> workspaces with it" no longer holds for a worktree jig made, because it has none of its own; it
> still holds for one made by hand, and there `jig task new` refuses rather than let a task be
> filed into it.

> **Amendment (2026-10-04).** The exceptions above are exactly three shapes of directory link, and
> each leads into a checkout of this repository: the whole `.ai/workspace/tasks/` (or, where git
> ignores only a file, the one task's workspace) a `task start --worktree` gives a worktree, and a
> hand-made link at `.ai/workspace` by which a coordinator shares the main checkout's workspace
> (ADR-0029 as amended 2026-10-04). Anything else is refused, and not only by the artifact commands:
> every writer of a workspace — `state`, the autopilot journal, findings, the receipt, gate, pause
> and resume, `ship`, context's ledger and cache, `task new`, and housekeeping's move into trash —
> asks the one check, `_task_workspace_root`, before it writes or does anything on the way to
> writing (a stash, a commit). `jig spec link` and `jig spec remove`, which write `task.md` and may not
> source `task.sh`, compare the workspace's physical path with this checkout's own and so refuse
> every link, including a coordinator's. `jig task new`, which may have to make the tasks directory,
> asks the same of `.ai/workspace` when the tasks directory is not there yet.

> **Amendment (2026-10-15).** A third user of the per-clone runtime exception: the clone's
> revision, `.ai/runtime/revision/` in the main checkout
> (adr-20261016-the-clone-revision-is-a-claimed-name). It passes the same test — one counter for
> every worktree is a fact about the clone — but it is not derived: lost, it cannot be rebuilt,
> only restarted, which is why it restarts from the time in seconds rather than from 1.

> **Amendment (2026-10-19).** A fourth user of the per-clone runtime exception, and the first that
> holds data a person wrote: the queue, `.ai/runtime/queue` in the main checkout
> (adr-20261019-the-queue-is-one-file-written-against-a-revision). It passes the test of
> **whose it is** — the priority, order and dependencies of the clone's tasks are one for every
> worktree, as the maintainer settled for the contract-queue spec (2026-10-14) — but not "derived and
> rebuilt if it is lost": lost with `.ai/runtime`, it is gone, and a write carrying a revision from
> before the loss is refused. That loss is accepted: the queue is a plan, not a record of work done,
> and it is rebuilt by ordering again. It is still not task data in this ADR's sense — no task's
> `state`, artifacts or lifecycle live there, and a task is whole without it — and workspaces stay
> exactly as above.

> **Amendment (2026-10-30).** A fifth user of the per-clone runtime exception: which session has
> taken which task, `.ai/runtime/taken/<task-id>/<session-id>` in the main checkout
> (adr-20261030-a-task-another-session-works-on-is-not-advised). It passes the test of **whose it
> is** — `jig queue next` asks it from every worktree, and the answer is one for the clone — and it
> is derived and lossable: each record is rewritten by the next command that works its task, and lost,
> it only means the queue no longer knows a task is taken until then. It is not task data: no task's
> `state`, artifacts or lifecycle live there, and the per-checkout `runtime/working/` record keeps
> its own subject.

> **Amendment (2026-11-05).** Where a clone's git common directory is not named `.git`
> (`--separate-git-dir`, a submodule, a bare repository with linked worktrees) no main checkout is
> found, so the revision is kept under that directory, `<git-common-dir>/jig/revision/`, along with
> the lock and records of a write in Jig's own tree (adr-20261104-a-write-goes-in-jigs-own-tree).

> **Amendment (2027-01-01).** "At worst a lost single-field update" is too mild for the task's other files, which are written
> the same way: two `jig task finding add` at once lose a whole finding, a P0 included, while both commands report success.
> Reproduced, not seen in real work. The files stay text (adr-20270101-state-files-stay-text); guarding the write is a task of its own.

> **Amendment (2027-01-01, later the same day).** Writes are guarded now
> (adr-20270101-a-task-file-is-changed-under-an-operating-system-lock): "No lock file" and last-write-wins no longer hold
> for `state`, `findings` and the task's documents, which are read again and replaced under an operating system lock on
> `.write.lock`; the journals are appended to. The reason given here, that a stale lock is worse than a lost field, does
> not apply to a lock the system frees with its process.
