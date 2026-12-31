---
id: adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds
type: adr
status: accepted
date: 2026-12-18
domains:
  - context
  - task
paths:
  - next/ts/src/core/task/contextgate.ts
  - next/ts/src/core/context/diff.ts
  - next/ts/src/core/context/rules.ts
summary: Why status ready refuses while the documents the guard tracks for the task's own change, in its branch's checkout, are unacknowledged at any stage, and who is only warned.
reviewed_at: 2026-12-31
---
# `status ready` waits until the knowledge the task's own change binds has been acknowledged

## Context

On 2026-12-18 an agent in a project using Jig never read a convention bound to `tests/**`. At the implement stage it ran
`jig context resolve --files` with the files its plan named, all under `app/`; it then wrote tests the plan did not name,
and the convention surfaced only at verify, whose `resolve` takes the task's diff. The owner's reading: "Jig reads the
conventions only at verify".

What the code showed (task `implement-context-covers-the-diff`, its discovery):

- An explicit `--files` replaces the task's diff in `resolve`, `pending` and `guard` (`resolveSelectors`). `jig-implement` §1
  passed the planned files to `resolve` only; its `guard` already took the diff, but ran before the first edit, when the
  diff is empty, and again only "whenever the planned file list grows" — which tests outside the plan never make it do.
- Nothing checked the ledger after the edits. ADR-0015 made the guard a step of the skills, not a barrier; `status ready`
  and `task ship` never asked it.
- Since 1.3.0 the edit hook hands an agent the paths of a file's knowledge at its first edit
  (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session): delivery, opt-in, with no acknowledgement and no
  refusal.
- `status ready` is the one sign-off every task passes before it ships: `task ship` asks for it through the route
  evidence (adr-20261004-a-route-stage-is-proven-by-its-record).

## Decision

- **`status ready` refuses while the knowledge the change binds is unacknowledged.** After the red-first check and
  before the project's `hooks.ready`, `jig task set <id> status ready` asks what `jig context guard --task <id> --stage
  implement` tracks without `--files`: the globals, the documents the task's diff and domains require at `implement`, the
  linked ones. Each must have a line in the context ledger with its content's current hash. One definition of
  "acknowledged" serves the guard, `pending` and this check (`acknowledgements`, core/context/ledger.ts).
- **In the checkout that holds the task's branch** (`reviewDir`, as the review receipt reads it), whichever checkout
  `task set` runs in: the change, the documents and their hashes are that tree's. The change is what `touchedFiles` gives
  against the task's base — committed since the merge base, staged, unstaged, untracked — so `.ai/knowledge/` edits are
  part of it, as they are for the guard. A task never started is read in the checkout `task set` runs in. A branch
  checked out nowhere skips the check with a warning that says so.
- **An acknowledgement made at any stage counts.** The stage field stays the acknowledger's statement, not an actor
  record, as ADR-0015's amendment of 2026-11-06 decided, for the friction it named.
- **Who is refused.** A task filed with `context_guard: required` — written by `jig task new` from this version and
  refused by `task set` — at T1 to T4. A T0 task, a task with no class and a task filed before the key are told the same
  list as a warning and pass. Depth, the hotfix route, autopilot and a delegated helper change nothing: the ledger is the
  task's, whoever writes it. Who is refused is decided before the knowledge is resolved: when it cannot be (a
  `requires:` naming no active document, a stub whose source is gone), a task that is only warned is warned so and passes,
  and a refused task meets the resolver's own error, as the guard does.
- **The refusal says what to do**: each document with why it is required, `; changed since it was acknowledged` for a
  stale one, the `acknowledge` command, and the `guard` command and checkout that reproduce the list.
- **The mechanism is shared, the policy is not.** `diffAcknowledgements` (core/context/diff.ts) returns each tracked
  document of the change with its acknowledgement and the stage it was made at; `contextGate` (core/task/contextgate.ts)
  is the `status ready` policy. A check of the review receipt against the reviewer's reading (task
  `receipt-needs-review-guard`) is meant to call the same function at `review` and decide its own policy, the stage of each
  acknowledgement included.
- **The skills.** `jig-implement` §1 runs the guard with the planned files, as `resolve`; §5 runs it without `--files`
  over the whole change before handing over. `jig-verify` names the `context:` refusal.
- **Not done**: no union of an explicit `--files` with the diff. The check and the skill close the gap without changing
  what a selector means, and a union would undo the allowlist a reviewer narrows the review's list with
  (`jig-review/references/change-scope.md`).

This amends ADR-0015 (the guard stays a step of the stages, and `status ready` now refuses on the same tracking).

## Alternatives

- **Only documents bound to the diff by `paths:`** (no globals, no `load: stage`, no linked ones): less to read, but a
  second meaning of "required" beside the guard's, which the refusal could not name a command for.
- **The receipt's view of the change** (without `.ai/knowledge/` and `.ai/specs/`): right for a receipt, which
  consolidation must not stale; at `ready` knowledge edits are part of the change, and the guard sees them.
- **A refusal or an acknowledgement from the edit hook**: it is opt-in, silent without a session id, knows no task, and
  hands paths only; an acknowledgement nobody made would be a claim of reading nobody read.
- **The check at `task ship` instead**: ship already needs `ready`; a refusal after verify comes after the agent said done.
- **Only acknowledgements made at `implement`**: the friction ADR-0015's amendment of 2026-11-06 weighed and left to a
  person; the owner took "any stage" at this task's gate.
- **A separate check in the receipt with no shared function**: two counts of "unacknowledged" that drift apart.
- **The union of `--files` and the diff**: offered at the gate and declined (above).

## Consequences

- A task reaches `ready` only after an acknowledgement of what its whole change binds, globals included; a T0 task hears
  it as a warning. The acknowledgement is still a claim of reading, not proof of it (ADR-0015): the check makes the claim
  necessary, not true.
- One more resolution per `status ready`: the cache is keyed by the files and the stage, so the first check after an edit
  recomputes the required set.
- The check is a snapshot at the sign-off: a file changed after `ready` (a fix for a red CI before ship) is not checked
  again, since ship reads only the status — as with red first and the route evidence.
- Tasks filed before this version are warned, not refused.
- Undoing it: remove the call in `signoffGates`; `context_guard: required` in task states is then read by nothing.

## Amendment (2026-12-31): the review receipt warns, it does not refuse

The check this record left to the task `receipt-needs-review-guard` is a warning. At `review` and `architecture-review`
`jig context guard` lists the rule documents of the task's whole change (`RULES.md`, the bound documents of type `rule`
or `convention`, at `architecture-review` also `ARCHITECTURE.md`) that have no current acknowledgement made at one of
those two stages, and `jig task receipt --stage` warns with the same list after it has written the receipt
(`core/context/rules.ts`, over `diffSelectors` and `acknowledgements`). No exit code, state key or format changes, and a
list that cannot be made is one line on stderr. The record is written by the reader it binds, which
`convention-required-records` calls weak, so it is not required: the machine only computes what is still unread.
Refusing is left to a person (ADR-0015).
