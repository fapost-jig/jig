---
id: adr-0021-additive-stage-and-taskless-context
type: adr
status: accepted
date: 2026-09-10
domains:
  - context
  - knowledge
paths:
  - schemas/frontmatter.md
summary: Why stage relevance is additive and standalone exploration bypasses task selection.
reviewed_at: 2026-12-18
---
# ADR-0021: Stage relevance adds knowledge; exploration can be taskless

## Context

ADR-0014/0015 resolve knowledge and track reading. Stage relevance and explicit standalone
research are missing; neither should select unrelated tasks or hide mandatory constraints.

## Decision

Progressive resolve/pending/guard accept an explicit --stage from the fixed route vocabulary.
Optional stages metadata promotes load: matched catalog documents only inside an entered
matching domain. All existing mandatory selection and requires closure remain additive.
The normal active/accepted allowlist stays intact. Unchanged hashes stay acknowledged;
newly selected or changed documents become pending. Missing mandatory globals, requested
IDs and dependencies fail loudly. Legacy context rejects --stage and points to resolve.
`jig knowledge stages add|remove` writes metadata, and knowledge check validates it.

Both context forms accept --no-task, mutually exclusive with --task. It bypasses implicit
task selection, task domains and workspace artifacts; explicit relevance selectors still
work. No-task guard reports absence of a ledger, not proof of reading. Stage and taskless
selection never write task state. (Amended 2026-10-21: one exception, and the write is not
context's. `resolve` with a named `--task` and a `--stage` enters that stage, so it runs `jig task
pause <id> --if-requested --stage <stage>` as a process when a person's pause request is pending;
adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary.) (Amended 2026-12-18: a second exception, and the write is the metrics'. A `resolve` with a named
`--task` and a `--stage` that is entered marks the stage in the task's workspace file `stages` when the task has no autopilot
run of its own, and closes the stretch before it in the metrics store; adr-20261216-task-metrics-are-captured-at-stage-ends.
The output and the exit status are unchanged.) Workspace artifacts remain discoverable without filtering.

## Alternatives

Intersecting stage filters could hide binding constraints. Global stage-topic aliases
could pull unrelated domains. Implicit research/current-task selection confuses intent.

## Consequences

Existing documents need no migration. Additional relevance can increase context size.
Stage changes require consistent selectors across resolve/pending/guard. Missing globals
now fail progressive requests rather than disappearing. This extends ADR-0014/0015 and
was approved in the SDD/OpenSpec design on 2026-09-10.

> **Amendment (2026-11-13).** A document may opt itself into stage-only loading with `load: stage`
> and `stages`: required at those stages of every task, with no domain, and otherwise neither
> required nor in the catalog (adr-20261113-a-document-can-be-required-at-named-stages). This does
> not make stage an intersecting filter: the rule above protects documents from being hidden by a
> stage they did not ask for, and here only the author's own document is scoped, by its author.
> `stages` on a `load: matched` document keeps its meaning — promotion inside an entered domain.
