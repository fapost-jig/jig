---
id: adr-20261207-review-findings-are-decided-in-the-task
type: adr
status: accepted
date: 2026-12-07
domains:
  - task
  - skills
paths:
  - next/ts/src/core/task/ledger.ts
  - next/ts/src/core/task/receipt.ts
  - next/ts/src/core/task/ship.ts
  - next/ts/src/core/task/shipsteps.ts
  - "skills/jig-review/**"
  - "skills/jig-autopilot/**"
  - skills/jig-consolidate/SKILL.md
  - scripts/lib/task.sh
  - next/ts/src/core/notify/autopilot.ts
summary: Why every review finding P0-P3 is fixed inside the task, why a P2/P3 fix is closed by the author on the task's checks with no review round, why a ship refuses an open P2/P3 and files no triage task, and why a resolved P2/P3 is never reopened.
supersedes: adr-20261029-a-ship-hands-open-findings-to-one-triage-task
---
# Review findings are fixed inside the task: a P2 or P3 fix needs no review round, no open finding ships, none goes to a task of its own, and a resolution is not undone

This supersedes adr-20261029-a-ship-hands-open-findings-to-one-triage-task and amends
adr-20260921-review-findings-block-completion (who closes a finding, and reopening),
adr-20261003-receipt-pins-what-the-review-read (a receipt signed again over a P2/P3 fix or dismissal),
adr-20261002-route-depth-is-a-personal-choice and adr-20261019-a-re-review-reads-what-changed-since-review (no P2 or
P3 left `open` at lean or after a review), and adr-20261030-a-review-reads-behaviour-and-standards-apart (no triage
task for the P3s). It is an intended difference from 0.51.2: the bash side keeps the triage task until the cut-over;
the TypeScript port, the skills and this knowledge carry the rule.

## Context

A ship handed every open P2 and P3 to a triage task, `<id>-findings`. The owner watched that loop for a month (decided
2026-11-27, revised 2026-12-07): a task filed from findings left findings of its own and its ship filed another task;
a re-review reopened what the review before had closed, or recorded the opposite of a fix it had asked for; a P3
waited in a task for a person; a gap in a document was left "for later" when it could have been fixed in the same pull
request; and an unattended run stopped to ask about a P2. The receipt made it worse: it pins the task's change and the
whole ledger, so any fix or dismissal after the last review left it stale, and `ready`, the knowledge decision and
`ship` asked for another review round — for a finding that blocks nothing. The owner's rule: fix everything that is
found, without an endless review loop. A first version of this decision dismissed P3s by policy; the owner rejected
that the same day — a P3 is a defect too.

## Decision

- **Every finding, P0 to P3, is fixed inside the task, before the ship.** A P0 or P1 is still never dismissed without
  the person.
- **A P2 or P3 fix needs no review round; its evidence is the task's own checks.** The author fixes it, sets `fixed`,
  runs the task's tests on the change, and closes it with `jig task receipt <id> --fixes <F-id>[,...] --evidence
  "<text>"`. The port refuses it without a receipt; when the receipt is stale in anything but the task's change and the
  ledger (the knowledge and the design are a reviewer's to read); while a P0 or P1 is `open` or `fixed`; for a named
  finding that is not a P2 or P3 in `fixed`; and for an empty or multi-line evidence. It closes the named findings
  (`evidence: <text>` in the reason field) and signs the receipt again at its stage, over the current change and ledger,
  with `fixes:` and `evidence:` lines naming what the author closed. Only a fix of a P0 or P1 asks for a re-review, which
  alone closes it.
- **A P2/P3 fix spends no repair.** It rides in the same pass as anything else, or in one pass of its own. A repair is
  for a P0/P1 or a red verification; a P2 or P3 never stops a run.
- **A P2 or P3 is dismissed only when the task truly cannot fix it,** never as a policy: harmless now and mattering only
  when X happens (`future: X`, a condition the coordinator or the person writes onto roadmap item X — the task never
  edits `.ai/specs/`), or out of the task's scope (`out of scope: <why>`). The pull request lists every dismissal with
  its reason.
- **A dismissed P2 or P3 leaves a current receipt current.** `jig task finding set <id> <F> dismissed` on a P2 or P3
  re-pins the receipt's `findings:` line, and only when the receipt matched in every part just before the write. A
  stale receipt stays stale; a P0/P1 dismissal leaves the next review to sign. The hash format is unchanged.
- **A re-review reads the ledger first and does not undo a resolution.** A finding that would reverse a `closed` or
  `dismissed` one is recorded only as a P0 or P1, with the reason. In the port `jig task finding set <id> <F> open`
  refuses a resolved P2 or P3, and reopens a resolved P0 or P1 only with `--reason "<why>"`. Sending back a `fixed`
  finding needs no reason, as before.
- **`jig task ship` refuses while a P2 or P3 is `open`,** before the commit, naming the findings; a `--draft` is exempt.
  The check lives in the ship, not in the completion gates `land` and the status page's actions share.
- **A ship files no triage task,** at a pull request or at an external staging push, so a task filed from findings
  files no findings task of its own. The autopilot's `end` message counts open findings without naming a triage task.
- **An autopilot decides the leftovers itself and reports them** in **Decided without you** and the pull request; it
  never waits for the person on a P2 or P3.
- **The same at `depth: lean`:** P2 and P3 are fixed without another round.
- **Carried over from the superseded ADR:** a gap in durable knowledge is not a finding; consolidation writes it before
  the commit. A triage task already filed stays an ordinary task: `jig task set <id>-findings status consolidated`
  closes one as done, housekeeping purges it with its source, and `jig task findings` still names where an older ship
  handed the open P2/P3.

Until the cut-over the dispatcher a project runs is still bash: there `--fixes` does not exist, and a fix or a
dismissal after the receipt leaves it stale, so the skills say a narrow re-review signs again there.

## Alternatives

- **Dismiss P3 by policy, and a P2 at the repair limit** (this ADR's first version): no review round, but the defects
  stay. Rejected by the owner.
- **A narrow re-review for every P2/P3 fix:** a fresh reader per nit — the loop the owner asked to remove.
- **Keep the triage task, but stop filing one from a triage task:** the P2/P3 still go to a person, the wait the owner
  asked to remove.
- **Close a fixed P2/P3 with `finding set … closed` and re-pin only the ledger:** the fix moves the task's change, so
  the receipt is stale in `diff` anyway; signing it again is the honest form, and it names what was signed.
- **A normalized ledger hash** (dates dropped, a P2/P3 `dismissed` hashed as `open`): every receipt parity call
  differs from 0.51.2 and receipts in flight go stale on the upgrade; and it does nothing for the fix's own change.
- **Warn at ship instead of refusing:** the open findings would vanish after the merge.
- **Refuse in the completion gates (`shipGates`):** `land` and the status page's actions share them.

## Consequences

- No defect a review found is left behind a merged pull request, and the only review rounds are those a P0/P1 asks for.
- `--fixes` signs the whole change again: anything that rode with the P2/P3 fix goes unreviewed. The receipt names
  `fixes:` and the skills forbid it; nothing can check mechanically that the change touched only the finding. The next
  `--since-review` reads its interdiff from the re-signed receipt, so it does not show the P2/P3 fixes.
- `finding set` on a P2 or P3 dismissal reads the receipt in full (git and the knowledge resolve), so it is slower
  than before when the task has a receipt.
- A P2 that regresses after it was closed is a new finding, or a P0/P1 reopened with its reason, never the old P2
  reopened.
- Reverting brings back the triage task and the old reopening; receipts signed by `--fixes` stay readable, their extra
  lines ignored.

## Amendment (2026-12-09): a P3 is named, not recorded

A P3 leaves the ledger (measured 2026-12-01: 491 P3 recorded in a month, 184 by Standards, every one triaged by hand).
A reviewer names each P3 in one line of its report, with place and fix, and records only P0, P1 and P2; the author fixes
the P3s in the same pass as the rest, and the task's tests prove the fix. Nothing is set or closed for a P3: its fix
rides in the evidence of `jig task receipt <id> --fixes`, or, with no P2 to close, in `jig task receipt <id> --evidence
"<what ran green>"`, the port's form that signs the receipt again over that fix with the same refusals as `--fixes`
(stale only in the task's change and the ledger, no unresolved P0/P1), refuses while a P2 waits in `fixed` for `--fixes`, and changes no ledger line. A P3 the task truly
cannot fix goes into the pull request body with its reason. The rule is the skills'; the port still accepts
`finding add --severity P3`, and `--fixes` and the ship's refusal still handle a P3 line, as a backstop for ledgers
written before and for a reviewer's slip — refusing it would change the scenes of the parity suites that replay 0.51.2.
It amends, each in an amendment of the same date, adr-20260921-review-findings-block-completion (the ledger records
P0-P2), adr-20261003-receipt-pins-what-the-review-read and adr-20261015-every-review-is-a-fresh-reader (a re-sign that
rests on what the reviewer named, not on a ledger line), and adr-20261030-a-review-reads-behaviour-and-standards-apart
(a smell graded P3 is named). An intended difference from 0.51.2, like the rest of this record.
