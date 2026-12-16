---
id: adr-20261216-a-t2-plan-is-read-fresh-before-code
type: adr
status: accepted
date: 2026-12-16
domains:
  - skills
paths:
  - skills/jig-task/references/plan-check.md
  - skills/jig-task/references/requirements-and-planning.md
  - "adapters/*/agents/jig-reviewer.*"
  - skills/jig-task/references/delegation.md
  - skills/jig-autopilot/references/phase-run.md
  - skills/jig-autopilot/SKILL.md
  - docs/concepts.mdx
summary: Why a T2 plan at full depth is read once by a fresh jig-reviewer on the delegate-implement model before code, as part of the plan stage with no stop, repair or checked record; why its findings stay out of the ledger; why not at lean, T0/T1 or T3/T4; and the hypothesis it is judged by.
---
# ADR: A T2 plan is read in a fresh context before code is written

## Context

A wrong approach, a missed caller or a silent conflict with an accepted ADR found in code review
costs a round: a reader's full pass, a fix, a re-review. Most of those are visible in the plan,
before any code exists, where they cost a paragraph. The plan is written and read by the same agent,
in the context that produced it, so it inherits that context's blind spots. The spec
`self-improvement` (Phase 2) asks for a check of the T2 plan in a fresh context, on a cheap model,
without growing the routes.

A small measurement before deciding (2026-12-16): three past T2 plans whose review found findings,
each with its repository at the task's base commit, read blind by `jig-reviewer` on Sonnet with the
brief this decision adopts. Of nine review findings visible from the plan, the reader named six and
three more in part; the one finding that lived only in code (a shell idiom) it could not see, as
expected. Two controls, plans whose first review found no P0–P2, did not come back quiet: 7 and 8
findings. Of the two checked by hand, both were real gaps in the plan that the implementer closed
in the change anyway (an ADR and a `RULES.md` sentence the change made untrue), so on a good plan the
check costs reading, not a wrong turn; how many of its findings are wrong is not measured. Each read
cost 40–53k tokens and under a minute. An earlier blind read of
T3 designs (the task `gate-read-by-a-fresh-agent`) found Sonnet weak on silent ADR conflicts in
designs (2 of 9, Opus 6); on plans it named most of them, but the samples are small.

## Decision

- **Part of the plan stage, not a stage.** At T2, full depth, once `plan.md` is written, one reader
  reads it before implement (`skills/jig-task/references/plan-check.md`). It adds no stage, no stop,
  no repair and no record a script checks; `jig task route` and the scripts are unchanged. A reader
  that cannot start is one line in the plan, never a stop: delegation's "stop this stage" does not
  apply, since this is not a stage. The plan stage has no `executor:` line, so the check always runs
  as a subagent of the session.
- **The reader** is `jig-reviewer` (amending adr-20261208-a-reviewer-starts-as-jigs-reader-agent: it
  is also the plan's reader, and in a plan check it records nothing through `jig`), with a fresh
  context. It reads the task's documents and the knowledge `jig context resolve --no-task` lists for
  the plan's files — a resolve for the task would take a pause request meant for the coordinator
  (adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary). Its brief is four questions —
  approach, missed paths, the project's decisions, tests for the risks — at most eight one-line
  findings, each with evidence; it edits nothing and runs no tests.
- **The model** is the one the `delegate: implement` line of `jig task route` names for the runtime,
  else the session's. That is the cheaper model the person already chose for this work; no key of
  its own (zero-config), and the coordinator does not pick a model. This amends
  adr-20261005-jig-names-the-roles-not-the-models: the implement key also selects the reader of the
  plan the implement stage will follow.
- **The record** is a `## Plan check` section appended to `plan.md`: the reader's report verbatim —
  its second author, as the required-records convention asks — and the coordinator's decision under
  each finding (changed / rejected with why). It is advice: nothing reads or checks it. The plan is not
  checked again after it changes.
- **Out of the findings ledger.** The ledger is what review found; the spec's headline number, the
  share of T2 tasks with no P0–P2 at the first review, is read from it, and a plan finding there would
  count as a review finding.
- **Not at `lean`** (the plan is part of the analysis, and the person asked for the least process the
  class allows — adr-20261002-route-depth-is-a-personal-choice), **not T0/T1** (no plan), **not
  T3/T4**: their design goes to the human gate. A fresh reader of a design the agent approves itself
  in an unattended run is the filed task `gate-read-by-a-fresh-agent`.

## Alternatives

- **A stage of its own (`plan-check`) with a receipt.** Rejected: routes do not grow, and a receipt
  makes a gate of what is meant as advice; hardening comes after it is shown to work.
- **The review model.** Rejected for now: the owner asked for a cheap check, and on plans the
  implement model named most of the findings. Reopen if the hypothesis fails for want of catches.
- **A key of its own (`claude.plan_check_model`).** Rejected: a key nobody fills, and the config
  registry, validation, route output and every test pinning their key lists would change for it.
- **Plan findings in the ledger with a finder field.** Rejected: the ledger has no finder today
  (`task-metrics` records "not recorded"), and P0/P1 there block ship, which advice must not.
- **Also before the T3/T4 gate.** Deferred to `gate-read-by-a-fresh-agent`: attended, a person reads
  the design; unattended, the question is who approves, which is that task's.

## Consequences

- Every full-depth T2 task spends one reader's start and a short read before implement, on the
  cheaper model.
- A finding the reader gets wrong costs the coordinator a rejection line; one it gets right costs a
  plan edit instead of a review round.
- The record lives in the task's workspace and goes with it to the trash; the verdict is read from
  the ledger and the journal, not from it.
- Undoing it: delete `plan-check.md` and its pointers (requirements-and-planning.md, jig-autopilot §2,
  phase-run.md, delegation.md, the two reader-agent files, docs/concepts.mdx).

## Hypothesis

Expected effect: full-depth T2 tasks after this decision show a higher share with no P0–P2 at the
first review, and fewer review rounds, than T2 tasks before it — most of all fewer findings of the
kinds a plan shows: an unamended ADR or knowledge document, a missed caller or entry point, a risk
with no test. Cost: one reader per T2 task, about 40–55k tokens and a minute (measured on five
plans), and the coordinator's time on findings a good plan still draws. It fails if the
first-review numbers do not move, or if most plan findings are rejected as wrong — the share of
`rejected:` lines in `## Plan check` is the noise to watch. To be judged by the task
`improvement-hypotheses` of the spec `self-improvement`, from the tasks' records before and after
2026-12-16; this decision builds no machinery for the verdict.
