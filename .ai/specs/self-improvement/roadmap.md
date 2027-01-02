# Roadmap — Self-improvement

Destination: Jig sees what each task costs and why review finds what was missed, warns the agent
before review, and shows the numbers a person judges an improvement by.

## Phase 1 — See

Goal: every closed task leaves its metrics and its findings in a journal, and the agent meets past
findings and broken checks while it writes. Done when: `jig metrics --json` answers for the tasks
of a week, and an edit with a type error is reported in the same turn.

- [x] `task-metrics` — the extract journal and every metric of a task, read at the end of each stage; `jig metrics --json`
- [x] `past-findings-in-context` — `jig context --files` names what review already found in these files (after: `task-metrics` — it reads the journal)
- [x] `check-on-edit` — after each edit, the project's own linter and type check run on that file and report to the agent at once
- [ ] Record the boundary "Jig collects; analysis is a layer over it" in self-improvement (from metrics-db's set-aside)

## Phase 2 — Warn

Goal: the repeats among review's misses are found and answered, and the plan and the tests catch what
review used to. Done when: a month's P0/P1 are read with one command, each repeat has a proposal or a
task, and a T2 plan is checked before code.

- [x] `JIG-27-missed-findings-review` — on request, the serious findings of a window are read in full and each repeat gets a proposal or a task; colleagues' comments and bugs after merge come first (after: `task-metrics` — it reads the journal)
- [x] `tests-red-first` — tests for the plan's risks are written before code, and Jig records that each failed first
- [x] `plan-check-fresh` — a T2 plan is checked in a fresh context on a cheap model before code
- [x] `JIG-28-exemplars-in-knowledge` — knowledge points at exemplary code in the project, and `jig context` gives it
- [x] `JIG-33-trace-bug-to-task` — Trace a bug after merge: a fix records the task whose commit brought the mistake in, confirmed by the agent, or says "source unknown"
- [ ] `lesson-into-jig` — A lesson's way into Jig: a gap in Jig found in a client project becomes a Jig task text with no code, paths or names, sent by the person (after: `JIG-27-missed-findings-review` — it finds the gap)
- [x] `rules-live-in-knowledge` — a rule about how the project works lives in knowledge, never in the runtime's private memory, and knowledge wins when they differ
- [x] `state-transition-inventory` — a change that adds a state or a way out of one lists, before code, every writer and reader of the fields that define it and what each action does to it; options name the state they add, the plan check and review check each row

## Phase 3 — Prune and sum up

Goal: rules do not pile up, loops are caught, and one command gives the whole picture with
proposals. Done when: `jig-improve` on a month of tasks gives one report whose every proposal is
backed by repeats.

- [x] `JIG-39-compaction-signal` — before the next item, a session that wrote code itself and was compacted advises a fresh one; no counter (Set aside in spec.md)
- [ ] `rule-to-check` — a rule broken again and checkable by a machine is proposed as a check (after: `JIG-27-missed-findings-review` — it extends its proposals)
- [x] `JIG-30-context-size` — the size of the knowledge `jig context` gives per stage, and the context each agent starts with and what rereading it costs; no list of rules that caught nothing (Set aside in spec.md) (after: `task-metrics` — the size is one of its metrics)
- [x] `stuck-detection` — an agent going in circles stops early with the reason in words
- [x] `improvement-hypotheses` — Hypotheses and verdicts: every rule, check and new step records its expected effect, judged after N tasks (after: `task-metrics` — verdicts read the numbers) — dropped (2027-01-01): the numbers are too noisy to judge one improvement (Set aside in spec.md)
- [ ] `jig-improve` — one skill runs all of the above and gives one report with proposals (after: `rule-to-check`; `JIG-30-context-size`; `stuck-detection` — it runs them)
- [x] `JIG-41-jig-bypass-signals` — `--help` answers for every command and `--files` takes a spaced list: the two things agents most often asked in a way Jig did not understand
- [x] `JIG-26-harness-evals-idea` — a changed instruction can be tried on past cases with known answers before it ships; no standing set of reference tasks (Set aside in spec.md)

## Waves

1. `task-metrics`; `check-on-edit`; `tests-red-first`; `plan-check-fresh`; `JIG-28-exemplars-in-knowledge`; `stuck-detection`; `rules-live-in-knowledge`; `JIG-39-compaction-signal`; `state-transition-inventory`; `JIG-26-harness-evals-idea`; `JIG-33-trace-bug-to-task`
2. `past-findings-in-context`; `JIG-27-missed-findings-review`; `JIG-30-context-size`; `improvement-hypotheses`
3. `lesson-into-jig`; `rule-to-check`; `JIG-41-jig-bypass-signals`
4. `jig-improve`

<!--
Rules (jig-idea §8):
- An item is a finished slice that makes the product noticeably better, never a layer.
- A dependency without a one-line reason is not a dependency.
- A `task-id` appears when the item's task is filed; `[x]` is set when that task is closed.
- `fog:` items are not split or sized; they become real items once the fog lifts.
- No dates, no point estimates: order is the priority.
- `jig spec list` counts checkbox lines only: `[x]` done, a leading backticked task id
  followed by a dash (`—` or `-`) filed, a leading `fog:` fog. Keep waves as a numbered list.
- A wave entry names an item by its title (the text before its first ` — `) or its task id,
  entries separated by `;` — `jig spec plan` reports an entry that names no item or several.
-->
