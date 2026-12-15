# Shared knowledge — one source of rules for several repositories

Summary: Several repositories of one project read their shared rules from one source, each task
records the revision of the source it read, and a change to a shared rule reaches the source
through the source's own review — while the code that needed it is never left without it.

Depth: normal, with the independent failure hunt — the decisions bind every project that turns
it on (a committed source line, a check at ship), and the hunt changed four of them.

## Idea

The task that started this (shared-knowledge-spec, 2026-12-15), from a review of a private requirements repository —
a requirements repository that a product's front end and back end read as a git submodule:

> Общее знание для нескольких репозиториев с привязкой к ревизии.

(Knowledge shared by several repositories, pinned to a revision.)

The owner, 2026-12-15, on the shape:

> Если проект — два и больше репозиториев, но не обязательно FE и BE, сможем ли мы так работать?

(If a project is two or more repositories, not necessarily a front end and a back end, can we
work this way?)

> Отдельный репозиторий звучит лучше, но нужен гарантированный механизм обновления.

(A separate repository sounds better, but it needs a guaranteed way to stay up to date.)

> Если задача делалась, опираясь на документы, как её сливать без документации?

(If a task was done relying on the documents, how can it be merged without them?)

## Goal and problem

- Who is worse off without this, and how: teams whose project lives in several repositories.
  Rules are copied between them and drift: in one real project (two repositories of one product)
  40 knowledge documents have the same name in both, only one is identical, and the rest differ by
  15–40% of their lines — the agents of one team work by different rules and nobody sees it. A
  decision made in one repository is unknown to the agent in the other. A rule that changes in the
  middle of a task is not noticed. `Linked:` (0.38.0) lets a task read a neighbour's task or spec,
  not its knowledge, and reads whatever the neighbour's checkout holds.
- What is true when the work is done: such a project keeps its shared rules in one place; every
  repository reads them at a recorded revision; a move of the source that touches documents an open
  task read shows in `jig status`.

## Stress test

- Hidden assumptions — "this holds only if …": the source can be fetched from where Jig runs —
  Codex's sandbox has no network and Windows credential prompts fail unattended, so Jig also
  fetches outside the agent (housekeeping, Jig UI); the consumers' code layouts are alike enough
  for `paths:` written in a dedicated source to match them, which is checked.
- The main trade-off: a shared rule is one rule for everyone, so a change needs the source's own
  review; the repository that needed it must not wait for that review to merge its code.
- The weakest point: working without shared knowledge (no cache, no access) is allowed, so it can
  become the normal case while everything looks healthy. Counted and raised in `jig status`, not
  only noted in a pull request.
- Failure modes — cause, what breaks, the signal that shows it (from the failure hunt; those not
  answered by a decision below are settled in design):
  - A stale ID reference in code after a document is renamed or split — the document is missed;
    signal: an unknown-ID warning.
  - A bad commit in the source breaks the CI of every consumer at once, and consumers need read
    access to a private source; signal: the same validation step red in several repositories, or
    authentication failures after a token rotates.
  - A pinned revision disappears (force-push, a renamed branch or repository) — old tasks fail to
    resolve; signal: errors on resumed tasks.
  - The source sits under another account or forge than the consumer — the source pull request is
    opened as the wrong account or refused; signal: ship stops at that step.
- Other shapes considered, and why this one: see Decisions.

## Scope and non-goals

- In scope: one optional source per project — a dedicated knowledge repository or one of the
  working repositories; reading it in `jig context`; a revision recorded per task and checked at
  ship; finding twin documents and moving them into the source; changing a shared rule from a
  consumer; stable document IDs referenced from code.
- Not doing: acceptance criteria with durable IDs as a kind of knowledge for product people — a
  spec of its own; only the ID mechanism it will need is here. Contract checks of a particular stack
  (generated API types) — a project hangs them on its completion gate with its own script.

## Decisions

- **The source is optional, and of two kinds with one mechanism.** A dedicated knowledge
  repository (equal repositories where nobody owns a rule; requirements kept by non-developers) or
  one of the working repositories (a core and its packages). The address is a committed line in
  each consumer's `.ai/config.yaml` — URL and branch — written by a command, never filled by hand.
  It differs from the configuration the `Linked:` ADR rejected: that would have pointed at a
  workspace another machine does not have; knowledge is committed, so the URL is enough. Rejected:
  a git submodule (breaks worktrees, needs setting up); a neighbouring checkout (a colleague may
  not have it).
- **Jig reads its own copy, and it is fresh or visibly stale.** Jig keeps a partial clone of the
  source in a machine cache and reads the recorded revision from it; nobody's checkout is touched
  and nobody keeps it up to date. It fetches at task start, before ship, at housekeeping and from
  Jig UI. The revision is the last commit that changed shared documents, not the branch tip — a
  working repository's code commits are not knowledge revisions. When fetching fails Jig works from
  the cache and records its date in the task and the pull request; with no cache and no access the
  task goes on local knowledge, marked "shared knowledge not read". A stale cache, or tasks running
  without shared knowledge one after another, raise an item in `jig status`.
- **Selection is the same as for local knowledge, plus IDs.** Shared documents are chosen by
  `paths:`, domains and stage; in a dedicated source `paths:` describe the consumers' code layout.
  A second axis: a shared document has a stable ID, code in a consumer references it in a comment,
  and `jig context` follows the references in changed files.
- **A local exception is explicit.** A local document that replaces a shared one says so in its
  frontmatter; a local copy without that mark is an error of `jig knowledge check`, as is a shared
  document whose `paths:` match no file in this repository. Rejected: "the local one wins" silently
  — it shadows every later shared update with no signal.
- **Ship checks the revision without refusing.** When a shared document the agent read has changed
  since, the agent reads that document's diff and states whether it touches the task — the existing
  "changed since acknowledged" of linked documents.
- **A change from a consumer never leaves code without its rule, and never skips the source's
  review.** The agent edits the shared document in the task's workspace. In the consumer's
  repository the edit lives as an explicit local exception marked "awaiting <source pull request>"
  and merges with the code. Jig opens the pull request into the source, merged by the source's own
  rules and reviewers; until then the other repositories do not get the rule. When the source
  merges it, Jig proposes removing the exception; when the source declines it, the exception stays a
  deliberate local rule and the person decides. Rejected: merging into the source without the
  source's review (one repository's review changes every repository's rules); holding the
  consumer's merge until the source merges (tasks hang for weeks).
- **Moving in: twins, decided in parts, merged in order.** `jig knowledge source init <url> --from
  <repo> …` finds twin documents and marks each difference as deliberate (it refers to code of that
  repository) or drift; deliberate ones stay local exceptions. The person decides in parts, not all
  at once. The source's pull request merges first; only then are the pull requests that delete the
  copies in the consumers opened. The source may be a new empty repository or one of the `--from`
  repositories, whose documents then stay where they are.
- **No Jig in a dedicated knowledge repository.** It has no tasks; documents are validated where
  they are read.
- **No epic.** Phase 1 is useful on its own, Phase 2 works with a source assembled by hand, and
  every later phase adds to the earlier ones without breaking them.
- Rejected from the reviewed requirements repository: SemVer and a changelog for all knowledge (eleven major versions in two
  and a half weeks said nothing); copying process files by hand (`jig upgrade` does it).

## Open questions

- Where consumers validate a new revision of the source, and how their CI reads a private source —
  what the fog item of the roadmap depends on.
- A source under another account or forge than the consumer — what opening the source's pull
  request depends on.
- What happens to a recorded revision that disappeared from the source.

## Set aside

- Acceptance criteria with durable IDs, a kind of knowledge for product people — set aside into a
  spec of its own: another audience and another approval cycle.
- unexplored: several sources for one project.
- unexplored: shared ADRs — an architectural decision cannot simply be replaced locally.
- unexplored: the share of tasks run without shared knowledge as a metric of the self-improvement
  spec.

## Assumptions left untested

- A partial clone is cheap enough to fetch at every task start — taken at normal; measured in Phase 2.
- The twins of a real project can be told apart as deliberate or drift by what code they refer to —
  taken at normal; tested on the two repositories of the real project in Phase 1.
