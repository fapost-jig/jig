---
id: domain-knowledge
type: domain
status: active
summary: The document model that outlives tasks, and the boundary between writing knowledge and resolving it.
domains:
  - knowledge
topics: []
load: domain
paths:
  - schemas/frontmatter.md
  - "templates/knowledge/**"
reviewed_at: 2026-12-31
---
# Knowledge

The document model that outlives tasks, and the two commands that must never disagree
about it: `jig knowledge` writes and validates documents, `jig context` decides which of
them an agent has to read.

## Responsibility

- The shape of a knowledge document: frontmatter fields, their allowed values, and the
  templates new documents start from (`schemas/frontmatter.md`, ADR-0004).
- The lifecycle of a document: `proposed` → `active` or `rejected`, and the deprecated and
  superseded ends (ADR-0016, ADR-0018). A document reaches the superseded end only through
  `jig knowledge supersede <old-id> --by <new-id>`, which writes `supersedes` on its successor in
  the same command; `check` warns about a superseded document no other document names. An accepted stub whose source changed, has no approved
  text or is gone goes to `rejected` too: `reject` drops its link
  (adr-20261106-a-changed-link-is-dropped-by-reject). A proposal has two recorded exits and neither
  deletes a file; `jig knowledge proposed` enumerates what is waiting and `jig status`
  counts it, so a decision may be taken later and by someone else.
- Whether a document still describes the code: `paths` coverage and `reviewed_at`
  staleness (ADR-0010).
- The exemplary files a document points at (`exemplars:`): `jig knowledge exemplars` writes the list, `check` fails a
  broken pointer, and `exemplarLines` in `core/knowledge/docs.ts`, which both `jig context` forms call, prints it
  (adr-20261231-knowledge-points-at-exemplary-code).
- Adopting a project's existing documents: stubs in `sources/` that link a tracked file with
  `source:`, the checks on that path, and the inventory of candidates (ADR-0036). An accepted stub
  resolves to its source, and its `source_hash` tells a source edited since approval apart
  (`jig knowledge sources`, `sources changed:` in `jig status`). Consolidation edits the source,
  `knowledge changed` reports it, a team's decision record is never edited (`adr-convention` for a
  new one), and an untracked rule file is copied with a secret scan (`new --copy`).
- What a person is asked to decide, read as data: `jig knowledge read <id> --json` gives a
  document's whole file in any status and, for a stub, the linked file as it is now (`null` when it is
  not a readable file inside the repository), from the checkout and with no text form. Bytes that are
  not UTF-8 are dropped from every knowledge JSON read (`utf8Clean` in `core/json.ts`, which `spec read` uses too), and the object they came
  from says so with `lossy` — each proposal and source record too, since a file name without them can
  name another file. A stub that is not accepted has its status as its state in every read
  (`sourceStates` in `core/knowledge/stale.ts`, asked by `sources --diff --json` too).
- A decision from outside a session (`jig knowledge accept|reject|reviewed` with `--revision` or
  `--json`): committed on `knowledge/decisions` in Jig's own tree, `waiting` on the reads until it
  lands; the plain text forms write the working tree (adr-20261104-a-write-goes-in-jigs-own-tree).
  What is only in the checkout reads `decidable: false` and is refused `not-on-base`; what the base
  has and the waiting branch, cut before it got there, does not is decidable, and the write takes
  the base in (`takeInBase` in `core/owntree/owntree.ts`), refusing `not-on-branch` only on a merge conflict
  (adr-20261115-the-decisions-branch-takes-in-the-base). One predicate for both (`refHolds` in `core/knowledge/decidable.ts`). What `origin/<base>` decided already
  and this checkout is only behind on reads `landed` (`landedPaths`), and `jig status` counts
  leave it out; `jig refresh` brings it here (adr-20261112-refresh-brings-the-clone-up-to-origin).
- Which documents a task must read, how much of each, and the record that it did:
  resolution by selectors, the catalog, and the context ledger (ADR-0014, ADR-0015).
- A task's links to a neighbouring repository's task or spec: the `linked:` lines of resolve
  and the ledger's tracking of those documents. The reference grammar lives in `core/context/linked.ts`
  because a task command reads it too; Jig only ever reads the neighbour
  (adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link).

## Boundaries

Outside: the *content* of any particular project's knowledge — this domain owns the
model, never the facts written in it. Also outside: task lifecycle (domain `task`), which
supplies the task id the ledger is keyed by but knows nothing about documents.

Dependencies point one way. `core/context` reads documents only through `core/knowledge/docs.ts` and `match.ts`; the
handful of definitions both must agree on live there (`knowledgeDocs`, `matchedDocs`, `statusResolvable`,
`readPath`). A new shared notion goes there, not into one command with the other
reaching across.

A document whose frontmatter YAML refuses is read line by line, never refused (adr-20261126), and named:
`warnMalformed` (`core/knowledge/docs.ts`) warns for `context`, `knowledge stale` and `knowledge paths`, and
`knowledge check` fails it once for every line with a fault.

The frontmatter parser (`core/storage/frontmatter.ts`) is a parser and writer with no knowledge semantics: it does not know
what a `load` value means. Keep it that way — semantics belong above it.

The catalog lists the active documents of the entered domains plus every project-wide one —
neither `domains` nor `paths` — so an accepted team convention or ADR linked in place is seen
by every agent without being required (ADR-0014 amendment 2026-09-18).

Stage relevance extends resolution additively: optional stages metadata promotes matched
catalog documents within entered domains, without hiding constraints (ADR-0021). Stage
and --no-task are invocation selectors, never lifecycle. The shared stage vocabulary is
in `core/context/selectors.ts`; metadata validation/writing stays in `core/knowledge`, selection in `core/context`.
Missing mandatory context fails, and no-task guard reports that no ledger exists.

## Entry points

- `next/ts/src/core/knowledge/` — `knowledgeCheck` (`check.ts`, validation entry), `knowledgeNew`, `knowledgePaths`,
  `knowledgeStale` (`stale.ts`), and the review loop: `knowledgeProposed`, `knowledgeDecide` (`decide.ts`, accept
  and reject). A command outside this domain that consumes these reports — `jig measure` does — calls them rather
  than transcribing the setup, so a step added here reaches it too.
- `next/ts/src/core/status/counts.ts` — `proposedCount`, the `proposals:` line's count that makes an
  undecided proposal discoverable after the session that wrote it.
- `next/ts/src/core/context/` — `resolveContext` (`resolve.ts`, what to read), `acknowledge` / `guard`
  (`ledger.ts`, the ledger; `acknowledgements` is the one definition of "acknowledged"), and `diffAcknowledgements`
  (`diff.ts`), what the guard tracks for a task's own change with each acknowledgement and its stage — read by the
  `status ready` check of `core/task/contextgate.ts` (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds);
  `rules.ts` lists the rule documents of that change no reviewer has acknowledged, for the guard and the review receipt.
- `schemas/frontmatter.md` — the field reference both commands are checked against.
