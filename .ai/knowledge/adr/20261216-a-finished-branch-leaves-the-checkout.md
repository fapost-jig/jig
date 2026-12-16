---
id: adr-20261216-a-finished-branch-leaves-the-checkout
type: adr
status: accepted
date: 2026-12-16
domains:
  - housekeeping
  - task
paths:
  - next/ts/src/core/checkout/leave.ts
  - next/ts/src/core/checkout/base.ts
summary: "Why a checkout left on a finished task's branch goes back to the base: housekeeping switches it when nothing works there, otherwise jig status offers switch-to-base, run by jig checkout base."
---
# ADR: A checkout left on a finished task's branch goes back to the base

## Context

`jig task ship` puts the main checkout back on the base only after a merge it made itself. A pull
request merged by a person, by CI or from another clone leaves the checkout on the task's branch. On
2026-12-15, in an installed project, a closed task's squash-merged branch stayed checked out while
the base had moved to a newer Jig, and `jig status` advised `upgrade-on-base`: `git merge main`. For
a finished branch that is wrong: nobody merges into it, they leave it. The owner decided: Jig
switches the checkout itself, or offers a button that does.

## Decision

- **A finished branch** (`core/checkout/leave.ts`, the one place that decides): the checkout's HEAD
  is a branch Jig made (`branchDeletable`), not the base, not `epic/*` or `spec/*`, and either a
  task naming it is `consolidated`, `abandoned` or `archived`, or its work is in the base — the
  forge cache has a pull request from it merged into the base whose head contains its tip, or, for a
  branch no workspace names, `branchInBase` finds it. A live task whose work is not in the base is
  open: `upgrade-on-base` and `git merge <base>` stay right for it. A pull request merged only into
  the staging branch is not in the base.
- **Hard reasons that stop any switch**: `uncommitted-changes` (untracked files included: they may be
  new work), `verify-running` in this checkout, `base-elsewhere` (another worktree has the base),
  `base-missing`, and the checkout's occupants (adr-20260924-a-checkout-records-what-is-happening-in-it),
  the rule every command that moves HEAD refuses on.
- **`jig checkout base [--from <branch>] [--json]`** is the person's switch, the command Jig UI's
  "Switch to main" runs. It refuses `not-finished`, `checkout-moved` (HEAD is no longer `--from`) and
  the hard reasons. It runs `git switch` without force, then fast-forwards the base to the
  `origin/<base>` the last fetch left (no network, `merge.autoStash` off), and raises the clone's
  revision so a program sees the move. It deletes nothing.
- **Housekeeping switches by itself**, before its task loop and only in the main checkout, when the
  branch is finished and, beyond the hard reasons, no live working record of another session is in
  the checkout (`checkout-in-use`, session-named records included) and the branch holds no commit
  that neither the base, `origin/<branch>` nor the merged head has (`unpushed-commits`). Otherwise it
  says why and leaves the checkout. Its branch sweep may then delete the branch by its own rules.
- **`jig status`** lists `checkout-on-finished-branch` with `checkout.blocked` (the first reason, or
  `null`) and one action, `switch-to-base`; it replaces `upgrade-on-base` on a finished branch.
- **Amends adr-20261015-one-table-of-what-a-person-may-do**: the task actions table gains
  `switch-to-base`, offered for a task whose branch is HEAD here and finished. It is the table's one
  row judged by the checkout it runs in, and a `consolidated` task offers it.
- `jig refresh` still never moves the checkout (adr-20261112-refresh-brings-the-clone-up-to-origin).

## Alternatives

- **In `jig refresh`**: refresh promises never to move the checkout, and a program runs it whenever
  its page opens.
- **In `jig status`**: reads do not write.
- **The button only**: the owner asked for the switch; housekeeping already decides these branches.
- **Switch with another session's live record present**: a coordinator in the main checkout writes
  records all the time, so the switch would happen under working sessions — what
  `checkout: HEAD here moved` warns about. A person's button may do it; housekeeping does not.
- **Switch to the task's own base (an epic)**: the main checkout lives on the project's base; epic
  work is done in worktrees.

## Consequences

- A merged task no longer leaves the main checkout behind, and its branch can be swept the same run.
- In a checkout a coordinator uses, housekeeping is usually stopped by `checkout-in-use`; the status
  item and its button carry the case.
- The switch exists only in a Jig that has it; the launcher runs the machine's Jig, so an old
  project branch gets it once the machine is updated.
