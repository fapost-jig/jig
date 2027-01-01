---
id: adr-20261216-an-epic-is-finished-only-over-reviewed-work
type: adr
status: accepted
date: 2026-12-16
domains:
  - spec
  - task
paths:
  - next/ts/src/core/task/epic-audit.ts
  - next/ts/src/core/spec/finish.ts
  - next/ts/src/core/spec/epic.ts
  - next/ts/src/core/spec/ship.ts
  - next/ts/src/core/task/ship.ts
  - next/ts/src/core/task/start.ts
  - skills/jig-review/SKILL.md
summary: Why an epic is finished only when every commit it carries came by an item task shipped after its route (shipped_head, the audit in core/task/epic-audit.ts) or the finishing task — now on the direct flow too — reviews the whole epic, refused before anything is sent, and why no git hook.
reviewed_at: 2026-12-27
---
# An epic is finished only over work a route reviewed, or over one review of the whole epic by the task that finishes it

## Context

An epic of twelve items in a project using Jig reached its final pull request without any review by Jig. The person had
said the epic would be reviewed whole and the items merged by the agent; the agent read that as "no review", merged each
item into the epic with a plain `git merge` around `jig task ship` — whose gates would have asked for the route — and
`jig spec ship` opened the epic's pull request with no more than a warning: `finalReady`, which knows unmerged tasks and
unchecked items, runs after the pull request is open and only in an unattended run at `merge`. Independent reviews of the
epic then found 2 P0 and 5 P1, and broke the project's written rules: the implementing session never ran `jig context`,
because the stages that hand an agent the rules for the files it touches never happened. Three later readers of the same
commit each found what the others missed: a diff the size of an epic is more than one Behaviour reader can hold.

Jig already lets an item reach its epic through the route: a task linked to a spec is cut from the epic and `jig task ship`
opens its pull request into it. What was missing is any record of whether the epic's work came that way, and any word that
"no human reviewers on each item" does not mean "no review".

## Decision

- **`jig task ship` records what it shipped**: `shipped_head`, the commit at the branch's head after the ship's commit
  (never for `--draft`), rewritten by each ship. It is the commit that passed the ship's gates — a current receipt and a
  full route record.
- **The audit of an epic** (`core/task/epic-audit.ts`, `epicReviewGaps`) reads git and this clone's workspace, never the
  network. An item covers its own commits — `rev-list --first-parent --no-merges <shipped_head> ^<base_commit>`, so that the
  epic merged into an item for freshness covers nobody else's work — once its route record is full (`routeEvidenceMissing`
  is empty; a T0 or T1 item is covered by its route, which has no review). A commit on the first-parent line of the epic —
  this clone's branch and origin's together, so a hand commit not pushed yet counts — or of the audited head is nobody's
  own: an item merged by a merge commit never puts its commits there, and an item that
  took the epic in by a fast-forward would otherwise claim a hand commit made on the epic. At `agent.git: none` no ship
  records a head, since the person commits: the item's branch stands in while it exists and its tree, knowledge and
  specs left out, is the one its review receipt pinned — no ship's gates checked that. The epic's work is every commit the checked-out
  head has and the freshest base branch has not, merges left out. A commit that touches only `.ai/specs/` or
  `.ai/knowledge/` is not work to review, as for the receipt, and the finishing task's own commits are held by its own
  gates. Any other commit no item covers is a **gap**; the items that are done but have no full record or no
  `shipped_head` are named as the reason.
- **Where it refuses, before anything is sent.** `jig spec epic --finish` before it removes the spec; `jig spec ship` in its
  `final` mode before it cuts `finish/<spec>`, commits or pushes; `jig task ship` of the finishing task on the staging flow
  before it commits. With gaps the epic is finished only by the task that finishes it, when it has a code review: `review`
  or `independent review` in its route (T2, T4), or a receipt for the `review` stage — a T3's architecture review reads
  boundaries, not the epic's behaviour. A finishing task without one is told to re-classify or to run `jig-review`. A
  history git cannot read, or a base branch that exists nowhere, refuses too: an audit that read nothing never passes.
  Where no finishing task's gates are asked, `jig spec ship` also refuses anything staged beyond the spec's removal,
  knowledge and a version file's version line (a version file that changes beyond that line, or a new one with more than
  it): it commits the index over the head the audit read, and no receipt holds it. The refusal says, word for word: "Turning down human
  reviewers for each item does not turn down Jig's review: an item reaches the epic by `jig task ship` after its route's
  review, or the whole epic is reviewed once by the task that finishes it." and names the commands of the way out.
- **The finishing task exists on the direct flow too.** `jig task start <id> --finish-epic` no longer refuses outside
  staging and records `finishes_epic: epic/<spec>`. Its base is the base branch, so its receipt pins the whole epic's diff:
  it holds the review of the whole epic. On the direct flow `jig spec ship` still ships the epic from its branch, on
  `finish/<spec>` as before, and checks the finishing task's ship gates first, gap or no gap — the completion gates, the
  open P2/P3 findings (adr-20261207-review-findings-are-decided-in-the-task) and `hooks.ship`
  (adr-20261113-a-project-script-can-refuse-a-completion-gate), all that `jig task ship` would ask; `jig task ship` of it
  is refused there, naming `jig spec ship`. The finishing task's own commits are counted from its branch, not from the
  audited head, and without the epic's first-parent line.
- **The check is the first pass.** It runs where the finish starts — on the epic, a branch cut from it, or the finishing
  task's branch — before `finish/<spec>` is cut. On `finish/<spec>` `jig spec ship` does what it did before this decision.
- **The whole-epic review is not two readers.** `jig-review` §1: the finishing task's review reads Behaviour by one fresh
  reader per guarantee the epic's spec and its items declare, then Standards, then a blind second check of each P0–P2 by a
  new reader, as `jig-pr-review` §3 does.
- **The audit reaches `core/spec` as an argument** from `cli/spec.ts` (`EpicFinishCheck` in `core/spec/finish.ts`), as
  `issueFromId` does: `core/spec` takes helpers from `core/task` (the task base, `taskNew`, the release and ship steps)
  but not a task's route, whose gates the audit runs.
- **The words reach the agent before the finish.** `jig-idea`, `jig-review` and the phase run say plainly that no human
  reviewer on an item still means the item's review by Jig, and that an item never reaches the epic by a hand merge.

## Alternatives

- **The whole-epic review always.** Every epic would pay for a review of its whole diff although its items were reviewed
  one by one. Kept as the way out, not the rule.
- **Each item's review with no way out.** An epic built around the route could never be finished: once an item is merged,
  its task's diff against the epic is empty, and no review can be taken afterwards.
- **Telling an item's merge by the merge commit's message** (`Merge pull request #N from …/task/<id>`). A guess from text,
  broken by a squash and by any other forge.
- **A receipt of the epic kept outside any task.** It would repeat the ledger, the findings and the re-review a task
  already has.
- **A git hook on commit or merge that runs `jig context`.** It edits the person's git configuration, misses a merge made on
  the forge, and is the hardest of these to take back; the finish's check already sends bypassed work to a review that reads
  the rules.
- **Requiring a non-empty `context` ledger for each item.** ADR-0015: the ledger proves that paths were given, nothing
  more; the full route record the audit asks for already includes the stages that give them.
- **A git level of its own for merging items into an epic.** Not decided here: at `pr` the person merges each item's pull
  request, or raises the level; a hand merge shows up at the finish either way.

## Consequences

- Not covered: what is added on `finish/<spec>` after the first pass — a commit after a refused hook or push, a fix after
  the pull request opened, or a `finish/<spec>` cut by hand — is not audited by Jig; the human review of the epic's pull
  request covers it, as before this decision.

- Items shipped before this version have no `shipped_head`: unless their branch is still there and matches their receipt,
  their work is a gap, and their epic is finished by a task that
  reviews all of it. That holds for the epics open in this repository when it shipped (`profile-layers`, `project-hooks`,
  `stack-migration`).
- An item merged into the epic by a squash (a forge that forbids merge commits; `jig task ship` takes a squash only then) is
  not tied to its `shipped_head`, nor is work shipped from another clone, whose workspace is elsewhere: both are finished
  through the whole-epic review. ADR-0040 already asks for merge commits; telling a squash by `git patch-id` is left for a
  squash-only repository that needs it.
- An item merged into the epic by a fast-forward lies on the epic's first-parent line and reads as a gap: ADR-0040's merge
  commits again.
- An item's branch stands in for `shipped_head` by the receipt's `tree:`, an object no ref holds: once `git gc` prunes
  it, the item reads as a gap — safe, and the whole-epic review is the way out.
- A conflict resolved in a merge commit on the epic is not audited, as ADR-0040 accepted for merging the base into the
  epic.
- On the direct flow a finishing task is closed like any other: its knowledge decision before `jig spec ship`, its close
  after the epic merged, told by ancestry.
- Narrows ADR-0040 (the finish asks the audit; a finishing task on the direct flow) and
  adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task (`--finish-epic` is no longer only the
  staging flow's; its ship asks the audit).

## Amendment (2026-12-17): a hotfix's route has no code review

A task's code review is read from its route at its own depth: a T2 task on the hotfix route
(adr-20261217-an-urgent-fix-runs-the-hotfix-route) has no review stage, so it covers an epic's gaps, or finishes an epic
with gaps, only with a review receipt — as a T3 does.

## Amendment (2026-12-17): the finishing task's open P2/P3 are deferred, not refused

Under adr-20261217-only-p0-and-p1-block-a-ship `jig spec ship`, standing in for the finishing task's ship on the direct
flow, no longer asks about its open P2/P3 findings: it defers each one, as `task ship` does, and appends the task's
`Deferred findings:` block to the final pull request's commit and body.

## Amendment (2026-12-26): a round of fixes on an open pull request

A round taken with `jig task start --on-branch` (review-round-on-open-pr) is an item like any other for the audit: it covers the
commits it made since it took the branch (`base_commit`..`shipped_head`), and the audit is unchanged. A round on `finish/<spec>`
or on a finishing task's branch comes after the first pass, which the audit alone reads; its commits are held by the round's own
gates (findings, receipt, route evidence), and `finishingTask` skips an adopted task so the finishing task stays the one the
finish asks about.

> **Amendment (2027-01-01).** On `finish/<spec>` `jig spec ship` now asks the finishing task's findings again: an
> unresolved P0 or P1 refuses the commit, and a P2 or P3 still open is deferred. The task is found by its
> `finishes_epic` key. The rest of the gates there stay with the human, as before.
