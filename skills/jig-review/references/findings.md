# Findings — record them, so completion can refuse

A finding said only in the conversation stops nothing. Record every P0, P1 and P2 in the task's
ledger, and the scripts refuse to mark the task `ready`, to record its knowledge decision and
to ship it while a serious one is unresolved. A task without a workspace has no ledger;
report its findings in the conversation as before. A P3 is never recorded: the review names it in
one line of its report, and the author fixes it in the same pass (below).

```
.ai/scripts/jig task finding add <id> --severity P0|P1|P2 --where <path:line> --summary "<one line>"
.ai/scripts/jig task finding set <id> <F-id> fixed|closed|open
.ai/scripts/jig task finding set <id> <F-id> dismissed --reason "<why>"
.ai/scripts/jig task finding set <id> <F-id> open --reason "<why>"     # a resolved P0/P1 only
.ai/scripts/jig task receipt <id> --fixes <F-id>[,<F-id>...] --evidence "<what ran green>"   # fixed P2
.ai/scripts/jig task receipt <id> --evidence "<what ran green>"   # fixed P3s only, none in the ledger
.ai/scripts/jig task findings <id> [--blocking]
```

## Severity

| | Means | Blocks completion |
|---|---|---|
| P0 | Breaks data or security, or violates an invariant or an accepted ADR | yes |
| P1 | A wrong result or a broken path that will be hit | yes |
| P2 | Worth fixing; the code is correct without it | no |
| P3 | A nit; named in the report, never recorded | no |

## Decided in the task

Every finding is fixed inside its task, before the ship, whatever its severity; none is handed to
another task, so a task filed from findings leaves no findings task behind it
(adr-20261207-review-findings-are-decided-in-the-task).

| | Fixed, and closed by |
|---|---|
| P0, P1 | the fix and a re-review that closes it; a dismissal only with the human |
| P2 | the fix and the task's own checks: the author sets `fixed`, runs the task's tests, and closes it with `jig task receipt <id> --fixes <F-id>[,...] --evidence "<what ran green>"`, which signs the receipt again over the fix — no review round, and no repair spent |
| P3 | the fix and the task's own checks, in the same pass as the P2 fixes: nothing to set or close. The tests that cover it ride in `--fixes`' evidence, or, with no P2 to close, in `jig task receipt <id> --evidence "<what ran green>"`, which signs the receipt again over the fix and changes no ledger line |

A P2 is dismissed only when the task truly cannot fix it: harmless now and mattering only when
X happens (`future: X`; the coordinator or the person puts it on roadmap item X — the task never
edits `.ai/specs/`), or out of the task's scope (`out of scope: <why>`). It is never dismissed as a
policy. A P3 the task truly cannot fix goes, by the same two reasons, into the pull request body
instead of the ledger. `task ship` refuses while a P2 is still `open` (a `--draft` excepted) and
files no task for it; the pull request lists every finding dismissed, with its reason. Dismissing a
P2 while the receipt is current keeps the receipt current. A P3 line in a ledger written before P3s
left it is handled as a P2. A triage task an older ship filed
(`<id>-findings`) still closes as done with `jig task set <id>-findings status consolidated`.

`--fixes`, `--evidence` alone, the re-pin and the ship's refusal are the TypeScript port's. Under
the bash of 0.51.2 a fix or a dismissal after the receipt makes it stale — let the narrow re-review
`jig task receipt <id> --since-review` offers sign again — and a resolved P0/P1 is reopened with
plain `open`.

A gap in durable knowledge is not a finding at all — the review lists it for consolidation, which
writes it before the commit. A fix the human asks for after the review is an ordinary edit followed
by a re-review.

A [code smell](code-smells.md) is an assessment, not a violation: P3, named and not recorded, or P2
when the reviewer names the change in the task's own code it makes harder; never P0 or P1. A broken
ADR, invariant or boundary MUST NOT keeps its severity on either axis of the review.

State the concrete input that breaks it, or it is not a P0 or P1. When unsure between two
levels, pick the higher one: a blocking finding costs a re-review, a missed one ships.

## Who moves a finding

- **Review records** every P0, P1 and P2 as `open`, and names each P3 in one line of its report.
- **Implementation fixes** it and sets `fixed`; a P3 it fixes and has nothing to set. The author
  closes only a P2, with `jig task receipt <id> --fixes … --evidence …`, on the evidence of the
  task's checks.
- **Re-review closes**: it starts from `jig task receipt <id> --since-review`, which says whether
  it may read only what changed. After the fixes, the reviewer reads each `fixed` finding against the
  new code and sets `closed`, or `open` when it is not fixed. A P0 or P1 in `fixed` still
  blocks until then. It records nothing that undoes a `closed` or `dismissed` finding unless it is
  a P0 or P1 with the reason.
- **Dismissing** — the finding is wrong, or the human decided not to fix it — needs a reason.
  A P2 you may dismiss on your own, when the task cannot fix it. A P0 or P1 only with the human's
  yes in the conversation: show the finding, say why, and put their decision in the reason.

`closed` and `dismissed` are final for a P2: a regression of one is a new finding. A P0 or P1
that regresses is reopened with `open --reason "<why>"`.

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
`--fixes` and `--evidence` alone: they sign the receipt again over the author's fix of the P2s
`--fixes` names and the P3s the review named, and nothing else may ride in that change.

