# Specification files

`.ai/specs/<spec-id>/`, committed. Reference: ADR-0035. Created by `jig spec new <id>`,
developed by the `jig-idea` skill; everything `jig spec list` and `jig status` report is read
from these files.

A conversation that has not been written down yet is kept as a draft,
`.ai/workspace/ideas/<id>/draft.md` of the clone's main checkout — `<git-common-dir>/jig/ideas/<id>/draft.md`
where a clone has none (`--separate-git-dir`, a bare repository's worktrees): ignored by git, free-form, in the human's language, written
by `jig spec draft write`. It is not a spec and nothing below describes it; `jig spec ship` moves it
to trash when the spec of the same id is committed.

## Directory

| Path | Required | Content |
|---|---|---|
| `spec.md` | yes | idea, goal and problem, stress test, scope and non-goals, decisions, open questions, set aside, untested assumptions, depth |
| `roadmap.md` | yes | destination, phases, items, waves |
| anything else | no | `architecture.md`, `stack.md`, `research.md`, … |

`<spec-id>` follows the task id grammar (`jig_valid_id`): letters, digits, `.`, `_`, `-`, no
leading dot or dash. A directory with any other name is skipped by every listing. A spec
missing a required file is listed as `incomplete (no spec.md)`, `incomplete (no roadmap.md)`
or `incomplete (no spec.md, roadmap.md)` — not an error.

## `spec.md`

The first line starting with `# ` is the spec's title in `jig spec list`; `-` when there is
none.

The spec's short description is the paragraph that opens with a `Summary:` line in its head, before
the first `## ` heading: the text after `Summary:` and the non-blank lines that follow it, up to a
blank line or a heading, each trimmed and joined by one space. The template puts it right under the
title. `jig spec list --json` gives it as `summary` (schemas/json.md), for a reader such as Jig UI to
show beside the title; it is `null` without the line, when its paragraph is empty, and when it is still the
template's `<…>` placeholder. A `Summary:` further down — quoted in the Idea, say — is not read. The sections are the template's (`templates/spec/spec.md`); only closing a spec reads them, by
heading (below). An item that opens with `Differs from the request:` is read in any section, by `jig spec epic --finish`
and the ships (Decisions that differ from the request).

## `roadmap.md`

Only checkbox lines — `-` or `*`, then `[ ]`, `[x]` or `[X]` — are counted. Everything else
is prose to the script, including the numbered `## Waves` list.

| Line | Counted as |
|---|---|
| `- [x] …` | done |
| ``- [ ] `task-id` — goal``, its task merged | done: the task is known to have merged, below |
| ``- [ ] `task-id` — goal`` | filed: a backticked id of the task id grammar, then whitespace, a dash (`—`, `-` or `--`) and whitespace |
| `- [ ] fog: area — why` | fog |
| `- [ ] anything else` | a planned item, not filed |

A line that opens with a backticked command rather than a task id, like
``- [ ] `jig spec remove` with flags``, is a planned item: the id grammar has no spaces, and
``- [ ] `jig-consolidate` checks the item`` has no dash after the backticks.

An item has no id in the file: `jig spec list --json` derives its handle from its text
(schemas/json.md), and `jig spec item` changes the file by the lines this grammar gives it.

`jig spec list` prints `roadmap <done>/<total> done, <filed> filed, fog <fog>`, and `, <n> merged but
unchecked` after it when <n> unchecked items counted as done because their task merged: the count is
right, the checkmark is still owed. `jig status` names the same gap as `roadmap behind: <spec> — <n>
merged but unchecked (jig spec item check <spec> --merged)`. Both count an item only while it is
unchecked here and not checked where that command starts its write: the tip of `spec/<id>` while an earlier
write waits there, else the base branch as of the last fetch; so a checkout that lags the base, or a first
`--merged` run whose pull request is still open, does not advise what has nothing left to check. `jig spec list
--json` gives the same counts by section with their items (schemas/json.md), from the same pass
over the roadmap, and the status page shows them by phase.

Done is where the work is, not only where the checkbox is: an unchecked item whose task is known to
have merged counts as done. Merged is read offline and by one rule (`spec_merged_task_ids`), the one
`spec plan` reads below: the task is `consolidated` in this checkout's workspace, the newest
housekeeping run logged it `remote=merged`, or any run of the log purged it as merged
(`action=purge … remote=merged`) and no workspace of that name exists now. The third source matters
because housekeeping removes a merged task's workspace at once, so after one more run the first two
have forgotten it, while the log keeps every purge line; a workspace that exists again is a live task
that reused the name, and the old purge says nothing of it. A name reused for a task filed only in
another clone has no workspace here, so the old purge reads as its merge: ids are not meant to be
reused. The log is the main checkout's, read from a task worktree too. All are local and gitignored, so a clone
without the task's workspace and without a housekeeping log counts only the checkboxes; no branch or
forge is asked. In a phase run this is what lets the status page, which reads an open epic from its remote,
show a merged wave before the coordinator's checkmarks reach that remote
(adr-20260922-a-phase-run-is-coordinated).

The lifecycle reads the checkboxes alone: `roadmap complete` after `jig spec done`, the leftovers of
`jig spec close` and `jig spec epic --finish`, and the final ship's unchecked items. Closing a spec
is a change to the repository, and the marks are what it carries.

### Waves

`jig spec plan <id> --phase <n>` reads the `## Waves` list: lines `<n>. <entry>; <entry>; …`,
one numbered list over the whole roadmap, an indented line continuing the one above it. An entry
names the item whose **title** it equals — the item's text without a leading
``` `task-id` — ``` or `fog:`, up to the first dash with a space on each side (`—`, `--`, `-`) or
` (after:` — ignoring case, backticks and runs of spaces; or the item whose **task id** it is,
backticked or not. `Findings ledger` and `` `findings-ledger` `` both name
``- [ ] `findings-ledger` — Findings ledger — review records…``.

An entry that names no item (`unmatched`) or several (`ambiguous`), and an item two entries name
(`repeated`, then placed in no wave), are reported and never guessed. A wave holding such an entry
never counts as merged, so every later wave waits until the list is fixed. Items in no wave are
listed under their phase and never start.

The rule is strict: wave N opens only when every item of every wave numbered below it has
merged — whichever phase that item is in. Merged is read offline: the item is checked, or its task
merged by the rule the counts read above — `consolidated`, logged `remote=merged` by the newest
housekeeping run, or purged as merged by any run.

## Conventions the script does not check

- One destination sentence before the first phase.
- An item is a finished slice, never a layer; a dependency carries a one-line reason:
  `(after: `<id>` — <reason>)`.
- No dates and no point estimates.
- A `task-id` is added when the item's task is filed; `[x]` is set by `jig spec done` when that
  task's knowledge decision is recorded, never by hand.
- An item whose task was abandoned or moved is closed by `jig spec drop`: `[x]`, and its last line
  ends in ` — moved to <repo>#<task-id> (<YYYY-MM-DD>): <reason>` or
  ` — dropped (<YYYY-MM-DD>): <reason>`. It counts as done and as closed, like any `[x]`; the why is
  in its text (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows).

## The `Spec:` line in a task

A task filed from a roadmap carries one line in its `.ai/workspace/tasks/<task-id>/task.md`:

```text
Spec: .ai/specs/<spec-id>/ — Phase <n>
```

The whole line must match: `Spec: .ai/specs/<spec-id>/`, then optionally whitespace, a dash (`—`,
`-` or `--`), whitespace and `Phase <n>`. A `<spec-id>` outside the id grammar links to nothing. Two
lines naming different specs are a conflict: `jig spec done` refuses, `jig spec remove` leaves the
task alone and names it. No field in `state` carries the link.

## `jig spec done <task-id>`

| Situation | Result |
|---|---|
| no `Spec:` line | `spec done: <id> is not linked to a spec`, exit 0 |
| unchecked items name the task | all of them become `[x]`, written atomically; the marked lines are printed |
| every item naming it is checked | `already done`, exit 0, file unchanged |
| no item names it | error: the roadmap and the task disagree |
| spec or its `roadmap.md` missing, two specs linked | error |
| the task has no workspace here, and an unchecked item of a roadmap in this checkout names it | error naming the spec and `jig spec item check <spec> <handle>`: housekeeping removed the workspace after the merge, and the item is checked through a pull request. The working tree is not written |
| the task has no workspace here, and no item names it | error: unknown task |

An item names the task when its text starts with the backticked id and a dash — the "filed"
grammar above — compared as a string. Run when the knowledge decision is recorded, before the
commit (ADR-0035).

## `jig spec item check <spec> <item> | --merged`

Checks roadmap items (`[ ]` to `[x]`, the bullet, indent and handle as they were) in Jig's own
tree, as `jig spec item add|move|file` write: a commit on `spec/<spec>` and a pull request into the
default branch or an open epic (adr-20261104-a-write-goes-in-jigs-own-tree); no checkout moves.
With a handle it checks that item. With `--merged` it checks every unchecked item whose task is
known to have merged — the rule the counts read above, read from this checkout before the write
begins. Exactly one of the two. An item that is checked already is `already-closed`; `--merged` with
nothing to check, and an unknown handle, are `not-found`; at `agent.git: none` nothing is written
(`git-not-allowed`). The commit message is `Check roadmap items of <spec>` (`Check a roadmap item
of <spec>` for one) and the text of each item. This is how a merged task's item is checked after
housekeeping has removed the workspace `jig spec done` needs.

## `jig spec drop <task-id>`

Closes the roadmap items that name an abandoned task. `jig task abandon` runs it for a task with a
`Spec:` line; a phase run's coordinator runs it in the epic checkout for an item a task branch could
not touch. The day, the reason and the move's target are read from the task's `state`
(`abandoned_at`, `abandoned_reason`, `moved_to`).

| Situation | Result |
|---|---|
| task not `abandoned` (nor `archived` from `abandoned`) | error: abandon it first |
| in the branch of a task whose state has `autopilot_phase` | exit 3: the coordinator closes the item after the merge |
| HEAD is the task's own branch (here or in its worktree): one it was started on, other than its base and `git.base_branch` | exit 3: run it in a checkout of the task's base |
| no `Spec:` line | `spec drop: <id> is not linked to a spec`, exit 0 |
| the spec is being removed by `spec remove --abandon-unstarted` | `nothing to rewrite`, exit 0; no branch is switched |
| spec with an open epic, HEAD is not the epic | exit 3: run it in a checkout of the epic |
| spec without an epic, task based on `git.base_branch`, HEAD neither that branch nor `spec/<spec-id>` | exit 3: run it on either |
| the same, HEAD is `git.base_branch` | as `spec resume`: a dirty tree is refused (error), then `spec/<spec-id>` is switched to (local or origin) or cut, `switched to spec/<spec-id>`; HEAD stays there. Nothing to close: no switch. A `spec/<spec-id>` that does not name the task while the default branch does: switched back, exit 3, naming the merge to make first |
| task based on another branch, HEAD is not it | exit 3: run it in a checkout of that branch |
| unchecked items name the task | each becomes `[x]` with the suffix after its last line, continuation lines included, written atomically; the lines are printed, then how the change lands (below) |
| every item naming it is checked | `already closed`, exit 0, file unchanged |
| no item names it | `nothing to rewrite`, exit 0 |
| spec or its `roadmap.md` not here | `nothing to rewrite`, exit 0 |
| two specs linked | error |

The suffix starts with a dash between spaces, where a wave entry's title ends, so a wave that names the
item still does. How the edit lands: on an epic, a commit there by whoever ran it, as a phase run's
checkmarks are. On `spec/<spec-id>`, a local commit of `roadmap.md` alone (`Close <task-id> in the
roadmap of <spec-id>`), then `jig spec ship <spec-id>` from that branch — except at git level `none`
(`spec ship`'s level), and when `roadmap.md` already held uncommitted changes or is not tracked yet;
then the edit stays in the tree of `spec/<spec-id>` and the line says so. The default branch's roadmap
is never edited.

## `jig spec link <spec-id> <task-id>`

Writes the `Spec:` line into a task that is already filed, under the first `# ` heading of its
`task.md` (at the top when it has none). The phase is read from the roadmap: the `## Phase <n>`
heading above the item that names the task.

| Situation | Result |
|---|---|
| one phase's items name the task | `spec link: <id> linked: Spec: …`, written atomically |
| already linked to this spec | `already linked`, exit 0, file unchanged |
| no item names it, or items in two phases | error: write the roadmap item first, in one phase |
| task started (`branch` in its state) | error: a started task ships where it was cut from |
| task `consolidated` or `abandoned`, linked to another spec, or to two | error |
| the roadmap has an `Issue:` line and the task's id does not start with that issue | error, naming the id to file it as; the task is never renamed (see `Issue:`, below) |
| spec, roadmap or task missing; task directory borrowed through a link | error |

## `jig spec remove <spec-id> [--dry-run] [--abandon-unstarted]`

Report lines, one per decision:

| Line | Meaning |
|---|---|
| `abandoned <id> (not started)` | with `--abandon-unstarted`: no `branch`, or `branch` without `base_commit`; done through `jig task abandon --reason "spec <spec-id> removed"`, before unlinking |
| `unlinked <id>` | an open linked task lost its `Spec:` lines for this spec; the rest of `task.md` is unchanged |
| `kept <id> (consolidated\|abandoned)` | closed tasks keep their line |
| `kept <id> (links to more than one spec)` | conflict, untouched |
| `not-here <id> (…)` | the roadmap names the id; no workspace in this checkout |
| `moved .ai/specs/<id> -> .ai/runtime/trash/<date>/spec-<id>` | `-2`, `-3` when taken |

Linked tasks are found through their own `Spec:` lines among this checkout's workspaces; a workspace
that is itself a link — one task borrowed on its own, the older shape — is skipped without a word.
When `.ai/workspace/tasks` itself is a link to another checkout's whole tasks directory, this
checkout owns none of the tasks under it, and says so once, to stderr, before any per-task line, in
place of them: `jig: warning: spec remove: this checkout borrows its task workspaces, so no task is
unlinked here; run it in the checkout that owns them`. `--dry-run` prints the same lines as
`would-abandon`, `would-unlink` and `would-move` and changes nothing. Git is not touched.

A copy of a spec directory in another project is a separate spec; nothing links the two.

## The `Epic:` line in `roadmap.md`

A spec released once, at the end, declares its epic branch (ADR-0040) with one whole line, written
after `Destination:`:

| Line | Meaning |
|---|---|
| none | tasks are cut from `git.base_branch` |
| `Epic: epic/<spec-id>` | open: `jig task start` cuts linked tasks from the branch |
| `Epic: epic/<spec-id> — finished` | written by earlier versions of jig (`—`, `-` or `--`); refused by `task start` and `spec epic` — a finished epic's spec is removed now |

Parsed by `jig_spec_epic` in `common.sh`. Two lines that disagree on the branch or its state are a
conflict: `task start` and `spec epic` refuse. Any branch name is read; a caller checks it with
`git check-ref-format --branch` before building a ref.

A `Release: patch|minor|major` line, written under the `Epic:` line by `jig spec epic <id> --release
<level>` when the epic is declared, records how far the epic's final pull request raises the version.
Every line starting with `Release:` is read: a value other than the three, or two lines that disagree,
is refused by `spec epic` and `spec ship`. No line means the level was not recorded; `--finish` prints
`release: <level>` or `release: not recorded`.

`jig spec list` shows, for an open epic: the usual progress and `(on <branch>)` when the checkout is
on the epic; `<branch> — progress is on the epic` elsewhere; `<branch> — branch missing` when neither
the local nor the origin ref exists. A legacy finished line shows the usual progress. `jig status` prints
`epic: <id> on <branch>, <n> commits behind <default>` or `epic: <id> on <branch>, branch missing`
for each open epic.

## The `Issue:` line in `roadmap.md`

A spec whose items all belong to one tracker card — one card per epic, not one per item — says so
with one whole line, written after `Destination:` (and after `Epic:` and `Release:` when present):

| Line | Meaning |
|---|---|
| none | each item has a card of its own: nothing here changes |
| `Issue: <issue>` | every task of this spec carries `<issue>` at the start of its id |

The value is one word and must be a whole issue by the project's `task.issue_pattern`
(`issueFromId(value) == value`). Two equal lines are one; two that disagree, a value that is not one
word, or a value the pattern does not read as a whole issue (including a project with no pattern) are
refused by every command that reads the line: `spec item file`, `spec link`, `task new --from` and
`spec ship`. A pattern awk cannot read refuses nothing: the line goes unchecked with a warning, as an
unreadable pattern files a task without an issue (adr-20261010-a-task-carries-its-tracker-issue). Every
line starting with `Issue:` is read, as for `Release:`, so prose in the roadmap must not start a line with
it. The line is read from the roadmap in the checkout the command runs in; for `spec item file`
that is the roadmap in Jig's own tree, the freshest one.

- `jig spec item file <spec> <item> --new <task>` files an id that starts with the issue as it is, and
  refuses one with no issue or another issue, naming the id to file it as (`sandbox-switch`: file it as
  `PROJ-12-sandbox-switch`). No id is renamed to fit (adr-20261010-a-task-carries-its-tracker-issue
  refused ids built from the issue).
- `--task <id>` and `jig spec link` link a task that exists: one whose id does not start with the issue
  is refused the same way.
- `jig task new <id> --from <file>` (or `-`) refuses an id without the issue when the brief links a spec
  of this checkout whose roadmap declares one, naming the id to use. A spec that is not in this checkout,
  or declares none, asks nothing.
- `jig spec ship` of an epic's final pull request names the issue in the commit's first line and the
  pull request's title, as `jig task ship` does, so the pull request that finishes the epic moves its card.

`jig task list --json` reports the issue as `spec.issue` (schemas/json.md), so a tracker hook can tell a
task of a shared card from one with a card of its own.

## Decisions that differ from the request

A decision of `spec.md` that departs from what was asked may open with `Differs from the request:`, as a `-` or `*`
list item in any section, in any case of letters, bold allowed. The item runs to a blank line, a heading (`#` and a blank) or the next
list item, a nested one included; its lines are joined by one space. As in Markdown, a line that opens with a number at
least as far in as the item's text starts a list only when the number is 1; any other number goes on with the item. The template's `<decision>` line is not one. The
marker is optional: a spec without it is finished as before, and no command asks for it.

`jig spec epic <id> --finish` prints the marked decisions under `Decisions that differ from the request:` and refuses,
removing nothing, while those on disk are not the ones the pull request's text would be taken from (git). `jig spec
ship` of the final pull request, and on the staging flow `jig task ship` of the finishing branch and `jig task promote`,
add under the same heading each marked decision the text does not hold yet as a line of its own. `spec ship` adds them
to the commit too while the removal is still to be committed. A pull request already open keeps its text, except one that `spec ship` or
`task ship` turns into a draft or out of one, whose text it replaces. A command that named them for a pull request that
kept its text then says `<command>: a pull request already open may keep its old text: check that it names them, and add
by hand what is missing`. They are not leftovers.

## Leftovers and closing a spec

A spec lives while it holds work not yet done (ADR-0035 as amended). Its leftovers are what removing it
would lose: every unchecked roadmap item, `fog:` included, and every entry of the "Open questions",
"Set aside" and "Assumptions left untested" sections of `spec.md`; the template's `<placeholder>` entries are not
leftovers. A human decides each one — moved to another spec or task, or dropped — before the spec goes.

When `jig spec done` leaves no planned item unchecked it prints `roadmap complete` and the command that
closes the spec. `jig spec close <spec-id> [--leftovers-handled]` closes a spec without an epic: it lists
the leftovers and refuses until `--leftovers-handled` confirms the decision, then moves the directory to
`.ai/runtime/trash/<date>/spec-<id>` without touching any task's `Spec:` line. The removal is committed
with the change that finished the spec. A spec with an `Epic:` line is refused: its epic closes it.

## `jig spec epic <spec-id> [--release patch|minor|major | --finish [--leftovers-handled] | --reopen]`

| Situation | Result |
|---|---|
| no `Epic:` line | the line is inserted after `Destination:` (error without one), with `Release: <level>` under it when `--release` is given; commit it and merge it into the default branch |
| `--release` with an `Epic:` line already there, or with `--finish`/`--reopen` | error |
| open line, branch exists locally or on origin (after a fetch) | `exists: <branch>`, exit 0 |
| open line, not yet on the freshest default branch's committed roadmap | error |
| open line, on the default branch | `created: <branch> at <sha>` — a local branch, no checkout; pushed by `jig spec ship` or by the human, by `agent.git` |
| legacy finished line | error |
| `--finish` | on the epic only, which must contain the freshest default branch; the leftover gate of `spec close`, then the spec directory is removed and the decisions that differ from the request are printed — committed with the version bump, carried to the default branch by the epic's final pull request |
| `--reopen` | spec absent, on the epic it declared: restores the directory from git — from `HEAD` while the removal is uncommitted, else from before the commit that deleted its roadmap — without touching the index |

The line printed after each step names the next one by `agent.git`: `jig spec ship <id>` where the
level lets the agent take it, the git command or pull request that is the human's where it does not.

## `jig spec ship <spec-id> [--message-file <file>] [--title <t>] [--body-file <file>]`

Carries spec work as far as `agent.git` allows (adr-20260922-spec-work-ships-by-the-agent-git-level),
through the git steps `jig task ship` uses. It never merges. At `none` it exits 3, changing nothing; an
invalid level, a detached `HEAD`, anything staged under `.ai/workspace/` or `.ai/runtime/`, and an
invalid `Release:` line are errors. The mode is read from the checkout and printed first:

| Mode | When | What it does |
|---|---|---|
| `declare` | the spec is here, and its open `Epic:` line is not on the freshest default branch (or it has none) | requires `--message-file`; everything staged must be under `.ai/specs/<id>/`; on the default branch it switches to a new `spec/<id>` first (error when that branch exists), on an `epic/*` branch it refuses; commits, pushes the branch, opens the pull request into the default branch |
| `epic` | the spec is here, its `Epic:` line is on the default branch or the checkout is on the epic, and the epic exists locally | refuses when anything is staged; pushes the epic (`push` and up), never forced |
| `final` | the spec is gone, and the checkout is on the epic its removed roadmap declared | requires `--message-file`, the freshest default branch in the epic, and the removal of `.ai/specs/<id>/` staged; commits, pushes the epic, opens the pull request into the default branch; names the removed roadmap's `Issue:` in the commit's first line and the title; adds the removed spec's decisions that differ from the request |

Each step prints what `task ship` prints — `committed <sha>` or `nothing staged; no commit`,
`pushed <branch>`, `pr <url>` or `pr <url> (already open)`, `no forge available; …` — and a level that
stops earlier ends in `stopped at …`. The title is the message's first line unless `--title`; the body
the rest of it unless `--body-file`.
