---
id: adr-20261003-receipt-pins-what-the-review-read
type: adr
status: accepted
date: 2026-10-03
domains:
  - task
  - skills
summary: Why the review receipt pins the task's own diff, merge-base aware, and the knowledge the review resolved instead of the whole tree, and what that leaves open.
paths:
  - schemas/state.md
  - "skills/jig-review/**"
  - next/ts/src/core/task/receipt.ts
reviewed_at: 2026-12-27
---
# A review receipt pins what the review read — the task's own change and its resolved knowledge — not the whole tree

This amends adr-20260921-review-receipt-pins-what-was-reviewed: everything there stands except what
`tree` pinned.

## Context

The receipt pinned the git tree of the whole working tree (minus `.ai/knowledge/` and `.ai/specs/`).
That was right while the base moved once a day. When it moves several times an hour, merging it into the
task's branch changes the tree without changing a line of the task's change, and `jig task ship`
refuses with "review is stale: code changed since review (tree)": a full re-review of an unchanged
diff, and by the time it is signed the base has moved again. On 2026-10-01 the coordinator merged the
base into `task/start-refuses-an-occupied-checkout`, which brought two unrelated pull requests, and
that is exactly what happened. The receipt still has to do its job: it caught the tree changing
under a reviewer, and a reviewer who damaged `AGENTS.md` and the manifest.

A receipt says "I read this and found it sound". It must go stale when something its verdict depended
on changes. The whole tree is wider than that; the task's diff alone is narrower: the reviewer's verdict
also rested on a helper in `common.sh`, an invariant in `RULES.md` and accepted ADRs, none of which is in
the diff.

## Decision

The receipt compares four things, all by content. `tree`, `head` and `base_commit` stay in the file for
people and are no longer compared.

- **`diff`** is the task's own change: `git diff-tree -r --no-renames <merge-base> <tree>` hashed, where
  the merge base is that of the task's base branch (origin first, as `jig_base_ref` resolves it) and the
  checkout's HEAD, falling back to the task's recorded `base_commit`, and the tree is the same
  temporary-index tree as before, untracked files included, `.ai/knowledge/` and `.ai/specs/` left out.
  Merging the base moves the merge base with it, so what the base brought in is not the task's change
  and the receipt stays current; a base change to a file the task also touches does change the task's
  diff and makes it stale. With no merge base the pin is the whole tree, as before: stricter, never
  softer.
- **`context`** is the knowledge the review relied on: the documents `jig context` resolves for the files of
  the task's change, run as a process (`jig context --no-task --files - --domains <task's> --format paths`)
  in the checkout holding the task's branch, so the task's workspace is out and the global documents are
  in, as a hash of each document's path and content. Documents
  the task itself edited are left out: consolidation writes them after the review (ADR-0030), and they are
  the task's own change, so the task's own ADR does not stale the receipt of its own code, while
  another hand editing a convention or ADR the review applied does.
- **`design`** and **`findings`** are unchanged.

A stale answer names what moved and says what that means: `diff` is the task's own change, `context` the
knowledge under it, not the code. A receipt written before this change has no `diff` or `context` and is
compared by `tree` until it is next written.

The three overnight cases stay caught. A tree changed under a reviewer during the review changes the
task's diff (or the knowledge) and stales the receipt. A reviewer who damaged `AGENTS.md` and the
manifest did it in files outside `.ai/knowledge/` and `.ai/specs/`, which are in the diff. Neither needed
the whole tree, only the task's own change. The third, a mechanical guard, is `verify`'s, below.

The receipt answers for judgement. Mechanical guards (`tests/dispatcher.t.sh` and the like) are not
pinned: a new guard arriving with the base is caught by `jig verify` running on the merged tree before
shipping, which is what `verify` is for.

## Alternatives

- **Keep the whole tree**: the loop described above.
- **The task's diff only**: misses the knowledge and the helpers the verdict leaned on; changing an ADR
  the review applied would leave a current receipt.
- **Only the files in the task's surface, or the tree minus knowledge paths**: someone has to compute a
  surface, and that computation becomes the thing to trust; this uses git and the existing resolver.
- **Pin every file the reviewer opened**: the reviewer's reads are not recorded, and recording them is
  a new mechanism that an agent could under-report.

## Consequences

- Merging the base into a task branch no longer asks for a re-review unless it changes the task's diff
  or the knowledge that applies to it.
- Known holes, named: a file outside the diff that the reviewer leaned on (a helper in `common.sh`) is
  not pinned unless it is knowledge; the unrelated change of a mechanical guard is `verify`'s to catch;
  an unrelated merge that edits a global document (GLOSSARY, ARCHITECTURE, RULES) or a document that
  resolves for the task's files makes the receipt stale by `context` — deliberately, since the
  review read it; damage to the task's own knowledge files is not seen by the receipt, as before.
- Each check does a few more git calls and one knowledge resolution; it runs only for tasks that have a
  receipt.
- A task's own knowledge decisions can no longer be hidden behind the receipt, and no longer break it.

> **Amendment (2026-10-19).** The receipt gains a `merge_base` line, the commit the diff was measured
> from. It is read, never compared: see adr-20261019-a-re-review-reads-what-changed-since-review.
>
> **Amendment (2026-10-19, consolidation-keeps-receipt-current).** "Documents the task itself edited
> are left out" dropped the line of a document the review had read once the task edited it at
> consolidation, so the `context` hash moved and the gates refused — the opposite of the decision.
> A document the task edited now counts at its content on the merge base, as a checkout holds it
> (`git cat-file --filters`, hashed like `jig_hash`): what the review read, unless the task edited it
> before the review. A document the task added still counts not at all. Holes, named: the task's own
> edit that changes which documents resolve (a `paths` or domain change, a deleted document) changes
> the set of lines and stales the receipt — stricter, never softer; a knowledge edit that reaches the
> task's branch from anywhere but the base ref (a base commit merged before it is pushed, another
> task's branch merged in) moves no merge base, reads as the task's own and no longer stales it; and
> a receipt written before this, for a task that edited a resolved document before its review, goes
> stale once.

## Amendment (2026-12-07): signed again over a P2/P3 fix or dismissal

adr-20261207-review-findings-are-decided-in-the-task: `jig task receipt <id> --fixes … --evidence …` signs the receipt
again over the author's fix of P2/P3 findings, without a reviewer — only while nothing blocks and the receipt is stale
in nothing but the task's change and the ledger — and names them in `fixes:` and `evidence:`. When a P2 or P3 is
dismissed while the receipt matches in every part, `jig task finding set` re-pins its `findings:` line. Every other
change still makes the receipt stale. This is the TypeScript port's behaviour; 0.51.2 keeps the old one until the
cut-over.

## Amendment (2026-12-09): signed again over the fix of the P3s a review named

adr-20261207-review-findings-are-decided-in-the-task, as amended 2026-12-09: a P3 is named in the review's report and
never recorded, so its fix has no finding for `--fixes` to name. `jig task receipt <id> --evidence …`, without
`--fixes`, signs the receipt again over that fix, under the same conditions as `--fixes` — nothing blocks, no P2 waits
in `fixed` for `--fixes`, and the receipt is stale in nothing but the task's change and the ledger — and writes
`fixes: P3 named in the review` and `evidence:`. It closes no finding. Every other change still makes the receipt stale.
The TypeScript port's behaviour; 0.51.2 keeps the old one until the cut-over.

## Amendment (2026-12-17): a deferral keeps a current receipt current

Under adr-20261217-only-p0-and-p1-block-a-ship `jig task finding set <id> <F> deferred` on a P2 or P3 re-pins the
receipt's `findings:` line exactly as a dismissal does, and so does the ship when it defers what is still `open`. P3s are
recorded again, so `--fixes` names them; `--evidence` alone stays for a ledger of the 2026-12-09 amendment.

## Amendment (2026-12-25): signed again over the small fixes asked for on the pull request

`jig task receipt <id> --fixes pull-request --evidence …` signs the receipt again over small fixes a colleague asked for on the
pull request, without a reviewer. Its conditions are narrower than those of `--fixes <F-id>`: the receipt may be stale in the
task's change only, not in the ledger, and the state must hold the pull request `jig task ship` recorded. It writes `fixes:
pull-request`, `pull_request:` and `evidence:`; no gate reads them. Every other change still makes the receipt stale. Why and
the limit: adr-20261019-a-re-review-reads-what-changed-since-review, amendment of 2026-12-25.

## Amendment (2026-12-27): a round on an existing branch is measured from the tip it took

The change of a task that took a branch (`branch_adopted`, ADR-0026 as amended 2026-12-26) is measured from its `base_commit`, the
branch's tip when it was taken, not from the merge base with its base branch: the pull request's earlier commits are not the
round's. What this decision promises still holds for it, a merge of the base being no change of the task's: once the base has
been merged into the branch, the floor is the merge of `base_commit` and that merge base, worked out by git without a ref and with
fixed names and dates, so the same history always gives the same commit. Where that merge conflicts, the resolution is the
round's change and is reviewed. A git without `merge-tree --write-tree` (before 2.38) leaves the floor at `base_commit`, with a
warning that the base's changes are read as the round's: stricter, never softer. After a force-push that left `base_commit` out of the history the floor is the merge base again,
wider and so stricter, and the receipt says so. `adoptedFloor` (`core/task/adopted.ts`) is the one place that decides it, for the
receipt and for `jig context`.
