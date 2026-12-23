# Check the plan or design in a fresh context

A wrong approach found in a plan or a design costs a paragraph; found in code review it costs a
round. So a T2 plan, and a T3/T4 design, is read once by someone who did not write it, before any
code is written. This is part of the plan or design stage, not a stage of its own: it adds no stop,
spends no repair and leaves no record that a script checks.

## When

- **T2 at full depth**, once `plan.md` is written and before implement starts.
- **Not the T2 plan at `lean`.** There the plan is part of the analysis, and the person asked for the
  least process the class allows (`jig task route <id>` prints the depth).
- **T3/T4 at either depth**, once, on the first whole `design.md` with its `## Gate questions`, before
  the gate: before it is shown to a person, and before your own `jig task gate <id> approved --by
  agent` in an unattended run. A T2 task re-classified into T3/T4 gets it: the design is a new
  document. A design rewritten after a person's answer, after the gate turned `changed`, or for a
  repeated `--by agent` approval is not read again.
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
     simpler way the plan does not mention?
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
start does not apply to it.
