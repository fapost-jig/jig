---
id: adr-20261231-knowledge-points-at-exemplary-code
type: adr
status: accepted
date: 2026-12-31
domains:
  - knowledge
  - context
paths:
  - "next/ts/src/core/knowledge/**"
summary: Why a knowledge document may name exemplary files of the project in exemplars:, how jig context and the edit hook print them, what knowledge check refuses, and the effect expected
reviewed_at: 2026-12-31
---
# A knowledge document points at exemplary code, and `jig context` names it with the document

## Context

A convention says in words how a kind of file is written. An agent repeats what it has seen better than what it has
read, and it copies the nearest example, which is often the oldest one (convention-test-layers records this). The owner
asked on 2026-12-15 for knowledge to point at exemplary code and for `jig context` to hand those pointers out with the
rules (task JIG-28, spec `self-improvement`).

The benefit is not proven. Of the review findings read for this decision, none is one an exemplar would clearly have
prevented. So the smallest form is built, one that a revert takes back.

This extends the frontmatter of adr-0004 and adr-0014 by one optional field; it changes nothing of which documents are
selected.

## Decision

- **A frontmatter list `exemplars:`** of files of the repository: exact paths, no glob, no line number, no note. What to
  copy is said by the document. `jig knowledge exemplars add|remove <id> <path>` writes it.
- **`jig context` and `jig context resolve` print them** for the documents whose bodies they select, never for a
  catalog entry or a proposed or retired document (adr-0016), one row per file after those rows:
  `exemplar:  <path>  (example to follow for <ids>)`. The edit hook hands the same rows, once per file per session.
- **A broken pointer never stops resolution**: the row reads `(missing; named by <ids>)`. `jig knowledge check` fails
  it, as it fails a broken link and a missing `source`, and says how to mend it.
- **An exemplar is code, not knowledge**: `--format paths`, `guard`, `pending` and `acknowledge` do not know it.
- **A list the two readers read differently is refused**, by `check` and by the command: `jig context` reads
  frontmatter with the YAML library, the knowledge commands read it line by line, and a pointer only one of them sees
  would be lost or unchecked.
- **Who names one**: `jig-map` with a proposed convention, `jig-consolidate` when a task wrote or found the file to
  copy. `jig-implement` opens it before writing a new file of the kind; a written rule outranks it (adr-0001: which file
  is exemplary is judgement, not a script's).

## Alternatives

- **A link in the body's `## Example` section.** Rejected: `jig context` would have to parse bodies, documents that
  already have such a link would change their output unasked, and a stub's body is only a link to its source.
- **A marked line in the body.** Rejected: a second grammar beside frontmatter, written by hand.
- **A marker in the code, or a file listing the pairs.** Rejected: a second source of what applies to what, against
  adr-0004 and adr-0014.
- **Warn, not fail, on a missing file.** Rejected: unlike a `paths` glob, which may wait for code not yet written, an
  exemplar is an exact file that must exist to be read.

## Consequences

- A document with no `exemplars` gives the same output as before. An older Jig ignores the field and keeps it.
- Renaming a named file fails `jig knowledge check` until the pointer is moved.
- Each exemplar costs about 100 characters of context. There is no limit; the skills ask for one file, two at most.
- Jig cannot see that a file stopped being a good example; a person does at review of the document.

## Expected effect

On T2 tasks to which `jig context` named an exemplar, fewer P0 to P2 findings of the kind "the file is not written the
way the convention says". Repeated helper functions and test time budgets are not counted: an exemplar does not show
them.

Baseline: one such finding (`tests-promote` F2) over the 32 T2 tasks closed from 2026-12-18 to 2026-12-25, all T2
tasks, since the store does not tell which touched `next/ts`. Look again after 20 tasks that were named an exemplar. At
this rate the answer will likely be "not enough data", and it is to be recorded as that, not as success. Jig does not
record which exemplars it named, so the count is by hand.
