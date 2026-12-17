---
id: adr-20261217-project-rules-live-in-knowledge-not-in-runtime-memory
type: adr
status: accepted
date: 2026-12-17
domains:
  - skills
paths:
  - templates/AGENTS.md
  - skills/jig-task/SKILL.md
  - skills/jig-consolidate/SKILL.md
  - skills/jig-setup/SKILL.md
summary: Why a rule about how the project works lives in .ai/knowledge and a runtime's memory or personal instruction file never overrides it, how a rule a person states becomes proposed knowledge (jig-task, jig-consolidate, jig-setup), and why Jig does not read runtime memory itself.
reviewed_at: 2026-12-17
---
# A rule about how the project works lives in knowledge, and a runtime's memory never overrides it

## Context

A client project's epic went to its pull request without a single review. A rule in the agent's
private memory, "epic items without review", had overridden the rule in `RULES.md`, "one deep review
in a fresh context per task". A runtime's memory (Claude Code's auto-memory) and a personal
instruction file (an `AGENTS.md` in a home folder) are read only by that runtime on that machine: a
subagent of another runtime, Codex, a colleague and a reviewer never get the rule, and the person
does not see that it is there. Nothing in Jig said which wins: `AGENTS.md` told the agent never to
violate `RULES.md`, while its "Knowledge authority" list put "human instruction" first, and a memory
entry reads like one.

## Decision

1. **Knowledge outranks a runtime's memory and a personal instruction file.** A rule about how the
   project works (its process, the order things merge in, what counts as a review) lives in
   `.ai/knowledge/`. When memory and knowledge differ, the agent follows the knowledge, tells the
   person, and proposes the change to the knowledge. A memory entry is a note of somebody's
   instruction, of unknown reach; it ranks below every item of "Knowledge authority". The person's
   live instruction in the conversation still binds the work at hand.
2. **A rule the person states becomes proposed knowledge, never memory** (`jig-task`, "A rule the
   person states"; `jig-consolidate` §2). It is a new document created `--proposed` with the
   `--domains` or `--paths` it binds, which the person is asked to accept at once (`jig-accept`), or
   an edit of `RULES.md`, `ARCHITECTURE.md` or `GLOSSARY.md` shown to them verbatim before it is
   committed (ADR-0031). A rule that changes an accepted document is proposed as that change, never
   as a second document beside it: an ADR is replaced by a new ADR and retired with
   `jig knowledge supersede` once the new one is accepted; any other document is edited. A run that
   cannot ask edits no accepted document for such a rule: it leaves a `--proposed` document, or only
   the text, and names it in its hand-back (unattended, with `decide --reason` as well).
3. **What memory keeps** is what is the person's own: a preference Jig has no setting for (one it
   has goes to `.ai/config.local.yaml` through `jig-setup`), and facts about people and the machine.
   Knowledge inferred from the work is written in consolidation and reviewed in the pull request as
   before; only a rule a person states is theirs to accept.
4. **Where it is said.** The marked section of `AGENTS.md` (read by every session of every runtime
   in every project): a row of "Jig first" — the moment of keeping a rule, with the runtime's memory
   as the path it replaces (convention-documentation) — and a paragraph in "Read first" for the
   conflict. The "Knowledge authority" line of the template, outside the markers, says the same for
   new installs. `jig-task`, `jig-consolidate` and `jig-setup` route a stated rule; `docs/concepts.mdx`
   explains it to the user. To keep "Jig first" within its ceiling of eight rows, the two `jig-task`
   rows were merged, and so were `jig verify` and `jig task ship`.

## Consequences

- The rule reaches every runtime that reads `AGENTS.md`, and every colleague, through the pull
  request; a proposed rule is visible on `jig status`'s `proposals:` line until a human decides it.
- Jig cannot check that an agent obeys it: whether a runtime writes to its memory is outside any
  script's sight. It holds only as far as the instruction is followed.
- A memory written before this decision keeps its rules until someone moves them; triaging one is
  the person's work, not Jig's.

## Alternatives

- **Jig reads the runtime's memory and compares it with knowledge.** Rejected: the path is known
  only for Claude Code; the files are the person's, outside the repository; and a script cannot tell
  a rule from a fact without an LLM (ADR-0001).
- **A `jig doctor` check of memory files.** Rejected for the same reasons.
- **The rule in the skills only.** Rejected: an agent writes to its memory outside any stage, while
  the marked section of `AGENTS.md` is read in every session.
- **A stated rule committed straight into knowledge.** Rejected: under `agent.git: merge` nobody
  reads the pull request before it merges, which is how an unagreed rule would enter knowledge
  again; the proposed state makes the person's yes the step that makes it bind.
