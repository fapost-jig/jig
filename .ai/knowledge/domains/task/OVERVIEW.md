---
id: domain-task
type: domain
status: active
summary: "The two seams the task ADRs do not describe: the ledger belongs to knowledge, and class is a field not a judgement."
domains:
  - task
topics: []
load: domain
paths:
  - schemas/state.md
  - templates/task.md
reviewed_at: 2027-01-02
---
# Task

The local lifecycle of a unit of work. What the lifecycle *is* — the workspace, the state
file, pause and resume — is settled by ADR-0005, ADR-0008 and ADR-0012 and is not restated
here. This document exists for the two seams those ADRs do not describe, because neither
of them is visible from inside this domain's own code.

## Boundaries

**The context ledger lives here and belongs to `knowledge`.** The file sits in the task
workspace, and this domain supplies the task id and the directory it goes in — but it does
not interpret a single line of it. A change to what an acknowledgement means is a
`knowledge` change that happens to touch `.ai/workspace/`.

**`class` is a field here, not a judgement.** Storing and validating `T0`–`T4` is this
domain's job; deciding which one a piece of work deserves belongs to the `jig-task` skill
and its rubric (ADR-0009). Nothing in `core/task` may start inferring a class, and no rule
about *how* to classify belongs in this domain's documents.

**Artifact inputs and review inventory are facts, not lifecycle.** `task artifacts`
reports fixed-route information dependencies without assessing approval or completion
(ADR-0020). `task changes` requires an explicit base and inventories all Git layers;
the agent establishes task/hunk ownership and reads patches (ADR-0022). Neither command
changes task state or decides the next stage. `task artifact`, which writes one, touches
state only to refresh `updated_at`: a date is not a lifecycle field, and no status, class
or gate moves because a document was rewritten.

## Archived tasks

`archived` is a `status` that, like `paused`, no `jig task set` writes. `jig task archive <id>`
(from `active`, `ready` or `abandoned`; not `consolidated`) sets it with the script-owned keys
`archived_at`, `archived_reason` (`abandoned`, `stale`, `manual`) and `archived_from`; `jig task
unarchive <id>` returns `archived_from`, removes the keys and refreshes `updated_at`. The workspace
does not move, and branch, worktree, pull request and pause stash are untouched; its queue entry
goes, as every finished task's does (adr-20261107-a-finished-task-leaves-the-queue). Every
other reader treats `archived` like `abandoned`; lists hide it unless asked for it with
`--status archived`.

## Absorbed tasks

`jig task merge <from> --into <to> [--partial]` records that `<to>` does `<from>`'s work. The
documents of `<from>` are copied (never moved) to `<to>/absorbed/<from>/` and `<to>`'s `task.md`
gets a `## Absorbed: <from> (whole|partly)` section. A whole merge sets `absorbs` on `<to>` and
`absorbed_into` on `<from>`, archives `<from>` with reason `absorbed` and re-points its queue waits
at `<to>` (`queue_absorb`; a cycle refuses the merge before anything is written). A partial merge
leaves `<from>` live with `partly_in` and `<to>` with `absorbs_partly`, and the queue alone. The
four keys are script-owned. `<to>` must be `active` or `ready`; `<from>` must not be `consolidated`
or archived. `jig task unarchive` removes `absorbed_into` and leaves `absorbs` as history. `jig task
ship` names the absorbed tasks' issues in an `Absorbs:` line; Jig never calls the tracker
(adr-20261027-an-absorbed-task-is-archived-with-its-receiver).

## Where this domain ends

`jig housekeeping` reads this domain's `state` files and writes them only to archive: it calls
`archiveTask`, and the writer stays here (adr-20261027-a-task-nobody-finished-is-archived-not-purged).
It also files the findings sweep, a new task, through `taskNew`, and tells an earlier one by the line
`Sweep: deferred findings` of its `task.md` and the `abandoned_*`, `archived_at` and `updated_at` keys
(adr-20261231-housekeeping-files-the-findings-sweep). Every close goes through `closeDone`
(`core/task/close.ts`): the queue prune, and for a sweep a reminder of the findings still `deferred`. A new
way to close a task calls it.
It now also copies `class`, `created_at` and `knowledge_consolidated` onto its purge line,
so `jig measure` can count a task whose workspace no longer exists (ADR-0027). Renaming a
field here therefore empties a column in a report two domains away, silently — the
copy is by key, and an absent key is read as unknown rather than as an error.
It has its own domain — see `domains/housekeeping/` — and the split is worth stating,
because the two are easy to confuse: **`status` is local progress, owned here; remote
merge state is derived there, every run, and stored nowhere.**

`jig spec remove` is a third reader: it reads `status`, `branch` and `base_commit` to decide which
linked tasks it may abandon, and abandons them through `jig task abandon`, never by writing `state`
(ADR-0035). A renamed `branch` or `base_commit` would make every task look not started, so
`--abandon-unstarted` would abandon started work; a renamed `status` would let it touch closed
tasks. Rename a field here and `core/spec` changes with it.

**The two consolidation fields are two moments, and `task set` keeps their order**
(ADR-0030). `knowledge_consolidated: true` is written at the end of every route, before the
commit; `status: consolidated` closes the task after its change has landed, prompted by
housekeeping's `needs-consolidation`. `task set` refuses the status while the flag is not
`true`, and refuses `false` on a closed task. Executor choices add another cross-key
rule: `task start` snapshots the four effective executor fields and their
sources, and `task set` refuses edits to them once `branch` exists. An agent
therefore cannot see its assignment change after it starts
(adr-20261013-task-scoped-stage-executors).

**The route is enforced by its records** (adr-20261004-a-route-stage-is-proven-by-its-record).
`routeEvidenceMissing` walks `routeStages` for the class's full route (never the depth) and asks
each stage that leaves a record for it — design documents, the gate approval matching the design,
a receipt whose `stages` cover the review, `status ready` for verify. `status ready` asks for what
precedes verify; `knowledge_consolidated true` and `task ship` (before the commit and before a
merge) ask for verify as well. Only a task filed with `route_evidence: required` (written by
`task new`) is refused; an older one is warned. Lowering a class is the other cross-key write:
it needs `--reason` and records `class_lowered_from` and `class_lowered_reason`, refused out of
T3/T4 below T3 where nobody answers (`nobodyAnswers`: the clone is unattended, or the task's
unattended run is on or stopped). `status ready` also asks the knowledge domain, after red first, whether the
documents the task's own change binds are acknowledged (`contextGate`, `core/task/contextgate.ts`, over
`diffAcknowledgements`): a T1–T4 task filed with `context_guard: required` is refused, any other warned; this domain reads
only each document's answer, never a line of the ledger
(adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds). Landing and the gate read only the task's own run
(`runUnattended`): in an unattended clone outside a run, the person's word still lands
`--without-review` and approves a design (adr-20261111-a-task-lands-on-staging-through-its-pull-request,
amended 2026-11-23).

One consequence lands squarely on this domain, and ADR-0026 is the answer to it.
Housekeeping can only establish that work landed when the task had a branch of its own: a
task whose `branch` is the base branch resolves to `unknown` forever (ADR-0025). So a task
gets a branch of its own — but at `jig task start`, not at `jig task new`.

**That branch's name carries the task id and nothing else.** `branchName` substitutes
one placeholder, `{id}`, refuses a `git.branch_template` without it, and leaves the rest of the
judgement to `git check-ref-format`. The semantic type of the work — the `feat/`, `fix/`, `docs/`
prefixes many projects put in front of a branch — stays out on purpose and lives in the pull
request title and the commit message. There is nothing here to substitute it from: a task's
`class` is `T0`–`T4`, a class of risk rather than a type of work, and a `type` field added to
carry it would fail every part of `conventions/required-records.md` — the agent that fills it is
the agent that reads it, no fact in the repository can contradict it, and it has an obvious
default. It would be answered on every task for one reader, `git branch`. A project whose own
convention is `feat/|fix/|docs/` drops that rule rather than teaching Jig to reproduce it,
because the two only diverge once Jig, not a person, cuts the branch.

**Filing and beginning are different acts**, and the distinction is carried by an absence:

- A filed task has **no `branch` and no `base_commit`**. That absence is what keeps it out
  of `candidatesForBranch`, so it is never an ambiguous `task current` candidate
  and needs no pause to stay out of the way. `task list` shows it as `not-started`.
- `jig task start` writes both. It is the only command that may write `branch` after
  creation; `task set` still refuses every script-owned key, so ADR-0008's invariant is
  intact.
- `base_commit` is resolved when work begins rather than when the task is filed, because a
  fork point recorded weeks earlier is false by the time anything reads it. A task without
  one — legacy or unstarted — is one housekeeping must judge the old, weaker way.
- `paused` means "was being worked on, set aside". It is not the way to say "not begun";
  that is what the missing `branch` says. A paused task holds no checkout but a
  worktree of its own; `jig checkout task <id>` goes back to its branch (adr-20261227-a-pause-frees-the-checkout).

**Where a task is cut from is recorded too** (ADR-0039, ADR-0040). `task start` writes
`base_branch`: the default branch, or the open epic of the spec its `task.md` links to. It fetches
first and refuses, rather than falling back to the default branch, when the spec is not in this
checkout, the epic exists nowhere, or the epic is finished. The one task cut from one branch and based on another is
the Finishing Task (`--finish-epic`, on either flow): cut from the epic, based on the default branch. Every judgement against a base —
housekeeping, `task resume`, touched files for `context` and `knowledge paths` — reads it through
`taskBase` (`core/task/current.ts`); renaming it sends every epic task back to `main` in all of them at once.

**A task may take a branch instead of cutting one** (adr-0026 and adr-0039, amendments of 2026-12-26). `jig task start <id>
--on-branch <branch> [--base <branch>] [--worktree]` is the one other writer of `branch` after creation, and writes `branch`,
`base_commit` (the tip taken), `base_branch`, `pr_into` when the pull request's base is known, and the script-owned
`branch_adopted`, in one write. Readers act on that key in six places: `shipsToStaging` (`core/task/route.ts`) takes the git level from where its pull request goes, `candidatesForBranch` prefers the round, `finishingTask`
skips it, `branchDeletable` keeps its branch, `adoptedFloor` (`core/task/adopted.ts`) says where the receipt and `jig context
--task` measure the change from (adr-20261003, amendment of 2026-12-27), and `jig task ship` sends only to the pull request that is
open from the branch. Renaming the key empties all six.

**Where a started task runs is a second, independent choice** (ADR-0029). `task start`
checks the branch out here. `task start --worktree` checks it out in a Task Worktree beside
the repository, for when this checkout is busy with other uncommitted work — the case the
dirty-tree refusal now names as its other road. When every tracked change instead lies
under one spec's own directory (`dirtyOnlySpec`), the refusal names `jig spec ship
<id>` in its place, because that dirt is a spec `jig-idea` left mid-session, not another
task's work (adr-20260930-a-spec-lives-on-its-own-branch-from-the-first-minute — the spec
domain's own ADR, since `core/task` reads the tree and the spec rules live in `core/spec`). Three things
about the worktree road are easy to get wrong from inside this domain's code:

- The workspace never moves. The worktree gets one link to the filing checkout's whole
  `.ai/workspace/tasks/` directory (ADR-0029 as amended), so everything that reads a
  workspace works there unchanged, the filing checkout keeps listing every task —
  including the ones filed from inside the worktree, which a link to one task alone left
  stranded and doomed — and an agent in the worktree can see the queue it is adding to.
  Where a project's gitignore would leave a directory link untracked, `task start` keeps
  the one-task link instead, and `task new` then refuses to file a task in that worktree
  rather than lose it when the tree goes.
  Nothing may delete or move a workspace through that link. `workspaceRoot` is
  where that is decided, for reading and for writing alike: it judges a link at any level
  of the path by where it physically leads, accepts only the task directory of a checkout
  `git worktree list` names for this repository (ADR-0029, amendment of 2026-10-04), and
  `task artifacts` and `task artifact` both go through it. A third command
  that reaches an artifact adds a call, never a second copy of the check (RULES.md).
  Inside the workspace, whether one artifact may be read — links followed without
  `readlink -f`, never out of the workspace, a regular readable file — is
  `locateArtifact`'s answer, shared by the text report, `task artifacts --json`
  and `task artifact read`. Those two are how a program reads a task's documents
  (schemas/json.md): it never looks for the files, since only Jig knows where a
  worktree task's workspace is.
- Writing an artifact is `task artifact write|append`, not a shell redirection, and the
  reason is the worktree. An agent's editing tools refuse a path that resolves outside
  their sandbox, which the link does; telling agents in prose to use shell there is a rule
  against their tool's own default, and those are the rules that get broken. So the
  command owns four things at once — resolving the link, writing atomically, taking a
  closed vocabulary of kinds, and refreshing `updated_at` — and the skills call it. The
  last of those is the one that bites silently: a `plan.md` written around jig leaves the
  task looking untouched from outside.
- Which worktree a task is in is *derived* from `git worktree list` on every call, never
  stored. `task list` and `jig status` print it with the count of uncommitted files there:
  at `agent.git: none` that count is the human's review queue; at a higher level it is still a
  fact worth showing, and the queue is what `jig status`'s `agent.git:` line names.
- A task in a worktree is not `task current` in the filing checkout: its branch is checked
  out elsewhere, and ADR-0008's branch match is what decides.

**`task list --json` is this domain's state as a contract with programs**
(adr-20261015-a-read-is-one-json-envelope; schemas/json.md). It selects tasks exactly as the text
listing does (`selectTasks`, shared by both forms) and reads every value through the producer
that already answers it — `stateGet`, the gate and autopilot facts and the worktrees of `core/status/world.ts`,
`modeOf`, `taskBase`, `flaggedIds` — never a parse of its own, and reads what a listing needs once for all tasks
(`core/task/listing.ts`). So a state key renamed, or a word
those producers print reworded, is a change to a published JSON shape: the whole-shape tests in
`next/ts/test/task-list-facts.test.ts` go red, and schemas/json.md changes with it, raising `schema` when a field is
removed or retyped. Reading stays local: nothing on that path may call the forge or fetch.

A task's `route` in that answer is the stages of `routeStages` at the task's depth, each with a state `listedRoute`
(`core/task/routejson.ts`) derives from records other commands write: the autopilot journal, the stage marks, `gate.state`,
`knowledge_consolidated` and `status`. `jig monitor` shares the facts about stage names and entries (`core/metrics/stages.ts`)
but not the rules: it shows tasks in progress, and a list shows finished ones, where "not entered" says nothing
about what was done, so it is `unknown`. A command that changes what a record means changes both.

**`task ship` is the one command here that commits, pushes or opens a pull request**
(adr-20260921-agent-git-rights-are-a-local-setting). It reads three things other parts of this
domain own — `knowledge_consolidated`, `branch` and the task base through `taskBase` — and
refuses on each before it touches git, so a renamed field turns into a refusal, not a commit on
the wrong branch. How far it goes is `agent.git`, a local-only key of the config layer; the git
steps themselves — commit, push, pull request — are in `core/task/shipsteps.ts` and `core/forge`, shared with
`jig spec ship` (adr-20260922-spec-work-ships-by-the-agent-git-level), and the forge they open the
pull request on is resolved in `core/forge`, the same answer housekeeping reads PR state from. At
`merge` it refuses an index that leaves part of the tree out unless `--partial` declares it.
At `merge` it also merges, through `Forge.shipMerge`, after asking `blockingFindings`,
`receiptGateMessage` and the route evidence once more; `--draft` opens a draft that is never merged, and is the one
ship those completion gates and `knowledge_consolidated` do not refuse — it is how an unattended run
whose repairs ran out shows where it stopped
(adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci).

**The findings ledger is this domain's, and it adds two cross-key rules to `task set`**
(adr-20260921-review-findings-block-completion). `status ready` and `knowledge_consolidated true`
refuse while `blockingFindings` answers — a P0 or P1 in `open` or `fixed` — and `task ship`
asks the same function again, since a fix after consolidation can add a finding. That function is
the single definition of "blocking": `jig status` prints its count as `blocking=<n>` by calling it,
never by reading the file. For a task that has left the workspace, `finding set` records `closed` or `dismissed` over a `deferred`
row of the metrics store and nothing else (adr-20261231-housekeeping-files-the-findings-sweep).
The ledger records claims (ADR-0020): the script cannot tell a reviewer
from the author, so who may close or dismiss a finding is a rule of the skills
(`skills/jig-review/references/findings.md`), not of this code.

**The status page shows this domain's answers verbatim, and this domain keeps it current**
(adr-20260924-the-status-page-keeps-the-readers-place). The page lists each live task with the
lines `blockingFindings` prints, the line `receiptCheck` prints (`current`, `stale (…)`,
`none`, `none (required for T4)`; the page asks it `cheap`, which does not resolve the knowledge, so it shows
`not checked (…)` where the gates would say `current`, and reads no transcript, so an author's review shows there only at the gates and in `receipt --check`), the worktree note and the task base; an autopilot run as
the autopilot facts of `core/status/world.ts` give it (state, repairs, last stage and its time, last stop and its time,
the run's phase, and when a person took it over — the same producer `autopilot report` summarises); and a T3/T4 design as the gate state of `core/status/world.ts` answers
(`waiting`, `answered`, `changed`, `approved`; `answered` is a person's answer to the design, not an approval, adr-20261119-a-gate-takes-an-answer). Those strings are read by a person on the page as well as by the
gates: change one and the page and its tests change with it. `core/status/world.ts` reads every `state` in one
pass, so a renamed key empties a column there too. At a terminal
`jig status` also reads its own `task …` lines back (`taskNeeds` in `core/status/terminal.ts`): a task is listed first,
as needing the person, by the words the line builder writes — `paused`, `blocking=`,
`review=stale`, `autopilot=stopped`, `lowered=` — so a new word that asks for the person is added
there too (adr-20261005-output-is-decorated-only-on-a-terminal).

**A card goes when what it asks for has been done and the page can see that for free.** Both
halves decide it, and neither is about the kind of card. A task's own `status`, and whether a
worktree is still on disk, are read here for nothing while the page is redrawn after every
command — so `flaggedIds` (`core/housekeeping/flagged.ts`) asks them again at that moment and drops the flag: closing a
task answers `needs-consolidation`, abandoning one answers `abandoned?`, and removing the tree
answers `worktree-kept`, each with no housekeeping run in between. Those three, and no others.
`wrong-base` fails the second half: only the forge and the history know where work landed, which
costs a network request the page never makes on the write path. The pull-request cards fail the
first, with one exception: closing a task with a `pr_url` needs the forge to answer `merged`
(`closeRefusal`), so a task the run saw unclosed and that is `consolidated` now has had its
pull request merged, and its `remote=open` card is not built (`core/status/attention.ts`). A task the run
already saw `status=consolidated remote=open`, or one without a `pr_url`, keeps the card: that
close may predate the gate, and "review and merge it" may still stand. Both stay borrowed,
past tense, marked "as of" the run that saw them. Read the two halves of `needs-consolidation`
apart to see the shape: *merged* is borrowed, *nobody closed it yet* is asked again.

**A free local answer has a third use: it can correct a card's ask instead of removing the card.**
`task abandon` never touches the forge, so a task the person gave up on keeps its pull request
open, and the page told them to review and merge work nobody wants. Neither half above applies:
the flag is not disproved — only the forge knows whether the pull request is still open — and
nothing has been done that the card can stop asking for. What the local `status` settles is the
imperative. So the card keeps the borrowed fact and its "as of" mark and asks the reader to close
the pull request or reopen the task. Only `abandoned` does this; `consolidated` keeps the merge
ask on purpose, because a closed task whose pull request is still open is worth looking at and
merging it is still the right move.

Two constraints hold the rule in shape. **A recheck may only contradict, never invent** — a task
with no state file, or a kept worktree the log recorded no path for, keeps its card, because a
page that hid what it failed to look up would be worse than one a run behind. And **the answer is
decided in one place**: the cards, the counts in both reports and `task list --json` call
`flaggedIds`, so a count that said two while the cards showed one cannot happen. A new flag joins the borrowed side
by default; moving it across costs a local reader, and the reason is its price, not its subject.

Every writer here — the state writes of `core/storage/state.ts`, a document written with
its `updated_at`, `task new`'s state and `task.md`, the autopilot journal, the findings ledger, the receipt — calls
`recordChanged` (`core/task/written.ts`) right after its write: it raises the clone's revision at once
(adr-20261016-the-clone-revision-is-a-claimed-name) and marks the page (`pageDirty`), which the command redraws once at its end. An exit that skips that end after a write must flush first (`pageFlushLater`, as `pause` does). A new writer that does not mark, or a new
early exit that does not flush, leaves the page a command behind.

Keys record facts only this domain's commands know, all refused by `task set`: `gate`,
`gate_design` and `gate_by`, written by `jig task gate <id> approved` — the approval of a T3/T4 design
as data, pinned by the same hash a review receipt uses, so a design changed after approval is visible,
and who gave it: `human`, or `agent` in an unattended run, where `--by agent` is refused unless the
run's `autopilot_mode` (recorded by `autopilot start`) is `unattended` — and `pr_url`, written by
`task ship` when it opened or found a pull request. `pr_url` is what ship
did, not a merge state: ADR-0005 still holds, and housekeeping still derives whether it merged.
It has one second writer: when the forge says the recorded pull request is `closed`, `task set <id>
status consolidated` takes the newest pull request from the task's branch merged into its base or
the staging branch after the closed one was opened, and writes it as `pr_url` and `pr_into` in the
same claimed write as the close (`closeAdopt`) — a person who replaced ship's pull request
by hand need not edit state. The table never offers that close from the cache; it only withholds.
Right after `pr_url` (never for `--draft`), `task ship` hands the open P2/P3 to one triage task,
`<id>-findings`, filed through `"$JIG_SELF" task new` as a process of its own and never stopping the
ship, and links the two with `triage_task` and `triage_of`; the source ledger is left as the
receipt pinned it (adr-20261029-a-ship-hands-open-findings-to-one-triage-task). That was the bash of 0.51.2; the
TypeScript port files no triage task, and only a P0 or P1 stops a ship
(adr-20261217-only-p0-and-p1-block-a-ship): after the completion gates pass, a ship that is not a draft sets each
P2 or P3 still `open` to `deferred` (`deferOpenMinor`, `core/task/ledger.ts`, re-pinning a current receipt as a
deferral by hand does) and appends a `Deferred findings:` block of every deferred line to the message and the body.
`jig task findings --deferred` reads the deferred lines of every task through `collectWhole` of `core/context/findings.ts`
(live ledgers, then the extract journal). `--since <day>` reads the same and prints, in full, the P0 and P1 and what was
found after a merge, on a pull request or by CI, by the day of each finding's last status change
(adr-20270102-a-miss-is-read-from-the-finding-texts). Both forms, and `jig task findings <id>`, refuse a store or a ledger
that cannot be read in full; a gate takes such a ledger as blocking (`blockingFindings`), and `jig context` alone skips it
(`collect`). The readers below stay for triage tasks already filed.
Such a triage task — `triage_of` set, no class, no branch (`isBareTriage`) — has no route:
`routeEvidenceMissing` asks it for nothing, and `task set <id>-findings status consolidated`
closes it in one command, writing `knowledge_consolidated: true` with the close after the gates the
knowledge decision passes. Classified or started, it is an ordinary task again.
`openMinorCount` and `deferredMinorCount` (`core/notify/autopilot.ts`) count the open and the deferred P2/P3 for the
autopilot's `end` message.

**The review receipt stands on the same three gates** (adr-20260921-review-receipt-pins-what-was-reviewed).
After the findings check, each gate asks one staleness function whether the task's own change (`diff`: the content difference
against the merge base with its base branch, so a merge of the base that touches none of the task's
files does not move it), the knowledge resolved for that change (`context`, `jig context`'s own
matching; a document the task edited counts at its content on the merge base, one it added not at all), the approved design or the ledger moved since the
receipt, and a T4 task must have one (adr-20261003-receipt-pins-what-the-review-read). The pinned
content is built in a temporary index, never the real one, and it leaves out `.ai/knowledge/` and
`.ai/specs/` because consolidation writes them after review. That index (`reviewTrees`, `core/task/receipt.ts`) starts from
a copy of the checkout's own with HEAD's entries put back, so unchanged files are not read, and it is built once per check
and handed on as a value; which entries may not be trusted, and the limits accepted, are in the amendment of 2026-12-14 to
adr-20260921-review-receipt-pins-what-was-reviewed. A new path that consolidation starts
writing must join that exclusion, or every task will read as unreviewed at its last step.
The author signs a receipt again without a reviewer through `--fixes`: over the P2s it names, or, as `--fixes
pull-request`, over small fixes a colleague asked for on the recorded `pr_url`. The bare `--evidence` does it too, for ledgers
of the 2026-12-09 rule. `fixesRefusal` answers both the command and the hint in `receiptGateMessage`
(adr-20261019-a-re-review-reads-what-changed-since-review, amendment of 2026-12-25).
`jig task receipt <id> --since-review` reads the same staleness answer and never gates: it narrows a
re-review to the interdiff from the receipt's `tree`, limited to the task's files then (from the
receipt's `merge_base`) and now, only when nothing but `diff` or `findings` moved, and answers `full`
otherwise (adr-20261019-a-re-review-reads-what-changed-since-review). A `context` move stays narrow
when the receipt's `context_doc` lines show the same documents resolving and only global ones changed;
their diff follows the interdiff (adr-20261029-a-global-knowledge-edit-narrows-a-re-review). It lives on `task receipt`, not
`task changes`, because ADR-0022 keeps that one an inventory from an explicit `--base`.

**An autopilot run is recorded here, but driven by a skill** (adr-20260921-autopilot-runs-a-task-to-its-stops).
`jig task autopilot` owns the state keys `autopilot`, `autopilot_repairs`, `autopilot_mode`,
`autopilot_phase` and `autopilot_handover`, which `task set` refuses like every other script-owned key, and a journal file in
the workspace. The only rule it enforces is the repair limit — two per run, a third refused with
exit 3 and the run `stopped`; every other stop is `jig-autopilot`'s to take. A stopped run ends
in a draft, a `resume`, or a `handover` — a person taking the task over: the run is `done`,
`autopilot_handover` is recorded and `start` refuses from then on, so a handover buys no repairs
(adr-20261108-a-person-takes-over-a-stopped-run). "At the limit" is one predicate,
`atLimit`, which the commands and the status page's stop card ask. A run changes none of
the completion gates: a task on autopilot meets the same findings and receipt checks as any other.
`stage` is also where a person's pause request is honoured
(adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary): it takes the request out of the
queue through `jig queue cancel`, pauses the task instead of entering the stage, and exits 4 with
the run still `on`; a paused task enters no stage. Without autopilot the same honouring runs as
`jig task pause <id> --if-requested --stage <stage>`, which `jig context resolve --task <id> --stage
<stage>` — every stage skill's first step — calls as a process: both go through
`honourPauseRequest`, and both exit 4.

`autopilot_phase: <spec-id>/<n>`, written by `start --phase`, says this run is one task of a phase
run (adr-20260922-a-phase-run-is-coordinated): a coordinator started it and will ship it. This
domain only records the fact; two readers act on it. `spec done` refuses in the task's own branch,
so an agent cannot check its own roadmap item. And the status page turns the stopped-run card into
one card per phase that sends the person to the coordinator's session instead of the task's — the
same "one message for the wave" the coordinator gives in chat. The key is never cleared: it is what
the run was.

**A run's stops and ends leave the machine, but never through the journal**
(adr-20261009-autopilot-stops-reach-telegram). `stop`, `end`, `handover`, and an unattended run's `approve` and
`decide` call `notifyAutopilot` after their journal line, and `core/notify` sends a Telegram
message from a detached process when the person set the local keys. Two things here are easy to
undo by accident: the sender records its outcome in the task's `notify` file, never in `autopilot`,
because the journal is the run's events, appended to with no lock
(adr-20270101-a-task-file-is-changed-under-an-operating-system-lock); and
nothing it does may change the command's output or exit status — `repair`'s exit 3 included. The
token's value is printed by nothing: a new reader of a local value goes through `isSecretKey`.
A phase run's coordinator sends through the same sender with `jig spec stop`, which has no journal
and keeps its outcome in `.ai/workspace/specs/<id>/notify`; `latestFailure` (`core/notify/send.ts`) reads both kinds
and names its owner `task <id>` or `spec <id>` (adr-20261010-a-phase-run-stop-is-sent-by-spec-stop).
A session waiting for the person sends too, from `.ai/scripts/jig-notify-hook`, behind
`notify.interactive` (adr-20261010-a-waiting-session-reaches-telegram). That send is the
TypeScript port's alone (`next/ts/src/core/notify/session.ts`): the hook only starts the port
through `scripts/jig` with the hidden word `__notify-hook`, and where the launcher cannot start the port
nothing is sent; `jig status` and `jig doctor` then say so instead of "connected" (`hookStartsPort`: the
launcher's own test run against the project's `.ai/scripts/jig`). The port's send writes the task's
`notify` file as a second writer (event `wait`, atomic, the last one wins), or without a task the
checkout's `.ai/runtime/notify`, which `latestFailure` reads as `a waiting session`. The port
records no checkout for that word, because a notification is not work going on in it.


**`autopilot report` asks the knowledge domain for one block, as a process.** Its
"Changed linked sources — need your review" block is what `jig knowledge changed --base <base_commit>
--to-review` prints, run in the checkout that has the task's branch — this one or the task's worktree,
since `knowledge` takes the project from the directory it runs in. That block is `changedLines`'s
`source of` lines minus stubs whose source `sourceStates` calls `ok` or that are retired, so the
wording of those lines is a contract with it: reword them and the block silently empties. A branch
checked out nowhere in the clone is said (`not checked`), never left out, because a missing block
reads as "nothing changed". Nothing in it stops a run, a ship or a merge: the person reads it in the
pull request and decides in `jig-accept`, and a manual ship pastes the same command's output
(`jig-consolidate` §5).
