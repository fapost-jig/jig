# Roadmap — Shared knowledge

Destination: the repositories of one project read their shared rules from one source at a recorded
revision, and a change to a shared rule never skips the source's review nor leaves code without it.

## Phase 1 — Twins

Goal: a team sees where its copied rules drifted. Done when: on two real repositories the report
lists every same-named document with its differences, each marked deliberate or drift.

- [ ] Twin report — `jig knowledge twins <repo> <repo> …` lists same-named knowledge documents across repositories and their differences, deliberate or drift

## Phase 2 — Source and reading

Goal: a project with a source reads it in every task, at a recorded revision. Done when: a task in
a consumer gets shared documents from `jig context`, records the revision, and `jig status` shows
when the source moved under it or when tasks ran without it.

- [ ] Source line and cache — `jig knowledge source add <url>` writes the committed line; Jig keeps a partial clone and fetches at task start, before ship, at housekeeping and from Jig UI
- [ ] Shared documents in context — `jig context` selects shared documents by `paths:`, domains and stage, marked by source (after: Source line and cache — it reads the cache)
- [ ] Explicit exceptions — a local document replacing a shared one says so; `jig knowledge check` reports unmarked copies and shared `paths:` that match nothing (after: Shared documents in context — it compares the two sets)
- [ ] Recorded revision — a task records the source revision it read; ship has the agent read the diff of a changed document and state whether it touches the task (after: Shared documents in context — it pins what context gave)
- [ ] Working without the source — a stale cache or tasks without shared knowledge raise an item in `jig status` (after: Recorded revision — it counts tasks marked "not read")

## Phase 3 — Moving in

Goal: a team moves its twins into one source without a big-bang review. Done when: the real
project's twins are in one source and the consumers' copies are gone or marked exceptions.

- [ ] Source init — `jig knowledge source init <url> --from <repo> …` from the twin report: decisions in parts, the source's pull request first, the consumers' after (after: Twin report — it starts from it; Explicit exceptions — deliberate differences become exceptions)

## Phase 4 — Changing a shared rule

Goal: a consumer changes a shared rule without waiting and without bypassing the source. Done
when: an edit made in a consumer's task merges there as an exception, reaches the source as a pull
request, and the exception is removed after the source merges it.

- [ ] Change from a consumer — the edit lives in the task's workspace, merges as an exception marked "awaiting", and Jig opens the source's pull request (after: Explicit exceptions — the edit is one)
- [ ] Settling the exception — when the source merges, Jig proposes removing the exception; when it declines, the person decides (after: Change from a consumer — it follows that pull request)

## Phase 5 — IDs

Goal: shared documents are found from code, not only from paths. Done when: a reference in a
changed file brings its document into context, and a stale reference is reported.

- [ ] Document IDs from code — stable IDs on shared documents, references in code comments followed by `jig context`, unknown IDs reported (after: Shared documents in context — it adds an axis to it)
- [ ] fog: validation in consumers' CI and access to a private source — where a new revision is checked and with which credentials cannot be stated until Phase 2 runs on a real project

## Waves

1. Twin report; Source line and cache
2. Shared documents in context
3. Explicit exceptions; Recorded revision; Document IDs from code
4. Working without the source; Source init; Change from a consumer
5. Settling the exception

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
