# Glossary

Canonical terms for Jig, the Agent SDLC Framework. Use the canonical term in source,
scripts, skills, documentation and commit messages.

## Framework

Canonical term for the whole product. A jig guides the tool without cutting; Jig guides the agent without executing (ADR-0007).
Informal synonyms: tool, harness, SDLC layer.

## Runtime

The coding agent product that executes skills: Claude Code, Codex.
Informal synonyms: agent, AI, vendor. Do not use "agent" for the runtime — see Agent.

## Agent

The LLM-driven executor inside a Runtime session that follows skills.
Performs every semantic operation (analysis, classification, review, consolidation).

## Skill

A vendor-neutral markdown procedure (`SKILL.md`) executed by the Agent.
Installed per Runtime by an Adapter. Named `jig-<stage>`.
Informal synonyms: command, slash command, workflow.

## Script

A deterministic shell program under `.ai/scripts/`, invoked as `jig <command>`.
Never calls an LLM. Informal synonyms: CLI (deprecated in spec 0.4), tool.

## Adapter

Runtime-specific installer: knows where skills go, how to transform them, and how to
register hooks. Contains no SDLC logic. Not the OS adapter layer of the TypeScript port
(`next/ts/src/core/os/`), which the code calls `core/os` to keep the two apart.

## Profile

Technology-specific bundle (`profiles/<name>/`): detection rules, `verify.sh`, rules,
conventions. A project activates one or more.

## Layer (Profile Layer)

A Profile that builds on one other, its **base**, with `extends: <base>`; a layer with all
the bases below it is a **stack**, and `profiles:` lists stacks by their top layers. A layer
may override a check of its base by role in its own check table (`checks.<role>.<field>`, or
`drop: true`), and `jig verify` names the layer that did
(adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack,
adr-20261118-a-layer-overrides-its-bases-checks-by-role). Informal synonyms: overlay, child
profile.

## Test Layer

One of the three kinds a test of `next/ts` is written as: a function of the core on data, with no
process; a function of the core with git, on a repository built once per test file (`coreCtx` of
`next/ts/test/kit.ts`); or a scenario through the whole CLI, only in `next/ts/test/scenario/`. Not a
Layer (Profile Layer). Files of the old kind are listed in `next/ts/test/ratchet.tsv`, the
**ratchet**, which only shrinks (convention-test-layers,
adr-20261218-jig-tests-are-written-in-three-layers).

## Knowledge (Durable Knowledge)

Information under `.ai/knowledge/` that must outlive any single task: glossary,
architecture, rules, invariants, conventions, feature knowledge, ADRs.
Informal synonyms: docs, context. Not "memory" — see Runtime Memory.

## Workspace (Task Workspace)

Transient, gitignored directory `.ai/workspace/tasks/<task-id>/` holding task
artifacts and `state`. Informal synonyms: task dir, scratch.

## Task Worktree

A git worktree created by `jig task start --worktree` under `git.worktree_root`, by default
beside the repository, with the task's branch checked out. It borrows the owning checkout's
whole tasks directory through one Directory Link and owns none; Housekeeping removes it
through git once the task is closed and its branch landed on its own base, or when it purges
that Workspace, whichever comes first (ADR-0029 as amended). Informal synonyms: agent tree,
sandbox.

## Round (Adopted Branch)

A task that took a branch which already existed instead of cutting its own: `jig task start <id> --on-branch <branch> [--base <branch>]`,
the fixes a review asked of an open pull request. Its state carries `branch_adopted`; its `base_commit` is the branch's tip when it
was taken, so its change, receipt and context are the round's own; its `base_branch` is the pull request's base. The branch is
never deleted while the round is live. Not a Task Worktree and not a Follow-up (the review of someone else's pull request).
Informal synonyms: review round, adopted task.

## Own Tree

The one-off git worktree at `<git-common-dir>/jig/tree` that a write from outside a session
(`jig spec item`, `jig knowledge accept --revision`) is made in, so that no checkout moves. Made and
removed by each write. Its branch, the **write branch** (`spec/<id>`, `knowledge/decisions`), is
what waits until it lands (adr-20261104-a-write-goes-in-jigs-own-tree). A copy-mode `jig upgrade`
in a project with an `origin` is built there too, under the same lock, and its branch is
`jig/upgrade-<version>` (`jig/upgrade-<version>+<build>[.dirty][-<n>]` from unreleased code) (adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself). Not a
Task Worktree: no task owns it, and nobody ever works in it. Informal synonyms: write tree.

## Review Tree

The detached git worktree at `<git.worktree_root>/.pr-<n>` that `jig pr fetch` makes of a
pull request's head for the `jig-pr-review` skill to read, with the head and base in
`refs/jig/pr/<n>/`. Only read: nothing in it is run, and `jig pr cleanup` removes it with its
refs and record (adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone). Not a
Task Worktree: no task owns it, and housekeeping leaves it alone. A fetch that had to bring
GitHub's base commit of the pull request keeps it at `refs/jig/pr/<n>/pr-base`. A follow-up adds
`refs/jig/pr/<n>/reviewed`, the head reviewed last. Informal synonyms: PR tree.

## Follow-up

A second review of a pull request after its author pushed fixes: `jig pr followup` reads the
earlier review back from the forge's hidden markers, and the next post answers each of its open
threads "fixed" or "still open" and comments only on what changed
(adr-20261110-a-follow-up-answers-its-own-threads). Not a re-review of a task (`jig-review` §5).

## Directory Link

A link from one directory to another that bash sees as a symlink (`-L`, `find -type l`): a
symbolic link where the machine can make one, an NTFS junction where it cannot. Made only by
`jig_link_dir`; `jig doctor` reports which kind this machine makes, or `none` (ADR-0037).
A task worktree's workspace link is one. Link mode's links are not: they must be relative
symbolic links. Informal synonyms: link, junction, symlink.

## State

The flat `key: value` file in a Workspace describing local task lifecycle.

## Consolidation

The SDLC stage that decides what from a task becomes Durable Knowledge. It ends every
route. `NO_DURABLE_KNOWLEDGE` is a valid outcome. It is recorded twice (ADR-0030): the
knowledge decision (`knowledge_consolidated: true`) before the commit, and the close
(`status: consolidated`) after the task's change has landed.

## Housekeeping

Scheduled, LLM-free reconciliation of Workspaces against remote merge state,
ending in a two-stage purge. Informal synonyms: cleanup, GC.

## Metrics Store

`.ai/runtime/jig.db` at the clone root: a local SQLite database (through `node:sqlite`) of what each task cost — a
table per kind of fact (`task`, `stage`, `usage`, `finding`, `event` written today; `review_round`, `ship`, `ci_run`,
`verify_run`, `tool_failure`, `context_given` waiting for their metric tasks, `defect_link` left empty; verify runs and what context was
given are kept meanwhile as `event` rows of kind `verify_run` and `context_given`), its schema numbered by
`PRAGMA user_version` — read by `jig metrics`, `jig context` (past findings) and `jig task findings` (across tasks) and trimmed by Housekeeping after
`housekeeping.extract_ttl` (adr-20261216-task-metrics-are-captured-at-stage-ends, amendment of 2026-12-17). It
replaced the **extract journal**, `.ai/runtime/extract.jsonl`, which older Jig builds still write and every opening
of the store imports from where the last import stopped. It also keeps the project's whole spend by day and model
(`event` rows of kind `spend_day`, and `spend_unavailable` for why a capture read nothing, recorded by Housekeeping from this project's Claude Code transcripts; amendment of
2026-12-18), against which `jig metrics` shows the part no task carries. Not the autopilot journal, which is the task's own record
of its run. It also keeps what `jig context resolve` named to be read for a task and stage (`event` rows of kind
`context_given`) and, on a `stage` row, what each subagent started with (`agents`).

## Stage Mark

A line `<UTC time>\tstage\t<stage>` (or `end`) in a task's workspace file `stages`: when a task with no autopilot run of its
own (or one a person took over) entered a stage. Written by `jig context resolve --task <id> --stage <stage>`, the call each
stage skill makes on entering, and `end` by a non-draft `jig task ship` after its commit; each mark closes the stretch before
it as a `stage` row of the Metrics Store (source `stage marks`). The autopilot journal is the same for a run; a handed-over task
has its run's stages followed by its marks after the handover (adr-20261216-task-metrics-are-captured-at-stage-ends, amendment of 2026-12-18).

## Remote State

The derived answer to "did this task's work land": `merged | open | closed | unknown`.
Computed by Housekeeping on every run and **never stored** in a task's State (ADR-0005).
Only a Forge can produce `open` or `closed`; git ancestry produces `merged` or `unknown`
(ADR-0025). Informal synonyms: merge state, PR state.

## Forge

The hosting service that owns pull/merge requests — GitHub via `gh`, GitLab via `glab`.
Optional (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language): when absent, unauthenticated or configured `forge: none`,
Housekeeping falls through to git ancestry. Informal synonyms: host, remote, provider.

## Archive

Ending a task without ending its Workspace: `status` becomes `archived`, and the directory stays
at `.ai/workspace/tasks/<task-id>/` with no time limit. Done by `jig task archive <id>` (reason
`manual`) and by Housekeeping, for an abandoned task older than `abandoned_ttl` and for an idle one
older than `stale_after` (reasons `abandoned`, `stale`); undone by `jig task unarchive <id>`.
Hidden from live lists, listed by `jig task list --status archived`
(adr-20261027-a-task-nobody-finished-is-archived-not-purged). Informal synonyms: shelve.

## Archived

The `status` of an archived task, and a State only `jig task archive` and Housekeeping write.
The state keeps `archived_at`, `archived_reason` and `archived_from`, the status to return to.
Other readers treat it like `abandoned`. `archived_reason` is `abandoned`, `stale`, `manual` or
`absorbed` (see Absorbed).

## Absorbed

A task another task does the work of (`jig task merge <from> --into <to>`). Its documents are
copied to `<to>/absorbed/<from>/` and named in `<to>`'s `task.md`; `<to>` records `absorbs`, and a
wholly absorbed task is Archived with reason `absorbed` and `absorbed_into`. A partly absorbed task
stays live with `partly_in`, and `<to>` records `absorbs_partly`. Not a status of its own
(adr-20261027-an-absorbed-task-is-archived-with-its-receiver). Informal synonyms: merged, folded in.

## Trash

`.ai/runtime/trash/<date>/<task-id>/`, where a purged Workspace of a closed task is moved rather than
deleted. Recovery is a plain `mv` back for `trash_ttl` days (ADR-0006). Never committed.

## Idea Draft

An idea's conversation before its Specification is written: `.ai/workspace/ideas/<id>/draft.md`
(`<git-common-dir>/jig/ideas/` where a clone has no main checkout), ignored by git, in the human's
language, rewritten by the `jig-idea` skill after every round through `jig spec draft write`. It
leaves only when the `jig spec ship` that committed its spec moves it to Trash, or when a person
runs `jig spec draft drop` (adr-20261110-an-idea-draft-waits-outside-git). Not Proposed Knowledge,
whose informal synonym is also "draft", and not a draft pull request.

## Purge

Ending the life of a closed task's Workspace, in two stages: move to Trash, then permanent
deletion once `trash_ttl` expires. Only a `consolidated` task is purged — merged, or never started at
all (adr-20261114-a-closed-task-never-started-goes-to-trash); one nobody finished is Archived
instead. "Purged" is not a State — the directory is simply gone (ADR-0005).

## STALE_CANDIDATE

A flag on an `active` or `ready` Workspace older than `stale_after` that Housekeeping could not
Archive because it has a worktree or a checked-out branch with changes. Any other stale task is
Archived. It never triggers deletion: semantic lifecycle has priority over TTL
(domains/housekeeping). Informal synonyms: stale, old.

## Session Hook

`.ai/scripts/jig-session-hook`: the cheap Housekeeping trigger a Runtime runs at session
start. It only starts the TypeScript port, detached; where the project's `.ai/scripts/jig`
cannot start the port, it does nothing. The framework owns the script; `jig init --session-hook` connects it by inserting one group
into the Runtime's own config file, and `jig upgrade` never does (adr-20261221-jig-connects-its-hooks-into-the-runtime-config,
which replaces ADR-0024's "never edits"). Jig connects none in Codex.

## Notify Hook

`.ai/scripts/jig-notify-hook <permission|input>`: the script a Runtime's notification hook
calls when a session waits for the person. With `notify.interactive: true` it sends the same
Telegram message as an autopilot stop. It only starts the TypeScript port; where the project's
`.ai/scripts/jig` cannot start the port, nothing is sent. The person connects it in their own settings; Jig only
offers the lines (adr-20261010-a-waiting-session-reaches-telegram, adr-20261221-jig-connects-its-hooks-into-the-runtime-config
for the hooks Jig does connect itself). Codex has no
equivalent.

## Session End Hook

`.ai/scripts/jig-session-end-hook`: the script a Runtime's end-of-session hook (Claude Code's
`SessionEnd`) calls so that the checkout records the session made (work done here, taken tasks)
are marked `ended:` and stop counting at once instead of after `checkout.busy_ttl`
(adr-20260924-a-checkout-records-what-is-happening-in-it, amendment of 2026-11-16). It only starts
the TypeScript port; where the project's `.ai/scripts/jig` cannot start the port, nothing is marked.
Codex has no equivalent.

## Check Hook

`.ai/scripts/jig-check-hook`: the script a Runtime's after-edit hook (Claude Code's `PostToolUse` on
`Edit|Write|MultiEdit`, Codex's on `apply_patch`) calls so that the project's own fast checks of the edited file (linter,
format check, type check) run and what they find reaches the agent in the same turn: status 2 and the findings on stderr.
The one hook that answers; its checks are silent (status 0) for everything else
(adr-20261216-a-check-on-every-edit-reports-to-the-agent). Where the project runs in an environment, they run only in an
already running container reached by `docker exec` or `docker compose exec`
(adr-20261231-the-edit-hook-checks-in-a-running-container). At the first edit of a file in a session it also hands
the agent the project's knowledge for that file, once per document per session (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session).

## Gate Hook

A project's own script named in `.ai/config.yaml` under `hooks.ready`, `hooks.consolidate` or
`hooks.ship`, run by the completion gate of that name after Jig's own checks. Its exit code decides:
`0` passes (output shown as a warning), anything else refuses the gate. A project key only; a hook
checks and never writes (adr-20261113-a-project-script-can-refuse-a-completion-gate). Not a Session
Hook or Notify Hook, which a Runtime runs.

## Hook Waiver

A person's record, with a reason, that sets aside one Gate Hook's refusal at one gate for one task:
`jig task waive <id> <gate> <path> --reason <text>`, kept in the task's `waivers` file. The waived
hook still runs and its refusal becomes a warning; the check that it wrote nothing is never waived.
Shown by `jig status` and in the commit and pull request; autopilot never waives
(adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task).

## Domain Pack

The three documents a domain may keep under `.ai/knowledge/domains/<domain>/`:
`OVERVIEW.md` (type `domain`), `GLOSSARY.md` (`glossary`) and `RULES.md` (`rule`).
The directory is navigation only; applicability stays in frontmatter (ADR-0004, ADR-0014).

## Proposed Knowledge

A document written but not yet agreed to: `status: proposed`. It sits at its real path
and is validated, but `jig context` will not resolve it, so nothing inferred reaches an
Agent before a human runs `jig knowledge accept` (ADR-0016).
Informal synonyms: draft, candidate.

## Runtime Memory

What a Runtime keeps for one person outside the repository: Claude Code's auto-memory, a personal
instruction file such as an `AGENTS.md` in a home folder. Only that Runtime on that machine reads
it. Knowledge outranks it: a rule about how the project works found or heard there is proposed as
knowledge, never kept in memory (adr-20261217-project-rules-live-in-knowledge-not-in-runtime-memory).
Informal synonyms: memory, personal instructions.

## Specification (Spec)

The committed plan for work larger than one task, under `.ai/specs/<spec-id>/`: `spec.md`
(the idea, its stress test, decisions, open questions, what was set aside) and `roadmap.md` (destination,
phases, items, fog, waves). Created by `jig spec new` and developed with the `jig-idea`
skill. A plan, not Knowledge: `jig context` never resolves it, and it has no status —
progress is read from the roadmap's checkboxes (ADR-0035). A task filed from it links back
with a `Spec:` line in its `task.md`. Not the retired product specification of ADR-0028.
Informal synonyms: plan, roadmap, design doc.

## Task Base

The branch a task was cut from and has to land on, recorded as `base_branch` in its State by
`jig task start`: `git.base_branch`, or the Epic Branch of the spec the task links to. Every
judgement of whether a task landed is made against it; work merged anywhere else is flagged
`wrong-base` (ADR-0039). Informal synonyms: base, target branch.

## Git Flow

How a project's tasks travel to the base branch, named by `git.flow`: `direct` (straight there, the default) or `staging` (through a Staging Branch first). A flow is assembled from bricks, the `git.staging_*` and `git.promote_merge` keys, and a project picks a named flow rather than assembling one. Jig's own branches and `agent.git` are the same in every flow.

## Staging Branch

The branch `git.staging_branch` names, on which a task lands for testing before the base branch in the `staging` Git Flow. Nothing reaches the base branch from it: a task goes there from its own branch. Informal synonyms: stage, staging.

## On Staging

A task in the `staging` Git Flow whose own work is on origin's Staging Branch, with nothing of its own
after it. Own work is what the task's branch reaches and its base does not; a merge that only brings
in the base or the Staging Branch is not own work. Told by ancestry, and by content where a squash or
rebase merge made new commits. Derived from git by branch name, never stored.

## Behind Staging

A task in the `staging` Git Flow that is On Staging except for commits of its own the Staging Branch
does not have yet — a fix QA asked for, pushed or not.

## Staging Drift

How origin's Staging Branch has moved away from the base branch, as `jig status` and housekeeping
name it on `staging: ` lines: a task On Staging or Behind Staging for `git.staging_stale_after` with
no promotion open, the reader's own commits on the Staging Branch whose work the base lacks, that no live task
branch holds, and that they have not acknowledged (`jig staging ack`), and an open promotion the forge
calls conflicting with the base. Read from git by branch name and from the forge cache, never stored
(adr-20261112-the-staging-drift-report-is-read-from-git-by-branch-name); the acknowledgements alone
are kept, in the clone
(adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged). Not the drift of an
install (`jig status`'s `drift:` line), and not the `staging:` lines of `jig context resolve`, which name
the files of a task that staging already changed (adr-20261231-staging-divergence-is-named-in-context).

## Parked

A `ready` task in the `staging` Git Flow that waits at the Staging Branch: its pull request into
the Staging Branch is open (reason `review`, with the review state housekeeping last read; `landing` in the owner's
checkout when their `agent.git` is below `merge` and the review is approved or
`git.staging_review` is `none`), or it is On Staging and waits for "prepare for prod" (reason
`signal`), and it has no pull request into its base yet. Derived from git and the forge cache,
never stored; it is not the current task, not advised by the queue, and `jig task resume` takes it
back to `active` for a fix, recording only that (`park_resumed_at`, until the next `jig task ship`, or `jig task park` when the fix was landed by hand) (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).
Not a pause, which a person writes; neither holds a checkout, a worktree of its own excepted (adr-20261227-a-pause-frees-the-checkout). Informal synonyms: waiting on staging.

## Epic Branch

`epic/<spec-id>`: the branch a Specification released once, at the end, is built on. Its phases'
tasks are cut from it and merged into it; it reaches the default branch in one pull request with
the version raised, after `jig spec epic <id> --finish` (ADR-0040) — on the staging flow with its Finishing Task. Declared by the `Epic:` line of
the roadmap. Informal synonyms: epic, feature branch.

## Finishing Task

The one task that takes an epic to the base branch on the staging flow: cut from the Epic Branch by `jig task start <id>
--finish-epic`, its base is the base branch, and the spec is removed in it. It lands on staging, is tested and is promoted as
any task is (adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task).
On the direct flow it may exist too, to hold the review of the whole epic when work reached the epic around its items'
routes; `jig spec ship` then ships the epic from its branch. Its state records `finishes_epic`
(adr-20261216-an-epic-is-finished-only-over-reviewed-work).

## Release Spec

A Specification that plans one release: `release-<YYYY-MM-DD>`, one phase whose items are the tasks
going in and, last, the task that writes the release notes, with `Epic:` and `Release:` lines. Built
and shipped by the same commands as any epic; planned by the `jig-release` skill
(adr-20261002-a-release-is-a-spec-with-an-epic). Informal synonyms: release, release epic.

## Linked Source (Stub)

A knowledge document whose frontmatter names an existing tracked file with `source:`, so a project's own
rule document is adopted without being copied. It lives in `.ai/knowledge/sources/` and holds only
metadata; the source owns the rules. Once accepted, `jig context` hands an agent the source in the
stub's place, and `source_hash` records the text a human approved (ADR-0036). Informal synonyms: link, pointer, adopted document.

## Load Policy

A knowledge document's `load` field — `always`, `domain`, `matched` or `stage` — stating how
strongly it applies. Decides whether `jig context resolve` requires its body or lists it
in the Catalog. `stage` requires it only at the stages its `stages` names, in every task, and
never lists it in the Catalog.

## Catalog (Context Catalog)

The compact `id`, path and `summary` listing of active documents in an entered domain
that are not required. Metadata only: the Agent pulls one in explicitly with `--ids`.
Informal synonyms: index, listing.

## Context Ledger

The per-task record of documents the Agent stated it has read:
`.ai/workspace/tasks/<id>/context`, one `<git-hash><TAB><path><TAB><stage>` line each, the stage
the acknowledgement was made at (`-` for none). Transient and never committed. It records a claim
of reading, not comprehension; a claim is withdrawn with `acknowledge --revoke` (ADR-0015 as
amended). `status ready` reads it too: a document the task's own change binds, with no current acknowledgement, refuses
a T1–T4 task (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds). An acknowledgement made at a review
stage stays while the document is unchanged, and the guard and the receipt name the rule documents that have none.
Informal synonyms: acknowledgements, read tracking.

## Task Link

A `Linked: <ref>` line in a task's `task.md` naming a task (`<repo>#<task-id>`) or a spec
(`<repo>#spec/<spec-id>`) in a neighbouring repository, `<repo>` being a path from the clone's
main checkout. `jig context resolve` for the task lists the linked documents on `linked:` lines,
or says the link is `unreachable`, and the Context Ledger tracks them. Not a Linked Source, which
is a knowledge stub adopting a file of this repository
(adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link). The `<ref>` part alone is a
task reference. Informal synonyms: cross-repository link, neighbour link.

## Verify Scope

A narrowing passed to `jig verify`, expressed as a list of changed files rather than a
filter string, because a file list means the same thing in every stack. A Profile
receives it only if it declares support, and the report always says whether it was
honoured (ADR-0013). With `verify.full_run: ci` a flag-less `jig verify` narrows by default,
to what changed since the merge base (ADR-0041). Informal synonyms: filter, narrowing.

## Verify Map

`.ai/verify/<profile>.map`: a project's own rules for which changed path affects which of a
Profile's checks — `<glob> <decision>`, first match wins. Project-owned; parsed by
`jig verify` and handed to a profile that declares `map`, never read by the profile itself
(ADR-0041). Informal synonyms: scope map, test map.

## Task Class

Risk/complexity class `T0`–`T4` assigned by the Agent that selects the workflow.

## Route Depth

How much of its class's route a task runs: `full` (the default) or `lean`, which trims the
analysis, the plan and a second review round where the class allows it, and never the class's
floor — tests on changed files, CI before a merge, consolidation, the T3/T4 gate and architecture
review. A person's local-only `route.depth`, overridden per task by `route_depth`
(`jig task new --lean`); `jig task route <id>` names the result
(adr-20261002-route-depth-is-a-personal-choice). Not a class: a depth never lowers one. A third depth,
`hotfix`, is set per task only (`jig task new --hotfix`) on T0 to T2: the Hotfix Route. Informal
synonyms: lean route, lighter route.

## Hotfix Route

The route of an urgent fix — a user's bug, a red `main` — at depth `hotfix`: the cause, the fix, one test that reproduces the
bug and CI. At T2 it drops the plan and the review; `status ready` asks for a bug test named in the "What can break" table
seen passing under `jig verify --files` naming it alone, instead of a red-first proof, and while it is live `jig queue next` frees no slot.
Never on T3/T4 (adr-20261217-an-urgent-fix-runs-the-hotfix-route). Informal synonyms: hotfix, urgent fix.

## Human Gate

A T3/T4 stage where an attended workflow stops until a person approves. The decision is written
in `task.md`, and an approval is also recorded with `jig task gate <id> approved`, which pins
the approved design. In an unattended run the fresh Design Check reader decides whether the
gate may pass; the author records its approval with `--by agent`, and the pull request attributes
the decision to the reader (adr-20261230-fresh-reader-decides-unattended-design-gate).

## Unattended Run

An autopilot run in a clone with `autopilot.unattended: true`: it asks nothing, takes a recorded
safe default at each stop and, at `agent.git: merge`, ends merged once CI passed. Its mode is
fixed when the run starts. Informal synonyms: without stops, hands-off run.

## Handover

A person taking a stopped autopilot run over: `jig task autopilot <id> handover --by human --answer
<their words>`. The run ends (`done`, `autopilot_handover` recorded), the gate and the git level are
the person's from then on, and no new run starts on the task, so it gains no repairs
(adr-20261108-a-person-takes-over-a-stopped-run). Not a `resume`, which continues the run. Informal
synonyms: taking a run over, hand-over.

## Loop Signal

What Jig says when an autopilot run repeats a step, judged from its own record of the run (the
task's `loops` file) and from git, never from the agent's words. Two kinds: advice, a `stuck:` line
after a second repair (the same edit, the same failing check, the same place in review) or on a
second identical refusal; and a stop, the third identical refusal, which ends the run as the repair
limit does — except a reviewer's (`finding`, `receipt --stage` during a review stage), which is advice
only. A run that shows no sign of work for an hour is not a loop signal but its own attention item,
`autopilot-stalled`
(adr-20261216-jig-notices-a-run-going-in-circles).

## Risk Test

A test named in backticks in a row of a task's *what can break* table that the task's own change adds or modifies. It is
**proven** when Jig saw it red under `jig verify --files` and later green, unchanged, after the rest of the change moved (the
task's `red-first` record); `jig task red <id>` lists where each stands, and `status ready` asks for the proof on T2 and above
(adr-20261216-a-risk-test-is-seen-red-before-it-passes); a task on the Hotfix Route names a bug test instead and is asked no
proof.

## Transition Table

The list a change that adds a state (or a new way into or out of one, or a second meaning for a field
others already read) builds before code, beside the *what can break* table: the fields, every writer
and reader found by searching the code, what each path does to the state, and the midway rows (failure
midway, retry, cancel, second run, setting changed while it runs). Its risky rows go into the *what
can break* table, which alone names tests. The plan check (or, for a T3/T4 design, the Design Check),
the review and the architecture review read it, and its paths price an option (skills/jig-task/references/likely-findings.md). Informal synonyms:
state inventory, transition inventory.

## Design Check

A fresh read of a T3/T4 `design.md`, at either depth, before its gate: one `jig-reviewer` with no
part of the design conversation, on the configured review model when there is one. Its report goes
verbatim into `## Design check`, with the author's action under each finding. In an attended run
the read is once and advisory; the person decides the gate. In an unattended run the reader gives
an explicit approve or return verdict, including accepted ADR and destructive-operation checks;
the author cannot approve after a return or missing reader. A returned or changed design gets a
new fresh reader, and the run stops after two returns in a reader cycle or an unavailable reader.
It is no route stage, spends no CLI repair and has no reader identity proof enforced by a script
(skills/jig-task/references/plan-check.md,
adr-20261230-fresh-reader-decides-unattended-design-gate). Informal synonyms: design read, fresh
read of the design.

## Phase Run

An autopilot run over a whole phase of a Specification's roadmap, wave by wave, instead of one
task. Each task of a wave is built by its own Agent in its own Task Worktree; how many at once is
`autopilot.parallel`. A task started as part of one records `autopilot_phase: <spec-id>/<n>` in its
State, which is what makes `jig spec done` refuse in its branch and the Status Page send the
person to the Coordinator. It needs `agent.git` at `pr` or better and an Epic Branch
(adr-20260922-a-phase-run-is-coordinated). Informal synonyms: wave run, running a phase.

## Coordinator

The session that runs a Phase Run, in the checkout of the Epic Branch. It writes no code: it files
each wave's tasks in one unpushed commit on the epic, starts an Agent per task, ships every task
with `jig task ship`, keeps the merge queue and checks the roadmap items after each merge. Its
session is where a stopped task of the phase is answered
(adr-20260922-a-phase-run-is-coordinated), and its own stops are recorded with `jig spec stop`
(adr-20261010-a-phase-run-stop-is-sent-by-spec-stop). Informal synonyms: the coordinating session, the
orchestrator.

A set of tasks handed over on autopilot (`jig-autopilot` §7) has a Coordinator too: the session that
starts each task's run where its Runner says, keeps the queue, and records a Pickup when a run comes
back unfinished.

## Runner

Where the Coordinator of an autopilot set runs one task: `subagent`, a background agent in the task's
worktree, or `session`, a session of its own the person can open, where the runtime can start one.
The person chooses it with `autopilot.runner`; `jig queue next` prints it, and the run records it with
`jig task autopilot <id> start --runner`, so `jig metrics` compares the two. Not the test runner.

## Pickup

The Coordinator finishing a run its agent handed back unfinished — shipping, closing or ending it
itself — recorded with `jig task autopilot <id> pickup --reason`. `jig metrics` counts pickups per
Runner; the Coordinator marks no stage after one, so its tokens are not the task's.

## Review Axis

One of the two things a code review (T2's review, T4's independent review) reads, each by its own
fresh reader, one after the other: **Behaviour** — requirements, correctness, how a guarantee of the
feature is bypassed — and **Standards** — every written rule that applies to the changed files,
checked one by one, and the Code Smell Baseline. The architecture review is not split
(adr-20261030-a-review-reads-behaviour-and-standards-apart). Informal synonyms: review pass,
spec/standards review.

## Code Smell Baseline

The short list of code smells (after Fowler, *Refactoring*, chapter 3) the Standards reader checks in
every project, in the code a task added or changed: `skills/jig-review/references/code-smells.md`. A
smell is an assessment, P3 or at most P2, never blocking; a written project rule that allows it wins.
Informal synonyms: smell list, default standards.

## Deferred Finding

A P2 or P3 in a task's findings ledger with the status `deferred`: a defect that blocks nothing, left
for a later sweep instead of being fixed in the task. The author defers one with `jig task finding set
<id> <F-id> deferred`, and `jig task ship` defers every P2 or P3 still `open` and names them in a
`Deferred findings:` block of the commit and the pull request. It is not resolved: `jig task findings
--deferred` lists those of every task on this machine (adr-20261217-only-p0-and-p1-block-a-ship).
Once its task is in the trash, housekeeping may file it into a findings sweep, a task with the line
`Sweep: deferred findings` (adr-20261231-housekeeping-files-the-findings-sweep).
A P0 or P1 is never deferred. Informal synonyms: postponed finding, finding for the sweep.

## Delegation

Handing one stage of a task's route to a subagent on a model the person chose: `implement`, or
`review` — every review stage of the route. The model is the value of a local-only key for
the session's runtime (`claude.implement_model`, `claude.review_model`,
`codex.implement_model`, or `codex.review_model`), carried as an opaque string; `jig task
route` prints a `delegate:` line for each one set. A session follows only its runtime's
lines, and with none set nothing is handed over. The route, its gates and its records do
not change (adr-20261005-jig-names-the-roles-not-the-models,
adr-20261012-codex-subagents-use-runtime-models). The `implement` model also runs the fresh reader
of a T2 plan, and the `review` model the fresh reader of a T3/T4 design
(adr-20261216-a-t2-plan-is-read-fresh-before-code).
Informal synonyms: helper, stage subagent.

## External Stage Executor

A Runtime CLI started by the current Agent to perform one implementation or review
stage in a different Runtime. Selected by local-only `executor.*_runtime` keys; an
optional `executor.*_model` names that process's model. The current Agent remains
the Coordinator for task files, verification and shipping. Scripts do not start
the process (adr-20261012-cross-runtime-stage-executors).

## Queue

The priority, order and dependencies of a clone's tasks and epics: `.ai/runtime/queue` in the main
checkout, one per clone, not under git, written only by `jig queue`. Priority `0` (most urgent) to
`5`, one scale for every person and agent: `0` broken or dangerous — data loss, a destructive
operation, an install that fails; `1` a bug a user meets; `2` not a bug, but it stops a user doing
their own work; `3` friction; `4` an improvement or a new capability; `5` some day. An agent sets
the number when it files a task, as `skills/jig-task/references/priority.md` says. Positions are
sparse and ordered within a level — the top level holds epics and tasks without an epic, an epic's
level its tasks; a task given a priority takes its place after the last item with the same or a
more urgent number. A write is checked against the clone revision its caller read and refused
`stale-revision` when anything was written since
(adr-20261019-the-queue-is-one-file-written-against-a-revision). `jig queue next` reads it to advise
the task to start: never one already started (those are listed as in progress), one a watcher could
not start now (a run stopped for a person or ended not merged, a `task.md` holding only the stub, a
release's notes task: listed as blocked) or one that waits for
a dependency whose change has not landed, then the lower priority, then position — across levels by
the top-level item. `jig task start` refuses a task the advice outranks unless it is given
`--out-of-order --reason`, which `jig status` shows. Informal synonyms: backlog order, task queue.

## Taken

Said of a task another session is working on: the newest live record under
`.ai/runtime/taken/<id>/` in the main checkout belongs to a session other than the caller's. A
session takes a task by working on it —
`jig task start|bootstrap|set|artifact|finding|autopilot|receipt <id>` or
`jig context … --task <id>` — not by a claim; reading, filing, ordering, shipping and closing are
not taking, and neither is approving a design at the gate (`task gate`, #590). `jig queue next`
never advises a taken task and names it instead; a person takes over a dead session's task by
working on it (adr-20261030-a-task-another-session-works-on-is-not-advised).

## Monitor

`jig monitor`: the live screen in a terminal that says what Jig, or the Agent it started, is doing now: for each
task being worked on, and each session that works without one. It reads and never writes; one look at everything it knows is a **snapshot**, drawn as one of
three **views** (panels, track, columns) (adr-20261226-jig-monitor-reads-what-runs-now). Not the Status Page, which is a
file redrawn when a task changes.

It is for watching work as it happens: what agents do, and what goes on inside Jig's own commands. How tasks stand (their
pull requests, what was merged, set aside or waits for a person) is for `jig status`, the Status Page and Jig UI. An idea for
the screen is held against this first: what tells about a task and not about work going on now does not belong on it.

## Status Page

`.ai/runtime/status.html`: one self-contained page written by `jig status --html` or
`--open` that answers what needs the reader, what is running and how far the specifications
are. Once it exists, the commands that change a task, a spec or a housekeeping result redraw
it, and it reloads itself, keeping the reader's place; one per clone, in the main checkout
(adr-20260924-the-status-page-keeps-the-readers-place). Informal synonyms: dashboard,
status view.
