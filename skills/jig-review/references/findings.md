# Findings — record them, so completion can refuse

A finding said only in the conversation is lost. Record every finding in the task's ledger: the
scripts refuse to mark the task `ready`, to record its knowledge decision and to ship it while a
P0 or P1 is unresolved, and they keep every P2 and P3 for a later sweep. A task without a
workspace has no ledger; report its findings in the conversation as before.

```
.ai/scripts/jig task finding add <id> --severity P0|P1|P2|P3 --where <path:line> --summary "<one line>" --found-by review
.ai/scripts/jig task finding set <id> <F-id> fixed|closed|open
.ai/scripts/jig task finding set <id> <F-id> deferred [--reason "<why>"]   # a P2/P3 left for the sweep
.ai/scripts/jig task finding set <id> <F-id> dismissed --reason "<why>"
.ai/scripts/jig task finding set <id> <F-id> open --reason "<why>"     # a resolved P0/P1 only
.ai/scripts/jig task receipt <id> --fixes <F-id>[,<F-id>...] --evidence "<what ran green>"   # fixed P2/P3
.ai/scripts/jig task receipt <id> --fixes pull-request --evidence "<what ran green>"   # small fixes asked for on the PR
.ai/scripts/jig task findings <id> [--blocking]
.ai/scripts/jig task findings --deferred   # every task's deferred findings, for the sweep
```

A finding that came from elsewhere names its finder (`--found-by verify|ci|pull-request|after-merge`); without it Jig takes it from the stage in progress in the task's autopilot run or stage marks, else leaves it unknown.

## Severity

| | Means | Blocks completion |
|---|---|---|
| P0 | Breaks data or security, or violates an invariant or an accepted ADR | yes |
| P1 | A wrong result or a broken path that will be hit | yes |
| P2 | Worth fixing; the code is correct without it | no |
| P3 | A nit | no |

A reviewer records **at most 5 P2s and P3s together per pass**, the most important first, and
leaves the rest unsaid. P0s and P1s have no cap.

## Only a defect blocks

Only a P0 or P1 stops a task (adr-20261217-only-p0-and-p1-block-a-ship). A P2 or P3 is written
down so it is not lost, and fixed later, together with the others, in one sweep.

| | What happens |
|---|---|
| P0, P1 | fixed in the task, closed by a re-review; dismissed only with the human |
| P2 | fixed by the author only when it is cheap (below) and in the same pass: set `fixed`, run the task's tests, close it with `jig task receipt <id> --fixes <F-id>[,...] --evidence "<what ran green>"`, which signs the receipt again over the fix — no review round, no repair. Otherwise `deferred` |
| P3 | always `deferred`, never fixed in the task |

**Cheap** means all of these: a few lines, in a file the task's change already touches, adding no
behaviour — no new branch, option, message or output — and needing no test of its own. Anything else
is not cheap, however quick it looks: a fix is new code, and new code can carry a new defect into
the task.

"Cheap" bounds a P2: the code is correct without the fix. A defect the author finds on the way is
wrong behaviour, not a P2: it is fixed with its test, cheap or not, within the limits of
[jig-implement](../../jig-implement/SKILL.md) §3.

`deferred` is not resolved: the finding is still a defect, left for the sweep. Deferring a P2 or P3
while the receipt is current keeps the receipt current, and a P0 or P1 is never deferred.
`jig task ship` does not refuse an open P2 or P3: it defers each one still `open` itself and
appends a `Deferred findings:` block — one line per deferred finding — to the commit message and
the pull request body. `jig task findings --deferred` lists the deferred findings of every task on
this machine, with task, place and summary.

`jig housekeeping` files the task that sweeps them, `findings-sweep-<date>`: once ten findings of
purged tasks wait, or one has waited 30 days, it takes up to 15 of the oldest. The sweep has no
class and is in no queue; a person queues or starts it. Its `task.md` says how to work it.

For a task housekeeping has moved to the trash, `jig task finding set <task> <F-id> closed`, or
`dismissed --reason "<why>"`, still works on a `deferred` finding: it is recorded in the metrics
store. No other status is.

A P2 or P3 is dismissed only when it is wrong, or out of the task's scope (`out of scope: <why>`):
its fix needs a person's decision, is riskier than the task or is about as big
([jig-implement](../../jig-implement/SKILL.md) §3). The reason goes with it; the pull request lists
every dismissal. Dismissing one while the receipt is current keeps the receipt current. A ship files no task for any finding. A triage task an older ship filed
(`<id>-findings`) still closes as done with `jig task set <id>-findings status consolidated`.

Before dismissing or deferring a P2 or P3 that cites a written rule — an invariant, an accepted ADR,
a MUST or MUST NOT — check its severity against the table: one that breaks an invariant or an accepted
ADR is a P0, whatever it was recorded as. `finding set` does not change a severity: record it again at
the right one (`finding add --severity P0`, citing the rule) and dismiss the first with
`--reason "re-recorded as <F-id>"`. Dismiss it as wrong only when the rule is not broken, and say why.

A gap in durable knowledge is not a finding at all — the review lists it for consolidation, which
writes it before the commit. A fix the human asks for in the conversation after the review is an
ordinary edit followed by a re-review; one a colleague asks for on the pull request is below.

A [code smell](code-smells.md) is an assessment, not a violation: P3, or P2 when the reviewer
names the change in the task's own code it makes harder; never P0 or P1. A broken ADR, invariant or
boundary MUST NOT keeps its severity on either axis of the review.

State the concrete input that breaks it, or it is not a P0 or P1. When unsure between two
levels, pick the higher one: a blocking finding costs a re-review, a missed one ships.

## What a colleague asks for on the pull request

A remark on the pull request is not a finding of Jig's review: "a P3 is always deferred" does not
apply to it, and it goes into the ledger only when it names wrong behaviour. Sort the remarks before you edit:

| The remark | What you do |
|---|---|
| names wrong behaviour | record it (`finding add --severity P0` or `P1`, `--found-by pull-request`), fix it at its cause; only a re-review closes it |
| asks for a fix within the limit of **cheap** above | fix it, run the task's tests, then one command for all of them: `jig task receipt <id> --fixes pull-request --evidence "<what ran green>"` |
| asks for anything bigger | an ordinary edit, then a re-review (`jig task receipt <id> --since-review` says whether it may be narrow) |

The command signs the receipt again over the **whole** change since the last signature. So it is
allowed only when every edit since then is a small fix a colleague asked for: one bigger edit, or one
of your own (a red CI, a second thought), sends all of them to one re-review. The script cannot check
"small" or who asked: that is your word, and the receipt says `fixes: pull-request` with the pull
request's address. It refuses with an unresolved P0 or P1, with changed knowledge or design, with a
ledger that changed since the review, and in a task whose pull request `jig task ship` did not
record; the way out is then a re-review.

It changes only this receipt, on this machine. It approves nothing and resolves no thread on the forge.

## A bug found after the merge

For the bug a task was filed to fix, in code already in the base. Record it once its cause is proven;
`jig context` can then name it to whoever changes the file next. Not for a finding a review already
recorded (a deferred one, a sweep's).

1. **Find the commit**, before the fix is committed. `git blame -w -M -L <from>,<to> HEAD -- <file>` gives a
   candidate, never the answer: the last commit to touch a line is often a move, a rewrite or a neighbour's
   change. Read it, and search with `git log --oneline -S "<faulty code>" HEAD`, until you can say how that
   commit brought the mistake in. Where it only moved or rewrote the code, look at what it replaced
   (`git show <commit>~1:<old file>`) and search for that. Where the line is old and was right, search for what
   changed around it.
2. **Name its task.** In `git log --merges --ancestry-path --reverse --format="%h %s" <commit>..HEAD` take the
   first merge of a task branch (near the top; the task is what follows `task/`), not one into it.
   `git log --oneline -1 <merge>~1..<commit>` must print a line: if it prints nothing, that merge did not bring
   the commit. With no such merge, give the pull request number of the merge that passes this check or of the
   commit's own subject; else the commit alone.
3. **Record it**, always as P2: it is not a defect of your change, so the severity table and "cheap" above do
   not apply. Keep the summary within 160 characters:
   `jig task finding add <id> --severity P2 --where <path:line> --summary "<what was wrong>; introduced by <commit> (<task or pull request>)" --found-by after-merge`
   End it with `; source unknown` when you cannot show the commit: a wrong name is worse than none.
4. **Close it** when the test that reproduces the bug passes, before the review and the ship:
   `jig task finding set <id> <F-id> closed`. Left open, the ship lists it as deferred. If a receipt is
   already signed, set it `fixed` and close it with `jig task receipt <id> --fixes <F-id> --evidence "<what ran green>"`.
   A review that finds the bug still there records a new P0 or P1: this entry is no reason to skip it.

## Who moves a finding

- **Review records** every P0 and P1, and up to 5 P2s and P3s, as `open`.
- **Implementation fixes** each P0 and P1 at its cause, in every place the same mistake sits
  ([jig-implement](../../jig-implement/SKILL.md) §6), and sets it `fixed`. A P2 it fixes only when
  cheap, in the same pass, and closes it itself with `jig task receipt <id> --fixes … --evidence …`;
  a P3, and any other P2, it sets `deferred`, or leaves for the ship to defer.
- **Re-review closes**: it starts from `jig task receipt <id> --since-review`, which says whether
  it may read only what changed. It reads the fix only: each `fixed` finding against the new code,
  set `closed`, or `open` when it is not fixed, and whether the fix broke anything. A P0 or P1 in
  `fixed` still blocks until then. It also reads the `## Repair <F-id>` list the fix left in `plan.md`:
  each place named fixed is fixed, each place left is not the same mistake. In code the fix did not
  touch it records only a P0 or P1, and nothing that undoes a `closed`, `dismissed` or `deferred`
  finding unless it is a P0 or P1 with the reason.
- **Dismissing** — the finding is wrong, or the human decided not to fix it — needs a reason.
  A P2 or P3 you may dismiss on your own. A P0 or P1 only with the human's yes in the
  conversation: show the finding, say why, and put their decision in the reason.

`closed` and `dismissed` are final for a P2 or P3: a regression of one is a new finding. A P0 or
P1 that regresses is reopened with `open --reason "<why>"`.

## Sign the review: the receipt

A review ends with a receipt, written after its findings are recorded — a re-review writes it
again:

```
.ai/scripts/jig task receipt <id> --stage review|architecture-review
```

It pins what the review read: the task's own change against its base (everything but
`.ai/knowledge/` and `.ai/specs/`, which consolidation writes afterwards), the knowledge `jig
context` resolves for that change, the approved `design.md`, and the ledger as it stands. A change
to any of them afterwards — code edited, a convention the review applied rewritten, a finding closed
by its author — makes the receipt stale (merging the base into the branch does not, unless it moves
the task's diff or that knowledge), and `ready`, the knowledge decision and `task ship` refuse until a re-review writes a new
one. A commit that changes no content leaves it current. A T4 task cannot be finished without one.
`jig task receipt <id> --check` says whether it still holds.

Never write a receipt for a review that did not happen, and never rewrite one to get past a
refusal: the refusal means the change is not the one that was reviewed. The one exception is
`--fixes`: it signs the receipt again over the author's fix of the P2s and P3s it names, or, as
`--fixes pull-request`, over the small fixes a colleague asked for on the pull request, and nothing
else may ride in that change.

