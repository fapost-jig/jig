# Requirements, deltas, and observable completion

For T2+, label in-scope acceptance criteria (AC-01, etc.) and keep one table in plan.md:

| Criterion | Intended check | Evidence reference | Outcome |
|---|---|---|---|
| AC-01: resume preserves status | Resume a paused task and inspect state | Pending | not-run |

Reuse a sufficient map in design.md/spec.md when a separate plan earns no value. Name
that owner; other artifacts link to it. At `depth: lean` (`jig task route <id>`) a T2 has no
plan.md: the map lives in the analysis (`task.md`, or `discovery.md` when the task has one).
T0/T1 need only proportional prose, not a matrix.

Beside the map, in the same document, goes the *what can break* table of
[likely findings](likely-findings.md): each real risk and the test that will show it. A T1 has no
map: its table goes in the analysis, appended to `task.md` as `jig-analyze` §4 says. Jig reads the
header `What can break` as data, so it stays English, and each test cell names its path in backticks.

When the change adds a state — in a plan, an analysis or a design — its
[transition table](likely-findings.md#a-new-state-the-transition-table) goes beside that table, and
the options the document weighs (an `alternatives.md` on T4 included) each name the price the table
section describes.

For a changed contract describe relevant added, modified, removed behavior and preserved
invariants. Give before/after scenarios where needed, and compatibility consequences for
removals. Keep deltas transient; consolidation updates only the durable topic owner.

Every actionable plan step states its completion check and criterion IDs. One check can
cover several criteria and steps: reference evidence once. Checks can be inspection,
commands, tests or observed behavior; never create tests only to satisfy the table.

Keep pass, fail, not-run and blocked distinct. Skip is not pass. Tick a step only after
its named check supports completion. Unavailable checks and omitted requirements remain
visible gaps; deferring scope requires an explicit user decision, not a green suite.
Review every criterion before reviewing code quality, including behavior with no diff.

Write `plan.md` with `jig task artifact write <id> plan --from <file>`, not with your
editing tools: in a task worktree the workspace is reached through a link, and jig is what
knows where it leads. Once it is written, show it to the user verbatim
([show the document](show-the-document.md)). For T2 that adds no stop to the route.
At full depth a T2 plan is then read in a fresh context before implement, as
[plan check](plan-check.md) says. A T3/T4 design is read the same way, at either depth, before its gate.
