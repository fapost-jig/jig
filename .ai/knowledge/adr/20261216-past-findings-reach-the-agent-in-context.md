---
id: adr-20261216-past-findings-reach-the-agent-in-context
type: adr
status: accepted
date: 2026-12-16
domains: []
paths:
  - next/ts/src/core/context/findings.ts
  - next/ts/test/context-past-findings.test.ts
  - next/ts/src/core/context/stateless.ts
  - next/ts/src/core/context/resolve.ts
  - next/ts/src/core/metrics/ledger.ts
  - next/ts/test/context-past-findings-store.test.ts
summary: Why jig context names what review found before in the files of a call (journal and live ledgers, P0-P2, 90 days, 3 per file and 10 per call), in the list form and in resolve, local only; and the hypothesis this is judged by.
reviewed_at: 2027-01-02
---
# What review found before in a file reaches the agent in `jig context`, as `finding:` lines

## Context

`jig context` tells an agent which rules apply to the files it will change. It says nothing of what review already found in those
files in earlier tasks, although the data exists: a live task keeps its findings in the ledger `.ai/workspace/tasks/<id>/findings`,
and a closed task leaves one `finding` line per ledger row in the extract journal (adr-20261216-task-metrics-are-captured-at-stage-ends).
The self-improvement spec asks for code that is right at the first review; an agent that is told "a lock was taken twice here, last
week" before it writes the plan can answer it in the plan's What can break table. The stage skills call `jig context resolve`, not the
bare form, so the lines have to be there too.

## Decision

`jig context` names past findings for the files of the call, as extra lines. Only what is on this machine is read.

1. **Sources.** The `finding` lines of the extract journal (the last line of each task and finding id) and the findings ledgers of
   the live tasks. For one (task, finding id) the live ledger wins. The ledger is parsed by one function, shared with the metrics
   derivation (`core/metrics/ledger.ts`).
2. **What is named.** A finding of another task (the task the call is about is left out; its own ledger is already in its workspace
   rows), not `dismissed`, severity P0, P1 or P2, dated within the last 90 days (its own `date`, else the date of its journal line;
   no date at all: not named), whose `where`, with a `:line`, `:line:col` or `:a-b` suffix removed, `\` turned into `/` and a leading
   `./` removed, equals one of the files of the call, normalised the same way (compared as the port compares paths).
3. **Budget.** At most 3 findings per file and 10 in one call, ordered by severity (P0 first), then newest, then task, then id. The
   summary is its first line, at most 160 characters, a cut one ending in `…`. When the caps left findings out, one more line says how
   many. With no history there is no line at all. These are the numbers `context-budget` measures.
4. **Format.** `finding:   P1 next/ts/src/x.ts:371  <summary>  [<task> F5, 2026-12-16]`, and `finding:   <N> more not shown`. In the
   bare form only with `--format list`; never with `--format paths`, which `jig task receipt` parses, and then the journal is not
   even read. In `jig context resolve`, at every stage, after the `required:` and `catalog:` rows and before the `workspace:` rows,
   when the call has files: given with `--files`, or the checkout's changed files (empty on a fresh branch, so an agent that has not
   edited yet passes the files its plan names). `pending`, `guard` and `acknowledge` are unchanged.
5. **Never a failure.** A line of the journal or a row of a ledger that cannot be read is skipped; `jig context` prints what it can.
6. **Words.** `jig-analyze` tells the agent to resolve with the files it expects to touch and to treat each `finding:` line as a risk for the What can break table; `jig-implement` passes the plan's files and re-checks each line against that table.

Findings are reference lines, not knowledge documents: they are never `required`, and nothing is selected by them (adr-0004, adr-0014).

## Local only

The journal and the ledgers are gitignored and live on one machine. A colleague sees only the findings of their own tasks, and the
history of a new clone starts empty. A journal shared through git stays set aside, as in the self-improvement spec (conflicts and
noise). The comments colleagues leave on pull requests (`jig pr followup`) are not included yet: a finding from a pull request
is in a ledger only when someone records it with `jig task finding add --found-by pull-request` (task `metrics-finding-finder`); when `missed-findings-review` writes them into the journal they arrive here as
`finding` lines by themselves.

## Alternatives

- **Match by domain as well.** Rejected for now: a finding has no domain (neither the journal line nor the ledger row records one), and
  a match by the knowledge documents' globs (`next/**`) would match every file of the package. It can come when the journal
  records the domains of a task.
- **Only the bare form.** Rejected: the stage skills call `resolve`, so the agent would not see the lines before it writes code.
- **Findings as knowledge documents (`required`).** Rejected: they would be selected by metadata like rules, would need a lifecycle
  (accept, supersede), and would grow without a bound.
- **A summary of every finding, no caps.** Rejected: a file that was reviewed many times would fill the context before the code does;
  caps and a count of the rest keep the cost known.
- **A second parser for the ledger.** Rejected: the derivation and the journal already read it; one parser keeps the three in step.

## Consequences

- An agent starting a task on files that had P0-P2 findings in the last 90 days is told so, with where, what and which task.
- A call with files reads the journal once and the ledgers of the live tasks; a call without history prints exactly what it did before.
- Output tests that pin `jig context` text exactly still hold when there is no history.
- Maintained: the four numbers (3, 10, 90, 160) in `core/context/findings.ts`; the format of a `finding` line of the journal is now also
  read here (a reader skips what it cannot parse).

## Expected effect (hypothesis)

- **H1.** On files that had past P0-P2 findings named in context, a first review finds the same kind of finding again in at most 1
  of 10 T2 tasks (baseline: the ledgers of tasks before this one).
- **H2.** The share of T2 tasks with no P0-P2 finding at first review, the headline of the self-improvement spec, rises.
- **H3.** The cost stays small: the median number of `finding:` lines per context call is at most 3, and never above the cap of 10.

Judged after 20 T2 tasks by the ledgers and the journal (`improvement-hypotheses` is to make that mechanical).

## Amendment (2026-12-17, task `metrics-store`)

The journal's `finding` lines are now the `finding` table of the metrics store `.ai/runtime/jig.db`
(adr-20261216-task-metrics-are-captured-at-stage-ends, amendment of the same day), one row per (task, finding id), so
the reader no longer keeps the last line itself. A store that is missing, locked, corrupt or of a schema version this
Jig does not know gives no past findings, never a failure; `--format paths` does not open it.

## Amendment (2027-01-02, task `JIG-27-missed-findings-review`): pull request remarks are not written by an analysis

"When `missed-findings-review` writes them into the journal they arrive here as `finding` lines by themselves" does not
happen: that task added no writer (adr-20270102-a-miss-is-read-from-the-finding-texts). A comment left on a pull request is
still named here only when someone records it with `jig task finding add --found-by pull-request`. A bug found after a merge
is recorded by the fixing task (`--found-by after-merge`, adr-20270101-a-bug-after-merge-is-traced-by-the-agent) and is named
like any other finding.
