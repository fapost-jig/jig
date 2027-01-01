---
id: adr-20261217-only-p0-and-p1-block-a-ship
type: adr
status: accepted
date: 2026-12-17
domains:
  - task
  - skills
paths:
  - next/ts/src/core/task/ledger.ts
  - next/ts/src/core/task/ship.ts
  - next/ts/src/core/task/shipsteps.ts
  - next/ts/src/core/task/findings.ts
  - "skills/jig-review/**"
  - "skills/jig-autopilot/**"
  - skills/jig-implement/SKILL.md
  - skills/jig-consolidate/SKILL.md
  - next/ts/src/core/task/epic-audit.ts
  - next/ts/src/core/spec/ship.ts
  - next/ts/src/core/notify/autopilot.ts
  - "adapters/*/agents/**"
  - skills/jig-task/references/delegation.md
  - schemas/state.md
summary: Why only a P0 or P1 blocks a ship; why a P2 or P3 is recorded, fixed in the same pass only when cheap and otherwise deferred (by the author or by the ship, listed in the pull request); why jig task findings --deferred lists them for one sweep; and the reviewer's cap of 5 and fix-only re-review.
supersedes: adr-20261207-review-findings-are-decided-in-the-task
reviewed_at: 2026-12-31
---
# Only a P0 or P1 blocks a ship: a P2 or P3 is recorded, fixed in the same pass when cheap, otherwise deferred and listed for one sweep

This supersedes adr-20261207-review-findings-are-decided-in-the-task (its 2026-12-09 amendment included) and carries over
the parts of it restated under "Kept" below. It amends, each in an amendment of the same date,
adr-20260921-review-findings-block-completion, adr-20261002-route-depth-is-a-personal-choice,
adr-20261003-receipt-pins-what-the-review-read, adr-20261015-every-review-is-a-fresh-reader,
adr-20261019-a-re-review-reads-what-changed-since-review, adr-20261030-a-review-reads-behaviour-and-standards-apart,
adr-20261210-parity-is-retired-after-its-last-run and adr-20261216-an-epic-is-finished-only-over-reviewed-work.

## Context

The policy of 2026-12-07 had every finding, P0 to P3, fixed inside the task, and `jig task ship` refused while a P2 or P3
was still `open`. Measured over 27 tasks (the extract journal, 2026-12-17): 92 findings, 70 of them P2 — "the code is
correct without it" by the severity table — 15 P1 and 6 P0. Each review round found new P2s in code the round before had
not questioned, and the fixes held tasks for hours: `ci-main-flaky-red` spent 2 h 40 min in review and fixes with no
blocking finding at all. The owner decided on 2026-12-17 that a review stops a task only for a defect, and the same day
that every non-blocking finding is still written down and fixed later, together, in one pass.

## Decision

- **P0 and P1 are unchanged.** They are fixed in the task, a re-review closes them, and only the person dismisses one.
- **A P2 or P3 blocks nothing.** The reviewer records both in the ledger (`finding add --severity P2|P3`); a P3 is
  recorded again, not only named in the report. The author fixes one only when it is cheap and in the same pass, sets it
  `fixed` and closes it with `jig task receipt <id> --fixes <F-id>[,...] --evidence "<what ran green>"`, as before.
  Otherwise it is left for later.
- **`deferred` is the status of a P2 or P3 left for later**: `jig task finding set <id> <F-id> deferred`, a reason
  optional. It is refused for a P0 or P1. A deferred finding is not resolved: it may still go to `fixed`, `closed`,
  `dismissed` or `open`. Deferring while the review receipt is current keeps it current — the receipt's `findings:` line
  is re-pinned, as for a dismissed P2 or P3 — so a deferral asks for no review round.
- **`jig task ship` does not refuse an open P2 or P3.** A ship that is not a `--draft` defers each one still `open`
  itself after its last refusal, names them (`task ship: deferred F3 F5`), and appends a `Deferred findings:` block — one
  line per deferred finding of the task, with its severity, place and summary — to the commit message and the pull
  request body. `jig spec ship`, standing in for an epic's finishing task on the direct flow, does the same for that task,
  through `finishingDeferral` of `core/task/epic-audit.ts` handed in by `cli/spec.ts`: the ledger stays the task
  domain's, written through the workspace guard.
- **`jig task findings --deferred`** lists the deferred findings of every task on this machine — live ledgers and the
  extract journal of closed tasks, the live ledger winning for one (task, finding) — one line each: task, finding,
  severity, place, summary. The periodic sweep that fixes them, and taking a fixed one off the list, are the
  `findings-sweep` task's.
- **A reviewer records at most 5 non-blocking findings (P2 and P3 together) per pass**, the most important first.
- **A re-review reads the fix only**: whether each P0/P1 is fixed and whether the fix broke anything. In code the fix did
  not touch it records only a P0 or P1. The cap and the re-review's scope are the skills' and the reviewer brief's; the
  scripts do not count them.

### Kept from adr-20261207

- A P2/P3 fix spends no repair and asks for no review round; only a fix of a P0 or P1 is re-reviewed.
- A ship files no triage task (`<id>-findings`); one filed by an older ship closes as an ordinary task.
- A resolved (`closed`, `dismissed`) P2 or P3 is never reopened; a resolved P0 or P1 only with `--reason`. A re-review
  records nothing that undoes a resolution unless it is a P0 or P1, with the reason.
- A P2 or P3 is dismissed only when the finding is wrong or out of the task's scope, with the reason; the pull request
  lists every dismissal. A dismissed P2/P3 keeps a current receipt current.
- A gap in durable knowledge is not a finding; consolidation writes it before the commit.
- An autopilot never waits for a person on a P2 or P3.

## Alternatives

- **Keep fixing every finding in the task** (adr-20261207): the measured cost above.
- **Drop P3 and leave an unfixed P2 only in the pull request body** (the owner's first version of this decision, the same
  day): nothing collects them afterwards; the owner asked for them to be written down and swept.
- **Ship refuses an `open` P2/P3 until the author defers it**: one more refusal and round trip per task for a decision
  the policy has already made; deferring in the ship gives the same explicit status.
- **Reuse `dismissed` with a reason for "later"**: a dismissed finding is resolved and never reopened, and nothing
  separates "wrong" from "not yet".
- **Count the cap of 5 and the re-review's scope in `finding add`**: a pass and "code the fix did not touch" have no
  mechanical boundary in the ledger.

## Consequences

- A task ships with defects that are not blocking, each recorded as `deferred` and named in its pull request; the sweep
  is what fixes them, so without `findings-sweep` they pile up on the list.
- The deferred list reads only this machine, and the journal keeps a closed task's lines only for its time to live.
- `jig metrics`' `by_status` counts `open`, `fixed`, `closed` and `dismissed`; a deferred finding is in `by_severity`
  only until the metrics learn the status.
- Reverting brings back the ship's refusal; a `deferred` line in a ledger is then not `open`, so the old ship lets it
  through.

## Amendment (2026-12-23): "cheap" has a boundary, a P3 is always deferred, a P0/P1 is fixed at its cause

Measured over 13 tasks of another project on Jig 1.4.0 (127 findings, 25 of them P0/P1): 89 of the 102 P2/P3 were fixed
in the task, because nothing said what "cheap" meant; fixes brought new defects, one a P1 inside the fix itself; and one
mistake was fixed in two places and repeated in a third, where it was first recorded as a P2 and dismissed, then
returned as a P1 by a second reader — a round spent. The owner decided on 2026-12-23:

- **Cheap has a boundary.** A P2 is fixed in the task only when the fix is a few lines, in a file the task's change
  already touches, adds no behaviour (no new branch, option, message or output) and needs no test of its own. Anything
  else is deferred.
- **A P3 is always deferred.** It is never fixed in the task.
- **A P0 or P1 is fixed at its cause.** Before the fix the author names the cause in one line, searches the repository
  for every place the same mistake sits, fixes them all or routes them through one helper, and writes the list — cause,
  search, each place fixed or left and why — into the task's `plan.md` (`## Repair <F-id>`). The re-review reads that
  list with the fix; its scope is otherwise unchanged.
- **A P2 or P3 that cites a written rule is checked against the table before it is dismissed or deferred**: one that
  breaks an invariant or an accepted ADR is a P0. `finding set` does not change a severity, so it is recorded again at
  the right one and the first dismissed with a reason naming the new one.

Skill text only (`skills/jig-review/references/findings.md`, `jig-review`, `jig-implement` §6, `jig-autopilot` §2); no
script counts any of it. The lean route's note in code still says a P2/P3 is fixed "when cheap or deferred".
Task cheap-wording-leftovers (2026-12-23) brought that note, and the docs, into line: a P2 only when cheap, a P3 always deferred.

## Amendment (2026-12-23): a defect found on the way is fixed in the task

The implement skill told the author to note what they noticed outside the task and leave it to the person, and a new
task is a full round from filing to review. The owner decided on 2026-12-23 that a bug found inside a task is fixed in
it and named in the pull request:

- **A defect found on the way — wrong behaviour, not an improvement — is fixed in the task**: with a test that fails
  without the fix, under the task's review when its route has one, and written into `plan.md` and the pull request body
  as `## Found and fixed outside the scope` — what was wrong, where, which test.
- **An improvement without wrong behaviour is not made and gets no task**: it is recorded as a P2 or P3 for the sweep.
- **A task of its own only when** the fix needs a person's decision, is riskier than the task (rights, money, data, or
  it would raise the class) or is about as big as the task. A place a task in progress is changing is handed to that
  task.
- **This narrows the "Kept" bullet on dismissals**: `out of scope` covers only the three cases above.
- **"Cheap" still bounds only P2s.** A defect found on the way is not a P2, so it is fixed whether or not the fix is
  cheap.

Skill text only (`skills/jig-implement/SKILL.md` §3, `skills/jig-review/references/findings.md`, `jig-review` §2,
`jig-autopilot` §2, §4 and §5, `jig-consolidate` §5); no script checks any of it.

## Amendment (2026-12-25): a colleague's remark on the pull request is not a finding of the review

"A P3 is always deferred" and "only a fix of a P0 or P1 is re-reviewed" are about what Jig's review records. What a colleague
asks for on the pull request goes into the ledger only when it names wrong behaviour. A fix within the limit of "cheap" is
made whatever severity it would have had, and signed with `jig task receipt <id> --fixes pull-request --evidence …`; a bigger one asks for a re-review;
wrong behaviour is recorded as a P0 or P1 with `--found-by pull-request`
(adr-20261019-a-re-review-reads-what-changed-since-review, amendment of 2026-12-25).

## Amendment (2026-12-31): the sweep is filed by housekeeping, and a purged task's finding can be resolved

The "`findings-sweep` task" the Decision left the periodic sweep to is replaced by
adr-20261231-housekeeping-files-the-findings-sweep: `jig housekeeping` files the sweep, and `jig task finding set`
records `closed` or `dismissed` over a `deferred` finding of a task that has left the workspace. Deferred findings of
tasks still in the workspace are not swept.

> **Amendment (2027-01-01).** The deferral looks for an unresolved P0 or P1 under the task's write lock before it defers
> anything, also when nothing is open, so a finding recorded while a ship was being checked stops it before the commit
> (adr-20270101-a-task-file-is-changed-under-an-operating-system-lock). `task ship` then takes out of the index what it
> staged itself. `jig spec ship` does the same before `finish/<spec>` is cut and again on it. This keeps
> adr-20261029-task-ship-stages-tracked-changes-and-refuses-new-files: the next run stages the fix too.
