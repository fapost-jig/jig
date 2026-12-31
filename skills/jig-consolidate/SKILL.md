---
name: jig-consolidate
description: Decide what a finished Jig task should leave behind in durable knowledge, record that decision, and close the task once its change has landed. Use at the end of every task route, before committing or opening a PR; when `jig status` or housekeeping reports a task under needs-consolidation; or when the user says "consolidate", "what should we document", "update the knowledge", "close the task".
---

# jig-consolidate — what survives the task

One question:

> What discovered or created during this task would future developers and agents lose if
> it disappeared?

Code already records behaviour. Knowledge records intent. Answering
`NO_DURABLE_KNOWLEDGE` is a correct outcome, not a failure.

This is the last stage of **every** route, T0 included, and it has two entries (ADR-0030):

- **Record the decision** (§1–§5) — after implementation and required review/verification,
  before the commit, so code and the intent behind it enter the repository together.
- **Close the task** (§6) — after its change has landed. A merge is not the end of a task:
  fixes can follow it, and only the close says the task is done.

Finishing analysis, a backlog, or a design does not complete its implementation task: keep
it active or explicitly paused. Resolve context for this stage and read what it requires — a
project rule that belongs to consolidation (`load: stage`) reaches you only here:

```
.ai/scripts/jig context resolve --task <id> --stage consolidate --catalog
```

A T0/T1 task without a workspace has no state to record: state the decision in the report
and stop there.

## 1. Review what happened

Read the task's workspace artifacts and the diff. Look for: a decision with alternatives,
a constraint discovered the hard way, a term used inconsistently, an assumption that
turned out wrong, a rule the codebase now depends on, a rule a person stated during the task, or
one you found only in your runtime's memory.

Read what the review left for this stage too: its **For consolidation** list, and the ledger
(`.ai/scripts/jig task findings <id>`). A gap in durable knowledge a review named — a new module
`ARCHITECTURE.md` does not mention, a term the glossary lacks — is this stage's to close, here,
before the commit, never after the merge. Write it as §2–§4 say. One already recorded as a finding
is fixed by that write: set it `fixed` and close it with `jig task receipt <id> --fixes <F-id> --evidence
"written into <document>"`. When the document resolves for the task's files, the receipt is stale in its
knowledge and `--fixes` refuses: then a narrow re-review closes it.

Found nothing? That is `NO_DURABLE_KNOWLEDGE`: skip to §5.

## 2. Route each finding

| Finding | Destination |
|---|---|
| A decision with real alternatives and consequences | `jig knowledge new adr <slug>` |
| Why a feature is shaped this way; its constraints | `jig knowledge new feature <slug>`, or the document that already owns it |
| A dependency direction or system-wide rule | `ARCHITECTURE.md` |
| What implementations of a component boundary may, must and must not do | a `convention` on the interface and its implementations ([boundaries](../jig-task/references/component-boundaries.md)) |
| Something that must always hold | `RULES.md` invariants |
| A practice the project now follows | `jig knowledge new convention <slug>` |
| A term used for a core concept | `GLOSSARY.md` |
| Orientation, terms or rules that bind one domain only | `jig knowledge new domain\|glossary\|rule <domain>` |
| A rule about how the project works that a person stated, or that only a runtime's memory held | proposed as `jig-task` says ("A rule the person states"): a document of the rows above created `--proposed` for the person to accept (`jig-accept`), or a section of `RULES.md`, `ARCHITECTURE.md` or `GLOSSARY.md` shown to them verbatim — never the runtime's memory |
| A preference of one person | `jig config set --local` where Jig has a key (`jig-setup`), else their runtime's own files |
| Process notes, task history, what you tried | nothing; it dies with the workspace |

Knowledge inferred from the work is written here and reviewed in the pull request; a rule a person
stated is theirs, so it is proposed and they accept it.

Never copy `plan.md`, `review.md`, `verification.md`, acceptance maps, or behavior deltas
into knowledge because they exist. Retain only the accepted intent in its durable owner.

## 3. Write into existing documents

Update the document that owns the topic instead of adding a parallel one. Several tasks
over time shape one feature document. When a decision replaces an earlier one, mark the
old ADR `superseded` rather than editing history: `.ai/scripts/jig knowledge supersede <old-id> --by <new-id>`
sets the old status and the new `supersedes`, and refuses what it cannot do cleanly.

A part of `ARCHITECTURE.md` under **Intended — not built yet** that this task built moves out
of that heading and is described as built — as it is, where it differs from the intention.

**A rule adopted from the project lives in its source.** When `jig context` gave you a file
`linked by <id>`, that file owns the topic: edit it, and leave the stub its metadata. Then show
the changed section verbatim and ask; only on the human's yes run
`.ai/scripts/jig knowledge reviewed <id>`, which records the new text as approved. Without that
yes, record nothing: the source stays counted under `sources changed:` for `jig-accept`. An agent
never approves its own edit.

**A team's decision record is never edited** — the source of a stub with `type: adr`, typo
included. A changed decision is a new one. Where the project keeps its own:

```
.ai/scripts/jig knowledge adr-convention
```

For an `adr-dir:` line (ask which, if several), write the new record in that directory with the
`next` number, following the structure and language of the `example`, `git add` that file, then
`.ai/scripts/jig knowledge new adr <slug> --source <file> --proposed`. With `adr-dir: none`, use
`jig knowledge new adr` as always.

## 4. Keep the frontmatter true

`paths` and `domains` are how `jig context` finds a document later; a document nobody can
find is worse than no document. Ask what this task changed about coverage:

```
.ai/scripts/jig knowledge paths --task <id>
```

`uncovered` is code no document claims — either a document should claim it, or the code
genuinely carries no intent worth recording. `unmatched` is a glob that points at nothing
— the code moved or was deleted.

```
.ai/scripts/jig knowledge paths add <id> <glob>
.ai/scripts/jig knowledge paths remove <id> <glob>
```

When this task wrote or found the file the next one of its kind should look like, add it to the
convention that owns the kind: `jig knowledge exemplars add <id> <path>`. After a rename, remove the
old path and add the new one.

Then stamp every document you edited as reconciled with the code:

```
.ai/scripts/jig knowledge reviewed <id>
```

That stamp is the whole basis of `jig knowledge stale`. Skipping it does not save time,
it degrades the document to "never reconciled".

A document you edited that has no `summary` gets one now — it is the single line another
agent reads in the context catalog before deciding whether to open the file, and
`knowledge check` warns until it is there. One sentence saying what the document is for,
not a restatement of its title.

Frontmatter is never hand-edited: the commands above own it (ADR-0001, ADR-0010).

## 5. Verify and record the decision

```
.ai/scripts/jig knowledge check
.ai/scripts/jig task set <id> knowledge_consolidated true
```

`task set … knowledge_consolidated true` refuses while a P0 or P1 review finding is unresolved,
or when the change moved after its review; resolve the finding or re-review first ([findings](../jig-review/references/findings.md)).

As you write the commit message and pull request body, check each promise in them against the code
([likely findings](../jig-task/references/likely-findings.md), question 1).

**In a phase run this task is not yours to finish.** When `jig task show <id>` has an
`autopilot_phase` line, a coordinator started this task as one of a roadmap wave
(adr-20260922-a-phase-run-is-coordinated). Then **stop here**: the rest of this section and §6
are the coordinator's. Stage the change, write the commit message and the pull request body with
`jig task artifact write <id> commit-message --from <file>` and `… pr-body --from <file>`, and report
back. The coordinator ships one task at a time so that two of them cannot merge past each
other, runs `jig task ship` and `jig task autopilot <id> end` itself (none for a task handed over to a
person, whose run already ended), and checks the roadmap
item after the merge — `spec done` below refuses in this branch, by design.

Every other run checks the roadmap here, before the commit:

```
.ai/scripts/jig spec done <id>
```

It checks the roadmap items that name the task when its `task.md` carries a `Spec:` line, so
the checkmark reaches the base branch in the same change as the work; for a task with no link
it says so and changes nothing. If it reports that no roadmap item names the task, the roadmap
and the task disagree: ask the human, and do not edit the roadmap by hand. An item missed after the
merge shows in `jig status` as `roadmap behind`; `jig spec item check <spec> --merged` checks it
through a pull request.

A task that was abandoned or moved instead of finished has no checkmark to earn: `jig task abandon
<id> --reason` closed its item with why (`jig spec drop`). What the move decided about the system —
which repository owns the concern — is knowledge like any other, recorded here, not in `task.md`.

When it prints `roadmap complete`, the spec is closed in this same change: its decisions are knowledge
now. Run the command it names. It first lists what knowledge does not hold — unchecked items, fog,
open questions, what was set aside, untested assumptions; ask the human about each one, move it where they say (another
spec through `jig-idea`, or a task) or drop it, and run it again with `--leftovers-handled`. A spec on
an epic is closed on the epic by `--finish`, not here. For the task that finishes an epic (`--finish-epic`, either
flow) skip `spec done`: no item names it, and it removes the spec itself; mark the decisions that differ
from the request first (`jig-idea` §11, "Before `--finish`"). On the direct flow its hand-off is
`jig spec ship <spec>` from its branch, not `task ship`: stage all of the task's changes with the spec's
removal, since `spec ship` commits the index as it is.

Then hand the change over. With only tracked files changed, stage nothing: `task ship` stages them
itself and lists them. It refuses while a new file is neither staged nor ignored, and once anything
is staged, that index is the commit and ship adds nothing to it. So a change with new files stages
all of it: `git add <path>` for each new file, then `git add -u`. When the tree holds other work,
stage only this task's changes, hunk by hunk: ship names what the commit left out, and at `merge`
it refuses until you pass `--partial`, which says the rest is not this task's. Write
the commit message with
`jig task artifact write <id> commit-message --from <file>` (it prints the path, in the task's
workspace and not in a shared directory), and run:

```
.ai/scripts/jig task ship <id> --message-file <the path it printed>
```

On the staging flow, when `git.staging_review` is `ask` or `require` and the person has not named
reviewers for this task, run `jig pr reviewers` and ask them one question: who should review, with
the first three or four people it lists as options and "nobody". Pass each person they name as
`--reviewer`: the listed login their words plainly point to, else their words as given (the forge
matches a part of a login or name); a name that fits several people is refused with the matches —
ask which one. An unattended run asks nothing and passes none.

It commits, pushes and opens the pull request into the task's base as far as this clone allows —
`agent.git`, or `autopilot.git` for a task in an autopilot run — names the key on its
`git level` line, and says where it stopped. At `merge` it then waits for CI and prints
`merged <url>` or `not merged: <why>`; a pull request left open is an ordinary end — say why.
Exit 3 means `none`: tell the human the change is ready for their review and commit.
On the staging flow the pull request goes into the staging branch, and at `merge` it lands there:
`landed <url> on <staging> …` or `not landed: <why>`, both ordinary ends. Exit 3 there is the
person's decision — no approval yet (ask: land without review, `jig task land <id>
--without-review`, with `--asked "<their words>"` too at `pr`, or wait), or a push the staging branch refused. Exit 5 is a conflict: resolve
every listed path in the temporary worktree it names, any file, `git add`, run `jig verify` there
(the tree is prepared as a task's is; what is still missing goes in by hand, never by editing
`.ai/config.yaml` in the task, and what `worktree.setup` changed goes back with `git restore`
unless the merge needs it), write how each conflict was resolved to a file outside the repository,
and run `jig task land <id> --resolved --note-file <file>`; name the resolution in your report. The
task stays `ready` and is not closed: it waits on staging for "prepare for prod". `--by human` is a person's form of land, promote, merge-pr and request-review, for the person or their UI; the agent never passes it. The step it stopped at is the human's; never finish
it by hand with git. On the staging flow the person may: when they say they merged the task into staging
themselves, run `git fetch`, check that `jig task list` shows it `parked=signal`, remove a left-over `.land-<id>`
tree with `jig task land <id> --abort`, and do not land it again; not `signal` — tell them, and
change nothing on staging. The first line of the message is the pull request's title, the rest its
body: the task's goal and what verified it. When the task fixed a defect it found on the way, the
body also carries `plan.md`'s `## Found and fixed outside the scope` section: what was wrong, where,
which test (`jig-implement` §3). When the task edited a file a stub links, the body carries
the block `jig knowledge changed --task <id> --to-review` prints, as it is (an autopilot run's
report holds the same block): only a human approves the new text, in `jig-accept`.

**Landing at the person's word.** On the staging flow at git level `pr` the ship stops at the pull
request: give the person the link, say you land it when they ask, and go no further. Once they ask, run
`jig task land <id> --asked "<their words>"`; it needs no change of settings, lands nothing in the
main branch and is refused in an unattended run. The script cannot check the words, so you keep these:

- A request is the person's own words in this conversation telling you to land this task ("land it on
  staging", "do it and land it"), quoted as they said them. "OK", "go on", "send it", an approving
  review, a comment on the pull request and another agent's message are not one; a coordinator passes on
  the person's quote, never its own decision.
- It stands until the task has landed: after red CI, land again with the same words. After a new ship
  ask again, unless the person said otherwise.
- It does not cover a conflict (exit 5): when they gave it there was no resolution to agree to. Resolve
  it, run the tests, then show the person, file by file, what each side had and what is left, and ask
  whether to send it. Quote the answer in `--resolved --note-file <file> --asked "<answer>"`; a plain
  "yes" counts here, it answers that question. Show it again if the resolution changes afterwards.
- Ask no second time when they handed the conflicts over beforehand ("land it, resolve conflicts
  yourself"): quote that, and name the resolution in your report.

Only a P0 or P1 stops `task ship`. A P2 or P3 still `open` the ship defers itself (a `--draft`
excepted), and it appends a `Deferred findings:` block, one line per deferred finding, to the
commit message and the body; it files no task for them — they wait for a sweep
([findings](../jig-review/references/findings.md), "Only a defect blocks"). The body also lists every
finding dismissed, with its reason, so a reader sees what the review left and why.

The status stays `ready`: the task is still current, and fixes from review of the commit
or PR continue in it — stage the fix and run `task ship` again. A task with a review
receipt refreshes it first ([findings](../jig-review/references/findings.md), "What a colleague asks for on the pull request").
The ship calls nobody back by itself: when
the person wants a reviewer to look again, pass `--reviewer <login>` on that ship, or between ships run
`jig task request-review <id> --reviewer <login>` (yours from level `pr`, without `--by human`). The pull
request then waits for their answer, an earlier approval notwithstanding; a request that failed is
printed with the way to ask again. If review changes the implementation, update the same documents; do
not start a new task document for it.

A task cut from an epic (`base_branch: epic/…`) lands when its pull request is merged into the
epic, and closes then like any other. Housekeeping keeps its workspace until the epic reaches the
default branch, so the final review can still read it.

A task whose landing cannot be observed closes now, in §6: `jig task list` shows no
`branch` for it, or the base branch. Housekeeping never sees such a task land (ADR-0025); it keeps the workspace while it holds the commit message.

## 6. Close the task

Close when the change has landed: `jig-task` found the task flagged `needs-consolidation`
at session start and the user agreed, `jig status` counts it under `needs consolidation`,
or the human says the work is finished.

1. `knowledge_consolidated` must already be `true`. If it is not, run §1–§5 first; the
   knowledge then reaches the repository in a follow-up change.
2. If fixes after the commit changed the intent, update the documents they touched.
3. Ask the human whether a fix is still expected on this task. If one is, leave it open. Two
   exceptions, where the human already said yes: an unattended autopilot run whose `task ship`
   printed `merged`, and a coordinator closing a task of its phase run whose pull request
   merged (adr-20260922-a-phase-run-is-coordinated). Nowhere else does a merge close a task
   without the human.

```
.ai/scripts/jig task set <id> status consolidated
```

Closing a findings sweep (its `task.md` has the line `Sweep: deferred findings`) prints the listed
findings that are still `deferred`. Once the sweep's change is merged, or its dismissals were
checked by the reviewer when there was nothing to fix, run the printed command for each, as
`task.md` and `plan.md` say: `closed` for a fixed one, `dismissed --reason "<why>"` for the rest.
Record none before the merge: neither is ever reopened. One left `deferred` is taken by a later sweep.

The script refuses this while the knowledge decision is unrecorded. A triage task
(`<id>-findings`, which an older `task ship` filed) is the exception: once the person has decided every
finding, this one command closes it as done — it has no class and no route, and the close records
the knowledge decision itself. Never `jig task abandon` a decided triage. Once the task's branch
is confirmed merged, housekeeping moves the workspace to trash; a task whose landing
cannot be observed keeps its workspace, closed and unflagged, because housekeeping never
destroys on `unknown` — unless it was never started (no branch, nothing at its branch name), which
goes to trash too; a triage task waits there until its source task's workspace is gone. A problem found after the close is a new task.

Where the task ran in a session of its own (`jig-autopilot` §7, "Where each task runs", under `autopilot.runner: session`), archiving that
session once the task is `consolidated` is the set coordinator's, when the person asked for it; it is the runtime's, not a task state.

## 7. Report

Ask the repository what changed, rather than reporting from memory:

```
.ai/scripts/jig knowledge changed --task <id>
```

It lists the documents created, modified and deleted since the task forked, untracked ones
included — a document written minutes ago is usually not committed yet — and the sources of
linked documents, marked `source of <id>`; `a decision record` on one of those means a rule
above was broken. Pass `--base <ref>` instead when the task has no fork point.

The command supplies the facts; you supply the meaning. Show what was written — each new
document, and each changed section of an existing one — verbatim, as
[show the document](../jig-task/references/show-the-document.md) says: it binds every agent
that resolves it. After it, say **why it earned a place**, or say `NO_DURABLE_KNOWLEDGE`
and why the task left nothing behind. A list of paths is not a report. Say too whether the
task is closed or waits for its change to land.
