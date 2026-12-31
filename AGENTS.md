# Jig (Agent SDLC Framework) — agent instructions

This repository *is* the framework and also uses it (dogfooding). Follow the process
described in the durable knowledge under `.ai/knowledge/`.

<!-- jig:begin -->
<!-- Everything between the jig markers is written by `jig upgrade`, so improvements to
     what Jig tells an agent reach this file on their own. Change anything in here and
     jig keeps your version and stops updating the section; `jig status` says so.
     Your own rules belong below the end marker, where nothing overwrites them. -->

## Jig first

Each row is a moment where a runtime offers its own way of doing the same thing. The middle
column is the way; the right-hand one is what it replaces.

| When you need to | Use | Instead of |
|---|---|---|
| Take on work someone described, or the next task, and decide how much process it needs | the `jig-task` skill and its risk test; for the next task, `jig queue next` | starting to edit code straight away, picking from the list yourself, or reading a class off one word in the route table |
| File the work as a unit | `jig task new <id>`, then `jig queue set <id> --priority <0-5>` | the runtime's own background tasks (`spawn_task` in Claude Code): they open another session, not a task with a route, a workspace and consolidation. A session the coordinator of an autopilot set opens for a filed task of its set (`jig-autopilot` §7) runs that task and is not this |
| Get a branch for the task, a tree of its own, or a place for a fix QA or a reviewer asked for | `jig task start <id>`, or `jig task start <id> --worktree`; for a fix, until the task is in the base branch: the task's own branch, after `jig task resume <id>` if it is parked | `git checkout -b`, `git worktree add`, a new branch from staging or the base |
| Find what to read for the files you touch | `jig context --files <files>` | grepping `.ai/knowledge/`, or reading all of it |
| Keep a rule about how the project works that a person states | proposed knowledge (`jig knowledge new … --proposed`), as the `jig-task` skill says | your runtime's memory or a personal instruction file: only that runtime, on that machine, reads it, and knowledge outranks it |
| Write one of the task's documents | `jig task artifact write <id> <kind> --from <file>` | your editing tools on a path under `.ai/workspace/` |
| Show the work is done, then reach a commit and a pull request | `jig verify`, then `jig task ship <id> --message-file <file>` | running the test commands yourself; `git commit`, `gh pr create` |
| Ask GitHub about this repository | `jig gh <args>` | plain `gh`: it answers as the account active on the whole machine, which may not be this project's |

Keep this table short: eight rows get read; twenty stop being read, exactly as prose does. A
session to-do list (`TodoWrite` and the like) is deliberately absent — it is a draft for one
session, not a unit of work, and nothing here replaces it.

## Read first

- `.ai/knowledge/GLOSSARY.md` — canonical terms; use them in code and docs.
- `.ai/knowledge/RULES.md` — rules and invariants; never violate them.
- `.ai/knowledge/ARCHITECTURE.md` — domains, boundaries, dependency directions.
- `.ai/knowledge/adr/` — accepted decisions; propose a new ADR instead of silently
  contradicting one.

Do not read all of `.ai/knowledge/` up front. Ask the scripts for what is relevant:

```
.ai/scripts/jig context --files <changed files>
```

**Knowledge outranks a runtime's memory.** A rule about how this project works — its process, the
order things merge in, what counts as a review — lives in `.ai/knowledge/`, where every agent,
runtime and colleague reads it. A runtime's private memory or a personal instruction file (Claude
Code's auto-memory, an `AGENTS.md` in a home folder) never overrides it: when the two differ,
follow the knowledge, tell the person, and propose the change to the knowledge. Memory keeps what
is the person's own: a preference Jig has no setting for (those it has go to
`.ai/config.local.yaml` through `jig-setup`), a fact about people or the machine.

## Workflow

Start work with the `jig-task` skill; it classifies the task by risk and names the route.
Stage skills can also be used directly: `jig-analyze`, `jig-implement`, `jig-review`,
`jig-verify`, `jig-consolidate`, `jig-architecture-review`.

Three skills sit outside the task routes. Two populate knowledge rather than change
code: `jig-map` proposes per-domain knowledge, and `jig-accept` decides what is proposed.
A proposed document is invisible to `jig context` until a human accepts it, so knowledge
someone wrote but nobody agreed to reaches no agent — `jig status` reports the count on
its `proposals:` line, and `jig knowledge proposed` lists it. The third, `jig-idea`, works
before a route: it stress-tests an idea and keeps the result as a specification with a
roadmap under `.ai/specs/<id>/`. A specification is a plan, not knowledge, so `jig context`
never resolves it — `jig status` counts specs on its `specs:` line, and `jig spec list`
lists them with their roadmap progress. A spec released once, at the end, is built on an
epic branch (`jig spec epic`): its tasks are cut from the epic and their pull requests go
into it.

`jig-release` plans a release with a person: which filed tasks go in, in what order and at what
version level. The release is its notes task, the last pull request, cut from the freshest default
branch: it records the commit its notes describe (`jig task set <id> notes_through <sha>`), and
`jig task ship` refuses the release while the default branch has moved past it. A release epic is
built only when tasks must ship together; feature work never raises the version.

`jig-autopilot` runs one task's route without waiting between stages and stops only where a
human is needed; the route, the gates and `agent.git` stay what they are.

A person may hold several GitHub accounts in `gh`. Never run `gh auth switch`, and never ask
the person to: the active account is the whole machine's, and another session may be working
under it. `jig gh` and `jig task ship` ask as this clone's own account. When one of them
refuses because several accounts may push here, ask the person once which login is this
project's and record it with `jig config set --local github.account <login>`.

`jig-setup` asks a person, one question at a time, how far their agent may go on its own and
writes the answers to their gitignored `.ai/config.local.yaml` through
`jig config set --local`; the one thing it writes to `.ai/config.yaml` is the team's git flow, after a yes.

`jig-upgrade` brings a project's copy of Jig up to the version on the machine: `jig self-update`
when a newer release is out, `jig upgrade`, and the steps the release asks for by hand; what would
stop the upgrade is named to the person, never worked around.

`jig-pr-review` reviews a colleague's pull request (GitHub) or merge request (GitLab) that is not
a task: `jig pr fetch <url>` reads it in a detached worktree of this clone, the review follows
`jig-review`'s method with the rules taken from the base and nothing of the head run,
`jig pr comments check` shows the review word for word as it would be posted, and only after the
person's yes to that version does `jig pr comments post` post it — one comment-only review on
GitHub, one discussion per comment on GitLab; `jig pr cleanup` takes it all back. After the
author's fixes, `jig pr followup` reads that review back from the forge, and the next post answers
each of its threads "fixed" or "still open" (not yet checked on a live pull request).

The queue (`jig queue`) holds each task's priority, order and dependencies, and `jig queue next`
advises from it. A task gets its priority when it is filed; to set priorities or order the tasks,
start with the `jig-task` skill, which holds the `0`–`5` scale. The answer goes in the queue, not
in a list in the chat.

**Three questions decide the class**, asked about this change being wrong after it shipped:
what takes it back; how far the mistake reaches — this repository, or users, money, somebody
else's system; and who finds it — a test and the next run, or the person it hurt. The class is
the **highest** one whose answers fit; the full test, with examples, is in the `jig-task` skill.

| Class | Route |
|---|---|
| T0 trivial | implement, verify, consolidate |
| T1 local | analyze, implement, verify, consolidate |
| T2 structural | analyze, plan, implement, review, verify, consolidate |
| T3 architectural | discover, design, human gate, implement, architecture review, verify, consolidate |
| T4 critical | discover, specify, alternatives, design, human gate, implement, independent review, verify, consolidate |

A person may take less than the full route: `route.depth: lean` in their own settings, or
`jig task new <id> --lean` for one task. `jig task route <id>` names the route at the task's
depth. Lean never trims tests on changed files, CI before a merge, consolidation, or the gate
and architecture review of T3/T4. An urgent fix of T0–T2 — a user's bug, a red main — is filed
`jig task new <id> --hotfix`: no plan or review, one test that reproduces the bug, CI.

Every route ends in consolidation, and a task with a workspace ends it in two records.
Before the commit, the knowledge decision — `NO_DURABLE_KNOWLEDGE` included — is recorded
with `jig task set <id> knowledge_consolidated true`. After the change has landed, when
`jig status` counts it under `needs consolidation`, the task is closed with
`jig task set <id> status consolidated`. A merge alone never closes a task.

Risk sets the floor: a one-line change to authentication is not trivial. When a task
turns out bigger, re-classify with `jig task set <id> class Tn` and run the stages the
new class requires.
<!-- jig:end -->

## Read first, in this repository

- `README.md` — what Jig is, in short; `docs/` — the user documentation site
  (https://jig.fapost.in), where how Jig is used is described; `CONTRIBUTING.md` — how Jig is
  developed.
- `.ai/knowledge/adr/0030-every-route-ends-in-consolidation.md` — where the two
  consolidation records above come from.

## Working rules

- Durable artifacts are written in English: `.ai/knowledge/`, `README.md`, `docs/`, this file,
  skills, scripts, code comments and commit messages — everything that leaves the machine.
- Task artifacts under `.ai/workspace/tasks/` are written in the language their reader
  thinks in. They are gitignored and read by the person at the human gate, so English buys
  nothing there and costs them time.
- Any decision that changes architecture, distribution, lifecycle semantics or safety
  of destructive operations gets an ADR (`adr/YYYYMMDD-<slug>.md`, frontmatter per ADR-0004).
- Jig is TypeScript (`next/ts`) and needs Node 24.15 or later (25.7 on the 25 line;
  adr-20261217-jig-needs-node-24-15); there is no bash Jig any more
  (adr-20261211-the-bash-jig-is-deleted). The shell that stays — the launcher's shell part, the
  runtime hooks, the installers, the CI scripts, the test runner and the three files left in
  `scripts/lib` (`version.sh`, `globalskill.sh`, `profile.sh`, read from outside this repository) —
  is POSIX sh / bash 3.2 with no dependency but `git`. The port is tested under `next/ts/test/`; the
  installer, the CI scripts, the runner and the hooks' shell scenes under `tests/`.
- Skills are short; mechanics go to scripts (ADR-0001).
- Adding or renaming anything framework-owned — a skill under `skills/`, a profile, a
  template — is not finished until `jig upgrade` has placed it. This repository installs
  itself in link mode, so a new skill exists in `skills/` but not in `.claude/skills/` or
  `.codex/skills/` until then, and no runtime can see it. `jig verify` refuses to run
  while anything is pending, and `jig status` reports the count.
- A release is written down as it is made: the pull request that raises `JIG_VERSION` adds that
  version's section to `docs/changelog.mdx`: what matters about each user-visible change, and
  only that — a line or two is the guide against bloat, not a limit, and the detail stays on the
  page the entry links. CI's `changelog` job refuses a pull request that declares an unreleased
  version the page does not describe. The changelog alone is not enough: the same pull request revises
  `docs/known-issues.mdx` and `docs/roadmap.mdx` against the release — fixed entries out, narrowed
  ones rewritten, faults the release introduced or uncovered in, what was done and what comes next
  updated — and walks the other pages under `docs/` for anything the release made untrue or left
  out. That pull request is the release's notes task (`jig-release`), cut from the freshest `main`:
  feature work, an epic's final pull request included, never raises `JIG_VERSION`. Its notes cover
  everything since the last tag and record the commit of `main` they describe
  (`jig task set <id> notes_through <sha>`); `jig task ship` and CI's `changelog` job refuse it
  while `main` has commits after that one.
- A task is created in the tracker's `JIG` project. It appears in Jig only after a person explicitly
  starts it, and from then on every change of its state is made in both places, closing included.
  Here this goes before the "File the work as a unit" row of *Jig first* and the filing steps of the
  skills.
  - **Created:** a card with a plain title, a line or two of description, the full text attached as
    `task.md`, and a priority (`P0`–`P5`, the queue's scale), in the state `Backlog`. No
    `jig task new`, no queue entry.
  - **Started:** only on a person's word to start this task; describing it, or asking what comes
    next, is not that word. Then `jig task new JIG-<n>-<name> --from <the card's task.md>`, its
    priority with `jig queue set`, and `jig task start`. The number in the id is what puts `JIG-<n>`
    in the commit and the pull request.
  - **At every stage** whoever runs the Jig command moves the card in the same step, because Jig does
    not touch the tracker:

    | In Jig | Card |
    |---|---|
    | `jig task start`, `jig task resume`, or work on it again after `ready` | `In Progress` |
    | the design waits at the human gate | `To be discussed`; once answered, `In Progress` |
    | `jig task pause` | `Paused` |
    | `status ready`: verified, its pull request open or merged, not closed yet | `Ready` |
    | `status consolidated` | `Done` |
    | `jig task abandon` | `Won't fix`, `Obsolete` or `Duplicate`, with the reason as a comment |

    A task is closed only when both say so. If the tracker cannot be reached, tell the person which
    card is behind and move it as soon as it can be.
  - **What to take next:** `jig queue next` knows only what is filed in Jig, so compare its answer with
    the `Backlog` cards that have no Jig task; the higher priority goes first, the queue's on a tie.
  - **Filed in Jig without a number** (the queue as of 2026-12-30, or a task Jig files itself): it
    keeps its id until it is taken into work. Then file it again under its card's number (the card's
    title ends with the old id; create the card if there is none) with the same description, priority,
    dependencies and `Spec:` line, abandon the old one with the new id as the reason (the card stays
    open: it is the new task's), and for a task of a spec point its roadmap item at the new id. Never
    renumber the queue in bulk.
- Task-specific notes live in `.ai/workspace/tasks/<id>/` (gitignored), never in the repo.
- Before finishing a task, ask: what here should survive the task? Update
  `.ai/knowledge/` accordingly, or state `NO_DURABLE_KNOWLEDGE` — and record the decision
  in task state (`jig-consolidate`), not only in `plan.md`. Knowledge frontmatter is
  maintained by `jig knowledge new|paths|reviewed|supersede`, never by hand.
