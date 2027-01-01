---
id: adr-20261227-a-pause-frees-the-checkout
type: adr
status: accepted
date: 2026-12-27
domains:
  - task
  - checkout
paths:
  - "next/ts/src/core/checkout/**"
  - next/ts/src/core/task/pause.ts
  - next/ts/src/core/task/park.ts
  - next/ts/src/core/task/pause-checkout.ts
summary: Why a paused task holds no checkout, which one function says who does, why going back to a task's branch is jig checkout task and not a flag of resume, and which false reading of a free checkout that accepts.
reviewed_at: 2027-01-01
---
# A pause frees the checkout, and going back to a task is a command of its own

## Context

`jig task start` refuses a checkout another live task holds (adr-20260924-a-checkout-records-what-is-happening-in-it). The rule
did not read `paused`, so a task set aside kept the checkout until its record lapsed, up to 12 hours, and the person who had just
said "set this aside" was refused the next task (fapost-jig/jig#1055). The other half was missing too. `jig task resume` without a
stash writes state only and runs in any checkout (ADR-0012, amendment of 2026-10-26); it said nothing when the checkout stood on
another branch, and Jig had no command that brings a checkout back to a task's branch.

## Decision

- **A paused task holds no checkout**, whatever the pause was made with. `checkoutOccupants` skips `paused: true`, and
  `jig upgrade` calls that function instead of a copy. A dirty tree is refused as before, so changes left without `--stash` still
  stop the next start.
- **A worktree Jig made for a task is never freed while the task is open**: not by a pause, nor by parking, nor by the end of its
  session. Another task begun there would leave the first checked out nowhere and its worktree's path taken. It is read from the
  place and the task's state (`worktreeTask`), not from a record of work, which lapses. The pause names the main checkout instead.
- **One question, three askers.** `checkoutHolders` (`core/checkout/held.ts`) answers for `jig task start`,
  `jig checkout task` and the `checkout held by:` line of `jig status`: the owner of a worktree Jig made, else the tasks with a live
  record, no parked and no paused one among them. Nobody at all under `git.branch_per_task: false`, where a start moves no HEAD.
- **A running `jig verify` refuses a start that would move HEAD.** The task's record used to stand in for it; a pause takes that
  away. It is the check `jig checkout base` makes, with its limits: a run waiting for another checkout's is not seen, and
  neither is any run at `verify.busy_ttl: 0`.
- **A pause says what it did to the checkout**, whether a person made it or a stage honoured a request for it: free, or not free and why
  (changed files, untracked files that would go along to the next branch, a verify). It warns when another live session has the same
  task. The look comes after the pause is written and never takes it back: one that fails is a warning.
- **`jig checkout task <id>` goes back**, the pair of `jig checkout base`: a plain `git switch` to the branch of a started, open
  task. It writes no state, touches no stash, fetches nothing and has no `--force`; every refusal of its own comes before HEAD moves.
- **`jig task resume` keeps its behaviour and says where the checkout stands**, in a line and in `resume.checkout`. It names
  the command that goes back, and so does its `wrong-checkout` refusal.

## Alternatives

- **`jig task resume <id> --switch`**: one command instead of two, but it can fail half way, the branch switched and the stash not
  applied, and it is no help after a plain resume, when the task is no longer paused.
- **A resume that always switches**: breaks the caller that resumes a worktree's task from the main checkout (ADR-0012).
- **A pause that puts the checkout on the base**: changes the tree unasked, and a start cuts from the fresh base anyway.
- **Only a pause with a flag frees the checkout**: a pause already means "set aside", and without the flag the refusal would
  come back.
- **Holding the checkout while another session's record of the task is live**: a record lives up to 12 hours, so a pause made by
  a person in a terminal would free nothing.

## Consequences

- **A false "free" is accepted for a pause**, against the lean of adr-20260924-a-checkout-records-what-is-happening-in-it. When two
  sessions work one task in one folder and one of them pauses it, the next start moves the branch under the other, and its later edits
  and plain commits land on another task's branch; only `jig task ship` stops them. The warning sees only sessions that name
  themselves: Claude Code does, Codex and a plain terminal do not.
- A session that reads on the branch of a paused task refreshes the task's record, and it still holds nothing.
- `jig checkout task` has no `--json` and no row in the table of actions: it was asked for by people and agents at a terminal.
  Both can be added without a break.
- A `git switch` whose `post-checkout` hook fails is reported as a refusal although HEAD moved, as `jig checkout base` does. It is left
  for a sweep.
- Undoing it is a revert: no state field was added.

## Amendment 2027-01-01: a run that skipped the queue is seen

A `jig verify` that went beside the clone's holder (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass, amendment
of this day) holds no record of the clone and is still seen as running in its checkout, by the mark on its step record, also
while it waits for a shared container. The other limits named above are unchanged.
