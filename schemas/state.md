# Task state file

`.ai/workspace/tasks/<task-id>/state`, flat `key: value` lines, one per key, no nesting.
Reference: ADR-0005, ADR-0008. Written only through `jig task`.

This file, the findings ledger and the documents are written whole (temp file then `mv`) under an operating system
lock on the task's `.write.lock`: the file is read again, changed and replaced, so two commands at once lose neither
write. The journals (`autopilot`, `loops`, `red-first`, `stages`, `gate-answers`, `land-asked`) are appended to, with
no lock. A command that has done nothing yet and finds the lock held for 2 seconds is refused `write-busy`; any other
writes all the same and warns, as it does where the file cannot be locked
(adr-20270101-a-task-file-is-changed-under-an-operating-system-lock).

A value is read with the blanks after the colon taken off, so a value that starts with a blank would not come back
as written. No writer lets that happen: `writeTaskState` (`core/storage/state.ts`) refuses such a value
(`invalid-value`), and `stateSet` (`core/task/write.ts`), which `jig task set`, `pause`, `abandon` and `start`
write through, leaves the leading blanks out. A `--reason` loses them as it is read, so a reason of blanks only is
an empty one. Both use the blank class the
reader uses (space, tab, vertical tab, form feed, carriage return).

| Key | Writer | Values |
|---|---|---|
| `task_id` | `jig task new` | `^[A-Za-z0-9][A-Za-z0-9._-]*$` (no leading dot, so `.`, `..` and hidden names are impossible); every `jig task` subcommand validates the id before touching the filesystem |
| `issue` | `jig task new` | the tracker issue the task id starts with, read by the project's `task.issue_pattern` (`PROJ-12`, `123`). Absent when the key is unset, when the id does not start with an issue, or on a task filed before the key was. Shown by `jig task list` and `jig status` (`issue=…`); `jig task ship` names it in the commit's first line and the pull request title. `task set` refuses it: it is read from the id, and only there (adr-20261010-a-task-carries-its-tracker-issue). An item of a spec whose roadmap has an `Issue:` line carries that issue in its id (schemas/spec.md) |
| `branch` | `jig task start` | the branch the task was started on. **Absent means the task has not been started** — it is listed as `not-started` and never becomes a `task current` candidate. Present *without* `base_commit` means an older `task new` recorded the checkout's branch at filing; `task start` treats such a task as unstarted and rewrites both keys |
| `base_commit` | `jig task start` | 40-hex commit the task's branch forked from, resolved when work began rather than when the task was filed. Absent while the task is unstarted, and in workspaces predating the field. Housekeeping treats an absent fork point as "ask the old question", so such a task is also without the protection the field provides |
| `branch_adopted` | `jig task start --on-branch` | UTC time the task took a branch that already existed (the open pull request of a review round) instead of cutting its own. `base_commit` is then the branch's tip when it was taken, and the task's change is measured from it. While the task is live its branch is never deleted by housekeeping, `jig task current` prefers it to other tasks on the branch, `finishingTask` passes it over, and `jig task ship` only sends to the pull request that is open from the branch: it opens none where a forge answers, takes no staging redirect, and leaves to the human the merge of an epic's pull request and, on the staging flow, of any into the staging or the base branch. `task set` refuses it |
| `base_branch` | `jig task start` | the branch the task was cut from and has to land on: `git.base_branch`, or the open epic of the spec the task links to (ADR-0039, ADR-0040). A task started with `--finish-epic` is cut from that epic and has `git.base_branch` here (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task). Checked with `git check-ref-format --branch` before it is written. Absent while the task is unstarted and in workspaces predating the field; every reader then uses `git.base_branch` (`jig_task_base`). For a task that took a branch (`branch_adopted`) it is the base of the branch's pull request, and `jig task ship` corrects it, together with `pr_into`, when the forge names another |
| `executor_implement_runtime`, `executor_review_runtime` | `jig task set` before start; `jig task start` snapshots | optional `claude` or `codex` choice for this task; each overrides the matching `executor.*_runtime` value in the clone's local config. `inherit` removes the key before start. Start writes the effective value, including an empty value, so later local changes cannot redirect the stage |
| `executor_implement_model`, `executor_review_model` | `jig task set` before start; `jig task start` snapshots | optional opaque nonempty model name for this task; each overrides the matching `executor.*_model` local value. It has no effect without a selected external runtime. `inherit` removes the key before start. Start writes the effective value |
| `executor_implement_runtime_source`, `executor_review_runtime_source`, `executor_implement_model_source`, `executor_review_model_source` | `jig task start` | `task`, `local config`, or `default`: provenance of the effective snapshot. `default` marks an empty frozen choice; no later local value is inherited. `task set` refuses these derived keys |
| `class` | skill via `jig task set` | `T0` … `T4`. A lower class than the current one needs `--reason <text>` and writes the two `class_lowered_*` keys below |
| `class_lowered_from` | `jig task set <id> class <Tn> --reason` | the highest class the task was lowered from; removed when the class is raised back to it or above. Shown by `jig task route`, `jig status` (`lowered=Tn`), the status page and the autopilot report. `task set` refuses it (adr-20261004-a-route-stage-is-proven-by-its-record) |
| `class_lowered_reason` | same | the one-line reason given with the latest lowering. `task set` refuses it |
| `out_of_order_over` | `jig task start <id> --out-of-order --reason` | `task:<id>` of the task the queue's advice put first when this one was started ahead of it; written only when one was. Shown by `jig status` (`out_of_order=task:<id>` and a line under the task), the status page and the `started-out-of-order` kind of `jig status --json` while the task is live. `task set` refuses it |
| `out_of_order_reason` | same | the one-line reason given with that start. `task set` refuses it |
| `route_evidence` | `jig task new` | `required`: the task was filed under the route-evidence check, so `status ready`, `knowledge_consolidated true` and `task ship` refuse while a stage of its route left no record. Absent on a task filed before the check: the same list is printed as a warning and the gate passes. `task set` refuses it (adr-20261004-a-route-stage-is-proven-by-its-record) |
| `red_first` | `jig task new` | `required`: the task was filed under the red-first check, so `status ready` refuses a T2, T3 or T4 task while a risk test (a file of its own change that its "What can break" table names in backticks) was never seen red and is not skipped. Absent on a task filed before the check: the same words are printed as a warning and the gate passes. A T1 task is only warned and T0 hears nothing. A T2, T3 or T4 task with this key whose documents hold no such table, or one that names in backticks no file of the change or the checkout, passes with a warning that says how to write it; any other task without a table hears nothing. A task at `route_depth: hotfix` is not asked for the red: `status ready` instead refuses it at T0, T1 or T2 alike, whether or not it carries this key, until a file its table names in backticks exists in its checkout and has a `green` row marked `alone` on its current blob (the `red-first` file below). `task set` refuses it (adr-20261216-a-risk-test-is-seen-red-before-it-passes, adr-20261217-an-urgent-fix-runs-the-hotfix-route) |
| `context_guard` | `jig task new` | `required`: the task was filed under the context check, so `status ready` refuses a T1, T2, T3 or T4 task while a document that `jig context guard --task <id> --stage implement` tracks for the task's own change — read in the checkout that holds its branch — has no acknowledgement in the context ledger, or one made before its content changed; an acknowledgement made at any stage counts. Absent on a task filed before the check: the same list is printed as a warning and the gate passes; a T0 task is only warned too. A branch checked out nowhere skips the check with a warning. `task set` refuses it (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds) |
| `status` | skills via `jig task set` | `active`, `ready`, `consolidated`, `abandoned` (written by `jig task abandon`, or via `jig task set` for a task with no `Spec:` line), and `archived` (never via `jig task set`: only `jig task archive` and housekeeping write it, and `task set` refuses to change the status of an archived task; `jig task unarchive` returns it). `consolidated` means the task is **closed**: written by `jig-consolidate` after the task's change has landed, or at the end of the route for a task whose landing cannot be observed — no `branch`, or `branch` equal to the base branch (ADR-0030) |
| `abandoned_at` | `jig task abandon` | `YYYY-MM-DD`: the day the task was last abandoned. Removed, with the two keys below, when the task leaves `abandoned` for `active` or `ready`; kept through an archive. `task set` refuses it (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows) |
| `abandoned_reason` | `jig task abandon --reason` | the one-line reason; required for a task with a `Spec:` line. `jig spec drop` writes it into the roadmap item. `task set` refuses it |
| `moved_to` | `jig task abandon --moved-to` | where the work went: `<repo>#<task-id>` or `<repo>#spec/<spec-id>`, the grammar of a `Linked:` line (`jig_task_ref`). Removed by an abandon without `--moved-to`. `task set` refuses it |
| `archived_at` | `jig task archive`, housekeeping | `YYYY-MM-DD`: the day the task was archived. Present only while `status` is `archived`. `task set` refuses it (adr-20261027-a-task-nobody-finished-is-archived-not-purged) |
| `archived_reason` | same | `abandoned` (housekeeping, older than `housekeeping.abandoned_ttl`), `stale` (housekeeping, untouched longer than `housekeeping.stale_after`) `manual` (`jig task archive`) or `absorbed` (`jig task merge`, whole; see `absorbed_into`). `task set` refuses it |
| `absorbed_into` | `jig task merge` | the receiving task's id. Present on a task absorbed whole (archived with reason `absorbed`); `jig task unarchive` removes it. `task set` refuses it |
| `absorbs` | same | comma list of the tasks this one absorbed whole. Kept after an `unarchive` of one of them, as history. `task set` refuses it |
| `absorbs_partly` | same | comma list of the tasks this one takes part of. `task set` refuses it |
| `partly_in` | same | comma list of the tasks that take part of this one; the task itself stays live. `task set` refuses it |
| `archived_from` | same | the status the task had before, `active`, `ready` or `abandoned`; `jig task unarchive` returns it. `task set` refuses it |
| `knowledge_consolidated` | `jig-consolidate` skill via `jig task set` | `true`, `false`. `true` means the knowledge decision is recorded — `NO_DURABLE_KNOWLEDGE` included — at the end of every route, before the commit (ADR-0030) |
| `autopilot` | `jig task autopilot` | `on`, `stopped`, `done`; absent when the task never ran on autopilot. `handover` turns `stopped` into `done`. `task set` refuses it (adr-20260921-autopilot-runs-a-task-to-its-stops) |
| `autopilot_handover` | `jig task autopilot <id> handover --by human --answer <text>` | UTC ISO time a person took the stopped run over. Never cleared: `start` refuses while it is set, so a handed-over task never gets a fresh run and fresh repairs. `jig status` prints `autopilot=handed-over`. `task set` refuses it (adr-20261108-a-person-takes-over-a-stopped-run) |
| `autopilot_answered` | `jig task autopilot <id> answer --answer <text> [--by human]` | UTC ISO time a person answered a stopped run without resuming it; the run stays `stopped` and holds no slot until something resumes it. Cleared by `resume` (which then takes the answer from the journal's last `answer` line) and by `handover`. `jig status` prints `autopilot=answered`. `task set` refuses it (adr-20261114-a-waiting-run-holds-no-slot) |
| `autopilot_repairs` | `jig task autopilot` | repairs used in the current run, `0`–`2`; `repair` refuses a third with exit 3 and sets `autopilot: stopped`; attended `resume` resets it to `0`; an exceptional unattended resume on a direct human answer preserves it and refuses when it is already `2`. `task set` refuses it |
| `autopilot_mode` | `jig task autopilot <id> start` | `attended` or `unattended`, read once from `autopilot.unattended` when the run starts and kept through `resume`, so changing the key mid-run changes nothing; `approve`, `decide` and `task gate --by agent` require `unattended`. Absent for a run started before modes existed, read as `attended`. `task set` refuses it (adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci) |
| `autopilot_phase` | `jig task autopilot <id> start --phase` | `<spec-id>/<n>`: this run is one task of that roadmap phase's run, started by a coordinator who owns the spec and ships the task itself. `jig spec done` refuses in the task's own branch, and the status page sends the person to the coordinator's session instead of this task's. Absent for every other run, and never cleared — it is what the run was. `task set` refuses it (adr-20260922-a-phase-run-is-coordinated) |
| `gate` | `jig task gate <id> approved\|answered` | `approved`, or `answered` when a person answered the design instead of approving it (`jig task gate <id> answered --answer <text>`, adr-20261119-a-gate-takes-an-answer); absent until either. An answer is not an approval: while `gate_design` is the current design the gate reads `answered`, after a rewrite `waiting` again. The decision in words stays in `task.md` (ADR-0031); this key is what the scripts and the status page can read. `task set` refuses it (adr-20260924-the-status-page-keeps-the-readers-place) |
| `gate_design` | `jig task gate` | the hash of the approved (or answered) design — the same value a review receipt's `design` pins (`design.md`, and for T4 `spec.md` and `alternatives.md`). A different current hash means the design changed after its approval. `task set` refuses it |
| `gate_by` | `jig task gate` | `human` (always, for `answered`), or `agent` for the self-approval of an unattended run (`--by agent`, refused unless the task's autopilot run is `on` and `unattended`). Absent on an approval recorded before it existed, read as `human`. `task set` refuses it (adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci) |
| `share` | `jig task start <id> --worktree --share <dir>`, `jig task bootstrap <id> --share <dir>` | comma-separated directories of the owning checkout this task's worktree shares besides `worktree.share`, without trailing slashes; only ever grows. Every bootstrap mirrors them and tells `worktree.setup` through `JIG_SHARED`. `task set` refuses it (adr-20261026-a-worktree-is-finished-by-the-projects-command) |
| `setup` | `jig task start --worktree`, `jig task bootstrap` | the outcome of the project's `worktree.setup` in the task's worktree: `ok`, `failed (exit <n>)` or `timed out (<duration>)`; absent when the project has none or no bootstrap ran it. A failure is shown by `jig status` (`setup=…`) and `jig task route` until a bootstrap succeeds. `task set` refuses it |
| `notes_through` | `jig task set` | the full sha of the default branch's commit a release's notes describe, recorded by the notes task once its notes cover everything up to it. `jig task ship` adds it to the commit as a `Release-Notes-Through:` trailer, and refuses a change that raises the version while the base has commits after it (adr-20261112-release-notes-name-the-commit-they-describe). `task set` refuses a value that is not a commit here |
| `pr_url` | `jig task ship`; `jig task set <id> status consolidated` | the `https://` address of the pull request `ship` opened or found open. The close rewrites it (and `pr_into`) only to adopt a pull request from the same branch that was merged into the base or the staging branch after the recorded one, found closed, was opened. A fact about what `ship` did, not a merge state: whether it was merged is still derived by housekeeping every run (ADR-0005). `task set` refuses it |
| `pr_into` | `jig task ship`; `jig task start --on-branch` (when the pull request's base is known); `jig task set <id> status consolidated` (with `pr_url`, as above) | the branch the pull request in `pr_url` goes into: the staging branch, or the base for a task that changes the flow itself. Read by the git level (`agent.git_staging` answers only for a pull request into the staging branch) and by `jig task land`, which refuses one into another branch. Empty for a task shipped before it was recorded. `task set` refuses it (adr-20261114-landing-on-staging-has-its-own-git-level) |
| `shipped_head` | `jig task ship` | the full sha of the commit the ship left at the head of the task's branch once its gates passed and the change was committed (not a `--draft`); a repeated ship rewrites it. What `jig spec epic --finish` and `jig spec ship` read to tell which commits of an epic came by an item's own route (adr-20261216-an-epic-is-finished-only-over-reviewed-work). Absent for a task shipped before it was recorded. `task set` refuses it |
| `finishes_epic` | `jig task start --finish-epic` | the epic branch (`epic/<spec>`) the task finishes: the task of the spec that holds the review of the whole epic, cut from the epic with the base branch as its base. On the direct flow `jig task ship` refuses it and `jig spec ship` ships the epic from the task's branch; on the staging flow the task ships as any task does. `task set` refuses it |
| `promote_url` | `jig task promote` | the `https://` address of the pull request into the base branch that "prepare for prod" opened or found open, in a project on the staging flow; written only where the task has a workspace (a CI runner has none). `pr_url` stays the address of the pull request into the staging branch. A fact about what the command did, not a merge state (ADR-0005). `task set` refuses it (adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone) |
| `park_resumed_at` | `jig task resume`; removed by `jig task ship` / `park` | UTC ISO time a person took a task parked at the staging branch back for a fix (written with `status: active`, in one write). While it is set the task is not parked, through the fix's own verify (`ready` again); the next `jig task ship` into the staging branch that is not a draft removes it at every `agent.git` level — after the push, or, at `none` and `commit`, before it hands the commit or the push to the person — and the task is parked again once git or the forge gives a reason. `jig task park` removes it too, for a fix that reached the staging branch without a ship. It records only that the task was taken back: why a task waits is never stored. `task set` refuses it (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status) |
| `triage_task` | `jig task ship` | the id of the triage task (`<id>-findings`) this task's open P2/P3 were handed to when a ship opened its pull request. Read by a repeated ship, which files no second one, by `jig task findings` (`handed to …`) and by the autopilot's `end` message. The ledger keeps the findings `open`: the review's receipt pins it. `task set` refuses it (adr-20261029-a-ship-hands-open-findings-to-one-triage-task) |
| `triage_of` | `jig task ship` | on a triage task, the id of the task whose open P2/P3 it holds. A task at `<id>-findings` without it is somebody else's, and a ship leaves it alone. While the triage task has no class and no branch, it has no route: `jig task set <id>-findings status consolidated` closes it and writes `knowledge_consolidated: true` with the close. `task set` refuses it |
| `route_depth` | `jig task new --lean` or `--hotfix`, or `jig task set` | `full`, `lean` or `hotfix`: how much of its class's route this task runs. `hotfix` is only a task's own choice (`jig task new --hotfix`), stops at T0–T2 (a T3/T4 task reads it as `full`), is never set on a task that has started, and is the one depth the route gates read: it drops the plan and the review of a T2 and asks a bug test instead of a red first (adr-20261217-an-urgent-fix-runs-the-hotfix-route). Absent means the person's `route.depth` answers (`full` or `lean`, default `full`); an invalid value reads as `full`. `jig task route <id>` prints the route at this depth, and `jig status` marks a lean or hotfix task `depth=lean` or `depth=hotfix`. No gate reads `lean` (adr-20261002-route-depth-is-a-personal-choice) |
| `domains` | skill via `jig task set` | comma-separated tags `^[a-z0-9-]+(,[a-z0-9-]+)*$`; used by `jig context` |
| `paused` | `jig task pause` / `resume` | `true`; the line is removed on resume, so an absent key means false. A paused task holds no checkout but the worktree Jig made for it: another may start where its branch is checked out (adr-20261227-a-pause-frees-the-checkout) |
| `paused_at` | `jig task pause` | `YYYY-MM-DD` |
| `paused_reason` | `jig task pause --reason`; for a pause request honoured at a stage boundary (`jig task pause --if-requested`, `jig task autopilot <id> stage`) `pause requested at <time>[: <reason>]` | one line of free text, optional |
| `paused_stash` | `jig task pause --stash` | stash commit SHA; the SHA, never the `stash@{n}` index, which shifts. Removed on resume with `paused`, so a later pause never brings it back, and by any new pause that finds one left by an older Jig; the entry itself stays in `git stash list` |
| `paused_stash_applied` | `jig task resume` | the `paused_stash` SHA, written when the resume's `git stash apply` merged the stash with conflicts, or stopped part way after writing some of it (an untracked file of the stash that now exists): the stash is in the tree, the task stays paused. The next resume with this value does not apply the stash again; it refuses while unmerged paths remain and otherwise ends the pause, removing this line with `paused` |
| `created_at` | `jig task new` | `YYYY-MM-DD` |
| `updated_at` | every `jig task set` | `YYYY-MM-DD` |

`jig task show` prints this file, then three derived lines that are not keys of it:
`gate_state: <waiting|answered|changed|approved>`, for a T3/T4 task with a design, where the gate
stands now (the `gate` key stays `answered` after the design is rewritten, when the state is
`waiting` again), `gate_answer: <utc> <text>`, the last line of `gate-answers`, when there is one
(adr-20261119-a-gate-takes-an-answer), and `land_asked: <utc> <text>`, the last line of `land-asked`,
when there is one.

`jig task set` accepts only `class`, `status`, `knowledge_consolidated`, `domains`,
`route_depth` and the four `executor_*` keys above, and validates the value; every other key is refused, the `paused*` keys included:
they are written only by `jig task pause`, `jig task resume` and, for a pause request, `jig task
autopilot <id> stage` (ADR-0012; adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary).
Two values are refused on top of validation, to keep the order of ADR-0030: `status
consolidated` while `knowledge_consolidated` is not `true`, and `knowledge_consolidated
false` on a task whose status is `consolidated`.

`status ready`, `knowledge_consolidated true` and `task ship` also refuse, after the findings and
the receipt, while a stage of the class's full route (`_task_route_stages`; the depth is not read) left no record:
`design.md`, and for T4 `spec.md` and `alternatives.md`; a gate approval matching the current
design (T3/T4); a receipt whose `stages` include `review` (T2, T4) or `architecture-review` (T3);
and, for the last two, `status` `ready` or `consolidated` (verify). An unclassified task has no
route and is refused. Only a task with `route_evidence: required` is refused; any other is warned
(adr-20261004-a-route-stage-is-proven-by-its-record).

Pause is orthogonal to `status`: a task paused while `ready` resumes as `ready`. A task
is a candidate for `jig task current` when its `branch` matches the checkout, its status
is `active` or `ready`, `paused` is absent, and it is not parked at the staging branch.

Parked is not written here: it is derived from git and the forge cache on every read, and only
a `ready` task without `park_resumed_at` can be parked. `jig task resume` of a parked task that is
not paused writes `status: active` and `park_resumed_at`; verify writes `ready` again before the
fix ships, and the next `jig task ship` into the staging branch removes `park_resumed_at` at any
`agent.git` level. `jig task park` removes it when the fix got there without a ship: only from a
`ready` task that would then be parked for `signal`
(adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).

Remote merge state (`merged`, `open`, `closed`, `unknown`) is never written here; it is
derived by housekeeping on each run.

Every write through `jig task` — this file, the autopilot journal, the findings ledger, the
receipt — redraws the status page at the end of the command, once the page exists
(`jig_status_page_touch`, adr-20260924-the-status-page-keeps-the-readers-place).

`jig task list` shows only live tasks (`active`, `ready`, paused included) unless
`--all` or `--status <s>` is given; `consolidated`, `abandoned` and `archived` accumulate on a
long-lived branch and would otherwise crowd out the work in flight. `jig task list` and `jig status`
say how many are archived: `archived: N (jig task list --status archived)`.

## Workspace files

| File | Created by | Purpose |
|---|---|---|
| `state` | `jig task new` | this file |
| `task.md` | `jig task new`, from `templates/task.md` or from `--from <file>` | goal, scope, notes; context also lists existing known artifacts. A `Sweep: deferred findings` line, on its own, makes the task a findings sweep: housekeeping writes it when it files one, `task new --from` carries it over, and its `## Findings` section lists one `- <task> <F-id> <severity> <where> — <summary>` line per finding, read when the task is closed (adr-20261231-housekeeping-files-the-findings-sweep) |
| `.write.lock` | the first write under the lock | empty; the operating system's lock on it is the task's write lock, freed when its process ends. Never delete it: a process that held the deleted file and one that made a new one would not see each other |
| `findings` | `jig task finding add` | the review findings ledger: one tab-separated line per finding — `F<n>`, severity `P0`–`P3`, status `open`/`fixed`/`closed`/`dismissed`/`deferred`, where (`path[:line]` or `-`), summary, date of the last change, reason (required for `dismissed`, optional for `deferred`, the reopen reason of a resolved P0/P1 set `open`, empty otherwise), finder and round. The finder (field 8) is who found the finding: `review`, `verify`, `ci`, `pull-request` or `after-merge`, given with `finding add --found-by` or, without it, taken from the autopilot stage the task is in when the finding is added (`review`, `architecture-review` and `independent-review` give `review`, `verify` gives `verify`, any other stage, or a run that has ended or was handed over, gives nothing); empty means nobody said. The round (field 9) is how many review stages the task's last autopilot run had entered when the finding was added (`0` before the first), whatever the finder; empty when the task had no run. A line of seven fields was written before Jig kept these two, and reads as not recorded; rewrites keep both fields. Changed only by `jig task finding add\|set` and by `jig task ship` (and `jig spec ship` for an epic's finishing task), which sets each P2 or P3 still `open` to `deferred`; written atomically. A P0 or P1 in `open` or `fixed` refuses `status ready`, `knowledge_consolidated true` and `task ship` (adr-20260921-review-findings-block-completion); a P2 or P3 refuses nothing, and only a P2 or P3 may be `deferred` (adr-20261217-only-p0-and-p1-block-a-ship) |
| `receipt` | `jig task receipt <id> --stage review\|architecture-review` | what the last review saw, flat `key: value`: `stage`, `stages` (every stage a receipt of this task was written for, comma-separated, carried over by each rewrite; a receipt without it counts its `stage`), `reviewed_at` (the day the receipt was last written, a re-sign included; the moment of the review is `signed_at`), `tree` (git tree id of the working tree without `.ai/knowledge/` and `.ai/specs/`, built in a temporary index; informational), `diff` (hash of the task's own change against the merge base with its base branch, by content, same exclusions), `context` (hash of the knowledge `jig context` resolves for that change, without the task's own knowledge edits), `base_commit`, `head`, `merge_base` (commit the `diff` was measured from; read by `jig task receipt --since-review`, never compared by the gates), `design` (hash of `design.md`; for T4 also `spec.md`, `alternatives.md`), `findings` (hash of the ledger), `review_session` (`claude-code <id>` from `CLAUDE_CODE_SESSION_ID` at signing, `-` when the runtime gave none) and `signed_at` (UTC, seconds); neither is compared by the gates, and the author's re-sign over a fix (`--fixes`, `--evidence`) carries both over from the receipt it replaces and adds `fixes` (the finding ids, `P3 named in the review` for the bare `--evidence`, or `pull-request` for the small fixes a colleague asked for on the pull request, then with `pull_request`, the task's `pr_url`) and `evidence` (what ran green), read by no gate; then one `context_doc: <path> <content hash>` line per document `context` hashed (its content stored as a blob; read by `--since-review` to tell a global document moving from the resolved set moving, never compared by the gates, adr-20261029-a-global-knowledge-edit-narrows-a-re-review); `-` for an absent file. Rewritten by each re-review. When `diff`, `context`, `design` or `findings` no longer match (a receipt without `diff` is compared by `tree`), or a T4 task has none, `status ready`, `knowledge_consolidated true` and `task ship` refuse (adr-20260921-review-receipt-pins-what-was-reviewed, amended by adr-20261003-receipt-pins-what-the-review-read). A current receipt is also refused with `review is the author's: …` when the transcripts of its `review_session` show it was signed where the task's change was written (main thread or subagent; read lazily at the gates, never at signing); unknown (no session, no transcripts, no transcript holding the signing, a writing subagent whose parent cannot be found) passes, and so is a task whose `executor_review_runtime` is a runtime other than `claude` (the review runs in that runtime's own process, entered by the coordinator) |
| `gate-answers` | `jig task gate <id> answered` | the answers a person gave at the task's gate, appended, never rewritten: one tab-separated line each — UTC time, the hash of the design answered, `human`, the answer (one line, no tab). The last line is `gate.answer` in `jig task list --json` and on the gate's attention items (adr-20261119-a-gate-takes-an-answer) |
| `land-asked` | `jig task land <id> --asked <words>` | the landings on the staging branch the person asked the agent for, appended, never rewritten or removed by a landing: one tab-separated line each — UTC time, the commit of the task's branch, `land` (written right before the landing) or `resolved` (right before a conflict's resolution is committed), the person's words (one line, no tab). A trace, not a permission: at git level `pr` every landing needs its own `--asked`, and only `jig task show` reads the file (adr-20261225-the-agent-lands-below-merge-at-the-persons-word) |
| `land-agreed` | `jig task land <id> --resolved --asked <words>` | one line: the hash of the change to the staging branch the person agreed to send, kept until the landing ends or `--abort`. At git level `pr` a merge whose conflicts git resolved from memory goes out without a new question only when it makes that change (adr-20261225-the-agent-lands-below-merge-at-the-persons-word) |
| `waivers` | `jig task waive` | the gate hooks a person set aside for this task: one tab-separated line per gate and hook path — gate (`ready`, `consolidate`, `ship`), the path as `hooks.<gate>` names it, date, reason. Changed only by `jig task waive` (`--withdraw` removes a line), written atomically. The gate of that name shows the hook's refusal as a warning instead; `jig status`, the task's JSON (`waivers`) and the commit and pull request of `jig task ship` name each one (adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task) |
| `autopilot` | `jig task autopilot <id> start` | the run's journal: one tab-separated line per event — UTC time, `start`/`runner`/`stage`/`repair`/`stop`/`answer`/`resume`/`approve`/`decide`/`pickup`/`lower`/`handover`/`stuck`/`end`, a one-line text (`start` carries the mode; `runner` is written by `start --runner subagent|session` right after the `start` line, where the coordinator of a set ran the task, and by nothing else; `pickup` is what the run left undone and the coordinator of the set finished itself (`jig task autopilot <id> pickup --reason`), printed by `report` as "Finished by the coordinator", a journal line only, no state key; neither is a point of the run, so stage times ignore both; `approve` and `decide` are what an unattended run did instead of stopping, printed by `report` as the "Approved by the agent, not a human" and "Decided without you" blocks; `resume` carries the human's answer, required, and printed as "Resumed on an answer"; an exceptional unattended resume requires `--by human` and prefixes the journal text with `human:`; `lower` is a class lowered during the run; `handover` carries the person's words with a `human:` prefix, printed as "Taken over by a person"; `stuck` is what Jig noticed of a run going in circles (the words of a repair signal, or a repeated refusal), printed as "Going in circles, noticed by Jig" — Jig's advice, never a decision of the agent; `end` carries its optional `--reason`, how the run ended). Read back by `jig task autopilot <id> report` and, as data, by `_task_autopilot_facts` for the status page |
| `stages` | `jig context resolve --task <id> --stage <stage>`, and `jig task ship` (not `--draft`) after its commit | the stage marks of a task with no autopilot run, or one a person took over: one tab-separated line each — UTC time, `stage` or `end`, the stage (empty for `end`). Appended to; read by `jig metrics`, `jig monitor` and `jig task list --json` (adr-20261216-task-metrics-are-captured-at-stage-ends) |
| `change` | `jig task ship`, `jig task autopilot <id> end` | one line, `<commits> <files> <added> <deleted>`: the size of the task's change (`base_commit..<branch>`, `--no-renames`) taken by `jig task ship` once the work is merged (before the branch is let go) and, when no file is there yet, at the end of the run, for `jig metrics` once the branch is gone. Replaced atomically; absent when the branch or the fork point was not there |
| `loops` | `jig task autopilot <id> repair`, and the CLI after a refused `jig task ship\|set\|gate\|receipt\|finding\|land\|artifact` (not a question: `receipt --check`, `receipt --since-review`, `artifact read`) or a red `jig verify` | Jig's record of an autopilot run's repeated steps, written only while the task's `autopilot` is `on`: one tab-separated line per event — UTC time, kind, signature, change, text. `refusal`: signature `task <verb>: <code>: <first line of the message, digit runs as #, white space collapsed, at most 200 characters>`, change the hash of the task's own change (`-` when unknown), text the first line as printed. `review-refusal`: the same fields for a refused `finding …` or `receipt … --stage` (no `--fixes`, no `--evidence`) while the run's last stage mark is a review stage; counted apart, the second identical one and later print the command's form (one `stuck` journal line), none stops the run. `red`: signature the sorted `<profile>: <check>: fail\|incomplete` and `FAIL …` lines of the verify, joined by `; `. `repair`: signature the highest `F<n>` of the findings ledger at that moment (`-` when none), change as above, text the `--reason`. The current run's window is the lines since the journal's last `start` or `resume`. Read by the repair signals, by the repeated-refusal rule (for a `refusal` the second identical signature is advice and a `stuck` journal line, the third stops the run) and nowhere else; waiting codes (`write-busy`, `stale-revision`, `verify-running`, `ship-running`, `ci-pending`, `forge-unavailable`, `mergeable-unknown`, `checkout-in-use`, `autopilot-running`, `autopilot-stopped`) are never recorded (adr-20261216-jig-notices-a-run-going-in-circles) |
| `red-first` | `jig verify --files <list>` (the CLI, after its run, whatever the run's status), and `jig task red <id> --skip <file> --reason <text>` | Jig's record of each risk test of the task, written when the task whose branch is checked out here has a "What can break" table in `task.md`, `discovery.md`, `plan.md` or `design.md`, a named file is a risk test and the run names its files (not `--files -`): one tab-separated line per event — UTC time, kind, file, blob (`git hash-object` of the file at the run), change (the hash of the task's own change, as in `loops`; `-` when unknown), text. `red`: a run that failed (a `<profile>: <check>: fail` line) and named exactly one risk test, text the red signature (as `loops` takes it: `redSignature`) and `(log: <path of the run's log>)`. `green`: a run that passed (exit 0, a `: pass` line), one line per risk test it named; text `alone` when the run named that one file and nothing else, empty otherwise. For a task at `route_depth: hotfix` the rows are also written for a file the table names that exists in the checkout but is outside the task's change (a red main's existing bug test), and its `status ready` counts only a `green` marked `alone` on the file's current blob: the bug test seen passing as it is now. `skip`: a test that cannot be seen red, text the `--reason`. A test is proven by a `red` and a later `green` of the same blob under another change; the rest is read by `jig task red`, the gate at `status ready` and the autopilot report's "Tests not seen red first" block (adr-20261216-a-risk-test-is-seen-red-before-it-passes) |
| `red-first.d/` | `jig verify --files`, as above | one `<UTC time as YYYYMMDDTHHMMSSZ>.log` per recorded red: the whole output of the run, for the reviewer to read what the test failed on |
| `notify` | the detached Telegram sender, after a `stop`, `end`, `approve`, `decide` or `handover` it sent a message for | one tab-separated line, the outcome of the task's latest send: UTC time, the event, `ok` or `failed: <why>` (one line, the token cut out). Replaced atomically; never part of the journal, which is appended to with no lock. `jig status` prints a `notify:` line while the latest send of all tasks failed (adr-20261009-autopilot-stops-reach-telegram) |
| `discovery.md`, `spec.md`, `alternatives.md`, `design.md`, `plan.md`, `review.md`, `verification.md`, `handoff.md` | skills, when the task class calls for them, through `jig task artifact write\|append` | stage artifacts (domains/task) |
| `knowledge-map.md`, `commit-message.md`, `pr-body.md` | `jig-map`; `jig-consolidate`, and a task agent in a phase run, through `jig task artifact write` | the map a `jig-map` proposal rests on; the commit message and pull request body a task ends with, handed to `jig task ship --message-file`/`--body-file` |

## Artifact input report (ADR-0020)

`jig task artifacts <id> [--provided discovery,design,...]` reads the class and reports
fixed-route documentary dependencies. `present` means a readable nonempty regular file
inside this workspace. An external linked file, empty file or unavailable input has a
reason. `provided-claim` names output the caller actually located in conversation or another
artifact; it is not persisted or validated. Known optional kinds are discovery, spec,
alternatives, design, plan, review, verification and handoff; task.md itself is inspected.

T1 implementation consumes discovery; T2 planning consumes discovery and implementation/
review/verify consume plan. T3 design consumes discovery and gate/implementation/
architecture-review/verify consume design. T4 specification consumes discovery, alternatives
consumes spec, design consumes spec+alternatives, and gate/implementation/review/verify
consume spec+design. Every class ends with consolidation (ADR-0030): T3/T4 consolidation
consumes verification, T2 consolidation consumes plan, and T0/T1 consolidation has no
additional input. All stages also consume task.md; T0 has no additional documentary
prerequisite.

Stage rows report inputs-available/needs-input, with semantic prerequisites separately
unassessed. Missing optional artifacts do not block unrelated stages. Exit 0 means the
report succeeded, even with missing inputs; invalid invocation/inspection exits 1.
Neither presence nor a provided claim proves approval, content quality or completion.
No state fields or transitions are added. Workspace-free T0/T1 need not call the command.

## Artifact writes

`jig task artifact write|append <id> <kind> [--from <file>|-]` writes `<kind>.md` in the
task's workspace: `write` replaces the document, `append` adds to it and creates it when
absent, inserting a newline first when the existing document does not end in one. Content
comes from `--from <file>`, or from stdin when `--from` is `-` or absent.

`<kind>` is one of twelve — `task`, `discovery`, `spec`, `alternatives`, `design`, `plan`,
`review`, `verification`, `handoff`, `knowledge-map`, `commit-message`, `pr-body` — wider than
the `--provided` vocabulary above, which has no use for `task` or for the last three: those
are documents the skills write (the map `jig-map` proposes from, the commit message and
pull request body a task ends with), not inputs to a stage. An unknown kind is refused rather than written, so a misspelt
name cannot become a file the report above never looks at.

The write is atomic (temporary file, then `mv`) and made under the task's write lock, together with the refresh of
`updated_at`; it redraws the status page, and empty input is refused with the document left
as it was: a `write` fed the output of a command that failed would otherwise blank it.

The workspace is resolved the same way `jig task artifacts` resolves it, so the command is
how an agent in a Task Worktree writes an artifact without knowing that its workspace is
reached through a link (ADR-0029). It prints the path written — absolute when the workspace
is borrowed, since it is then in another worktree. No `{{TASK_ID}}` substitution happens:
that belongs to `jig task new --from`, which seeds a template rather than storing a
finished document.

## Review scope (ADR-0022)

`jig task changes <id> --base <ref> [--files <a,b|->] [--format report|paths]` requires an
explicit commit base and inventories committed, staged, unstaged and untracked layers
separately. The report includes resolved base/HEAD, path layers and excluded candidate
count; paths format prints their sorted union only. Paths are literal repository-relative
file names; stdin permits spaces/commas, explicit empty scope stays empty, and dot segments,
absolute names and tab/newline names fail. Git failures do not become empty success.

The base and ownership evidence live in task artifacts, not state. Mixed files still need
hunk ownership evidence and actual patch inspection; inventory is not a review verdict.

## Where a task is checked out

No key records it. A task started with `jig task start --worktree` has its `branch`
checked out in a Task Worktree, and `git worktree list` says where; `task list` and
`jig status` derive `worktree=<path> uncommitted=<n>` from that on every call (ADR-0029).
The worktree reaches this file through a link to the workspace, so the state file itself
exists once, in the checkout where the task was filed.

## Key order

`jig task new` writes `task_id`, `class`, `status`, `knowledge_consolidated`, `domains`,
`created_at`, `updated_at` — the keys it knows at filing time. `jig task start` inserts
`branch`, `base_commit` and `base_branch` before `created_at`, the same place `jig task set` inserts a
key it is adding for the first time. The order is stable, not canonical: nothing reads
this file positionally.
