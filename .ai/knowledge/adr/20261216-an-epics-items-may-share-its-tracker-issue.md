---
id: adr-20261216-an-epics-items-may-share-its-tracker-issue
type: adr
status: accepted
date: 2026-12-16
domains:
  - spec
  - task
paths:
  - next/ts/src/core/spec/issue.ts
  - schemas/spec.md
  - next/ts/src/core/spec/item.ts
  - next/ts/src/core/spec/link.ts
  - next/ts/src/core/spec/ship.ts
  - next/ts/src/core/task/new.ts
  - schemas/json.md
summary: "Why a spec chooses one shared tracker card for its items by an Issue: line in roadmap.md (absent: a card per item), why the issue still lives only in the task id and no command renames an id to carry it, and why the task JSON's spec.issue is the hook's fact."
reviewed_at: 2026-12-16
---
# A spec chooses whether its items share one tracker issue with an `Issue:` line in its roadmap, and Jig keeps every task of such a spec carrying that issue in its id

## Context

In a project with a tracker a task's issue is read from the start of its id by `task.issue_pattern`
(adr-20261010-a-task-carries-its-tracker-issue), and a roadmap item is filed as a task. So every item of
an epic needed a tracker card of its own, although the epic ships as one pull request and QA tests it
as a whole. A project worked around it by convention — an item's id is the epic's issue plus a slug —
which already works, because ids are unique as a whole and nothing in Jig is keyed by the issue
(`task ship`, `jig pr fetch`, `jig spec done`, `task list` all take several tasks under one issue).
But Jig neither knew of the convention nor kept it: an item could be filed under another issue or none.
Teams differ: one card per epic suits an epic QA tests whole; a card per item suits items taken by
different people, shipped apart, or booked per item.

## Decision

- **The choice is per spec, by one line.** `roadmap.md` may declare `Issue: <issue>` in its head. Present:
  every item of the spec shares that issue (one card). Absent: a card per item, as before — no setting.
  The value must be a whole issue by `task.issue_pattern`; two lines that disagree, a value that is not
  one word, or one the pattern does not read whole (an unset pattern included) are refused by every
  command that reads the line (`core/spec/issue.ts`).
- **The issue stays in the id, and only there** (adr-20261010 unchanged). The branch `task/<id>`, the
  commit's first line and the pull request title carry the epic's issue because the id does.
- **Filing keeps it, and never renames.** `jig spec item file` (`--new` and `--task`), `jig spec link`
  and `jig task new --from` a brief with a `Spec:` line refuse an id that does not start with the shared
  issue — one with none or with another — and name the id to file it as (`<issue>-<task>`). The author
  types the issue; Jig only checks it. adr-20261010 refused ids built from the issue by Jig, and building
  one here was left to a person to decide. `task new` reads the spec in its own checkout only; where the
  spec is not, it checks nothing. The functions that read an id's issue reach `core/spec` as an argument
  from `cli/spec.ts`, so this adds no import of `core/task/new.ts` to `core/spec`; `spec ship` takes
  `issueSubject` through the `core/task/shipsteps.ts` import it already had.
- **An unreadable pattern still never refuses the work** (adr-20261010): when awk cannot read
  `task.issue_pattern`, the `Issue:` line goes unchecked with a warning, and the task is filed.
- **A fact for hooks.** The `spec` object of the task JSON (`jig task list --json`) gains `issue`, the
  issue the spec shares (`null` without one). A hook compares it with the task's `issue` — a task linked
  before the line was written keeps its id — and with `spec.epic` tells an item sharing the epic's card,
  an item with its own card, and an ordinary task apart. Gate hooks get no new
  environment (adr-20261113-a-project-script-can-refuse-a-completion-gate is unchanged).
- **The epic's own pull request names the issue.** `jig spec ship` in its `final` mode adds the removed
  roadmap's `Issue:` to the commit's first line and the pull request title by `task ship`'s rule. On the
  staging flow the finishing task (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task)
  is filed with a `Spec:` line, so `task new --from` (or `spec link`) holds its id to the issue and
  `task ship` names it; a `Spec:` line written into `task.md` any other way is not checked.
- **The tracker stays outside.** Card moves are the project's convention and hook. Jig generates no
  checklist or test plan for the card: the card links `roadmap.md`, whose progress `jig spec list`
  counts; two copies would drift, and a generated form would have to learn each tracker.

## Alternatives

- **The state's `issue` taken from the spec, ids left as slugs**: a second place for the issue, and the
  branch — what tracker integrations and `jig pr fetch` read — would not carry it.
- **A project key**: epics of one project differ; the choice belongs to the epic.
- **A per-item flag**: an item with its own card inside a shared epic makes the epic's card wrong
  about its state again; such an item leaves the spec instead.
- **`spec item file --new` prefixing the issue to an id without it**: spares the author typing it, but it
  is an id built from the issue, which adr-20261010 refused; left for a person to decide. Renaming in
  `task new` and `spec link` is worse still: their caller goes on using the id it typed.
- **New gate hook variables (`JIG_ISSUE`, `JIG_SPEC`)**: duplicate the task JSON and widen a contract;
  addable later if the JSON proves awkward.

## Consequences

- An epic across two repositories: a task is an item of the spec only in the repository that holds the
  spec. In another repository it is an ordinary task, and it shares the epic's card only by an id that
  starts with the epic's issue; Jig there knows nothing of the epic.
- A spec that adds the line after items were filed under other ids leaves those tasks as they are;
  `spec link` refuses linking new ones without the issue.
- Removing the feature is removing the line's reading: filed ids stay valid without it.
