# Check the plan in a fresh context

A wrong approach found in a plan costs a paragraph; found in code review it costs a round. So a
T2 plan is read once by someone who did not write it, before any code is written. This is part of
the plan stage, not a stage of its own: it adds no stop, spends no repair and leaves no record that
a script checks.

## When

- **T2 at full depth**, once `plan.md` is written and before implement starts.
- **Not at `lean`.** There the plan is part of the analysis, and the person asked for the least
  process the class allows (`jig task route <id>` prints the depth).
- **Not T0/T1**, which have no plan, and **not T3/T4**: their design goes to the human gate, where a
  person reads it. A fresh reader of a design the agent approves itself in an unattended run is a
  task of its own (`gate-read-by-a-fresh-agent`).

## Who, on what model

One reader, the `jig-reviewer` agent ([delegation](delegation.md), "The reader agent"), with a
fresh context: no part of the analysis conversation goes into its brief. It runs on the model the
`delegate: implement` line of `jig task route <id>` prints for this runtime — the cheaper model the
person already chose for this work — else on the session's model. No key of its own.

## The brief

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

## What the coordinator does with it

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

If the reader cannot be started, say so in one line in `## Plan check` and go on to implement; the
check never stops a task. It is not a stage, so [delegation](delegation.md)'s "stop this stage"
for a subagent that cannot start does not apply to it.
