---
id: adr-20261216-a-risk-test-is-seen-red-before-it-passes
type: adr
status: accepted
date: 2026-12-16
domains:
  - task
  - skills
paths:
  - next/ts/src/core/task/redfirst.ts
  - "skills/jig-implement/**"
  - next/ts/src/core/task/signoff.ts
  - next/ts/src/cli/run.ts
  - "skills/jig-review/**"
summary: Why a risk test named in the plan's What can break table is proven by Jig seeing it red under jig verify --files and green after a code change (the task's red-first record), why status ready refuses T2+ without that proof or a skip reason, and the hypothesis this is judged by.
reviewed_at: 2026-12-31
---
# A risk test is proven by Jig seeing it red and then green after a code change, and `status ready` asks for that proof on T2 and above

## Context

The plan's *what can break* table (likely-findings) names, for each real risk, the test that will show it, and review treats
"a row whose test passes without the change" as an evidence gap. Until now that a test went red first was the agent's word:
`jig-implement` §5 asked the agent to check it, and nothing recorded it. A test that never failed without the fix proves
nothing, and review rounds keep catching exactly that. The spec `self-improvement` (Phase 2) asks for tests written before the
code and a proof Jig keeps itself, cheap and without trusting the agent.

## Decision

1. **Risk tests come from the table.** The risk table is a markdown table, in the task's `task.md`, `discovery.md`, `plan.md` or
   `design.md`, whose first header cell is `What can break` — English in any language of the document, like `## Gate
   questions`, because Jig reads it as data. A **risk test** is a path in backticks in one of its rows that is in the task's own
   change; a suffix `:<line>`, `::<name>`, `#…` or ` <test name>` is dropped, and paths are compared through `core/os/paths.ts`.
   A named path outside the change is an existing guard and needs nothing; Jig does not classify test files by stack.
2. **`jig verify --files <list>` records, never changes.** After the run, in `cli/run.ts`, `noteVerify`
   (`core/task/redfirst.ts`) appends to `.ai/workspace/tasks/<id>/red-first` (schemas/state.md), for the one task whose branch is
   checked out, when it has a table and the run named a risk test: `red` when the run failed with a `<profile>: <check>: fail`
   line and named exactly one risk test (its output kept as `red-first.d/<stamp>.log`), `green` for every named risk test when
   the run passed with at least one `pass` line. Each row carries the test's blob (`git hash-object`) and the task's change hash
   (`taskChangeHash`, the receipt's). The run's status and output are never changed and recording never throws. It works with or
   without autopilot; the autopilot's `loops` record is not used (it is only for `stuck.ts`, only while a run is on).
3. **Proven** means a `red` row and a later `green` row of the same blob with a different change hash: the test did not change,
   the code did, and the test went from red to green. A test edited after its proof stays proven and is listed `changed since
   its proof`.
4. **`jig task red <id>`** lists each risk test as `proven`, `red, never green after a code change`, `never red` or `skipped:
   <reason>`, with the log of its red run; `--skip <file> --reason <text>` records a test that cannot go red (a refactoring
   guard, a test of behaviour that is already right).
5. **The gate.** `jig task set <id> status ready` checks, after the route's records and before the hooks: on T2, T3 and T4 (at
   any depth: lean never trims tests on changed files) a risk test neither proven nor skipped refuses the sign-off for a task
   filed with `red_first: required` (written by `task new` from this version) and warns for an older one; on T1 it only warns;
   T0 and a task without a table hear nothing.
6. **Readers.** `jig-implement`: write a risk test first, run it alone with `jig verify --files <test>` while it fails, then the
   code; a chosen red is no repair. `jig-review` Behaviour and likely-findings: run `jig task red <id>`, read each red log (red
   for the risk, not an import or a typo), weigh skip reasons; a weak red or a `changed since its proof` file is a P2 evidence
   gap. `jig-verify`: a `red first` refusal goes back to implement. The autopilot report gains **Tests not seen red first**
   (each skip and its reason), which goes into the pull request body.

## Hypothesis

Every new step of `self-improvement` is a hypothesis, judged by `improvement-hypotheses` from the numbers:

- H1: on T2+ tasks with a risk table, review findings of the kind "the test passes without the fix" or "evidence gap" on a risk
  row nearly vanish (at most 1 in 10 tasks); baseline: the findings ledgers of tasks before this one.
- H2: the share of T2 tasks whose first review has no P0–P2 rises (the spec's headline number).
- H3: the cost stays small: one extra run of one test per table row; `skip` on at most 1 in 5 risk tests (more means the rule is
  too strict or tables are written wrong); `red first` refusals at `status ready` have a median of 0 after the first 5 tasks.
- Judged after 20 T2+ tasks with a risk table, from the `red-first` records and the findings ledgers (later the `task-metrics`
  journal). A verdict that it did not help proposes removing the gate, not adding another.

## Alternatives

- **Jig sets the fix aside itself**, running the task's tests in a temporary tree built from the base. Stronger, independent of
  the order of work; rejected for now: another temporary tree is another exception to the deletion invariants (RULES), the
  profiles' dependencies and containers would be needed in a second tree, and a test of a new API goes red by not compiling.
  Reopen if reviews keep finding reds for the wrong reason.
- **A separate "run it red" command.** One more step to forget; the ordinary `jig verify --files` is recorded for free.
- **The autopilot's `loops` record.** Only while a run is on, only for `stuck.ts`, and it keeps no green runs.
- **The agent's word** (a tick in `plan.md`, a `--reason`): that is what is being checked.
- **A red for every test file in the change.** Jig cannot tell test files by stack; the table is the plan written before code.
- **Per test name instead of per file.** Parsing every runner's output; the file and its red log, read by the reviewer, are
  enough for now.
- **Warning only on T2+.** A warning is scrolled past, and a step done every other time cannot be judged as a hypothesis; the
  `--skip` reason keeps an honest way out visible in the pull request.

## Consequences

- A risk test's red is a fact Jig saw, kept with its log, and the reviewer judges whether it was red for the right reason.
- An agent that writes the code first meets the refusal at `status ready` and must set the fix aside to see the test red, or skip
  it with a reason the pull request shows. Tasks filed before this version are only warned.
- A red run naming two risk tests records nothing; risk tests are run red one at a time.
- In a project whose map sends a test file to a whole suite, the red run is the whole suite's red; the log shows which test failed.

## Amendment (2026-12-17): a hotfix names its bug test instead

A task at depth `hotfix` (adr-20261217-an-urgent-fix-runs-the-hotfix-route) is not asked to see its risk tests red. `status
ready` asks it instead for a "What can break" table naming at least one file that exists in its checkout — a new test of the
bug, or on a red `main` the existing test that failed in CI — and that a `jig verify --files` naming it alone saw passing as it is now (a
`green` row marked `alone`, which the record now also keeps for a hotfix's existing bug test); it refuses without one. The autopilot report's **Hotfix
route** block names each and whether it is in the change.

## Amendment (2026-12-31): a task with no readable table is warned

Without a table Jig can read, the gate asked nothing and said nothing, so a header written in another language or paths
without backticks switched red first off unnoticed. This changes "a task without a table hear[s] nothing" in decision 5 for a
T2 to T4 task filed with `red_first: required`, at full or lean depth: when none of its documents holds a table, or the table
names in backticks no file of the change or of the checkout (a command or an identifier in a risk's words is no path),
`status ready` passes with a warning that says how to write one. A table that names only existing files outside the change
stays silent (decision 1: an existing guard). T0, T1 and tasks filed without the key hear nothing, and a
hotfix is refused as before. Named risk tests are refused as before.

A warning and not a refusal, against the rejected alternative "warning only on T2+", which was about a named test never seen
red: a change to documentation, knowledge or a skill has no test to name; tasks already in flight carry the key and would be
refused for a rule they were not filed under; and the gate runs after the code and the review. Jig does not guess whether
some other table is a translated one: the warning names the English header.
