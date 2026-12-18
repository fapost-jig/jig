# Roadmap — Related repositories

Destination: a piece of work that touches several related repositories is one card from filing to
production, its group of projects is found without paths in configuration, and Jig knows its
neighbours well enough to file, order and report work across them.

## Phase 1 — See related work together (Jig UI)

Goal: Jig UI shows the tasks of related projects on one board and joins the parts of one tracker
issue into one card. Done when: `sr-console` and `sr-warehouse` are proposed as a group with no
setup, `SRD-2743` is one card with two parts, and both parts reach production from that card.

- [ ] project-groups — (jig-ui) groups of connected projects: proposed from shared tracker issue numbers, taken from a folder of links to Jig projects, or assembled by hand; a repository known by its normalised address, two clones of one repository flagged
- [ ] group-board — (jig-ui) a group's board: every task of its projects in one set of columns, each card marked with its project, from the task lists Jig UI already reads (after: project-groups — the board is a group's)
- [ ] issue-cards — (jig-ui) one card per tracker issue within a group: its parts with their tasks, stage, pull request and status, "parts known: N", the column of its least advanced part; an identical-id join switched on per group; a project whose Jig gives no issue named with the reason (after: group-board — cards live on it)
- [ ] promote-parts — (jig-ui) "prepare for prod" from a card, per part and for all parts in an order the person sees and can change, stopping at the first failure with a result per part; the one highlight, "one part ready for production and another not" (after: issue-cards — it acts on a card's parts)

## Phase 2 — Jig knows its neighbours

Goal: a project names its neighbour repositories by address, groups and parts follow from that,
and a spec item done next door is reported where the spec lives. Done when: Jig and Jig UI are one
group with no setup on a fresh machine, a piece of work filed in both shows both parts from the
start, and `jig spec list` here reports a Jig UI item that is done.

- [ ] related-config — `related` names neighbour repositories by address in `.ai/config.yaml` or `.ai/config.local.yaml`, written by a command; a group is the union; `jig status` shows the neighbours and which of them this machine has
- [ ] groups-from-related — (jig-ui) Jig UI forms groups from `related`, matching addresses with connected projects' `origin`, and offers to connect a neighbour that is missing (after: related-config — the line it reads; project-groups — the groups it adds to)
- [ ] sister-tasks — when the analysis shows that work touches neighbours, the agent records which and files a task in each with the same id and issue and `Linked:` lines both ways; a card knows all its parts from the start (after: related-config — it names where the sisters go)
- [ ] cross-repo-spec-items — a roadmap item names a neighbour's task as `<repo>#<task-id>`; `jig spec list` reads its state through `related` and reports "done in <repo>, check the item"; nothing is written across repositories (after: related-config — it finds the neighbour)

## Phase 3 — Work across repositories

Goal: the order between parts and the tracker card follow every part, not one. Done when: a task
whose neighbour part must merge first is not advised before it, and a tracker card moves only after
its last part merged.

- [ ] cross-repo-queue — a queue dependency on a neighbour's task, read through `related`; `jig queue next` does not advise a task whose neighbour part must merge first (after: related-config — it finds the neighbour)
- [ ] tracker-hook-all-parts — the tracker hook moves an issue's card only when every known part merged (after: sister-tasks — it knows every part)
- [ ] fog: a home for the preliminary analysis and the decisions shared by the parts — today the analysis lives in a session and the decision is copied into each part's goal; where it should live, and who reads it, cannot be stated yet

## Waves

1. project-groups; related-config
2. group-board; groups-from-related; sister-tasks; cross-repo-spec-items; cross-repo-queue
3. issue-cards; tracker-hook-all-parts
4. promote-parts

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
