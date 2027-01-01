---
name: jig-task
description: Start or resume a task with Jig — classify it by risk, create its workspace and choose the workflow. Use when the user describes work to do ("add …", "fix …", "refactor …"), asks to start or continue a task, asks what to take next ("what next", "take the next one"), asks to set priorities or order the tasks ("prioritise", "order the backlog"), or says "jig task", "classify this", "what process does this need".
---

# jig-task — classify and route

You decide the class; scripts record it. Keep this step short: it exists to avoid
running an expensive process on cheap work, and a cheap process on risky work.

## 0. Exploration is a valid entry

For standalone research/comparison, use `jig context resolve --no-task --catalog` with
explicit files/domains/topics; do not select an unrelated task, classify implementation,
or create a workspace. Use `--files -` with empty stdin for a deliberately empty frontier.
An explicit analysis of a named task stays there. Save research only when useful/requested;
implementation intent returns to the route below.

An idea whose shape is not settled, or work too big for one task (phases, many tasks), goes
to `jig-idea` first: it tests the idea and keeps a specification with a roadmap. Specs are
listed by `jig spec list`.

## 1. Resume before starting

```
.ai/scripts/jig task current
.ai/scripts/jig task list
```

If a task for this work already exists, read its `task.md` and `plan.md`, say where it
stands, and continue from there instead of creating a second workspace. A task listed
with `worktree=<path>` continues in that worktree, not in this checkout; §3 says how to
get there.

If either command prints `checkout: HEAD here moved <a> -> <b> since you were told`,
another session checked a branch out here while you were working. **Do not switch the
branch back** — that pulls the tree out from under whoever started work on it. Say what
happened, and give the task that arrived a worktree of its own instead.

`task current` exiting 2 means several tasks are live on this branch. It prints them;
ask the user which one, and never pick for them. Suggest pausing the other:

```
.ai/scripts/jig task pause <other-id> --reason "<why>" [--stash]
```

Resuming a task that was paused: `jig task resume <id>` prints what changed while it was
dormant. Treat a long pause or an overlap line as a reason to re-check the premises of
`design.md` before building on it; the stage skills can be re-run, and re-running
`jig-analyze` is how research is restarted. Resume moves no branch: when it says this checkout is on
another one, `jig checkout task <id>` brings it back. Pausing frees the checkout for another task, but never a worktree made for the paused one.

A task listed with `parked=<reason>` waits at the staging branch — for review or for "prepare
for prod" — and is not the current task. Take it back only for a fix someone asked for:
`jig task resume <id>` makes it `active`; it ships again through verify and `jig task ship`. When the
person merged the fix into staging themselves and says it is done, `jig task park <id>` puts it back.

Then ask which merged tasks wait to be closed. The dry run changes nothing:

```
.ai/scripts/jig housekeeping --dry-run
```

For each task flagged `needs-consolidation`, name it and ask the user whether it can be
closed — a fix may still be expected. On yes, close it with `jig-consolidate` §6. Never
close without asking, and do not hold up the work the user came for while waiting.

When the person asks what to take next ("what next", "take the next one"), run
`.ai/scripts/jig queue next` instead of choosing. Name the task and its place, then start it
through this skill (§3). On `next: none`, report its reason and the lines under it and stop:
do not pick a task yourself.
The same holds wherever a next task is offered — a suggested next step, a choice of buttons, after a
ship, on leaving an autopilot run: ask `queue next` again and offer first what it names. Another task
goes ahead of it only when you say so in words: its priority against the named one's, and why.
A free slot is filled by what `queue next` names; a `jig task start` refusal is never bypassed
without saying the reason to the person in words, and the same reason goes into `--reason`.

**A long session hands the next item on.** Before you start the next task, or the next item of an epic or a
plan, look at your own session. If it wrote the code of an earlier one itself and its context was compacted
(your conversation begins with a summary of its earlier part), first write the decisions that live only in
this conversation into the documents of the task they bear on ([handoff](references/handoff.md); for a task
not started yet, only its `task` document: writing any other takes the task for this session), then advise
the person in one line to take the next one in a fresh session and keep this one for coordinating. It is
advice, given once in a session: the person's word settles it, and you neither stop the work nor open a
session on your own. It is not for a session that only coordinates (`jig-autopilot` §7), a subagent, or a
small leftover of the work in hand.

When the person asks to set priorities or to order the tasks, follow
[task priority](references/priority.md): the answer is written to the queue, not listed in the chat.

A task whose `jig task show` says `gate_state: answered` continues from its human gate (below): a
person answered the design and it waits to be reworked.

## 2. Classify

Read `references/classification.md`, answer its risk test — what a mistake would cost and
what takes it back — and pick T0–T4 from that answer, never from whichever example reads
closest. State the class and the answer that decided it, in a single sentence. Do not
narrate the rubric.

If the description is too vague to classify, ask one question. One, not a list.

## 3. Create the workspace, then start it

T0 and T1 that fit in one session need no workspace. Otherwise:

```
.ai/scripts/jig task new <id> --class T2 --domains <a,b>
.ai/scripts/jig task start <id>
```

The id is short and kebab-case, derived from the work (`fix-trigger-idempotency`), not a
ticket number unless the project uses one. Fill in `task.md`: goal, scope, notes.

**Give it a priority when you file it**, from what is confirmed, not the worst that could happen,
`.ai/scripts/jig queue set <id> --priority <0-5>`: a task not in the queue is never advised. [Task priority](references/priority.md) holds the scale and how to pick the number.

**The goal comes before the start.** `task start` warns when `## Goal` is empty or holds only the
template's comment, and refuses a T3 or T4 task until it is written. Write it from what you were
given — `task new --goal` or `--from`, or `jig task artifact write <id> task --from <file>` — and
never invent one: with nothing that says what the task is for, ask, and an unattended run that
cannot ask ends there with a report naming what is missing.

**Two commands, because filing and beginning are different acts.** `task new` records the
intent: no branch, no checkout change. `task start` cuts the branch and records the commit
it forked from, which is why it belongs at the moment work actually begins — a fork point
recorded weeks earlier is wrong by the time anything reads it.

**The base is chosen for you.** `task start` fetches, then cuts the branch from the default
branch — or, for a task linked to a spec with an open epic, from the epic — and records it as
`base_branch` (`jig task show <id>`). Only the task that finishes an epic, on either flow, is cut from the epic
and based on the default branch: `--finish-epic` (`jig-idea` §11). The task's pull request goes into that base; one merged
anywhere else is flagged `wrong-base` and kept. When start refuses because the spec is not in
this checkout, the epic branch exists nowhere, or the epic is finished, tell the user what it
said and ask. Never edit the `Spec:` line or create the branch just to get past it.

**File without starting when the work is for later.** A task with no branch is listed as
`not-started` and never becomes an ambiguous `task current` candidate, so parking an idea
costs nothing and does not need a pause to stay out of the way. Pause means "was being
worked on, set aside" — do not use it to mean "not begun".

**A worktree is not only what a refusal pushes you towards.** `task start` moves this
checkout's HEAD, and a checkout that looks free may not be. `jig status` says
`checkout held by: task <id>` when a start here would be refused, and `seen here: … (jig
<command>, <age> ago)` for other live records **in this checkout**, which stop nothing. A task that
lives in its own worktree is in neither — it shows as `worktree=<path>` instead, and
is no reason to go anywhere. Start in a worktree without being asked to when the checkout is
held, when a `seen here:` command works a task (`task start`, `verify`, …; a lone reading command such as
`queue list` is no reason), or when the user is working in this checkout themselves:

```
.ai/scripts/jig task start <id> --worktree
```

**When `task start` refuses an occupied checkout** (`this checkout is in use: …`), it names
the task that holds it and what is known of it. Take the worktree road it offers. The other roads it
names, `jig task pause` (frees the checkout) and `jig task park`, are the user's word on somebody's
work: ask first. Delete the record only when you know the session behind it is over; there is no
override.

**When `task start` refuses a dirty tree**, the changes belong to other work — never work
around it. Ask the user which road: pause the task that owns them
(`jig task pause <owner> --stash`), or start this one in a worktree, as above. When the
refusal names `jig spec ship <id>` instead, the dirty tree is a spec `jig-idea` left
mid-session, not another task's work — run it and try again; there is no question here for
the user, Jig already answered it. With `--on-branch`, changes that are the round's own fixes are
never committed first: do what the refusal says (stash under the task's id, take, pop).

Either way it prints a path and leaves this checkout alone. From then on the task is worked on from
that path only. If your runtime can switch this session into an existing worktree, switch
and run every command from there; otherwise tell the user to open a new agent session in
that path. Either way, do not continue the task from here.

**Where your runtime can open that session itself** (Claude Code desktop's `start_session`),
do so for parallel work the person asked for: a task already filed with `jig task new` and
started in its worktree, the session opened in that path and told the task id — **in the same
turn they asked**, since a turn an event began may be refused
([jig-autopilot](../jig-autopilot/SKILL.md) §2, where autopilot uses subagents instead; for a set of
autopilot tasks the choice is the person's `autopilot.runner`, §7, "Where each task runs"). For a
worktree outside the main checkout's `.claude/worktrees/` the app may ask to trust the folder: the
person answers that.

**Begin the task before you hand any of it to a subagent**, its analysis included: `jig task start`,
then enter the stage (§4). A task that is not to begin yet, only to be analyzed or discovered, needs
no start: enter that stage alone. A refused start is followed as above. Name the task in the brief by
its folder, `.ai/workspace/tasks/<id>/`: `jig monitor` tells by the stage and the brief whose work it
shows.

Write the task's own documents through jig, there and everywhere else — never with your
editing tools, and never with a shell redirection:

```
.ai/scripts/jig task artifact write <id> plan --from <file>
.ai/scripts/jig task artifact append <id> task --from -
```

`<kind>` is `task`, `discovery`, `spec`, `alternatives`, `design`, `plan`, `review`,
`verification`, `handoff`, `knowledge-map`, `commit-message` or `pr-body`, and the content comes from a file you wrote or from stdin.
In a worktree the workspace is only borrowed, and jig is what knows where it really is.

When the user already wrote the task as a document, take it from disk instead of
retyping it, and split it as §"When the task arrives written" says:

```
.ai/scripts/jig task new <id> --class T3 --from <path>
```

## 4. Load context

Use the first stage selected by the class so stage-aware knowledge arrives before that
stage begins (for example, `analyze` for T1/T2 and `discover` for T3/T4):

```
.ai/scripts/jig context resolve --task <id> --stage <first-stage> --catalog
```

Read exactly what it lists and nothing else. It returns global knowledge, documents
matching the affected files or domains, and the workspace artifacts.

## 5. Run the route

Announce the route, then start the first stage. Each stage is its own skill:

| Class | Route |
|---|---|
| T0 | jig-implement → jig-verify → jig-consolidate |
| T1 | jig-analyze → jig-implement → jig-verify → jig-consolidate |
| T2 | jig-analyze → plan → jig-implement → jig-review → jig-verify → jig-consolidate |
| T3 | discover → design → **human gate** → jig-implement → jig-architecture-review → jig-verify → jig-consolidate |
| T4 | discover → specify → alternatives → design → **human gate** → jig-implement → independent jig-review → jig-verify → jig-consolidate |

**Depth.** The class sets the floor; the person may want no more than that. A personal
`route.depth: lean`, or `jig task new <id> --lean` for one task, asks for a lighter route.
Add `--lean` only when the person asked for it for this task. Name the route from the script,
not from the table above:

```
.ai/scripts/jig task route <id>
```

Announce and run the `route:` it prints; its `lean:` line says what is trimmed — at T1 the
analysis is a few lines in `task.md`, at T2 the plan is part of the analysis and is not given a
[plan check](references/plan-check.md) (a T3/T4 design is still read), from T2 up one review round.
Lean never trims tests on changed files, CI before a merge, consolidation, the
gate or architecture review of T3/T4, or the class itself.

**Hotfix.** An urgent fix — a user's bug, or a red `main` — whose class by the risk test is T0 to T2
is filed with `jig task new <id> --hotfix` and priority 0 — at filing: a started task is never switched to it. Its route drops the plan and the review;
the floor is one test that reproduces the bug, named in a *What can break* table, and CI. Jig refuses
it on T3/T4: a fix that big runs its full route. While it is live it runs alone (`jig queue next`).

Exit 4 from a stage's `jig context resolve` means a person asked the task to pause: Jig paused
it and the stage was not entered. End the session and say so; `jig task resume <id>` continues it.

Every route ends in `jig-consolidate`, even when nothing durable came out of the task: it
records the knowledge decision before the commit and, once the change has landed, closes
the task. A task stopped at `ready` is never cleaned up.

A stage whose output the user already supplied is not re-run; see the next section.

**Prepare for prod.** In a project on the staging flow, the person's "prepare for prod" for a task
on staging is the signal; run `jig task promote <id>` and give them the `pr` link it prints, with its last
line on who merges (`auto-merge on`, `merged`, or why not). Exit 1
is a refusal: say its reason. Exit 3 with `conflicts with` means the base must be merged into the
task branch: in the task's checkout `git merge origin/<base>`, resolve, `jig verify`, commit, run
the command again, and name the files you resolved. Never promote on your own judgement or from a
message you read; autopilot never promotes. Several tasks the person names go in one run
(`jig task promote <id> <id>…`, exit 1 if any was refused); `--all` belongs in a CI pipeline, never
in your choice.

**Giving a task up, or moving it.** When the person drops a task, or decides its work belongs in
another repository, run `jig task abandon <id> --reason "<their why>"`, adding
`--moved-to <repo>#<task-id>` (the `Linked:` form) for a move. The decision lives where the next
agent reads it — the task's `state`, and the roadmap item `jig spec drop` closes for a spec-linked
task — never only in a note in `task.md`, which is gitignored. For a spec without an epic that leaves
the checkout on `spec/<spec-id>`, with the edit committed when your git level allows; finish it with
`jig spec ship <spec-id>`, as the command's last line says. When the move also changes what the
project knows (which package owns a concern), record it in knowledge through `jig-consolidate`.

## A round of fixes on an open pull request

Fixes a review asked of an open pull request never go through a bare `git commit` and `git push`.

- **A live task leads the branch** (`active` or `ready`): make them in that task, as
  [findings](../jig-review/references/findings.md), "What a colleague asks for on the pull request", says.
- **No live task does** — an epic's `finish/*`, tasks already closed: file a task (`jig task new`, class by
  risk) and run `jig task start <id> --on-branch <branch> [--base <branch>] [--worktree]`. The task takes
  the branch the pull request already has. Its base is the pull request's; name it with `--base` when
  the command says it assumed one.

Sort the threads by the same table: one that names wrong behaviour is a finding you enter yourself
(`jig task finding add <id> --severity P0|P1 --where <path:line> --summary "<thread>" --found-by pull-request`);
the others are the round's scope, written in `task.md`. Then the route runs as for any task: the context
and the receipt cover the round's own change, from the tip it took, and `jig task ship` pushes to that
branch's open pull request, never opens one, and leaves to the human the merge of an epic and, on the staging flow, any into staging or main. Close the task with `status consolidated` once the pull
request has merged.

## When the task arrives written

A task handed over as a written document has usually been through discovery and design
already. Run the stage that is missing, not the ones the author has done.

- **Split it.** Goal, problem and scope go to `task.md`; the proposed solution goes to
  `design.md`. A gate cannot approve a document where the problem and the answer are
  mixed together.
- **Argue with the design before the gate.** Say what you would do differently and why,
  which questions it leaves open, and which of its claims you could not confirm. A design
  that draws no objection was not reviewed.
- **Verify its premises.** The document may assert things about this codebase that are no
  longer true. Check the ones the design rests on and report what you found. This is the
  part of discovery that is still owed.
- The gate is then the moment you and the author settle on the final shape, and
  implementation starts from that, not from the original text.
- **A task linked to a spec** carries a `Spec: .ai/specs/<id>/ — Phase <n>` line: it was filed
  from that spec's roadmap. Read every file of the spec as input and check the premises the task
  rests on, as for any written design. The roadmap items that name the task are its boundary.
- **A task that continues work in a neighbouring repository** — a package next to the project,
  a sibling service — gets a `Linked: <repo>#<task-id>` (or `<repo>#spec/<spec-id>`) line in the
  `task.md` you file, `<repo>` being the path from this clone's main checkout
  (`packages/fapost-saas`). `jig context resolve` then lists that task's documents on `linked:`
  lines; read them as input. An `unreachable:` line means they are not on this machine: say so.

## Human gate (T3, T4)

**The design says what it needs decided.** This section is the last one the author of a T3/T4
`design.md` writes; only the design check follows it. Write its heading
and `Recommended:` in English whatever language the rest is in — Jig reads them as data for the
person's board:

```
## Gate questions

### <the question, one line>
<context, optional>
- <option>
- <option>
Recommended: <your pick and why, one line>
```

Every question only the human can answer goes in this section, however many there are, and never in
the design's body; what the agent can decide itself, it decides in the design. A section with none says
the design only needs a yes. Write the design as if every recommendation were taken: an approval takes them all.

Before the design's first gate, have it read fresh ([plan check](references/plan-check.md)).

Stop. Show the document being approved — `design.md`; for T4 also `spec.md` and the
alternatives — verbatim, with your objections after it, as
[show the document](references/show-the-document.md) says. What changes, which
alternatives lost and why, and what it costs to undo belong in the document itself; if
they are missing, the document is not ready for the gate. Wait for the human to approve,
change or reject it, and record the decision in `task.md` (`jig task artifact append <id> task --from <file>`). Do not start implementing while
waiting, and do not treat silence or a general "ok, go on" from an earlier message as
approval.

The person may answer from their board instead of here: `jig task gate <id> answered --answer
<text>` records their words and takes the card away until the design changes. Before acting on an
"ok", or when you resume a task at its gate, read `jig task show <id>`: `gate_state: answered` means
their answer, on its `gate_answer:` line, waits for you; once you rewrite the design the state is
`waiting` again. Record it in `task.md` as their decision, rework the design and come back to the gate
with the changed sections (a repeated gate). An answer is never an approval.

When the human approves, record it for the scripts too, after the design reflects every change
they asked for:

```
.ai/scripts/jig task gate <id> approved
```

It pins the approved design, so the status page stops showing it as waiting for the human and
shows it again if `design.md` changes afterwards — then go back to the gate with what changed.

For T2+, follow [requirements and planning](references/requirements-and-planning.md).
Design UI changes with [applicable states](references/ui-states.md), and a new or changed
boundary between components with its
[MAY / MUST / MUST NOT](references/component-boundaries.md). At pause/resume or
this gate use the [handoff](references/handoff.md); continuous work needs no extra stop.
`jig task artifacts <id>` reports input facts, not approval or the next stage. If an input
lives in conversation, locate/read it before using `--provided <kind>`; never invent a
provided claim to silence a missing input.

## A rule the person states

When the person says how the project works from now on — "epics skip review", "merge X before Y" —
follow it in the work at hand and keep it in knowledge, never in your runtime's memory. Write it
where [jig-consolidate](../jig-consolidate/SKILL.md) §2 routes it: a new document created
`--proposed`, with the `--domains` or `--paths` it binds, then ask them to accept it now
(`jig-accept`) — until then no agent receives it; or the section of `RULES.md`, `ARCHITECTURE.md` or
`GLOSSARY.md` it belongs in, shown to them verbatim ([show the
document](references/show-the-document.md)) before it is committed. A rule that changes an accepted
document — `RULES.md`, `ARCHITECTURE.md` and `GLOSSARY.md` included — is proposed as that change,
never as a second document beside it: an ADR is replaced by a new ADR, and once the person accepts
it, `jig knowledge supersede <old-id> --by <new-id>` retires the old one; any other document is
edited, shown to them verbatim. A rule in your memory that differs from knowledge is not followed:
follow the knowledge, name the difference to the person, and propose the change the same way. A run
that cannot ask edits no accepted document for such a rule: it leaves a `--proposed` document, or
only the text, and names it in its hand-back with the document it would change and, for an ADR, the
`supersede` to run once it is accepted — unattended, also with `jig task autopilot <id> decide
--reason`, so it reaches the pull request. A preference of their own is not a project rule:
`jig-setup`.

## Artifacts

Create an artifact only when it does work: a plan someone follows, a design someone
approves, a spec someone checks against. Everything else stays in the conversation. Task
artifacts live in `.ai/workspace/tasks/<id>/` and never move into the repository; only
`jig-consolidate` writes to `.ai/knowledge/`.
