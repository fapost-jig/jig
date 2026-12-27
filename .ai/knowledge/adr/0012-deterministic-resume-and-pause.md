---
id: adr-0012-deterministic-resume-and-pause
type: adr
status: accepted
date: 2026-09-09
domains: [workspace, lifecycle]
paths:
  - schemas/state.md
summary: Why pause is a field, ambiguity exits 2, and resume reports overlap rather than distance.
reviewed_at: 2026-12-27
---
# ADR-0012: Resume is ambiguous or exact, never a guess; pause is a field

## Context

`jig task current` (ADR-0008) resolved a task by branch, and the implementation broke ties
by status, then `updated_at`, then task id. Deterministic but arbitrary: on this very
repository `main` carried two active tasks, `jig task current` returned one of them, and
`jig context` silently loaded that workspace's `design.md`. An agent resuming there
continues the wrong work with full confidence — the poisoned-context failure the framework
exists to prevent, in the transient layer instead of the durable one.

Two related gaps: nothing recorded that a task was dormant, so "pause it" died with the
session, and nothing stopped a new task from starting on another task's dirty tree.

## Decision

- **Candidate** = a task in this checkout whose `branch` matches, whose `status` is
  `active` or `ready`, and which is not paused. `consolidated` and `abandoned` are
  excluded so that a trunk-based repository, where finished-but-unmerged workspaces pile
  up on `main`, does not become permanently ambiguous.
- **`jig task current` exits 2 on ambiguity**, printing the candidates on stderr and
  nothing on stdout; 0 with the id; 1 when there is none. Scripts report, skills ask
  (ADR-0001): the script cannot prompt because `context`, `status` and eventually
  housekeeping call it with no human present.
- **`jig context`** with several candidates warns and omits the workspace section rather
  than choosing. Read-only commands must not block, and omitting is safer than picking.
- **Pause is a field, not a `status` value.** `paused`, `paused_at`, `paused_reason`,
  `paused_stash`, all script-owned. `status` records lifecycle progress and pause is
  orthogonal to it: a task paused while `ready` must resume as `ready`. Same reasoning
  that kept `knowledge_consolidated` a separate boolean in ADR-0005.
- **Stashing is opt-in** (`pause --stash`) and records the **stash commit SHA**, not the
  index: `stash@{0}` shifts as other entries are pushed. Resume uses `git stash apply`,
  never `pop`, so the entry survives as a backup, and a failed apply clears nothing and
  exits non-zero.
- **Resume reports overlap, not distance**: which files this task changed also changed on
  the base branch. Sections are omitted when empty.
- **`jig task new` refuses a dirty working tree** (`--force` overrides), naming the task
  that likely owns the changes. This, not stashing, is the guarantee that a new task does
  not start on top of another one's work.

## Alternatives

- **Keep the ranking.** Rejected: silently continuing the wrong task is the expensive
  failure; a wrong guess costs more than a question.
- **`paused` as a `status` value.** Rejected: destroys the record of how far the task got.
- **Report commits on the base branch since the pause.** Rejected: distance is a poor
  proxy for relevance — forty commits elsewhere mean nothing, one in your own file means
  everything — and a metric that is usually noise trains people to ignore it.
- **Stash by default.** Rejected on asymmetric risk: an opt-in that turns out to be wanted
  costs one flag, a default that loses someone's work cannot be undone afterwards.
- **A config option to silence the resume report.** Rejected: a noisy signal should be
  fixed, not made switchable; a real one should not be off by default.

## Consequences

- Ambiguity becomes visible and cheap to resolve: pausing one of two live tasks restores
  unambiguous resume.
- The cleanup policy (domains/housekeeping) gains explicit rows for paused tasks, so pause exempts a
  task from auto-resume but never from being reported stale.
- ADR-0008 stands; this decision fills in what it left implicit about tie-breaking.

> **Amendment (2026-09-11).** The dirty-tree refusal now belongs to `jig task start`, not
> `jig task new`, and has no `--force` override: since ADR-0026 as amended, filing a task
> no longer touches the checkout, and starting one is what cuts the branch. See ADR-0026.

> **Amendment (2026-10-26, task `resume-json-revision`, issue #295).** `jig task resume` checks the
> branch only when the pause recorded a stash. The check existed so the stash lands on the task's
> branch; without one, resume writes the task's state and nothing else, so it runs in any checkout,
> and a task in its own worktree is resumed from the clone's main checkout — where Jig UI runs. A
> stash is still applied only in this checkout, never through `git -C <worktree>` into a tree the
> caller cannot see; elsewhere it is refused `wrong-checkout`, named by the place (the worktree that
> has the branch) rather than the branch. A pause made for a request (`--if-requested`) never
> stashes, so the case a program meets is always the state-only one; a `--state-only` flag was
> rejected because with a stash it would clear the pause and leave the work hidden in the stash.
> Resume is a write checked against a revision, like `jig queue`'s
> (adr-20261019-the-queue-is-one-file-written-against-a-revision): `--revision <n>` or the revision
> it reads first, the new state built whole, the claim, then the stash, then the move — claimed
> before the stash, because a stale claim after an applied stash would leave the task paused and a
> retry would apply the stash twice; a stash that fails after the claim costs one raise and writes
> nothing. It takes `--json`, and refuses with `not-found`, `not-paused`, `wrong-checkout`,
> `stash-conflict` and `stale-revision` (schemas/json.md). Its `uncommitted` and `overlap` report
> the task's checkout — this one, its worktree, or, checked out nowhere, the branch's commits — not
> the checkout it ran in.

> **Amendment (2026-10-28, task `resume-after-stash-conflict`).** A failed `git stash apply` is two
> different failures. When git refuses and applies nothing, resume writes nothing, as above. When it
> merges the stash with conflicts, the stash is already in the tree, and a retry that applied it again
> would merge it on top of the person's resolution for ever; resume then records the SHA as
> `paused_stash_applied`, keeps the task paused and refuses `stash-conflict`. The next resume with
> that record does not apply the stash: it refuses, before the claim and writing nothing, while
> unmerged paths remain, and otherwise ends the pause and removes the record with `paused`. Unmerged
> paths already in the checkout refuse before the claim too, and an apply that stops part way without
> conflicts (an untracked file of the stash that now exists) but changed the tree is recorded the same way, so a refusal git would make anyway is
> never mistaken for a merged stash. The record is the only witness: once the resolution is
> committed the tree is clean, and nothing in git says the stash was ever applied.

> **Amendment (2026-11-12, task `park-at-staging`).** `jig task resume` has a second meaning in a
> project on the staging flow: a task parked at the staging branch and not paused is taken back for a
> fix, its `status` going from `ready` to `active` and `park_resumed_at` recorded in one write under
> the same revision check (the record holds until the next `jig task ship` into the staging branch, at any `agent.git` level); a paused task keeps
> every rule above and returns to `ready`, so one paused while parked is parked again and needs a
> second resume. A `ready` task that is parked is not a `jig task current` candidate
> (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).

> **Amendment (2026-12-27, fapost-jig/jig#1054, #1055, #1056).** A pause also frees the checkout, and `jig task resume` says where
> the checkout stands without moving it; going back is `jig checkout task <id>` (adr-20261227-a-pause-frees-the-checkout). A resume
> removes `paused_stash` together with `paused`, and a new pause drops one an older Jig left: kept, it was applied again by the
> resume of a later pause that had stashed nothing. The mark of a task taken back from parking, `park_resumed_at`, is now removed by
> `jig task ship` or by `jig task park <id>`
> (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).
