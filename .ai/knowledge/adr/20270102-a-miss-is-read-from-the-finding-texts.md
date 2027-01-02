---
id: adr-20270102-a-miss-is-read-from-the-finding-texts
type: adr
status: accepted
date: 2027-01-02
domains: []
paths:
  - next/ts/src/core/task/findings.ts
  - skills/jig-review/references/missed-findings.md
summary: Why no reason for a miss is recorded on a finding, and the analysis is jig task findings --since read by an agent when a person asks.
reviewed_at: 2027-01-02
---
# Why a finding was missed is read from the finding texts when a person asks; no reason is recorded per finding

## Context

The spec `self-improvement` planned that each review finding records, at consolidation, why it was not caught earlier (no
rule; a rule `jig context` did not give; a rule given and not applied; no test; a mistake every project makes), and that
rules are proposed from reasons that repeat. Before building it, twenty P0/P1 findings of this repository were given such a
reason by hand, and the texts of all 72 serious findings of the last 16 days of December 2026 were read
(task `JIG-27-missed-findings-review`).

- Grouping by the reason did not show the repeats the texts showed: four findings of one mistake, a failed read taken for an
  empty answer, fell under two reasons, among unrelated ones.
- Nothing can check the record: the author would choose the reason of their own miss, and the record would be neither
  computed, nor written by someone else, nor refutable by the machine (convention-required-records).
- A record written at consolidation would change the findings ledger after the review and make its receipt stale
  (adr-20261003-receipt-pins-what-the-review-read).
- The texts are already kept 180 days, about 16,000 tokens for those 72, but nothing could print them: `--deferred` lists
  deferred findings only, and `jig metrics` gives no text.

## Decision

- **No reason is recorded on a finding**, and no stage asks for one.
- **`jig task findings --since <day>`** prints the P0 and P1 of anyone and every finding of a late finder (`after-merge`,
  `pull-request`, `ci`), never a dismissed one, dated on the day or later (the day of the finding's last status change, the
  one date the ledger keeps), with the whole summary; after merge first, then
  colleagues, then CI, then the rest, newest first in each. It reads what `--deferred` reads, a live ledger winning over the
  store, and records nothing. A store, a journal
  still to be imported or a live ledger that cannot be read in full refuses both forms.
- **The analysis is done when a person asks**, by `skills/jig-review/references/missed-findings.md`: a repeat is one mistake
  in two tasks or more, what should have caught it is judged from the texts and `jig context`, a project's gap becomes
  proposed knowledge, and Jig's own gap a task text the person reads and sends. No new skill; `jig-improve` is to run it.

## What the evidence does not cover

One repository, findings recorded by its own review. No comment of a colleague was in it: the forge was read for 18 tasks and
held none, and that is the case the owner asked about. Two reasons could not appear in a ledger of what review found: no
review at all, and a finding found and dropped. The strongest form of the record was not tried: two to four reasons, P0/P1
only, written while fixing, before the re-review.

**What reopens it:** an analysis of ten or more comments of colleagues, in a project with external review, where the texts
did not answer why each was missed.

## Alternatives

- **A reason at consolidation, as the spec said:** shows no repeat, cannot be checked, stales the receipt.
- **A short list of reasons while fixing a P0/P1:** not tried; the reopening condition above is where it would be.
- **The reviewer names the broken rule and a script counts it:** checkable, and would show decisions bound to no path. But 13
  of the 20 findings would fall under "no rule", and the most frequent repeat would split into about ten groups of one.
- **Nothing:** the texts of closed tasks would stay unreadable.

## Consequences

- An ordinary task gets no new step and costs nothing more.
- No count by reason exists: a question about the share of a cause is answered only by an agent reading the texts again.
- Marks of "already proposed", and keeping a line a pending proposal names, are `jig-improve`'s.
- Undoing it: remove the option and the reference file. The command records nothing.
