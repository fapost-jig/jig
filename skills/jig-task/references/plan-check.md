# Check the plan or design in a fresh context

A wrong approach found in a plan or a design costs a paragraph; found in code review it costs a
round. So a T2 plan, and a T3/T4 design, is read once by someone who did not write it, before any
code is written. This is part of the plan or design stage, not a stage of its own: it spends no
repair and leaves no record that a script checks. It is advice and adds no stop, with one exception:
in an unattended run the design's reader also decides the gate
([below](#the-gate-of-an-unattended-run)).

## When

- **T2 at full depth**, once `plan.md` is written and before implement starts.
- **Not the T2 plan at `lean`.** There the plan is part of the analysis, and the person asked for the
  least process the class allows (`jig task route <id>` prints the depth).
- **T3/T4 at either depth**, on the first whole `design.md` with its `## Gate questions`, before
  the gate: before it is shown to a person, and before your own `jig task gate <id> approved --by
  agent` in an unattended run. A T2 task re-classified into T3/T4 gets it: the design is a new
  document. Attended, it is read once: a design rewritten after a person's answer or after the gate
  turned `changed` is not read again. Unattended, a changed design is read by a new reader before
  any `--by agent` approval.
- **Not T0/T1**, which have no plan.

## Who, on what model

One reader, the `jig-reviewer` agent ([delegation](delegation.md), "The reader agent"), with a
fresh context: no part of the analysis conversation goes into its brief. No key of its own: it runs
on the model a `delegate:` line of `jig task route <id>` prints for this runtime, else on the
session's model.

- **A T2 plan:** the `delegate: implement` line, the cheaper model the person already chose for this
  work.
- **A T3/T4 design:** the `delegate: review` line: on designs a cheaper model named far fewer of the defects.

It is not a stage, so it is always a subagent of this session: an `executor:` line does not apply.

## The brief for a plan

The worktree, the paths of the task's `task.md` and `plan.md` (the `workspace:` lines of your own
`jig context resolve`), the files the plan names, and these instructions:

- Read `task.md` and `plan.md`, then run `jig context resolve --no-task --files <the files the plan
  names>` and read the knowledge it lists. Read the code only to confirm or refute a claim the plan
  makes. (`--no-task`: a resolve for the task would take a person's pause request meant for the
  coordinator.)
- Answer four questions of the plan:
  1. **Approach.** Does it solve the goal in `task.md`, or something nearby? Is there a plainly
     simpler way the plan does not mention? When the change is large for this project, does the plan
     split it or say why not?
  2. **Missed paths.** Which caller, command, entry point, file or document reaches the same
     behaviour and is not in the plan? When the plan has a transition table
     ([likely findings](likely-findings.md#a-new-state-the-transition-table)), check each row against
     the code and name the rows it misses: a writer or reader of its fields, and a failure midway, a
     retry, a cancel, a second run or a setting changed while it runs. A new state with no table is a
     finding.
  3. **Decisions.** Which accepted ADR, `RULES.md` invariant or convention among what `jig context`
     listed does the plan contradict, or change without saying so? Name it by id.
  4. **Tests for the risks.** Which real risk has no row in the plan's *what can break* table, and
     which row names no test that would go red without the change? Is the table one Jig can
     read — its header `What can break`, each test cell a path in backticks — or would it see none?
- At most eight findings, the most costly first, each one line: the question's number, what is wrong,
  the evidence (an ADR id, a path), what to change in the plan. Nothing more: no praise, no summary,
  no style, and no finding without evidence. "No findings" is a valid answer.
- Edit nothing, run no tests, record nothing through `jig` — no `jig task finding`, no receipt.
  The report is the reply.

## The brief for a design

The same as for a plan, with these changes:

- The documents are `task.md`, `design.md`, for T4 also `spec.md` and `alternatives.md`, and
  `discovery.md` when there is one. The reader reads the design where the plan's brief says the plan,
  and resolves knowledge for the files the design names.
- Question 4 reads the design's *what can break* table when it has one, else asks which risk has no
  test.
- Two more questions, for a design only:
  5. **Transitions.** What happens to each external action and each recorded state on a failure
     midway, a retry, a cancel, a second run, and a setting changed while it runs — where the
     document does not answer that. When the design adds a state, read its transition table
     ([likely findings](likely-findings.md#a-new-state-the-transition-table)) row by row; a new
     state with no table is a finding.
  6. **Promises without a test.** Which written promise — in the document, an ADR, a `RULES.md`
     invariant, a port's contract — has no existing test, and none the design names (its *what can
     break* table), that would go red if it were broken.

The cap is the same: at most eight findings.

## The gate of an unattended run

For a run that `jig task autopilot <id> start` reported as `on (unattended)`, the design's reader
makes the gate decision, and its author never does. The mode is the one the run started with: a
setting changed since then changes nothing. An attended run keeps the check as advice, and a person
approves.

Add to the design's brief that this reading decides the gate, and:

- Besides the six questions, answer two checks, each with its evidence even when nothing is wrong:
  7. **Accepted ADRs.** Does the design conflict with an accepted ADR? Name the ADRs compared, and
     for each conflict say whether the design names it.
  8. **Destructive operations.** Which destructive or removal operation does the design add or
     widen, and what in `RULES.md` allows or forbids it? Name the sections of the design and the
     rules read.
- Give each finding a severity, P0–P3
  ([findings](../../jig-review/references/findings.md)).
- End with `Verdict: approve` or `Verdict: return` and one line of why. Any conflict the design does
  not name, and any P0 or P1, means `return`. The cap of eight never drops one of those; checks 7
  and 8 and the verdict do not count towards it.
- Judge the design as it now stands: an earlier round in its `## Design check` settles nothing.
- Write no `## ` heading in the report.

A report with no verdict, or without the evidence for checks 7 and 8, is not an approval. Neither is
`approve` beside an unnamed conflict or a P0 or P1. Each counts as a `return`.

**Version what the reader reads.** A verdict covers one version: the design without its
`## Design check` rounds, and at T4 `spec.md` and `alternatives.md` whole. Take it before you start
the reader, with the paths of the task's workspace:

```
awk '/^(```|~~~)/{fence=!fence} !fence && /^## /{check=($0=="## Design check")} !check && NF' <design.md> | git hash-object --stdin
git hash-object <spec.md> <alternatives.md>   # T4 only
```

The first line drops the `## Design check` section and blank lines, so appending a round does not
change it. Write what was printed on a `Version:` line of the round, under `Reader:`. Run the same
commands again when the reply arrives, immediately before `jig task gate`, and after any pause or
resume, before the gate or implementation. A different value, or an `approve` with no recorded
version, is not an approval: a new reader reads what is there now. That is not a `return`. This is
a step of the procedure; no `jig` command checks it.

**Record every round.** Under the one `## Design check`, each reader gets `### Round <n>`: its
`Reader:` line, its `Version:` line, its report verbatim with the checks and the verdict, and your
decision under each finding. Keep the earlier rounds as they are.

- **`approve`:** append the round, compare the version, then approve the gate (`jig-autopilot` §5).
- **`return`:** first append the round with the report and verdict (`jig task artifact append`),
  before you change anything in the design: a crash or a pause must not lose a `return`. Then revise
  the design and add your decision under each finding of that round in one `jig task artifact write`,
  whose file keeps every round with its report unchanged. Then start a new reader, never the same
  one. A recorded `return` with no decisions yet is where an interrupted run goes on: revise first.
- **A second `return`, no reader can start, or its reply is lost:** do not approve and do not
  implement. Append the round when there is a report, then your decisions. The run stops unfinished
  (`jig-autopilot` §5, "The design gate is not approved").

**The two returns are a limit of this procedure, not the run's repair count**, which `jig task
autopilot <id> repair` keeps and nothing here spends or resets. They are counted over one reader
cycle, from the rounds recorded in it: a new session, a new agent or a pause does not start a new
one. A person's answer that validly resumes a stopped run (`resume --answer "<their words>" --by
human`, or a `resume` that takes the answer recorded with `answer --by human`) does: the returns are
counted afresh, and the repair count stays as it was. Keep the earlier rounds, number on from them,
and note `after a person's answer` on the `Reader:` line of the new cycle's first round.

A design changed after an approval, for whatever reason, has an old gate: a new reader reads it
before the next `--by agent`. Once a person takes the task over (`jig-autopilot` §5), the gate is
theirs.

## What the coordinator does with a plan's findings

Write the section in a file of your own: the reader's report **verbatim** — the reader is the
second author of the record (the `required-records` convention asks for that), so its words are not
paraphrased — and under each finding your decision: change the plan, or reject it with a one-line
reason. Then append the file to `plan.md` once (`jig task artifact append <id> plan --from <file>`):

```
## Plan check

Reader: jig-reviewer on <model>, fresh context.

<the reader's report, verbatim>
  - changed: <what> | rejected: <why>
```

or `- No findings.` A change of approach that changes the class is a re-classification
(`jig-task`), not a plan edit. The plan is not checked again after it is changed.

Plan findings stay out of the findings ledger: the ledger is what review found, and the share of
tasks whose first review found nothing blocking is read from it.

## What the coordinator does with a design's findings

First make every design change the accepted findings call for
(`jig task artifact write <id> design --from <file>`). Then append, last, the section
`## Design check`, shaped as `## Plan check` above — `Reader: jig-reviewer on <model>, fresh
context.`, the report verbatim, a `- changed: <what> | rejected: <why>` line under each finding —
with `jig task artifact append <id> design --from <file>`.

Unattended, the order of [the gate](#the-gate-of-an-unattended-run) applies instead: the round is
appended before any revision, the design is not edited after an `approve` unless a new reader reads
it, and only the first round is appended with the `## Design check` heading.

- It follows `## Gate questions`: those end at the next `## ` heading.
- `artifact write` replaces the file, so every later rewrite of the design keeps the section in the
  file it writes.
- Append it before the gate is approved. If a person approved or answered from their board while the
  reader was still reading, append it anyway and go back to the gate with the design check as a
  changed section: an approval covers the design as it was shown.
- It is shown at the gate as part of the design.
- Unattended, the pull request carries no design
  (adr-20261109-an-autopilot-pull-request-carries-no-design): record each rejected finding also with
  `jig task autopilot <id> decide --reason "<the finding, and why rejected>"`, in English.

Design findings stay out of the findings ledger too.

## When the reader cannot start

Say so in one line in `## Plan check` or `## Design check` and go on; the check never stops a task.
It is not a stage, so [delegation](delegation.md)'s "stop this stage" for a subagent that cannot
start does not apply to it. The exception is
[the gate of an unattended run](#the-gate-of-an-unattended-run): with no reader there is no
approval, and the line is followed by the stop.
