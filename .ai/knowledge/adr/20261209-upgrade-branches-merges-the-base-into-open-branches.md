---
id: adr-20261209-upgrade-branches-merges-the-base-into-open-branches
type: adr
status: accepted
date: 2026-12-09
domains:
  - install
paths:
  - next/ts/src/core/install/upgrade-branches.ts
  - next/ts/src/core/install/upgrade.ts
  - next/ts/src/cli/upgrade.ts
summary: Why jig upgrade lists the open branches left on an older Jig and jig upgrade --branches merges each one's base into it, locally, one commit each, skipping and naming what it must not touch
---

# `jig upgrade --branches` merges the base into the open branches

## Context

An upgrade lands on the base branch. The task branches cut before it, their worktrees and the
staging branch still carry the old framework files; when they merge back they bring old files with
them, and an agent working there runs the old Jig. From 0.51.2 to 1.0 the gap is the whole stack
(spec stack-migration, "Cut-over with open work"). Until now `jig upgrade` only said "merge that into
the branches still in progress", and each person did it by hand for every branch.

Bringing the upgrade over means a commit on branches the person did not start in this run: task
branches, possibly an agent's, and the shared staging branch. No Jig command wrote there before
except a task's own commands on its own branch.

## Decision

- **`jig upgrade` names them.** After a run (dry or real, not `--quiet`), every local open task
  branch and the staging branch in use whose `.ai/manifest` records an older release than the
  version the run upgrades to is listed with its version, its worktree and, where it can be told,
  the files a merge would conflict in. `--json` carries them as `branches`, last in the data object.
  Nothing is written.
- **`jig upgrade --branches` merges, nothing else.** For each such branch it merges the branch's own
  base (the task's `base_branch`, the base branch for staging), as `baseRef` reads it, into the branch:
  one `git merge` per branch, hooks running, in the task's worktree under `git.worktree_root` or the
  checkout the command runs in, or, for a branch checked out nowhere, in Jig's own tree under the
  clone's lock, taken for that one merge only so that each hold stays inside the lock's ttl
  (adr-20261104-a-write-goes-in-jigs-own-tree). A branch that cannot be handled at all — the lock busy,
  the tree not made — is skipped with that failure's code, and the run goes on. It never pushes, never forces, never deletes, never switches a checkout.
- **It skips and names why** — never half-merges: a base still on the old Jig (`base-behind`), a
  branch behind its origin copy (`behind-origin`), a branch checked out in any other checkout or a
  locked or missing worktree (`checked-out-elsewhere`), uncommitted tracked changes (`dirty`), an
  operation in progress (`in-progress`), live work in the worktree — a working record or `jig verify`
  (`busy`), a conflict found by `git merge-tree` before any write (`conflict`), and a refusal by git
  or a hook (`merge-refused`, the merge aborted; `merge-left` when the abort fails too). Skips are data:
  the command exits 0.
- **It is the person's.** Below `agent.git: commit` it refuses with `git-level` unless `--by human`
  is given, as other person's actions do.

## Alternatives

- Re-installing the framework into each branch (`jig upgrade` run on every branch): the branch would
  carry a second, different upgrade commit, which conflicts with the base's when the branch merges,
  and two copies of the same change would have to agree. Rejected.
- Merging automatically during `jig upgrade`: it would write into running work nobody asked it to
  touch. Rejected; the list is shown and the merge is a separate command a person runs.
- Refusing the upgrade while tasks are open (spec stack-migration): in a large project that means
  never. Rejected.

## Consequences

- One command brings every open branch over; what it could not touch is named, and finishes on the
  old Jig (formats are kept, so that is safe) or is merged by hand.
- Branches that exist only on origin — a colleague's — are not touched; their owner runs the
  command in their clone.
