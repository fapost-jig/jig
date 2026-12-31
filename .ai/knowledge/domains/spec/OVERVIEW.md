---
id: domain-spec
type: domain
status: active
summary: "Specifications and the jig-idea skill: creating, listing and counting plans that are deliberately not knowledge, their epic branches, and shipping spec work by agent.git."
domains:
  - spec
topics: []
load: domain
paths:
  - "templates/spec/**"
  - "skills/jig-idea/**"
  - "skills/jig-release/**"
reviewed_at: 2026-12-31
---
# Spec

Specifications: committed plans for work larger than one task, and the skill that develops
them. Why they exist and why they are not knowledge is ADR-0035; the file format is
`schemas/spec.md`.

## Responsibility

- Creating a spec (`jig spec new`) from the framework-owned templates, with the id
  validated before any path is built. Both `spec new` and `spec resume` (a second session on
  an existing spec) refuse a dirty tree by the rule `task start` uses (the tracked-changes check of `core/task/start.ts`) and then cut, or reuse, the spec's own branch, `spec/<id>`, through
  `cutOwnBranch` — the same mechanic the `declare` mode of `spec ship` falls back to for a spec
  still authored directly on the default branch
  (adr-20260930-a-spec-lives-on-its-own-branch-from-the-first-minute).
- Reporting specs and their progress (`jig spec list`) and counting them for `jig status`,
  derived from files alone — a spec has no status. A spec's words reach a reader that must not
  open `.ai/specs/` itself (Jig UI, adr-20261014-jig-ui-is-an-optional-layer-over-jig in jig-ui)
  through two reads: `summary` in `spec list --json`, the `Summary:` paragraph in the head of
  `spec.md` (`specSummary`, grammar in schemas/spec.md; the template carries the line and
  `jig-idea` writes it), and `jig spec read <id> spec|roadmap`, a document as written.
- The `jig-idea` conversation: circles of a few rounds, sized by the depth. The first round of a
  circle widens the idea with the agent's own proposals, the later ones put weight on it and
  settle decisions; a circle ends in a summary — the idea, what would be written, the directions
  left unopened — and the human chooses another circle or the write. Only after that yes are the
  decisions recorded and the roadmap written, and the session ships once
  (adr-20260930-a-spec-lives-on-its-own-branch-from-the-first-minute, amended 2026-11-10). What the
  human put off and the directions nobody opened are kept in the spec's "Set aside" section, which
  closing a spec lists as leftovers. It files a phase's tasks when asked.
- The idea draft (adr-20261110-an-idea-draft-waits-outside-git): `jig spec draft write|rename|list|drop`
  keep the conversation before the yes in `.ai/workspace/ideas/<id>/draft.md` of the main checkout
  (`<git-common-dir>/jig/ideas/` where there is none), and `spec ship` in `declare` mode moves the
  draft of its id to trash once its commit moved HEAD. `jig status` counts drafts on `drafts:`.
- The epic branch of a spec released once (ADR-0040): the `Epic:` line, `jig spec epic` to declare,
  cut, finish and reopen it, and how `spec list` and `jig status` show it; the `Release:` line recorded
  at declaration (`releaseLevel`).
- Saying when an epic is invisible (`core/spec/onepic.ts`, `specsOnlyOnEpics`): every read lists specs from this working
  copy, so an epic whose spec is only on `epic/<id>` (origin's, else a local branch origin does not have) — cut by hand, or
  by a Jig older than the declaration on the base — is missing from `spec list` and `jig status`. Jig does not read such a
  spec from the ref; it names it: a `jig status` line `epic not on base:`, the `epic-spec-not-on-base` attention item, a
  `jig doctor` warning (silent when there is none), and a `hint:` line on the refusal of a `jig spec` command naming the
  id (`withEpicHint`), each with the way out — a pull request that adds `.ai/specs/<id>/`, with `Epic: epic/<id>`, to
  the base. Such an epic is open by `epicOpen` of `core/staging/epics.ts`, the one definition, and the base must not hold
  the spec. Local refs only: no fetch, no forge cache.
- Shipping spec work (adr-20260922-spec-work-ships-by-the-agent-git-level): `jig spec ship` in the
  modes `declare`, `epic`, `final` and `remove` (a removed spec that never had an open epic, on
  `close/<id>`), read from the checkout, as far as `agent.git` allows; the lines
  `spec epic` prints name the next step by that level (`shipHint` in `core/spec/epic.ts`).
- Closing a spec whose work is done (ADR-0035 as amended): its leftovers (`leftovers`), the
  `roadmap complete` line of `spec done`, and the removal by `spec close` or `spec epic --finish`, in
  the change that finished it.
- The decisions that differ from the request (`core/spec/differs.ts`, grammar in schemas/spec.md): the one reader of
  the marked items of spec.md, from git where the spec is removed. `spec epic --finish` prints them and refuses marks
  git does not hold; `spec ship` here, and `task ship` and `task promote` in `core/task`, add them to the pull
  request's text. It imports nothing of `core/task`. `removedRef` tells where a removed spec is read from, for `--reopen`
  and `spec ship` too (`spec done` only asks whether it was removed, by a log of its own); it compares a merge with its first parent, so a removal made inside a merge is found.
- The phase plan (`jig spec plan <id> --phase <n>`): each wave of a phase with its items, their tasks
  and states, what earlier waves still hold, and which tasks may start under the strict-wave rule a
  phase run follows. The waves grammar and the matching rule are in `schemas/spec.md`.
- A phase run's stop (`jig spec stop <id> --phase <n> --reason`): the coordinator's record of a
  wave waiting for the person or a run ended unattended, sent to Telegram through `core/notify`
  (adr-20261010-a-phase-run-stop-is-sent-by-spec-stop). It writes nothing under `.ai/specs/`.
- The link between a task and its spec: the `Spec:` line in the task's `task.md`, written for a
  task filed earlier by `jig spec link` (never for a started one), checking its roadmap items at
  the knowledge decision (`jig spec done`), and taking a spec out with its links
  (`jig spec remove`).
- The tracker issue a spec's items share (adr-20261216-an-epics-items-may-share-its-tracker-issue): the
  `Issue:` line of `roadmap.md` (`sharedIssue` in `core/spec/roadmap.ts`), checked against
  `task.issue_pattern` and applied to an id by `core/spec/issue.ts` — `spec item file`, `spec link` and
  `task new --from` refuse a task id without it and never rename one; `spec ship` names it in an epic's
  final pull request; the task JSON's `spec.issue` reports it.
- Changing a roadmap from outside a session (`jig spec item add|move|file|check`,
  adr-20261104-a-write-goes-in-jigs-own-tree): on `spec/<id>`, reaching the default branch or an open
  epic through a pull request, in Jig's own tree (`core/owntree`), with `id` on each item of
  `spec list --json` (`itemHandles`) and `waiting` on each spec.
  `spec item file --new <task> [--goal]` files the task in the same write, so the person's
  revision still holds (`task new` raises it): everything is checked before the claim, the task is
  filed by a `task new` process after the commit stands, and a failure then is a `note`, not a refusal.
  `spec item check <item> | --merged` turns `[ ]` into `[x]` the same way: the merged set is read from
  this checkout before the write begins (`mergedTaskIds`), since the tree holds no workspaces.
  It is the way to check an item once housekeeping has removed its task's workspace, which `spec done`
  needs (`spec done` then names the command).
- The `jig-release` skill: a release planned as a spec with an epic — the order tasks are picked
  in, the gate on the list and the level, the notes task and its checklist
  (adr-20261002-a-release-is-a-spec-with-an-epic).

## Boundaries

Outside: knowledge. Nothing here is resolved by `jig context` or validated by
`jig knowledge check`, and nothing in `core/knowledge` or `core/context` may start reading
`.ai/specs/` — that would turn a plan into a description of the system.

`core/spec/onepic.ts` takes `epicOpen` and `hasSpec` from `core/staging/epics.ts` rather than define an open epic twice;
`core/staging` imports nothing of `core/spec`.

Outside: task lifecycle. A spec never starts a task, and `core/spec` never writes a task
`state`. It reads `status`, `branch` and `base_commit`, writes only the `Spec:` line into or out of a
`task.md`, and abandons a task by calling `jig task abandon`'s own entry point (`taskAbandon`). The id grammar
is shared with tasks through the id check of `core/storage`, because a roadmap names task ids;
`core/spec` takes a few helpers from `core/task` — the task base (`current.ts`), `taskNew`, `taskAbandon`, the release
and ship steps — and builds a workspace path itself (`core/spec/task.ts`). It does not take a task's route: what it
needs judged by one comes in as an argument from `cli/spec.ts`: the reader of an id's issue, and the audit of an epic's
review (`EpicFinishCheck`, adr-20261216-an-epic-is-finished-only-over-reviewed-work), which runs a finishing task's gates,
and the finishing task's deferral of its open P2/P3 at `spec ship` (`FinishingDeferral`, `finishingDeferral` of
`core/task/epic-audit.ts`, adr-20261217-only-p0-and-p1-block-a-ship), which writes that task's ledger through the
workspace guard and hands back the `Deferred findings:` lines the final pull request names.

Ids are compared as strings everywhere a task or spec id meets a file's text: `.` is legal in an
id, and as a pattern it matches `a.b` against `axb`. `spec remove` abandons before it unlinks, so a
failed abandon leaves the `Spec:` line that lets a rerun find the task.

`Spec:` and `Epic:` are parsed apart from the commands (`core/spec/task.ts`, `epicOfFile`), because
`task start` reads both to choose a task's base; so is the unchecked-item grammar
(`openIds` in `core/spec/remove.ts`). Housekeeping reads a spec for one question only: whether a roadmap still
waits on a closed task that was never started — an unchecked item naming it, here or on an open
epic's ref — before that task's workspace, its only record of being merged, goes to trash
(adr-20261114-a-closed-task-never-started-goes-to-trash). A phase's link to its epic is otherwise
the task's `base_branch`.

An item counts as behind (`roadmap behind`, the `spec list` tail) only while it is unchecked here and not
checked where `spec item check` would start its write: the tip of `spec/<id>` while an earlier write of the
spec still waits there, else the base branch as of the last fetch (the base ref as of the last fetch, no fetch). This
checkout's copy may lag the base — a task worktree cut before a task merged, a main nobody pulled — and an
item checked there is not owed. Only a spec with no open epic is asked: an open epic's roadmap is read from
its own ref, and a coordinator holds checkmarks on the epic checked out here that no pull request has
carried yet. With no base ref, or none holding the roadmap, the checkout's copy decides. The base ref and
the records directory are read once per walk (`Memo` in `core/spec/list.ts`), as the merged set is.

`core/status/specs.ts` consumes the spec module's counts and `epicStatus` (the `roadmap
behind: <spec> — <n> merged but unchecked` line, a warn need on the page; `progress` adds the same
count to `spec list`, both through `checkedThere`), never recounts, and its status page renders
`listRows` — the unformatted rows `spec list` aligns — so the page and `spec list` cannot disagree
about a spec's state. The counting rules for roadmap lines live in `phaseCounts` (`core/spec/roadmap.ts`) only: it counts
per `## Phase <n>` section, and `progress` is its sum. An unchecked item whose task merged counts
as done there, and "merged" has one source, `mergedTaskIds` — a `consolidated` workspace state,
`remote=merged` in the newest housekeeping run, or an `action=purge … remote=merged` line anywhere in the
log for an id with no workspace now (housekeeping purges a merged task's workspace at once, and the log
keeps every purge line; read through `purgedMerged` from the main checkout's log, which a task
worktree does not have) — which `spec plan` reads too, so the page, `spec list`
and the plan cannot disagree about a wave. The lifecycle — `roadmap complete`, `leftovers`,
`uncheckedItems` — reads the checkboxes alone and never this rule. The page's progress by phase is
`phaseRows`, which reads the roadmap of a spec with an open epic from the epic's ref when the
checkout is elsewhere — progress is made there (ADR-0040) — without fetching, and names that branch.
A command that changes a spec redraws the status page. Both the page and
`spec plan` — and housekeeping, for the items it keeps a closed task for — find the current roadmap through `roadmapRef`, so they cannot read different copies.
`spec list --json` (`listJson`, shape in schemas/json.md) reads the same answers: the roadmap
from where `roadmapRef` says it is current, and its items from `phasesJson` —
`phaseCounts`'s own pass with each counted item kept with its section — so an item
list and the counts beside it cannot disagree. `spec read` (`read`) reads `roadmap.md` from that
same place, so a page's Roadmap text and the phases beside it cannot disagree either, and `spec.md` from
the checkout, as `title` and `summary` are; an edit still waiting on `spec/<id>` is in `waiting` only. Without its `items` argument the counts are printed
alone, byte for byte as before.

`spec plan` is read-only and offline. A wave entry names an item by its title or task id; one that names
nothing or several items, or an item two entries name, is reported as a `problem` row and never
resolved by guessing — a wave holding one never counts as merged. Waves are one list over the whole
roadmap, so an earlier phase's unmerged item holds a later phase's wave. It learns task state from the
workspace `state` file and "merged" only from what is already answered: a checked item, or
`mergedTaskIds` — a `consolidated` task (ADR-0030), `remote=merged` in the newest run of
`.ai/runtime/housekeeping.log`, or a merged purge line of any run — never a fetch or a forge call. Its `--format tsv` rows (`parallel`, `wave`, `item`, `blocker`, `problem`, shapes in
the comment above `specPlan`) are what a phase-run coordinator reads: a changed column is a changed
contract.

In a **phase run** (adr-20260922-a-phase-run-is-coordinated) a coordinator takes a whole phase wave
by wave, one agent per task in its own worktree, and the spec has exactly one writer: the
coordinator. It files a wave's task tags in one commit on the local epic and leaves it unpushed, so
the fresh base ref (`freshBaseRef`, `core/git/fresh.ts`) gives every branch of the wave that same commit and none of them rewrites a
neighbour's roadmap line; `spec plan` sees the tags at once because the epic is checked out there.
`spec done` enforces the other half: `phaseRefusal` (`core/spec/done.ts`) refuses in the branch of a task
whose `state` carries `autopilot_phase` (written by `jig task autopilot <id> start --phase`), so an
agent cannot check its own item and the coordinator does it in the epic checkout after the merge —
a refinement of ADR-0035's "the checkmark lands with the work". The `parallel <limit> <building>`
row is `autopilot.parallel` (local-only, 1–16, default 2) and the count of the open wave's tasks an
agent is still building — run `on`, knowledge not consolidated — so no reader counts slots itself;
an unreadable value answers 1 rather than making a report refuse (only a hand-edited local file
can hold one: `jig config set` validates before it writes).

`spec ship` takes its git steps from the code it shares with `task ship` (`core/task/shipsteps.ts`), and keeps
only its modes and their refusals here — among them, before the push, a branch that does not merge
into the default branch without conflicts (`mergesCleanly`, adr-20260925-a-ship-refuses-before-it-sends). It never writes a spec file: what it commits is what `spec epic`
and the agent left staged — and, in `remove`, the deletion of the spec's own directory, which it stages itself. It merges one thing, the epic's final pull request, at `agent.git: merge` and
only when `autopilot.unattended` is set (adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci):
with a merge commit only, after `finalReady` finds the epic holding the freshest default, the
spec gone, no non-fog item unchecked (`uncheckedItems`) and no task cut from the epic outside it
(`unmergedTasks`, which reads task `state` files: `base_branch`, `branch`, `status`); a
`major` `Release:` opens a draft instead. A declaration is never merged. On the staging flow `final` refuses: a task
finishes the epic there (`finish.ts`, adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task).

## Entry points

- `next/ts/src/core/spec/` — one module per command: `start.ts` (`specNew`, `specResume`, `cutOwnBranch`,
  `refuseDirty`), `list.ts` (`listRows`, `listText`, `listJson`, `read`; the counts and `progress`), `roadmap.ts`
  (`specSummary`, `releaseLevel`, `itemHandles`, the phase counts), `project.ts` (`mergedTaskIds`, `roadmapRef`),
  `differs.ts` (`differing`, `removedRef`, `differsTail`),
  `plan.ts` (`specPlan`), `done.ts`, `remove.ts`, `epic.ts` (`specEpic`), `close.ts` (`specClose`, `leftovers`),
  `ship.ts` (`specShip`), `item.ts` (`specItem`), `link.ts`, `drop.ts`, `stop.ts` and `draft.ts`.
- `next/ts/src/core/status/specs.ts` — the specs as `jig status` reports them: `specLines`, `epicStatus`,
  `draftCount`, `phaseRows`.
- `next/ts/src/core/owntree/` — the steps of a write in Jig's own tree, shared with `core/knowledge`.
- `next/ts/src/core/spec/epic.ts` (`epicOfFile`) and `spec/task.ts` — the `Epic:` and `Spec:` lines, which
  `core/task/start.ts` reads too; `core/housekeeping` shares the trash move (`trashDest` in `spec/draft.ts`) and `roadmapRef`.
- `.github/scripts/epic-pr-check.sh` — this repository's CI check of an epic's final pull request.
- `skills/jig-consolidate/SKILL.md` §5 and `skills/jig-task/SKILL.md` — where a linked task meets
  its spec.
- `skills/jig-autopilot/SKILL.md` §6 and `references/phase-run.md` — the coordinator's loop over a
  phase, the contract its task agents work under, and what it does when one fails.
- `templates/spec/spec.md`, `templates/spec/roadmap.md` — installed as `.ai/templates/spec/`.
- `skills/jig-idea/SKILL.md`, `references/rounds.md` and `references/pressure.md`.
- `schemas/spec.md` — the directory layout and the roadmap line grammar the script counts.
