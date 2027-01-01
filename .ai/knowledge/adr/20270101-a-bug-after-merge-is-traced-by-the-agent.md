---
id: adr-20270101-a-bug-after-merge-is-traced-by-the-agent
type: adr
status: accepted
date: 2027-01-01
domains:
  - task
  - skills
paths:
  - skills/jig-review/references/findings.md
  - skills/jig-analyze/SKILL.md
  - skills/jig-implement/SKILL.md
summary: Why the agent fixing a bug in merged code traces its commit and task itself and records a P2 after-merge finding, and why Jig computes no link from git blame.
reviewed_at: 2027-01-01
---
# A bug found after a merge is traced by the agent that fixes it, and recorded as a P2 finding

## Context

The spec `self-improvement` asked that a fix find, through `git blame`, the task that introduced the fixed
lines. This was tried on 31 past fixes of this repository: `git blame -w -M -C` on the fix's parent, over
the lines the fix changed or removed (tests, documents and comments left out), answering with the task
that owns most of them; the true source was looked up apart, with `git log -S` and the commit text. Blame
named the right task in 11, the wrong one in 16, and none in 4. It blamed moved or neighbouring lines, a
line a later change had made wrong, and, in 5 of the 16, the task that ported bash code to TypeScript. No
simple rule over its answer separated right from wrong. Only asking whether this commit brought in this
mistake separated them, which is a judgement, so the agent's work and not a script's (ADR-0001).

The fixes were picked by hand and one reader judged the true source. Client projects and histories with
squash merges or the staging flow were not tested.

From a commit to its task, the first merge above it is often another branch's: 29 of 157 commits.

## Decision

- For the bug a task was filed to fix, in code already in the base, the agent finds the commit once the
  cause is proven, confirms it by reading, and finds the task branch whose merge brought it in, checked with
  `git log --oneline -1 <merge>~1..<commit>`. A commit it cannot show is written `source unknown`.
- The record is a finding of the fixing task, `--found-by after-merge`: no new field, command, table or
  state. `jig context` can name it to whoever changes the file next.
- It is always P2, whatever the bug cost: it is not a defect of the fixing task's change. The author
  closes it with `jig task finding set <id> <F-id> closed` when the test that reproduces the bug passes: before a
  receipt there is nothing for `receipt --fixes` to update, so for this one entry the way of
  adr-20261217-only-p0-and-p1-block-a-ship is needed only after a receipt. The rule that only a review closes a P0 or P1
  stays as it is.
- The procedure is skill text: `skills/jig-review/references/findings.md`, "A bug found after the merge",
  reached from `jig-analyze` (Cause) and `jig-implement` §4.

## Alternatives

- **A command that computes the link on demand.** Of the 27 fixes blame answered for, 16 named the
  wrong task.
- **A record written at ship, in the `defect_link` table.** The same wrong answers, plus a migration of the
  shared database and a new state.
- **A gate that refuses a fix with no source named.** Nothing tells a script that a task fixes a bug, and a
  demanded name is a guessed one.
- **The bug's real severity.** A P0 or P1 blocks until a review closes it, and a T1 or hotfix task has no
  review. Letting the author close one opens a way to close their own serious finding, for little gain.
- **Recording nothing.** The count of bugs found after a merge stays at zero.

## Consequences

- The severity of such a finding says nothing about the bug; its summary may.
- A task with no analyze stage (T0, a T0 hotfix) records nothing, and nothing checks that any task does.
- Old fixes are not recorded after the fact.
- Judged after ten closed tasks that fixed a bug in the base, from `jig metrics --json`
  (`findings.by_finder`) and the findings: the step is dropped unless at least half of them left a record
  and at most one named source is wrong.
- Computing the link comes back only with a measured way to tell a right answer from a wrong one that
  needs no judgement.
