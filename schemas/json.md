# JSON output

What a command prints with `--json`. Reference: adr-20261015-a-read-is-one-json-envelope.
Written by `scripts/lib/json.sh`, the one place Jig writes JSON, in shell and without `jq`
(ADR-0002). The contract tests are `tests/json.t.sh` (the envelope) and the `--json` tests of
each command's own test file (its `data`).

## The envelope

Every `--json` read prints exactly one line on stdout, whether it succeeded or was refused:

```json
{"schema":1,"revision":1792079790,"generated_at":"2026-10-15T12:00:00Z","data":{...}}
{"schema":1,"revision":1792079790,"generated_at":"2026-10-15T12:00:00Z","error":{"code":"usage","message":"task list: invalid status: bogus"}}
```

| Field | Value |
|---|---|
| `schema` | `1`. Raised only on an incompatible change: a field removed, renamed or given another type. Adding a field is compatible and does not raise it, so a consumer ignores fields it does not know |
| `revision` | the clone's revision: an integer every Jig write raises, one for the clone and all its worktrees. A consumer compares it between reads (different means something changed; equal means Jig wrote nothing) and, from `contract-queue` on, sends it back with a write. Taken before the data is read, so the data is never older than it. `0` before Jig's first write in the clone. The first write starts it at the time in seconds, so its value says nothing but itself: compare it, do not count with it. See "The revision" below |
| `generated_at` | when the read started, UTC, `YYYY-MM-DDTHH:MM:SSZ` |
| `data` | the command's answer, its shape below. Present only on success |
| `error` | instead of `data` when the command refused or failed: `code` and `message`, both strings. `message` is what the command printed after `jig: error:` (possibly several lines, joined by `\n`), or `exited with status <n>` when it said nothing. `code` is one of the failure codes below |

The exit status is the command's: 0 with `data`, non-zero with `error`. What the command says to a
person — warnings, notices — goes to stderr unchanged and never into the envelope. Reading never
touches the network: no forge CLI, no fetch — with three exceptions, `jig pr reviewers --json` and
`jig task pr-status --json`, whose subject is the forge itself (below): each is called when a person
asks, never on a timer; and `jig version --json`, which asks for the newest release at most every few hours (below).

Strings escape `"`, `\` and every control byte (`\n`, `\t`, `\r`, the rest as `\u00XX`); other
bytes pass through as they are, so a value is UTF-8 when what Jig read was. A value Jig has no
fact for is `null`, never an empty string or a missing key.

## Failure codes

`error.code` says why a read was refused, in a word a program can act on; `error.message` says it to
a person and may be reworded. The codes are part of the contract: one is never renamed or given
another meaning without raising `schema`. A new code may be added without raising it — a refusal
that has none yet reads `failed` until it gains one — so a program treats a code it does not know as
`failed`. For the same reason one case of a broad code may move to a new code of its own when callers
need to tell it apart (`already-filed`, out of `already-exists`); the release notes say so. The exit status keeps its meaning whatever the code: non-zero for every refusal.

| `code` | The read was refused because |
|---|---|
| `usage` | the command was given an argument it does not take, an option without its value, or a value outside the ones it accepts (`--status bogus`); `--json` beside an option it cannot be combined with too |
| `not-a-repository` | it ran outside a git repository |
| `not-initialised` | the repository has no Jig: no `.ai/config.yaml`; `jig init` installs it |
| `stale-revision` | a write was sent with a revision that is no longer the clone's: Jig wrote something after the caller read it (`jig queue … --revision <n>`, `jig task resume … --revision <n>`, `jig task pause … --revision <n>`, `jig task set … status consolidated --revision <n>`, `jig task gate … --revision <n>`, `jig task abandon … --revision <n>`, `jig task archive … --revision <n>`, `jig task unarchive … --revision <n>`, `jig spec item … --revision <n>`, `jig spec drop … --revision <n>`, `jig knowledge accept … --revision <n>`). Read again and decide again; nothing was written |
| `not-found` | a reference names no task or epic of this clone, an item, dependency or request that is not in the queue where the command needs it, a task document the task does not have (`jig task artifact read`), a knowledge document that does not exist (`jig knowledge read`) or links no source (`jig knowledge sources --diff`), a spec or a spec's document `jig spec read` does not find, or a spec, phase or item a roadmap write names that the roadmap on the write branch does not have, or a task it would file. Also `jig writes ship` with nothing waiting, and the task a `jig task gate`, `abandon`, `archive`, `unarchive` or `jig spec drop` names; for `jig spec drop` also a task linked to no spec, a spec with no roadmap on the write branch, and a roadmap with no item that names the task; also `jig spec item check --merged` when no unchecked item of the roadmap names a task known to have merged (nothing to check) |
| `not-paused` | `jig task resume` was asked for a task that is neither paused nor parked at the staging branch: somebody resumed it first. Nothing was written |
| `already-paused` | `jig task pause` was asked for a task that is paused already: somebody paused it first. Nothing was written |
| `wrong-checkout` | `jig task resume` has a stash to apply, or `jig task pause --stash` has one to make, and this checkout is not on the task's branch; `message` names the worktree that has it checked out, or says to switch to it; a resume names the command for that, `jig checkout task <id>`, where this checkout can take the branch. Nothing was written |
| `stash-conflict` | `jig task resume` could not apply the task's stash: `git stash apply` refused and applied nothing, it merged the stash with conflicts or stopped part way, or a stash it merged earlier still has unresolved conflicts, or the checkout has unresolved conflicts of its own. The task stays paused and the stash entry is kept |
| `not-closable` | `jig task set <id> status consolidated` was asked for a task Jig does not offer to close: its knowledge decision is not recorded, its pull request is not merged (the forge says so, or cannot be asked), or, on the staging flow, its work is not in the base yet. `message` is the reason word for word, the one the task's `close` action carries. Nothing was written |
| `already-exists` | a write would create what the clone already has: `jig task new` with an id another task holds, `jig queue request` for a request already pending, `jig spec item add` with the text of an item the roadmap has, `jig spec item file` with a `--new` id another task holds. Another id is the remedy. Nothing was written |
| `already-filed` | `jig spec item file` was asked to file an item that already names a task, filed earlier here or in another clone; `message` names that task. Another id does not help: read the roadmap again. Checked before the task id, so an item that names a task is `already-filed` even when the id is taken too. Nothing was written |
| `git-not-allowed` | a write in Jig's own tree was asked for at `agent.git: none`, where Jig commits nothing. `message` names the setting. Nothing was written |
| `write-busy` | another write in Jig's own tree, or a `jig upgrade` that works there, is running in this clone; or another `jig` command has been writing to the same task for 2 seconds (`jig task finding add\|set`, `artifact write\|append`, `set`, `receipt --fixes\|--evidence`, `gate`, `archive`, `unarchive`, `abandon`, `ship` before its commit, `jig spec ship`). Nothing was written; try again in a moment |
| `branch-checked-out` | the write's branch is checked out somewhere, and Jig never moves a checkout; `message` names the path. Nothing was written |
| `branch-diverged` | the write's branch and origin's have diverged. Nothing was written, and nothing is forced. `jig upgrade` answers it when the upgrade's branch here and on origin are not at the same commit: nothing was pushed or merged, and `message` names the git command, or none where each side holds a commit of Jig's with other files and the two cannot be joined |
| `branch-has-other-commits` | the write's branch has commits here that no write of Jig's made and origin does not have: a person's, which a write does not publish. `message` names the branch. Nothing was written. `jig upgrade` answers it for the release's unmerged upgrade branch, of this or another build (`jig/upgrade-<version>[+<build>]`), holding commits Jig did not write when the person's own `agent.git` is not `merge`, and at `merge` too when the branch here and on origin differ, when `--accept-commits` is refused over them or over Jig's files, or when the commits of Jig's upgrade on it disagree on Jig's files: nothing was pushed or merged, and `message` lists those commits and the `jig upgrade --accept-commits <sha>` that accepts them, or says why none can |
| `base-not-on-origin` | the write's base is not on origin, at `agent.git: push` or above: a branch cut from it would carry out whatever is on it, and no pull request could open into it. `message` names the base to push. Nothing was written |
| `write-still-waits` | an earlier write of the same target still waits where this one cannot follow: for another base than this edit's (an epic opened or finished since), or as edits that never reached origin above a write whose pull request was closed unmerged or whose branch origin deleted. `message` names the branch, and what to do. Nothing was written |
| `tree-in-the-way` | an unfinished write or `jig upgrade` left something at Jig's tree that git will not remove. `message` names the path for a person to delete; a retry does not clear it. Nothing was written |
| `commit-refused` | git refused the commit in Jig's own tree; `message` holds what it said. A project's pre-commit hook that refuses an upgrade's commit there is no such failure: the upgrade goes on in the checkout (`fell_back`). This edit was not committed (for `jig upgrade`: nothing was left, no branch and no tree); an earlier one that already waits on the branch still waits |
| `epic-missing` | a roadmap write found its spec on an open epic that is neither here nor on origin. Nothing was written. `jig spec read` of such a roadmap refuses with it too: there is nothing current to read |
| `not-linkable` | `jig spec item file` cannot link this task or file this item: the task is finished, started or linked to another spec, or the item is checked. Nothing was written |
| `not-proposed` | `jig knowledge accept` or `reject` named a document that is not a proposal — for `reject`, nor an accepted stub whose source is `changed`, `unrecorded` or `missing`: decided already, on the branch if that decision still waits. Nothing was written |
| `not-on-base` | `jig knowledge accept`, `reject` or `reviewed` with `--json` or `--revision` named a document this checkout has and the base the decision is judged on does not — for `reject` of a stub, also a change to its source the base does not carry: not committed, or not on origin's base. Nothing was written |
| `not-on-branch` | the base has it and `knowledge/decisions`, cut before it got there and still waiting, does not, and taking the base into that branch conflicts (the message names the files). A decision that needs the base and does not conflict takes it in, one merge commit on the same branch, and joins the pull request that waits (adr-20261115-the-decisions-branch-takes-in-the-base). Nothing was written; merge or close the decisions waiting, then decide |
| `source-missing` | `jig knowledge accept` or `reviewed` named a stub whose source is missing, invalid or not tracked. Nothing was written |
| `upgrade-blocked` | `jig upgrade` would not start here and changed nothing. Where the upgrade works in the checkout (no `origin`, `git.branch_per_task: false`, no commit yet, or `upgrade.merge: human` below `push`): uncommitted changes, a started task's branch checked out, `jig verify` running in this checkout, or line endings Jig's files are not pinned against. Where it works in Jig's own tree: only the line endings reason, since nothing in the checkout is touched. For `jig upgrade --land`: uncommitted changes, a checkout on another branch than the base or the upgrade's, the base checked out in another worktree, or a base that cannot be fast-forwarded to origin's. `message` lists every reason, one per line, each with what to do |
| `unreleased-source` | `jig init` or `jig upgrade` in copy mode (dry run too) found the framework source checkout not at the release tag of its version, or at it with uncommitted changes, and `--unreleased` was not given. `message` names where the checkout stands and the two ways out. Nothing was changed |
| `source-without-bundle` | `jig init` or `jig upgrade` in copy mode (dry run too) found the framework source without `scripts/jig.mjs`, the bundle a copy-mode project runs, so the project's jig would not start. `message` names the ways out: take a release (the installer or `jig self-update`), or bundle that code in a copy that is not your working checkout and give it with `--from`. Nothing was changed |
| `unknown-key` | `jig config set --json` was given a name no reader of Jig reads. Nothing was written |
| `not-local` | `jig config set --json` was given a key Jig reads but only the team's `.ai/config.yaml` answers for. Nothing was written |
| `invalid-value` | `jig config set --json` was given a value its key does not accept: outside the fixed set, not a number, not a duration. Nothing was written |
| `secret-key` | `jig config set --json` was asked to put a secret (`notify.telegram.token`) on a command line, which Jig never does. Nothing was written |
| `not-merged` | `jig upgrade --land` found the upgrade's pull request still open on the forge; or `jig upgrade` with `upgrade.merge: human` found the upgrade to this release already on an unmerged upgrade branch, of this or another build (`jig/upgrade-<version>[+<build>]`) whose pull request the forge reports open (with `agent`, that branch is carried on instead) — the upgrade is done and waits for its merge, and `message` names the pull request's URL. Nothing was changed; merge it and run `jig upgrade --land` |
| `not-on-staging` | `jig task promote` found none of the task's own work in the tested staging commit, by history or by content (a squash or rebase merge). Nothing was pushed and no pull request opened |
| `behind-staging` | `jig task promote` found own commits of the task whose work the tested staging commit does not have, by history or by content, pushed or not: a fix made after the test. Nothing was pushed and no pull request opened |
| `carries-staging` | `jig task promote` found the staging branch merged into the task's branch: its pull request would take untested work of others into the base. Nothing was pushed and no pull request opened |
| `base-conflict` | `jig task promote` found the task's branch in conflict with the base branch; without `--json` the command exits 3, with it this refusal carries the paths in `message`. Whoever merges the base into the task branch resolves it. Nothing was pushed |
| `shallow-clone` | `jig task promote` ran in a shallow clone, where what a commit contains cannot be told. Nothing was pushed |
| `forge-unavailable` | the command could not ask the forge: no forge for this clone, its CLI missing or not signed in, or the call failed (`jig pr reviewers`, `jig task land --by human`, `jig task promote --json`, `jig task request-review`, `jig task merge-pr`, `jig task pr-status`, `jig upgrade --accept-commits`); or `jig task merge-pr` without `--by human` cannot tell whether the merge is a release. `message` holds why |
| `ci-red` | a person's merge (`jig task land --by human`, `jig task merge-pr`) found a check of the pull request failed. Looked at once, never waited for. Nothing was merged |
| `ci-pending` | the same, with a check still running (CI is looked at once, never waited for). Nothing was merged |
| `ci-none` | the same, with no check run on the pull request. Nothing was merged |
| `not-approved` | `jig task merge-pr`: the pull request has changes requested or still waits for a reviewer (`message` says whom). `jig task land --by human`: the pull request is not approved (`message` says changes requested, whom it waits for, or no review) and `git.staging_review` does not let it land without one, or `--without-review` was not given. Nothing was merged |
| `review-required` | `jig task land --by human --without-review` under `git.staging_review: require`: only an approval lands it. Nothing was merged |
| `conflict` | `jig task land --by human`: the pull request conflicts with the staging branch. A person's landing never merges directly; the agent lands it (`jig task land <id>`, with `--asked` at git level `pr`), and `message` names the way at the level the agent has. No temporary tree was made. `jig task merge-pr`: the pull request conflicts with its base. Nothing was merged |
| `draft` | the pull request is a draft, which is never landed |
| `mergeable-unknown` | the forge could not say whether the pull request merges cleanly; ask again |
| `merge-blocked` | `jig task merge-pr`: GitLab holds the merge back for something no other code names: unresolved discussions, a branch that must be rebased, a blocking merge request, an external status check, a policy and the like. `message` says what. Nothing was sent |
| `forge-refused` | the forge refused the merge, or the repository allows no merge method the landing needs, or the pull request's head is not the commit that was shipped: branch protection, a required review, rights. `message` holds the forge's reason (on GitLab, what the merge request says holds it). Nothing was forced |
| `no-pull-request` | the task has no pull request to act on |
| `pull-request-closed` | the task's pull request is closed unmerged (`jig task request-review`: or merged, where nobody is asked to review any more) |
| `wrong-flow` | the command does not apply to the task in this project: not on a sound `staging` flow, cut from a base other than `git.base_branch`, or `git.staging_land: external`; `jig task land` on a pull request that goes into another branch than the staging branch (`pr_into`, or the forge's base when `pr_into` is not recorded; into the base branch `message` names `jig task merge-pr <id> --by human`); `jig task merge-pr` on a pull request that goes into the staging branch (the local guard for a task whose `pr_into` is empty or the staging branch, the forge's base after it; `message` names `jig task land <id> --by human`), and without `--by human` on one into the base branch of a staging flow, unless it changes the flow itself: merging it is the human's (`message` names `jig task merge-pr <id> --by human`) |
| `not-ready` | `jig task land --by human`: the ship's gates do not pass (the knowledge decision, a blocking finding, the review receipt, the route's records); `message` is their text |
| `not-shipped` | the task's branch is not on origin as shipped: it has commits origin does not, or origin has no such branch |
| `persons-merge` | the merge of this pull request is a person's: `jig task merge-pr` without `--by human` on a release's pull request that `jig task ship` would leave open (it raises the version into the default branch, and somebody answers, or `release.merge` is `human`, or the release is `major`), or on the final pull request of an epic that a round is on. `message` names `jig task merge-pr <id> --by human`. Nothing was merged |
| `notes-stale` | a release's notes no longer reach the base's tip, found right before the merge (`jig task merge-pr` on a pull request that raises the version) |
| `reviewer-unknown` | `jig task request-review`: a `--reviewer` names nobody the repository may ask, several people (`message` lists them), or a team. Only people are asked. Nobody was asked |
| `autopilot-running` | the task's autopilot run is `on`: the agent is on it. For `jig task gate`, a human approval of a task whose unattended run is `on`: the approval there is the agent's. Nothing was written |
| `autopilot-stopped` | `jig task gate` without `--by agent` for a task whose unattended run is `stopped`, at its repair limit or before it: nobody answers there, and `message` names the way on (an answer to the stop, or a handover). Nothing was written |
| `no-gate` | `jig task gate` was asked for a task that has no human gate: its class is not T3 or T4, or it has no `design.md` to approve. Nothing was written |
| `already-archived` | `jig task archive` was asked for a task that is archived already: somebody archived it first. Nothing was written |
| `not-archived` | `jig task unarchive` was asked for a task that is not archived: somebody unarchived it first. Nothing was written |
| `wrong-status` | the task's status does not let the command run: `jig task archive` of a `consolidated` task (its work is in git and its workspace is purged, not kept), `jig task abandon` of an `archived` one (`jig task unarchive` first), `jig spec drop` of a task that is neither `abandoned` nor archived from `abandoned`. Nothing was written |
| `already-closed` | `jig spec drop` found every item that names the task checked already, or `jig spec item check` was asked for an item that is checked already: somebody closed it first. Nothing was written |
| `ship-running` | a `jig task ship` of the task is waiting for CI and lands the pull request itself (`shipping` in `jig task list --json`). Nothing was written |
| `git-level` | a command without `--by human` at an `agent.git` (`agent.git_staging` for a task whose pull request goes into the staging branch) below what it needs: `jig task promote --json` and `jig task request-review` below `pr`, `jig task merge-pr` below `merge`. The action is the person's, not the agent's |
| `not-finished` | `jig checkout base` ran in a checkout whose branch is not a finished task's: the base branch, a detached HEAD, an epic or spec branch, a branch Jig did not make, or a task still open whose work is not in the base |
| `checkout-moved` | `jig checkout base --from <branch>` ran in a checkout that is on another branch now: the card it was offered from is out of date |
| `checkout-in-use` | `jig checkout base` ran in a checkout where another task's work is recorded as going on |
| `uncommitted-changes` | `jig checkout base` ran in a checkout with changes git would carry over or lose: a modified, staged or untracked file |
| `verify-running` | `jig checkout base` ran in a checkout where a `jig verify` is running |
| `base-elsewhere` | `jig checkout base` could not take the base branch because another worktree has it checked out |
| `base-missing` | `jig checkout base` found no local base branch to go back to |
| `failed` | any other refusal: one that names no code of its own, a fault of the environment (a checkout that cannot be read, a failed command), or a producer that printed nothing |

A refusal names its code with `jig_fail <code> <message>` (`scripts/lib/common.sh`); `jig_die
<message>` is `failed`. Both print the same `jig: error: <message>` to a person. Inside a `--json`
read `jig_fail` also prints its code on the line before the message, behind a unit separator
(`\037jig: code: <code>`), and `json_run` takes the code from the marker right before the message it
reports and removes every marker from the stderr a person sees. A refusal without such a marker
next to its message — `jig_die`, a message printed by hand, a child `jig` — is `failed`, and so is a
marker that is not a code (lowercase words joined by `-`). `tests/json.t.sh` pins the mechanism; the
`--json` tests of each command pin the code of each of its refusals.

## The revision

What raises it: every write Jig makes to a record a read can report — a task's state, its
artifacts and `task.md`, the autopilot journal, findings, the review receipt, a spec's files
(`new`, `epic`, `done`, `close`, `remove`, `link`, and the unlink `remove` does), knowledge
documents (`new` and every frontmatter change), settings (`jig config set|unset`), the pull
request and CI cache housekeeping writes, the knowledge counts a full `jig status` saves (when a
count changed), and a
housekeeping run (once, when it ends; not `--dry-run`). One write raises
it at least once; a command that writes several times raises it several times.

What does not: a read, Jig's caches and records of what it is doing (the context cache, the
checkout record, the status page, the verify run), an idea draft (`jig spec draft write|rename|drop`,
and the draft `jig spec ship` moves to trash — no read reports one; the status page is redrawn), and — the accepted risk — **a file changed by
anything but a Jig write**: edited by hand, or by git, whoever ran it — a person's `pull` or
`checkout`, and Jig's own git steps too (the base checked out and fast-forwarded after a ship merges, a spec's
branch switch, `upgrade` and `init` placing files).
The base checked out and fast-forwarded when a checkout leaves a finished branch (`jig checkout base`, and
the switch housekeeping makes) does raise it. A consumer that must see those
watches the files as well.

Reference: adr-20261016-the-clone-revision-is-a-claimed-name.

## `jig task list --json`

The tasks `jig task list` would show with the same arguments: live ones by default, every task with
`--all`, one status with `--status <s>`. `--json` may stand anywhere among them; `--goals` changes
nothing, since the goal is always in the data.

```json
{
  "tasks": [ <task>, ... ],
  "hidden": 4,
  "housekeeping": {"ran_at": "2026-10-15T09:00:00Z", "forge": "github"}
}
```

| Field | Value |
|---|---|
| `tasks` | one object per task, sorted by id |
| `hidden` | how many finished tasks (`consolidated`, `abandoned`, `archived`) the selection left out; `0` with `--all` or `--status` |
| `archived` | how many of the `hidden` tasks are `archived`, so a reader knows whether there is anything to ask for with `--status archived`; `0` with `--all` or `--status archived` (they are in `tasks`) |
| `housekeeping` | the last `jig housekeeping` run the flags below come from: `ran_at` (UTC) and `forge` (`github`, `gitlab`, `none`, `failed`, or `null` for a log older than the field); `null` when housekeeping never ran in this checkout |

A task:

| Field | Type | Value |
|---|---|---|
| `id` | string | the task id |
| `class` | string or null | `T0`–`T4`; `null` while unclassified |
| `status` | string | `active`, `ready`, `consolidated`, `abandoned`, `archived` (schemas/state.md). `archived` is compatible with schema 1 because an archived task appears only to a caller who asks for it (`--status archived` or `--all`); a reader that lists the default selection never meets the value |
| `archived_at` | string or null | `YYYY-MM-DD`; `null` unless `status` is `archived` |
| `archived_reason` | string or null | `abandoned`, `stale`, `manual` or `absorbed`; `null` unless archived |
| `archived_from` | string or null | the status before the archive, `active`, `ready` or `abandoned`; `null` unless archived |
| `absorbed_into` | string or null | the task that absorbed this one whole; `null` otherwise |
| `absorbs` | array of strings | ids of the tasks this one absorbed whole; `[]` when none |
| `absorbs_partly` | array of strings | ids of the tasks this one takes part of; `[]` when none |
| `partly_in` | array of strings | ids of the tasks that take part of this one; `[]` when none |
| `issue` | string or null | the tracker issue the id starts with |
| `goal` | string or null | the first paragraph under `## Goal` in `task.md`, joined into one line, HTML comments (`<!-- … -->`) left out; `null` when nothing is left |
| `knowledge_consolidated` | boolean | the knowledge decision is recorded |
| `paused` | boolean | |
| `pause_request` | object or null | a pause asked of the task and not yet honoured (`jig queue request`): `{"requested_at", "reason"}`, `requested_at` UTC, `reason` `null` when none was given; `null` when none is pending. It holds until the task's next autopilot stage boundary pauses the task, a `jig task pause`, or a `jig queue cancel` |
| `created_at`, `updated_at` | string or null | `YYYY-MM-DD` |
| `branch` | string or null | `null`: the task has not been started |
| `base_branch` | string | the branch the task is judged against and lands on (`jig_task_base`): its recorded base, else `git.base_branch` |
| `staging` | string or null | only in a project on the staging flow (`git.flow: staging` with a `git.staging_branch` `jig doctor` accepts); absent on any other flow. `on`: some work of the task's own (what its branch reaches and its base does not) is in `origin/<git.staging_branch>`, and every own commit outside it is a merge that brings the base in; `behind`: another own commit is not in it yet — a fix after the task landed there, pushed or not. `null`: none of its own work is there, or it has no branch. Derived from git by the branch's name on every read (`stagingStates`, core/staging/parked.ts), never stored, never from the forge. A commit is there by history, or by content where a squash or rebase merge made a new one (adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent) |
| `parked` | object or null | only in a project on the staging flow, beside `staging`; absent on any other flow. `{"reason", "hint", "review"}` when the task waits at the staging branch: `reason` `review` (a pull request from its branch into the staging branch is open — the forge cache's newest, or the one `jig task ship` just opened, until the cache has it) or `signal` (its own work is on the staging branch, `staging: on`, and it waits for "prepare for prod"); `hint` `landing` when the reason is `review`, `git.staging_land` is `pr`, this clone's `agent.git` (`agent.git_staging` when set) is below `merge` — the person lands it — and the review is over: the pull request is approved as the forge cache holds it (`review.state` `approved`), or `git.staging_review` is `none` — else `null`; a review nobody has read yet (`review` `null`) is not an approval. `review` is the review object `{"state", "waiting_for"}` for a task parked for `review`, `null` for `signal` and when the cache cannot say (below): `state` `approved`, `changes` (somebody asked for changes), `waiting` (a requested reviewer has not answered) or `none` (nobody approved), `waiting_for` the logins still requested (an empty array when nobody). The same shape `jig task pr-status --json` prints as `review`. The pull request is the task's own: the one its `pr_url` names while the cache has it going into the staging branch, else the cache's newest from its branch into the staging branch. `null` when it is not parked: it is not `ready`, a person took it back for a fix (`park_resumed_at`, until its next `jig task ship`, at any `agent.git` level, or a `jig task park`), its base is not `git.base_branch`, it has a pull request into its base that is open or merged (or `promote_url`), or neither holds. Derived on every read from git and the forge cache (`jig_parked_states`, common.sh), never stored (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status) |
| `spec` | object or null | the spec the task was filed from: `{"id", "title", "phase", "epic", "issue"}`, from the `Spec: .ai/specs/<id>/ — Phase <n>` line of its `task.md` (`jig_spec_link`). `id` is the spec's id; `title` the first heading of its `spec.md` (what `jig spec list` shows), `null` when the spec is not in this checkout or has none; `phase` the link's phase number (integer), `null` when the line names none; `epic` the branch its `roadmap.md` declares (`Epic: <branch>`, open or finished), `null` when it declares none or the spec is not in this checkout; `issue` the tracker issue its `roadmap.md` declares every item shares (`Issue: <issue>`, schemas/spec.md), `null` when it declares none, the line is not a whole issue by `task.issue_pattern` or disagrees with another, or the spec is not in this checkout — a hook tells an item of a shared card (the task's `issue` equal to `spec.issue`; a task linked before the line was written may carry another) from one with a card of its own (`epic` set, `issue` null). `null` for a task without a link, and for one whose `task.md` links two different specs. Read offline from the files, no process per task |
| `worktree` | object or null | `{"path", "uncommitted"}`: the worktree, other than the checkout the command ran in, that has the task's branch checked out, and how many files there differ from its HEAD |
| `gate` | object or null | a T3/T4 design's gate: `{"state", "by", "questions", "answer"}`. `state` `waiting`, `answered` (a person answered this design with `jig task gate <id> answered` and it has not been rewritten since; once it is, the state is `waiting` again), `changed` (the design moved after approval) or `approved`; a program that meets a state it does not know shows the gate as waiting. `by` `human` or `agent`, `null` unless `approved` or `changed`. `questions`: the `## Gate questions` section of the current `design.md` (below), `null` when the design has none. `answer`: the last line of the task's `gate-answers` journal, `{"text", "at", "by", "design"}` — the person's words, when (UTC), `human`, and the hash of the design they answered (different from the current one once the design was rewritten) — or `null` when nobody answered at this gate (adr-20261119-a-gate-takes-an-answer). `null` for any other class, or before `design.md` exists |
| `autopilot` | object or null | the task's autopilot run: `state` (`on`, `stopped`, `done`), `mode` (`attended`, `unattended`), `repairs` (integer), `stage` and `stage_at` (the last stage the current run entered), `stop_reason` and `stop_at` (the journal's last stop), `phase` (`<spec-id>/<n>` for a task of a phase run), `handover_at` (when a person took the stopped run over, `jig task autopilot <id> handover`), `answered_at` (when a person answered the stop and nothing has resumed the run since, `jig task autopilot <id> answer`); each `null` when there is none. `null` when the task never ran on autopilot |
| `route` | object or null | the stages of the task's route and where it stands on them: `{"stages": [{"name", "state"}], "current"}` (below). `null` for a task with no class |
| `pull_request` | object or null | the task's own pull request: `{"url", "state", "ci", "fetched_at", "base", "mergeable", "review"}`. It is the one `jig task ship` opened (`pr_url`), found in the forge cache by its address; when the cache does not have that address, or no `pr_url` is recorded (the pull request was opened by hand), the cache's newest from the task's branch into where its pull request goes: the staging branch on the staging flow for a task cut from `git.base_branch`, otherwise the task's base. `null` when `pr_url` is empty and the cache has none. `url` is `pr_url`, else the cache's address (`null` when it has none). `state` (`open`, `merged`, `closed`) and `ci` (`green`, `red`, `pending`, `none` — no check ran) are what the last `jig housekeeping` heard from the forge, at `fetched_at` (UTC), read from the forge cache below; each `null` when the cache does not say — no cache, no entry, or, for `ci`, a pull request that is not open or a forge whose list carries no checks (GitLab). `base` is the branch the pull request goes into (the cache's line, else where it should go), `mergeable` `mergeable` or `conflicting` for an open one (`null` otherwise), and `review` the review object `{"state", "waiting_for"}` as in `parked`, `null` when the cache holds none: the pull request is not open, an older cache line, a line `jig task ship` recorded before housekeeping ran, a forge that was not asked (GitLab asks only for merge requests into the staging branch, on the staging flow) or one that could not say |
| `promotion` | object or null | only in a project on the staging flow, right after `pull_request`; absent on any other flow. The pull request that carries the task's work from the staging branch into the base branch: `{"url", "state", "ci", "mergeable", "fetched_at"}`, read from the cache's newest line from the task's branch into its base, `url` from it or else from the address `jig task promote` recorded (`promote_url`); each `null` when the cache does not say. `null` when the cache has no such line and no `promote_url` is recorded, and for a task whose base is not `git.base_branch`: an epic's task is never promoted |
| `shipping` | object or null | `{"since"}` while a `jig task ship` of this task waits for CI and merges the pull request itself (`agent.git: merge`): `since` is when it began waiting (UTC). `null` when none does: no ship, its process is gone, or the `deadline` it wrote (its CI timeout plus 15 minutes) has passed. Read from `<clone root>/.ai/runtime/shipping/<id>`, which the ship writes and removes; a read deletes nothing |
| `housekeeping_flags` | array of strings | the flags of the last housekeeping run that still stand for the task — `needs-consolidation`, `wrong-base`, `abandoned?`, `worktree-kept`, `base-unreleased`, `STALE_CANDIDATE`, `findings-unreadable` — after the same local recheck the status page makes (a closed task is no longer `needs-consolidation`); `[]` for none |
| `waivers` | array of objects | the gate hooks a person waived for this task (`jig task waive`), in the order of its `waivers` file: `{"gate", "path", "date", "reason"}`, every value a string; `[]` for none (adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task) |
| `actions` | array of objects | what a person may do next with the task: every row of the actions table below, in its order |

### Route

`route.stages` lists the stages `jig task route <id>` prints on its `route:` line, in its order and with its names (`human gate`,
`architecture review`), at the task's depth (full, lean, hotfix). Each stage has a `state`:

| `state` | Meaning |
|---|---|
| `passed` | the task is past it |
| `current` | the task is at it |
| `ahead` | the task has not got to it, or has to go through it again (a repair sends a task back) |
| `unknown` | Jig has no record that says. It does not mean the stage was skipped |

The records are the autopilot journal (the marks a stage made before the run started included), or without autopilot the marks
`jig context resolve --task <id> --stage <stage>` writes, then `gate.state`, `knowledge_consolidated` and `status` of the same
row. A document of a stage alone is not a record of it. The states follow these rules:

- A closed task (`consolidated`): a stage with a record is `passed`, `consolidate` is `passed`, the others are `unknown`; nothing is `current` or `ahead`.
- A task with no record: every stage `ahead` for an `active` task not yet started, an approved gate included. Any other is all `unknown`, but for an approved gate and the `verify` of a `ready` task, which are `passed`. The two rules after the next one do not apply to it.
- Otherwise the task stands at the stage that goes on, else at the last one entered. A stage before it is `passed` with a record and `unknown` without one; a stage after it is `ahead`. A stage a `handover` cut off is `unknown`, and so is one an `end` cut off before the knowledge decision; a stopped run keeps its stage `current`.
  - `human gate` follows `gate.state`. `approved`: `passed`, and no stage before it is `current`. `waiting`, `answered`, `changed` while the task is before `implement`: the gate is `current`. From `implement` on, a gate that is not `approved` is `unknown`.
  - `consolidate` is `current` once the knowledge decision is recorded, no other stage goes on and no gate waits, and `passed` only when the task is closed. The stages before it are then `passed` or `unknown`, never `ahead`.
- An `abandoned` or `archived` task has nothing `current`: what was is `unknown`. Read `status` first.

`current` is the name of the stage that is `current`, or `null`. At most one stage is `current`, and it is the one `current`
names. The exception is a stage that goes on and is not on the route: then `current` names it and no stage in `stages` is
`current`. A class changed on the way does it (`plan` of a task lowered to T1), and so does a stage run by hand: `analyze`
during the discovery of a T3, `review` of a T1.

Known gaps without autopilot: `plan`, `design`, a T4's `specify` and `alternatives`, and the repair after a review leave no
mark, so `current` stays at the stage before, and such a stage reads `unknown` once the task is past it. Work gone on with by
hand after a run's `end` leaves no mark either. A run a person took over (`handover`) is read from its journal and the marks
made after it.

`autopilot.stage` is not the same field: it is written with hyphens (`architecture-review`), is `null` again after a resume and
stays after the run has ended. `route` in `jig metrics --json` is something else too: an array of names.

### Actions

What a person may do next with a task, as Jig decides it from the task's state
(adr-20261015-one-table-of-what-a-person-may-do). One table in Jig (`_task_actions`,
`scripts/lib/task.sh`); a consumer shows it and keeps no copy. Every task carries every row:

```json
{"id": "pause", "command": "jig task pause booking-message", "offered": true, "reason": null}
```

| Field | Type | Value |
|---|---|---|
| `id` | string | the action, one of the ids below; stable |
| `command` | string | the Jig command that takes it, with the task's id; a word in `<…>` is a value the person supplies — `<text>`, `<Tn>`, `<file>` |
| `offered` | boolean | `true` when the command accepts the action on the task's state as it is |
| `reason` | string or null | why it is not offered: the command's own refusal, word for word, or the table's for a move that makes no sense in this state; `null` when offered |

| `id` | `command` | Offered when |
|---|---|---|
| `start` | `jig task start <id>`, or `jig task start <id> --out-of-order --reason <text>` when `jig queue next` advises another queued task the one to start outranks this one (the command would refuse the plain form: the reason says which task first in the queue and what to do) | the task has not been started |
| `pause` | `jig task pause <id>` | it is not paused |
| `resume` | `jig task resume <id>` | it is paused, or parked at the staging branch (`parked` is not `null`) |
| `request-pause` | `jig queue request task:<id> pause` | it is not paused, no pause of it is requested, and it has been started: a task nobody started enters no stage, so no stage would take the request, and the reason sends the person to `pause` (the command still takes it) |
| `cancel-pause-request` | `jig queue cancel task:<id> pause` | a pause of it is requested |
| `approve-gate` | `jig task gate <id> approved` | a T3/T4 design waits at its gate (`waiting`, `changed` or `answered`), and the gate is a person's: not in a clone or a run where nobody answers (`autopilot.unattended`) |
| `answer-gate` | `jig task gate <id> answered --answer <text>` | as `approve-gate`, and also while the gate is `answered` (a second answer adds to the first); never for an approved design that has not changed |
| `answer-stop` | `jig task autopilot <id> answer --answer <text>`, with ` --by human` for an unattended run | its autopilot run is `stopped`, and an unattended one has repairs left |
| `handover` | `jig task autopilot <id> handover --by human --answer <text>` | its autopilot run is `stopped`, in either mode, at the repair limit or before it (adr-20261108-a-person-takes-over-a-stopped-run) |
| `set-class` | `jig task set <id> class <Tn>` | the task is live |
| `ship` | `jig task ship <id> --message-file <file>` | the git level (`agent.git`, `agent.git_staging` for a task whose pull request goes into the staging branch, or `autopilot.git` for a run) is not `none`, the knowledge decision is recorded, no P0/P1 finding blocks, the review receipt is current, the route has its records, the task is started on a branch other than its base, and its pull request is not merged |
| `land` | `jig task land <id> --by human` | the project is on a sound `staging` flow with `git.staging_land: pr`, the task is cut from the base branch, it opened a pull request that does not go into another branch than the staging branch (`pr_into`) and the forge cache does not call merged or closed, the ship's gates pass (the knowledge decision, no blocking finding, a current receipt, the route's records), its autopilot run is not `on` and no `jig task ship` of it is waiting for CI. The git level is not read: the button is a person's decision. Whether the pull request is approved, conflicts, or the branch carries the staging branch is the command's, asked when it runs |
| `request-review` | `jig task request-review <id> --reviewer <login> --by human` | the task is live, it opened a pull request the forge cache does not call merged or closed, and its autopilot run is not `on`. The login is a placeholder the person fills in (`jig pr reviewers --json` lists whom to offer). The git level is not read |
| `merge` | `jig task merge-pr <id> --by human` | the task is live, on a staging flow, a task cut from the base branch qualifies when its pull request went into the base (`pr_into` is another branch than the staging branch: a task that changes the flow itself), or when no ship recorded where it went (an older Jig's: the command asks the forge and refuses one into the staging branch); otherwise its pull request goes into its own base (not the staging branch: that one is `land`), the forge cache does not call it merged or closed, its autopilot run is not `on` and no `jig task ship` of it is waiting for CI. Withheld too while the forge cache says its checks are red or pending, or that it conflicts: the table may withhold more than the command refuses, which looks at the forge itself, now. The git level is not read |
| `promote` | `jig task promote <id> --by human` | the project is on a sound `staging` flow, the task is cut from the base branch, it waits at the staging branch for the test (`parked.reason` is `signal`) and its autopilot run is not `on`. The git level is not read |
| `pr-status` | `jig task pr-status <id> --json` | the task opened a pull request. It asks the forge when run |
| `close` | `jig task set <id> status consolidated` | the knowledge decision is recorded, and the task opened no pull request or the forge cache says it merged; on the staging flow also its work is in the base: its promotion merged, or its branch is in the base |
| `abandon` | `jig task abandon <id>`, with ` --reason <text>` for a task whose `task.md` has a `Spec:` line | the task is live |
| `archive` | `jig task archive <id>` | the task is `active`, `ready` or `abandoned` |
| `unarchive` | `jig task unarchive <id>` | the task is `archived` |
| `reopen` | `jig task set <id> status active` | the task is `abandoned` |
| `drop-item` | `jig spec drop <id> --json` | the command's own guard finds nothing to refuse in this clone's local refs: the task is `abandoned`, or archived from `abandoned`; it is linked to one spec; `agent.git` is above `none`; an item that names it is unchecked in the roadmap on the base the write goes into (the default branch, or the open epic the roadmap declares) and on the spec's own branch `spec/<sid>` whenever this clone has it; and that branch holds no commits no write of Jig's made, is not checked out in a worktree, and holds no earlier write that still waits to go into another base (`write-still-waits`, judged from the write's record). `reason` is the command's own refusal, word for word. Read from local refs, never fetched, so a roadmap this clone has not got yet withholds the row. The command closes the item in Jig's own tree |
| `switch-to-base` | `jig checkout base --from <the task's branch>` | the task's branch is the one this checkout stands on, it is finished (the task is `consolidated`, `abandoned` or `archived`, or its pull request is merged and the branch holds nothing after it), and the command's own guard finds nothing in the way: no uncommitted or untracked file, no `jig verify` running here, the base not checked out in another worktree and present here, no other task's work recorded as going on in this checkout (the checkout's occupants). `reason` is the command's own refusal (`checkout base: ...`), word for word; for a task whose branch is not the checkout's it is `checkout-moved`'s. The one row judged by the checkout the table is read in; this and `jig checkout base` raise the revision |

A `consolidated` task offers nothing, an `abandoned` one only `reopen`, `archive` and `drop-item`, an `archived` one only `unarchive` and, when it was archived from `abandoned`, `drop-item` — except, for both,
`cancel-pause-request` while a pause of it is still requested, and, for all three, `switch-to-base` while its branch is the checkout's.

The rule is one-way. An action offered is one its command accepts on the task's state, because the
table asks the command's own guard; the table may withhold more than a command refuses (a finished
task, a design already approved, a merged pull request). What a command refuses for reasons that are
not the task's state is checked when it runs, never here: the checkout it runs in (`switch-to-base` is the one row the table judges by it: it is read in the checkout the listing runs in; `ship` runs where
the task's branch is checked out — its `worktree`, when it has one — and so does `resume` when the
pause recorded a stash, which it applies there; a `resume` without a stash runs in any checkout;
`start` wants a clean, unoccupied checkout), what is staged, the network, and the value a person types (`set-class`
lowering a class needs `--reason`, and is refused below T3 where nobody answers). `close` is judged
by the forge cache, never the forge: a cache that says `merged` is final, and one behind the forge
withholds a close until the next `jig housekeeping`.

New ids may appear without `schema` changing, so a consumer ignores ids it does not know.

### The forge cache

A read never asks the forge, so pull request state comes from `.ai/runtime/forge-cache`, which
`jig housekeeping` writes from the lists it already fetches (not on `--dry-run`): `gh pr list
--state all` (or `glab mr list --all`, 100 at most) for states, and on GitHub a second `gh pr list
--state open` for the checks, the mergeable word and the review of the open pull requests — two
calls a run, whatever the number of tasks. GitLab's list carries no approvals: on the staging flow
housekeeping asks for each open merge request into the staging branch, and for no other, one
approvals call each, unless the line already holds a review for the same head commit whose `<reviewed_at>` is under 15 minutes old. `jig upgrade` that leaves its pull request open adds that one line itself, `open`, with
`<ci>` and `<mergeable>` `-`, in place of an older line for the same branch and base; the next
housekeeping run replaces the whole file. One line per pull request, newest
first as the forge lists them, written atomically, `#` lines are comments:

```
<head>	<base>	<state>	<ci>	<fetched_at>	<head_commit>	<url>	<mergeable>	<review>	<waiting_for>	<reviewed_at>
```

`<ci>` is `-` when it was not asked; `<head_commit>` and `<url>`, the pull request's head and its
address, are `-` when the forge did not say. `<mergeable>` is `conflicting` or `mergeable` for an
open pull request the forge has judged against its base (GitHub's `mergeable`, asked in the same
second call; GitLab's `detailed_merge_status`, and its `has_conflicts` for `conflicting`, in its one list), `-` otherwise. `<review>` is
`approved`, `changes`, `waiting` or `none` for an open pull request whose review was asked (the
words of `jig task pr-status`; GitHub's decision and reviews are read once, in the open list's call),
`-` otherwise and when the forge could not say; `<waiting_for>` is who is still requested as a
reviewer, logins comma-separated, `-` for nobody or not known; `<reviewed_at>` is optional, written only for a GitLab review, the UTC time the review was asked. An open pull request the second
call lists but the first (the newest 200) does not gets its own line, after the others. A line written
before a column existed ends before it and reads as if each missing one were `-`. A task's entry is the first line for its branch and base, the
join housekeeping's own remote state uses. A run whose forge did not answer, or that has no forge,
leaves the last cache as it is: an old entry says how old it is through `fetched_at`, and is never
refreshed by a reader. The file lives in the checkout that owns the task workspaces; a worktree
borrowing them (ADR-0029) reads the owner's and its own housekeeping writes none.

## `jig spec list --json`

The specs `jig spec list` shows, in the same order, each with its roadmap as data. It takes no
argument but `--json`.

```json
{"specs": [ <spec>, ... ]}
```

A spec:

| Field | Type | Value |
|---|---|---|
| `id` | string | the spec id, its directory under `.ai/specs/` |
| `title` | string or null | the first `# ` heading of `spec.md`; `null` without one |
| `summary` | string or null | the spec's short description: the `Summary:` paragraph in the head of `spec.md` (schemas/spec.md), its lines joined by one space; `null` without one, when it is empty, or when it is still the template's `<…>` placeholder. Bytes that are not UTF-8 are dropped from it |
| `missing_files` | array of strings | which of `spec.md` and `roadmap.md` are missing — what the text form calls `incomplete`; `[]` for none |
| `release` | string or null | `patch`, `minor` or `major` from the roadmap's `Release:` line (schemas/spec.md); `null` when it has none, or one `spec epic` and `spec ship` would refuse |
| `epic` | object or null | the roadmap's `Epic:` line, below; `null` when it has none |
| `waiting` | object or null | an edit of this roadmap committed in Jig's own tree that has not landed: a [write](#jig-writes---json) with `progress` and `phases` beside it, the roadmap as it is on that branch. `null` when none waits |
| `progress` | object or null | `{"done", "total", "filed", "fog"}`, integers: the sum of `phases`, the counts the text form prints as `roadmap D/T done, F filed, fog G` (off an open epic the text form prints `progress is on the epic` instead, and these are the epic's). `null` when the roadmap could not be read — no `roadmap.md`, a missing epic branch, or an epic ref without it |
| `phases` | array | one object per roadmap section the status page counts (`spec_phase_counts`), in roadmap order; `[]` when `progress` is `null` |

`epic`:

| Field | Type | Value |
|---|---|---|
| `branch` | string | the epic branch |
| `state` | string | `open`, or `finished` for a legacy `— finished` line |
| `checked_out` | boolean | the checkout the command ran in is on the open epic — the text form's `(on <branch>)` |
| `missing` | boolean | the epic is open, not checked out here, and has neither a local nor an origin ref, or a name git refuses as a branch — the text form's `branch missing`. `progress` is then `null` |
| `ref` | string or null | the ref `phases` were read from: an open epic not checked out here is read from it (`refs/remotes/origin/<branch>` as of the last fetch, else `refs/heads/<branch>`) — the text form's `progress is on the epic`. `null` when the roadmap was read from this checkout |

A phase:

| Field | Type | Value |
|---|---|---|
| `phase` | integer or null | `<n>` of a `## Phase <n> — <title>` heading; `null` for the items of any other section, or before the first heading |
| `title` | string or null | the heading's title; for a section that is not a phase, its whole heading; `null` when there is none |
| `done`, `total`, `filed`, `fog` | integer | the section's counts, by the rules of schemas/spec.md. A phase is listed even with no items; another section only when it has some |
| `items` | array | the section's checkbox lines, in order |

An item — the counts above are the sum of its fields, read in the same pass:

| Field | Type | Value |
|---|---|---|
| `id` | string | the item's handle: `i-` and 12 hex digits, a digest of its text without a leading task id or `fog:` and with whitespace collapsed; `-2`, `-3` for a repeat of the same text, in roadmap order. It holds through a move, a check and a filing. Rewording the item changes it, and a write naming the old one is refused. Compare it, do not parse it |
| `text` | string | the line after its checkbox, indented continuation lines joined with a space; tabs become spaces and trailing whitespace is dropped |
| `checked` | boolean | `[x]` or `[X]` |
| `done` | boolean | what the item counted as: `checked`, or its `task` is known in this checkout to have merged — `consolidated`, logged `remote=merged` by the newest housekeeping run, or purged as merged by any run whose task has no workspace now (schemas/spec.md) |
| `task` | string or null | the backticked task id the text starts with, followed by a dash — the pattern `filed` counts; `null` otherwise. Read from checked items too |
| `fog` | boolean | the text starts with `fog:` |

`done` counts the items whose `done` is `true`, `filed` the other unchecked ones with a `task`,
`fog` the unchecked ones with `fog`. The roadmap is read where `jig status` reads it: an open epic's from its ref with no
fetch, every other one from this checkout.

## `jig spec read --json`

`jig spec read <id> spec|roadmap --json` answers with the text of one of a spec's two documents as
it is written, so a page can show what a spec is about without reading `.ai/specs/` itself. `--json`
may stand anywhere among the arguments; without it the command prints the document's bytes as they
are.

```json
{"spec": "booking", "kind": "roadmap", "path": ".ai/specs/booking/roadmap.md", "ref": null, "bytes": 1314, "content": "# Roadmap — Booking flow\n...", "lossy": false}
```

| Field | Type | Value |
|---|---|---|
| `spec` | string | the spec id |
| `kind` | string | `spec` or `roadmap`, as asked |
| `path` | string | the document's file, relative to the repository |
| `ref` | string or null | where the text was read when it is not this checkout: the ref of the spec's open epic (`epic.ref` in `jig spec list --json`). `null` for the checkout's file |
| `bytes` | integer | the document's size in bytes, as it is written (the dropped bytes of a `lossy` text included) |
| `content` | string | the whole file, trailing newlines included; `""` for an empty file |
| `lossy` | boolean | `true` when the file held bytes that are not UTF-8 and they were dropped from `content`, as `jig knowledge read --json` drops them |

The document is read where `jig spec list --json` reads it, so the text and the phases beside it
agree: `spec.md` from the checkout, as `title` and `summary` are; `roadmap.md` from the epic's ref when
the spec is built on an open epic checked out elsewhere (ADR-0040), otherwise from the checkout. An
edit of the roadmap that waits on `spec/<id>` is not in `content`: its phases are the spec's `waiting`
in `jig spec list --json`. The read writes nothing and raises no revision; its text form prints the
bytes as they are, the ones `lossy` drops included.

Refusals: `usage` for a missing or extra argument, an id outside the grammar and a document other
than `spec` or `roadmap`; `not-found` for a spec this checkout does not have, a document missing from
it, and a roadmap missing from the epic's ref; `epic-missing` for an open epic whose branch is neither
here nor fetched; `not-a-repository` as everywhere.

## `jig spec item` writes

`jig spec item add|move|file|check <spec> … --json` change a roadmap on a branch of its own, in Jig's own
tree (adr-20261104-a-write-goes-in-jigs-own-tree): nobody's checkout moves. `--revision <n>` as the
queue writes take it, and the same `stale-revision`. Without it the write checks against the revision
it reads once its tree stands, before it reads the roadmap there, so a Jig write landing while it
fetches is not a reason to refuse it. An `<item>` is resolved in the roadmap on the write branch, so
`waiting.phases` holds the items of the edits still on their way. A program names an item by its `id`. A person
or an agent may also name it by its task id, by its name (the text before the first ` — `, without the task id,
`fog:` or an `(after: …)`, as the Waves entries of a roadmap read it) or by its whole text, with or without the
task id and `fog:`. Backticks do not matter in any of these, nor the case of A–Z in a name or a whole text; a
task id is matched with its case, and an `id` as it is. All phases and checked items are looked at. A value that two items answer to is never picked: the refusal is `usage` and lists them with
their `id`s. A value that names none is `not-found`.

```
jig spec item add  <spec> --phase <n> --text <t> [--after <item> | --top | --bottom]
jig spec item move <spec> <item> [--phase <n>] [--after <item> | --top | --bottom]
jig spec item file <spec> <item> --task <task-id>
jig spec item file <spec> <item> --new <task-id> [--goal <text>]
jig spec item check <spec> <item> | --merged
```

`add` goes to the bottom of its phase unless told otherwise. `move` needs `--phase` or a place.
`file` names a task filed earlier (`jig task new`): the item gets `` `<task-id>` — `` in front, `fog:`
gone, and the task its `Spec:` line, so `jig spec link` afterwards answers "already linked".
`--new <task-id>` files the task too, as `jig task new <task-id> [--goal <text>]` does, in the same
write: the task id, the item, the level, the branch and the revision are all checked before anything is
written, and a refusal files nothing, so a program carries the revision of the read the person saw
(`jig task new` raises the revision; filed first, it would make the write `stale-revision`). The task is filed
once the commit stands, as the `Spec:` line is: a failure then is a `note`, with the commands to run, not a
refusal. `--task` and `--new` are exclusive, and `--goal` goes with `--new`.
```json
{"spec": "idea-x", "item": {"id": "i-7d2bc8dc7707", "text": "Export a page", "checked": false, "task": null, "fog": false, "phase": 2}, "write": <write>}
```

| Field | Type | Value |
|---|---|---|
| `spec` | string | the spec |
| `item` | object | the item as the roadmap on the branch now has it: `id`, `text`, `checked`, `task`, `fog` as in `jig spec list --json`, and `phase`, `null` for a section that is not a phase |
| `write` | object | where the edit went, [below](#jig-writes---json) |
| `items` | array | `check` only, in place of `item`: every item it checked, each shaped as `item` |

`check` turns `[ ]` into `[x]` on the item's first line: for the item named, or, with `--merged`, for
every unchecked item whose task is known to have merged (the rule behind `done` below); exactly one of
the two is given. Its answer has `items`, the array of every item it checked, in roadmap order, in place
of `item`:

```json
{"spec": "idea-x", "items": [{"id": "i-7d2bc8dc7707", "text": "`t-1` — Export a page", "checked": true, "task": "t-1", "fog": false, "phase": 2}], "write": <write>}
```

Refusals: `usage`, also for a value that names more than one item; `not-found` for a spec neither on its branch nor on the base, an item or phase the
roadmap on the branch does not have, or a task that does not exist; `already-exists` for an item with
this text, or a `--new` task id another task holds; `already-filed` for an item that names a task
already, whichever id was given; `not-linkable` for a task `file` cannot link: finished,
started, linked to another spec, or an item already checked, or a checkout that does not keep the clone's task workspaces for `--new`; `already-closed` for a `check` of an item that is checked already; `not-found` also for `check --merged` when no unchecked item names a task known to have merged; `epic-missing` for an open epic neither
here nor on origin; and the refusals of every write, below.

## `jig knowledge decide|accept|reject|reviewed` writes

With `--json` or `--revision <n>`, a decision is committed on `knowledge/decisions`, in Jig's own tree
(adr-20261104-a-write-goes-in-jigs-own-tree). Without either, the text form changes the working tree,
as it always did. With `--json` alone the write checks against the revision it reads once its tree
stands, before it reads the knowledge there, as the spec item writes do. `reviewed` also takes `--date`. Several ids are one decision: a refusal refuses them
all.

`jig knowledge decide [--accept <id>]... [--reject <id>]... [--reviewed <id>]... [--date <d>] [--revision <n>] [--json]`
decides several documents several ways in one write — one fetch, one claim, one commit, one push — so a
page can send what a person decided at the revision they read. It is always a write in the tree; it has no
working-tree form. `decisions` lists them in the order of the flags. An id given twice, no decision at all,
or `--date` with no `--reviewed` is `usage`; any other refusal refuses the whole call, as above. A call of one
kind commits under that kind's subject (`Accept knowledge: …`); one of several kinds under
`Decide knowledge: <n> decisions`, a line per kind in the body.

```json
{"decisions": [{"id": "feature-alpha", "decision": "accepted", "path": ".ai/knowledge/features/alpha.md"}], "write": <write>}
```

`decision` is `accepted`, `rejected` or `reviewed`. `reject` takes a proposal, and also an accepted stub
whose source is `changed`, `unrecorded` or `missing` (as `jig knowledge sources` names it): that drops
its link, and the stub is `rejected` (adr-20261106-a-changed-link-is-dropped-by-reject). A document is
judged as it is on the branch, so one already decided and waiting is `not-proposed`. Refusals: `usage`;
`not-found` for an id no document has, here or on the branch; `not-on-base` for a document, or a
change to a stub's source, this checkout has and the base does not; `not-on-branch` when the base has
it, the waiting branch does not, and taking the base in conflicts — without a conflict the base is
taken in, one merge commit on the branch, and `commit` names it; `not-proposed` for
an `accept` of a document that is not a proposal, or a `reject` of one that is neither a proposal nor
such a stub; `source-missing` for a stub whose source is missing (`accept`, `reviewed`); and the
refusals of every write, below.

## `jig writes --json`

A write made in Jig's own tree, as the answer of each command above calls it `write`, and as
`jig writes [list] --json` lists what waits. `jig writes ship <target> --json` carries one as far as
`agent.git` now allows, and answers `{"write": <write>}`: a push that failed, a pull request after the
level was raised, and at `merge` the merge, once CI passed. A write itself never merges.

```json
{"target": "spec:idea-x", "branch": "spec/idea-x", "base": "main", "commit": "4354faecc647079ac9e77cc352e8d007374c250e", "commits": 1, "pushed": true, "pr": null, "merged": false, "committed": true, "level": "push", "note": "agent.git is push: the pull request is yours"}
```

| Field | Type | Value |
|---|---|---|
| `target` | string | what it is for: `spec:<id>` or `knowledge`, what `jig writes ship` takes |
| `branch` | string | the write branch: `spec/<id>` or `knowledge/decisions`; with `-2`, `-3` when the name is taken by a branch that landed by squash, whose pull request was closed, or that origin dropped |
| `base` | string | where its pull request goes: the default branch, or the spec's open epic |
| `commit` | string or null | the branch's tip; `null` when a write changed nothing on a branch that carries nothing |
| `commits` | integer | how many commits the base does not have |
| `pushed` | boolean | origin's ref, as of the last fetch or push, holds the tip |
| `pr` | string or null | the pull request's URL; `null` when there is none yet |
| `merged` | boolean | `true` only from `jig writes ship` that merged it, for this answer; nothing that merged waits |
| `committed` | boolean | answers only: this write made a commit. `false` when it changed nothing |
| `level` | string | answers only: the `agent.git` it went by |
| `note` | string or null | answers only: for a person, why it went no further: whose step is next, or what failed. A push or pull request that failed is said here and is not a refusal: the commit stands |

The list is `{"writes": [<write>, ...]}`, each without the three answer-only fields; a write leaves it
once its tip is an ancestor of its base as of the last fetch, the paths it touched read the same on the
base, or it was merged, or `jig writes ship` found it over. Like every read it asks no forge and fetches nothing, so a merge shows after
the next fetch. Refusals of every write: `git-not-allowed` at `agent.git: none`; `stale-revision`;
`write-busy`; `branch-checked-out`; `branch-diverged`; `branch-has-other-commits`; `base-not-on-origin`; `write-still-waits`; `tree-in-the-way`; `commit-refused`. `jig writes ship` adds `not-found`, also when the record's pull request was closed unmerged or merged with the tip, or origin deleted a branch it held: it sends nothing, the record says so, so that the list stops counting the write, and the next edit takes a new name. What origin holds is what it answers it has, never a tracking ref of a branch it deleted.

## `jig refresh --json`

`jig refresh` brings this clone up to origin, the one command a program runs to make what it
shows current (adr-20261112-refresh-brings-the-clone-up-to-origin): it fetches origin, as the
clone's own account and without a prompt, then fast-forwards the base branch (`git.base_branch`)
to `origin/<base>`. It never moves the person's checkout, never stashes, resets or forces, and never
touches their changes. A base that cannot move is an answer, not a failure: `outcome` says why and
the command exits 0. After a fetch that reached origin it also closes the writes in Jig's own tree
that are over, as `jig writes ship` would find them: their pull request merged (by squash too, with
the base changed again since), was closed unmerged, or origin dropped their branch. It raises the
revision when it closes a write, when the fetch moved an `origin/` ref, and when it moved the base; a
fetch that brought nothing new raises nothing, since only `fetched_at` moved.

```json
{"fetch": {"outcome": "done", "message": null, "fetched_at": "2026-11-12T15:24:39Z"},
 "base": {"name": "main", "outcome": "fast-forwarded", "from": "<sha>", "to": "<sha>", "checked_out_in": null, "message": null},
 "writes": [{"target": "knowledge", "branch": "knowledge/decisions", "reason": "merged"}]}
```

| Field | Type | Value |
|---|---|---|
| `fetch.outcome` | string | `done`; `failed` (origin did not answer, or git refused: the base step then works on what the last fetch left); `skipped` (the clone has no `origin`) |
| `fetch.message` | string or null | why it failed or was skipped, git's own last lines for a failure; `null` when `done` |
| `fetch.fetched_at` | string or null | as `origin.fetched_at` in [`jig status --json`](#jig-status---json), read after the fetch |
| `base.name` | string | `git.base_branch` |
| `base.outcome` | string | `fast-forwarded`; `up-to-date`; `blocked-by-changes` (the base is checked out here and git refused the fast-forward, since it would overwrite changes in the checkout — staged, unstaged, or an untracked file it would create; changes it does not touch do not stop it); `checked-out-elsewhere` (the base is checked out, rebased or bisected in another worktree, named in `checked_out_in` when known; run it there — or git could not list the worktrees); `diverged` (the base here has commits `origin/<base>` does not, or it moved while being fast-forwarded); `missing` (no `origin/<base>`, or no base branch here) |
| `base.from`, `base.to` | string or null | the base's commit before and after; equal unless `fast-forwarded`. `from` is what takes it back |
| `base.checked_out_in` | string or null | the worktree the base is checked out in, for `checked-out-elsewhere` |
| `base.message` | string or null | for a person, why the base did not move (for `blocked-by-changes`, git's message, which names the files); `null` otherwise |
| `writes` | array | the writes this run closed, each `{"target", "branch", "reason"}`: `target` as `jig writes` names it, `branch` the write's branch, `reason` `merged`, `landed` (the base holds its work), `closed` (its pull request closed unmerged) or `dropped` (origin deleted the branch it held). Empty when none was over, when the fetch did not reach origin, or when another write held the lock: one that still waits is `jig writes`'s to show |

Where the base is checked out here, it moves by `git merge --ff-only` (`merge.autoStash` off);
where it is checked out nowhere — the person is on another branch — by `git branch -f`, so their
checkout's branch and files stay as they are. Refusals: `usage` for any argument but `--forge` and `--json`;
`not-initialised` and `not-a-repository` as everywhere.

### `jig refresh --forge --json`

`jig refresh --forge` reads what the forge says of the pull requests into the forge cache
(`.ai/runtime/forge-cache`, the file `jig housekeeping` writes whole) and does nothing else: no fetch, no
base moved, no write judged, and none of housekeeping's lock, log or branch sweep. The cache is replaced
whole on one answer of the forge, atomically; the revision is raised only when a row changed beyond its
`fetched_at` (and a GitLab review's `reviewed_at`), so a program that polls keeps the revision it read. When
the list does not answer, or there is no forge, the cache stays as it was; when only the checks of the open
pull requests do not answer, the states are written and each open row keeps the checks, mergeability and
review the last cache heard at the same commit, and `message` says so. The checkout's own cache is written, or the one a worktree that
borrows another checkout's tasks directory resolves to. Not asking is an answer, not a failure: exit 0.

```json
{"forge": {"kind": "github", "outcome": "written", "message": null, "pull_requests": 14, "open": 3, "fetched_at": "2026-12-16T09:12:40Z"}}
```

| Field | Type | Value |
|---|---|---|
| `forge.kind` | string | `github` or `gitlab`; `none` when no forge was found |
| `forge.outcome` | string | `written` (the cache was replaced); `unavailable` (a forge was found but did not answer the list, or the cache could not be written: it is as it was); `none` (no forge: `forge: none`, no origin, or no signed-in `gh`/`glab`: it is as it was) |
| `forge.message` | string or null | why nothing was written; when `written`, `null`, or why the checks of the open rows are the last ones heard |
| `forge.pull_requests`, `forge.open` | number | the rows written and how many of them are open; 0 when nothing was written |
| `forge.fetched_at` | string or null | the `fetched_at` stamped into the rows (UTC); `null` when nothing was written |

The object has no `fetch`, `base` or `writes` key.

## `jig checkout base --json`

`jig checkout base [--from <branch>]` takes this checkout off a finished task's branch and back onto the base branch
(`git.base_branch`), the move the `switch-to-base` action and the `checkout-on-finished-branch` item offer
(adr-20261216-a-finished-branch-leaves-the-checkout). It runs in the checkout it is started in. It uses `git switch`
without `--force`, then fast-forwards the base to the `origin/<base>` the last fetch brought (`merge.autoStash` off, no
network), and raises the revision. Nothing is deleted: the branch stays for housekeeping's sweep. A fast-forward that cannot be
made is not a refusal; `fast_forwarded` is `false`. `--from <branch>` refuses unless that is the branch the checkout is on, so a
card read a moment ago cannot move a checkout that has moved on.

```json
{"from": "task/fix-1", "to": "main", "task": "fix-1", "finished": "consolidated", "head": "<sha>", "fast_forwarded": true}
```

| Field | Type | Value |
|---|---|---|
| `from` | string | the branch the checkout was on |
| `to` | string | the branch it is on now: `git.base_branch` |
| `task` | string or null | the task that names `from`, `null` when none does |
| `finished` | string | `consolidated`, `abandoned` or `archived` (the task's status), or `merged` (its work is in the base) |
| `head` | string | the commit the checkout is on now |
| `fast_forwarded` | boolean | the base moved up to `origin/<base>`; `false` when it was already there or could not move |

Without `--json` the answer is one line: `checkout: switched from <from> to <to> (<finished>)`. Refusals, before anything moves:
`usage` for any argument but `base`, `--from <branch>` and `--json`; `not-finished` (the branch is the base, HEAD is detached, it is an
`epic/*` or `spec/*` branch, Jig did not make it, or its task is open and its work is not in the base); `checkout-moved`
(the checkout is on another branch than `--from` names); `uncommitted-changes` (`git status --porcelain` lists anything,
untracked files too); `verify-running`; `base-elsewhere`; `base-missing`; `checkout-in-use` (another task's work is recorded
as going on in this checkout, `jig task start`'s rule); `not-initialised` and `not-a-repository` as everywhere.
Housekeeping makes the same switch itself, in the main checkout only, where none of these stands in the way and, besides,
no other session's record of work in this checkout is live and the branch holds no commit that is in neither the base, its
`origin` copy nor the head of a merged pull request (`housekeeping: switched this checkout from <branch> to <base>`,
or `housekeeping: left this checkout on <branch>: <why>`).

## `jig status --json`

What needs a person in this clone, as data: the items the status page shows under "Needs you", in
the same order, built by the same code (`_status_attention`, `scripts/lib/status.sh`) — the page
renders each item as a card and this command prints it as an object, so the two cannot disagree.
`--json` takes no other argument: with `--html`, `--open` or `--refresh` beside it the read is
refused, and a read never writes a page or counts. Run in a task worktree it reads the main
checkout — its workspaces, housekeeping log and saved counts — as the page does (ADR-0029), answered
by the jig that was asked. An uninitialised project is a refusal.

```json
{
  "attention": [ <item>, ... ],
  "housekeeping": {"ran_at": "2026-10-15T09:00:00Z", "forge": "github", "stale": false},
  "knowledge_counts_at": "2026-10-15T08:00:00Z",
  "origin": {"base": "main", "fetched_at": "2026-10-15T08:55:00Z", "behind": 0, "ahead": 0}
}
```

| Field | Value |
|---|---|
| `attention` | the items, most urgent first; `[]` when nothing needs the reader |
| `housekeeping` | the last `jig housekeeping` run the pull request and flag items come from: `ran_at` (UTC), `forge` (as in `jig task list --json`) and `stale` — `true` when the forge did not answer or the run is older than `housekeeping.cadence`, so a pull request waiting for the reader may be missing. `null` when housekeeping never ran in this checkout |
| `origin` | how this clone stands against origin, as of the last fetch, read offline: `base` (`git.base_branch`); `fetched_at`, when the clone last fetched (UTC) — the newest of every worktree's non-empty `FETCH_HEAD`, Jig's own trees included, so a fetch from any of them counts, of any branch: it says when the clone last reached out, not that `origin/<base>` came back with it; a fetch that failed empties its file and is passed over, which also loses the fetch before it there; `null` when none shows; `behind` and `ahead`, the commits `origin/<base>` has that the base here does not and the other way, `null` each when either branch is missing. `jig refresh` brings it up |
| `knowledge_counts_at` | when the knowledge counts behind `knowledge-proposed` and `sources-changed` were taken (UTC): the counts the last full `jig status` saved for the page, read as they are; when there are none, the two knowledge counts are taken now and saved nowhere |

An item:

| Field | Type | Value |
|---|---|---|
| `kind` | string | what is needed, one of the kinds below; a program acts on this |
| `subject` | object | what the item is about: `{"type", "id"}`, `type` `task`, `phase` (`id` is `<spec-id>/<n>`) or `project` (`id` is `null`; also the subject of `worktrees-kept`, which is about several tasks at once) |
| `tasks` | array of strings | the task ids the item is about: one for a task, every stopped task of the phase for a phase, every task of the group for `worktrees-kept`, `[]` for the project |
| `title` | string | what happened, for a person — the card's heading |
| `detail` | string or null | why, for a person: the stop reason with its age, the housekeeping run a fact was borrowed from, a count |
| `todo` | string | what the person should do, in plain words |
| `url` | string or null | the pull request's address, for the pull request kinds when jig knows it |
| `pull_request` | object or null | on the two `upgrade-pull-request-*` kinds: `{"branch", "base", "state", "fetched_at"}` — the upgrade's branch (`jig/upgrade-<to>` or `jig/upgrade-<to>-<n>`), the base it goes into (`git.base_branch`), `open` or `merged`, and when housekeeping heard it from the forge. On `promotion-conflicting` the same four: the task's branch, its base, `open`, and when the forge called it conflicting  On `pull-request-waiting` and `pull-request-was-open`: `{"branch", "base", "state", "fetched_at", "url", "ci", "mergeable", "review"}` from the forge cache, never the forge: the task's branch and base, `open`/`merged`/`closed`, when housekeeping heard it, the pull request's address, `ci` (`green`, `red`, `pending`, `none`), `mergeable` (`mergeable`, `conflicting`) and `review` (the review object `{"state", "waiting_for"}` as in `jig task list --json`); each `null` when the cache does not say. The whole object is `null` while the cache has no entry for the pull request (shipped after the last housekeeping run), so `state` is a string wherever `pull_request` is an object |
| `actions` | array of objects | on `checkout-on-finished-branch`: the one row `switch-to-base` of the actions table, `{"id", "command", "offered", "reason"}`; `offered` is the command's own guard (what housekeeping also waits for, `unpushed-commits` and other work going on here excepted), `reason` its refusal. On `pull-request-waiting` and `pull-request-was-open`: the task's own rows of the actions table, the same objects `jig task list --json` prints (`{"id", "command", "offered", "reason"}`) — `land` and `pr-status` for a task parked at the staging branch for review and landing, `merge` and `pr-status` otherwise. `offered` is the table's answer from the cache's state, `ci` and `mergeable`; `reason` says why a row is withheld |
| `question` | string or null | on `autopilot-stopped`: the run's stop reason verbatim, the text of the journal's last `stop` line (`null` when none was recorded); `detail` carries the same words with their age |
| `stopped_at` | string or null | on `autopilot-stopped`: when that stop was logged, UTC ISO 8601 (`null` when unknown). On `gate-waiting` and `gate-changed`: the same, when the task's attended autopilot run stopped at this gate (the item then stands in for `autopilot-stopped`), else `null`. A stop at the gate is one whose run has reached no stage past it: its last stage since it started, a resume included, is none, `discover`, `specify`, `alternatives`, `design` or the gate; a stop after it keeps `autopilot-stopped` |
| `questions` | array or null | on `gate-waiting` and `gate-changed`: the design's questions, as `gate.questions` in `jig task list --json` |
| `answer` | object or null | on `gate-waiting` and `gate-changed`: the last answer at the gate, as `gate.answer` in `jig task list --json`; on `gate-waiting` after a rewrite, the answer the rewrite took |
| `versions` | object | on `upgrade-available` and `upgrade-on-base`, `{"from", "to"}`; on the two `upgrade-pull-request-*` kinds, `{"to"}`, the version the branch is named for (`null` when the name holds none) |
| `kept` | object | on `worktree-kept` and `worktrees-kept`: what the last housekeeping run logged of the kept worktrees, `{"reason", "cause", "worktrees"}`. `reason` is housekeeping's code for why it kept them, `null` when the log does not say (a flag with no keep line): `own-workspace` (a task folder of its own under `.ai/workspace/tasks/`), `uncommitted-changes`, `locked`, `ignored-unknown` (git would not list the ignored files), `nested-repository` (a git repository in an ignored folder that holds work nowhere else, or that git cannot read), `leftover` (git removed the worktree and files remain in its folder), `git-refused` (git would not remove it); a code this jig does not know is passed on as it is. `cause` is set for `nested-repository` only, as `unreadable`, `uncommitted`, `no-remote` or `unpushed`, else `null`. `worktrees` lists every worktree of the item — all of a group's, not the few its `detail` names — as `{"task", "path", "ignored", "holds", "said"}`: the task; the worktree's absolute path as housekeeping logged it; for `nested-repository`, the ignored entry git named under which the repository lies, relative to the worktree; what holds the worktree, relative to it (the first changed path, the task folder, the repository, the first file left); and what git or the lock said, at most 200 characters. Each is `null` when the log does not say. The group is one reason, one cause and one place: this checkout, a worktree Jig made, or one it did not (and, apart, the worktrees of archived tasks, which housekeeping does not look at again) |
| `checkout` | object | on `checkout-on-finished-branch`: `{"branch", "base", "task", "finished", "blocked"}` — the branch this checkout stands on, the base branch it would go back to, the task that names the branch (`null` when none does), why it is finished (`consolidated`, `abandoned`, `archived`, or `merged`: its work is in the base), and the first thing that stops housekeeping from switching it (`uncommitted-changes`, `verify-running`, `base-elsewhere`, `base-missing`, `checkout-in-use`: other work is recorded as going on here, or `unpushed-commits`: the branch holds commits nothing else does), `null` when nothing does and housekeeping switches it on its next run |
| `staging` | object | on `staging-unpromoted`, `{"branch", "days"}` — the task's branch and the whole days since its work last landed on the staging branch; on `staging-unowned`, `{"commits", "list", "ack"}` — `commits`, how many of the reader's own commits the item is about (exact); `list`, those commits newest first, at most 20 of them (so it can be shorter than `commits`), each `{"sha", "subject", "date"}` — the full sha, the subject line, the author date in ISO 8601 with its offset; `ack`, the command that marks all of them as known, `jig staging ack --expect <commits>` (run it in the project as it is: it refuses, exit 1 and nothing written, when the count has moved since this read, so a commit the reader was not shown is never marked; read again then. `jig staging ack --dry-run` lists every one of them) |

The kinds, in the order they are listed:

| `kind` | `subject` | Needs a person because |
|---|---|---|
| `release-available` | project | a newer jig is out (`.ai/runtime/latest-release`, written by housekeeping) |
| `upgrade-pull-request-waiting` | project | an upgrade's pull request is open: the forge cache's newest line for a `jig/upgrade-*` branch into `git.base_branch` says `open`, and the base branch here does not already record its version (as it does right after `jig upgrade --land`, before housekeeping hears the merge). Merge it, then `jig upgrade --land`. One item per such branch |
| `upgrade-pull-request-merged` | project | an upgrade's pull request was merged, and the base branch here (`refs/heads/<git.base_branch>`) still records an older Jig than the version its branch is named for; `todo` is `jig upgrade --land`. A merged upgrade the base here already carries makes no item |
| `upgrade-available` | project | this project's installed Jig (the manifest's `jig.version`) is an older release than the one on this machine (a machine on unreleased code, `X.Y.Z+<sha>`, offers none); `todo` is `jig upgrade`, and the item carries `versions: {from, to}` — the project's and the machine's. Not listed while an `upgrade-pull-request-*` item is for the machine's version or a newer one (or for a branch whose name holds no version): `jig upgrade` again would cut a second branch for the same upgrade. One for an older version, such as an abandoned pull request left open, does not hold it back |
| `upgrade-on-base` | project | this checkout is on a branch other than `git.base_branch`, its installed Jig (the manifest's `jig.version`) is an older release than the one on this machine, and `refs/heads/<git.base_branch>` here already records this machine's version or a newer one: an upgrade landed there, and this branch has not taken it in. Not listed when the branch is a finished task's: `checkout-on-finished-branch` is listed instead. It replaces `upgrade-available` in that case, because `jig upgrade` here would only say `nothing changed`; `todo` is `git merge <base>`, and the item carries `versions: {from, to}` as `upgrade-available` does |
| `checkout-on-finished-branch` | project | this checkout is on the branch of a finished task: the task is `consolidated`, `abandoned` or `archived`, or its pull request is merged (as the forge cache says) with nothing on the branch since; or no task names the branch and its work is in the base (`git.base_branch`). Only a branch Jig made, never the base, an `epic/*` or `spec/*` branch, or a task still open. It replaces `upgrade-on-base`, which would say to merge the base into a branch that is done; `todo` is `jig checkout base --from <branch>`. `tasks` holds the task, or is empty. It carries `checkout` and `actions` |
| `phase-stopped` | phase | tasks of a phase run stopped and none of them is answered yet; `todo` is `Answer each from any session: jig task autopilot <id> answer --answer <text>; the coordinator resumes them.` (`... resumes it.` for one task). A task whose stop was answered is not listed |
| `autopilot-stopped` | task | an autopilot run stopped with a question and nobody has answered it yet; `todo` is `Answer from any session: jig task autopilot <id> answer --answer <text>; the run resumes when a session with a free slot runs jig task autopilot <id> resume (jig queue next lists it under resume first).`, with ` --by human` after `<text>` for a run started unattended; a run at its repair limit keeps the draft-or-handover `todo`. An answered run (`autopilot=answered`) is not an item: it waits for a free slot, not for a person. The item carries `question` and `stopped_at` |
| `autopilot-stalled` | task | an autopilot run is `on`, not paused and not waiting for CI in a `jig task ship`, and shows no sign of work: the latest of its journal's last line, the modification times of the files in its workspace and those of the changed files of its worktree is more than 60 minutes old. `detail` is `No sign of work for <age>; last record: <event> <text> at <time>`; `todo` is `Look at the session or helper running it: a command may be waiting for input. Stop that command; if the run cannot go on: jig task autopilot <id> stop --reason <text>.` Drawn on the page and in `--json`, not in the plain or terminal report (adr-20261216-jig-notices-a-run-going-in-circles) |
| `gate-waiting` | task | a T3/T4 design waits at its human gate. A task whose attended autopilot run stopped at this gate (not answered, not a phase run's, repairs left, and no stage past the gate reached since the run started or resumed: a stop in `implement` or `review` keeps `autopilot-stopped`) is this item, with `stopped_at`, instead of `autopilot-stopped`: approving or answering at the gate answers the run too. A gate a person `answered` is no item until the design is rewritten. The item carries `questions`, `answer` and `stopped_at` |
| `gate-changed` | task | a design changed after it was approved; the same data and the same stand-in for a run stopped at the gate as `gate-waiting` |
| `git-step` | task | finished and consolidated; the next git step is the person's (the level `jig task ship` would use: `agent.git`, `agent.git_staging`, or `autopilot.git` in a run) |
| `pull-request-waiting` | task | `jig task ship` opened a pull request that waits for review or merge, or a task parked at the staging branch waits on its review (the same kind, its `title` says which): `review, landing` — approved, or no review asked — "waiting for review and for you to land it"; a review that is `waiting`, `none` or unknown, "waiting for review" (`detail` begins with `waiting for review from <logins>` when the cache names them); `changes`, "Changes were requested on a pull request" (`todo`: take it back with `jig task resume <id>`). `detail` says the cache's word (CI green and merges cleanly, red, running, conflicts, or open) and as of when; `todo` names the move (`jig task merge-pr <id> --by human` or `jig task land <id> --by human`) and `jig task pr-status <id> --json` |
| `pull-request-was-open` | task | the last housekeeping run saw a pull request open (it may have merged since); same `detail`, `pull_request` and `actions` as `pull-request-waiting`, the `todo` in the past tense, a refresh first |
| `pull-request-of-abandoned-task` | task | the task was abandoned, and its pull request was open at the last housekeeping run |
| `promotion-conflicting` | task | on the staging flow, a promotion this checkout opened (`promote_url`) is open and the forge cache calls it conflicting with the base branch; `todo` says to run `jig task promote <id>` again, `url` is the promotion |
| `staging-unpromoted` | task | on the staging flow, the task's work has been on origin's staging branch for `git.staging_stale_after` or longer and no promotion is open or merged for it; for a task with no workspace here, `todo` says it is promoted from any checkout, or by its owner. Read from git by branch name: the task may be a colleague's, with no workspace here |
| `staging-unowned` | project | on the staging flow, the reader's own commits on origin's staging branch, merges left out, that the base branch does not have, that no task branch here or on origin holds, whose work neither of them has by content (a squash or rebase merge), and that the reader has not acknowledged with `jig staging ack`. Own: the author's email or name is this clone's git author's (`git var GIT_AUTHOR_IDENT`). Nobody else's commits appear in the item, in any field; once every own one is acknowledged there is no item, until a new one lands (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged) |
| `needs-consolidation` | task | merged; the task can be closed |
| `wrong-base` | task | the work landed on another branch than planned |
| `closed-unmerged` | task | the pull request was closed without merging (housekeeping's `abandoned?`) |
| `worktree-kept` | task | housekeeping kept the task's worktree, or this checkout, and the item says why (`title`) and the step that helps (`todo`); `kept` carries the reason and where. One item per task when it is the only one kept for that reason |
| `worktrees-kept` | project | the same, for two or more tasks kept for one reason, one cause and one place: one item instead of one each. `tasks` lists them all, `detail` names the first five, `kept.worktrees` carries every one. A program that wants a task's own card reads `worktree-kept`, and `tasks` of this kind for the rest |
| `started-out-of-order` | task | a live (`active` or `ready`) task was started against the queue's answer with `jig task start <id> --out-of-order --reason <text>`; `detail` is `ahead of task:<other>: <reason>`, the task the queue advised and the reason given. It stands while the task is live; `todo` is to check the reason and, if it does not hold, pause the task and take the other (adr-20261022-the-next-task-is-advised-from-the-queue) |
| `base-behind-origin` | project | the base branch here is behind `origin/<base>` (`origin.behind` > 0), as of the last fetch: what landed there — a merged task, a knowledge decision — is not in this checkout yet; `todo` is `jig refresh` |
| `epic-spec-not-on-base` | project | an `epic/<id>` branch — origin's, else a local one origin does not have — holds `.ai/specs/<id>/roadmap.md` while this working copy has no `.ai/specs/<id>/`, the base branch never had the spec, and the epic's work is not in the base: Jig reads specs from the working copy, so the epic is missing from `jig spec list` and the rest of `jig status`. One item per epic; `detail` is `<id>: its spec is only on <branch>`, `todo` names the pull request that adds the spec, with `Epic: epic/<id>`, to the base branch. Read from local refs, no fetch |
| `knowledge-proposed` | project | knowledge documents wait for a decision |
| `sources-changed` | project | adopted source files changed since they were approved |

The two `upgrade-pull-request-*` kinds come from the forge cache (above), never from the forge
itself, so they are as fresh as the last `jig housekeeping` — or the `jig upgrade` that opened the
pull request, which records it there; `jig upgrade --land` asks the forge
before it changes anything. The plain `jig status` prints the same facts as `upgrade pull request:`
lines.

A new kind may be added without raising `schema`; a program shows an unknown kind by its `title`,
`detail` and `todo`. The person-facing strings are not a contract: read `kind`, `subject` and
`tasks`.

## `jig queue` writes

`jig queue set|move|depend|undepend|remove <ref> … --json` change one item of the clone's queue
(adr-20261019-the-queue-is-one-file-written-against-a-revision) and answer in the envelope. A write
takes `--revision <n>`, the `revision` of the read the caller decided on; when anything was
written in the clone since, the write is refused with `stale-revision` and changes nothing. Without
`--revision` the command checks against the revision it reads itself as it starts. The envelope's
`revision` is taken before the write: with `--revision` the write was checked against the value
sent, without it against one the command read a moment later, which a write landing in between
makes newer than the envelope's — send `--revision` when that matters. A landed
write raises the revision past it (by two: the claim and the write), so read again for the new one.

```json
{"ref": "task:queue-file", "item": {"ref": "task:queue-file", "kind": "task", "id": "queue-file", "level": "epic:contract-queue", "position": 150, "priority": 0, "depends_on": [{"on": "task:other", "reason": "needs the format"}]}}
```

| Field | Type | Value |
|---|---|---|
| `ref` | string | the item written: `task:<id>` or `epic:<spec-id>` |
| `item` | object or null | the item as the queue now holds it; `null` after `remove` |
| `item.kind` | string | `task` or `epic` |
| `item.id` | string | the task id, or the spec id of the epic |
| `item.level` | string or null | `epic:<spec-id>` for a task built on that open epic; `null` on the top level, where epics and tasks without an epic are ordered together |
| `item.position` | integer | its place within its level, sparse: compare positions, do not count with them. A move changes the moved item only, unless no integer was left between its neighbours — then that one write respaced the whole level |
| `item.priority` | integer or null | `0` (most urgent) to `5`; `null` when not set. A label: the order is the positions' |
| `item.depends_on` | array | what the item waits for, each `{"on": <ref>, "reason": <string>}`, ordered by `on` |

Refusals: `usage` for an argument the command does not take, a priority outside `0`–`5`, a move
against an item of another level, a reference to itself or a dependency that would close a cycle;
`not-found` and `stale-revision` as above.

## `jig queue list --json`

The whole queue of the clone, the same for every worktree; `jig queue --json` is the same read. It
writes nothing and raises no revision.

```json
{"items": [<item>, ...]}
```

| Field | Type | Value |
|---|---|---|
| `items` | array | every queued item, each the object `item` of a write's answer above, in the queue's canonical order: the top level (`level` `null`) by `position`, then each epic's level (ordered by its `level`) by `position`; `[]` when nothing is queued |

Request lines (`request`, [Pause requests](#pause-requests) below) are read but not listed: `jig
task list --json` shows a task's pending pause as its `pause_request`. Lines of a kind this version
does not read (record kinds a later Jig adds to the file) are left out, never an error. A queue file of another format version is refused with `failed`, as is any
argument after `list` with `usage`.

Read with `jig task list --json`: a `task` item joins a task by `id`, an `epic` item a spec of
`jig spec list --json` by `id`. A finished task leaves the queue (`jig queue prune` below), but one
finished since the last prune may still be listed with no match in the default listing (`--all`
lists the finished ones). The envelope's `revision` is the
one to send with the next write, as for every read.

### Pause requests

`jig queue request <ref> pause [--reason <text>] … --json` asks a task to pause, and `jig queue
cancel <ref> pause … --json` takes the request back
(adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary). Both are queue writes: the same
`--revision`, the same claim, the same `stale-revision`. A request is sticky: it holds until the
task reaches its next stage boundary — `jig task autopilot <id> stage` in an autopilot run, or `jig
context resolve --task <id> --stage <stage>`, the first step of every stage skill, with or without
one, either of which then pauses the task instead of entering the stage — until `jig task pause`
pauses it by hand, or until it is cancelled — whatever stage the task reaches in between.

```json
{"ref": "task:booking-message", "request": {"kind": "pause", "requested_at": "2026-10-19T12:00:00Z", "reason": "need the laptop"}}
```

| Field | Type | Value |
|---|---|---|
| `ref` | string | the task asked: `task:<id>` |
| `request` | object or null | the request as the queue now holds it; `null` after `cancel` |
| `request.kind` | string | `pause` |
| `request.requested_at` | string | when it was made, UTC; not changed by anything until it goes |
| `request.reason` | string or null | the reason given, on one line; `null` for none |

Refusals: `usage` for a reference that is not a task, a kind other than `pause`, or an argument the
command does not take; `not-found` for a task this clone does not have, and for `cancel` when no
pause of it is requested (`cancel` takes any well-formed reference, so a task gone to trash can still
have its request taken out); `already-exists` when a pause of it is already requested — its time
stays; `failed` when the task is paused, `consolidated` or `abandoned`. The `request-pause` and
`cancel-pause-request` actions ask the same guards.

## `jig queue prune --json`

`jig queue prune [--dry-run] [--revision <n>] --json` takes every finished task out of the queue in
one write (adr-20261107-a-finished-task-leaves-the-queue): a task `consolidated`, `abandoned` or
`archived`, or whose workspace is gone, goes with what it waited for and its pause requests; a wait
on a task `jig queue next` reads as `finished` goes too, being met. The commands that finish a task
and every housekeeping run call it. With nothing to take out, nothing is written and the revision
is not checked; `--dry-run` answers the same and writes nothing. Otherwise `--revision` and
`stale-revision` are as for the writes above.

```json
{"dry_run": false, "removed": [{"ref": "task:old", "status": "consolidated"}], "met": [{"ref": "task:next", "on": "task:old"}]}
```

| Field | Type | Value |
|---|---|---|
| `dry_run` | boolean | `true` for `--dry-run`: nothing was written |
| `removed` | array | each item taken out, in the queue's order: `ref` (`task:<id>`) and `status` — `consolidated`, `abandoned`, `archived`, or `gone` when no workspace holds it |
| `met` | array | each wait dropped as met, held by an item that stays: `ref` the item, `on` the finished task |

Refusals: `usage` for an argument the command does not take; `stale-revision`; `failed` for a queue
of another format version. Epic items are never taken out.

## `jig queue next --json`

Which queued task to take next, and what holds the others back. It reads the queue, the tasks'
state files and what the last `jig housekeeping` run recorded, never the network, and writes
nothing: the queue file and the revision stay as they were. The producer's rules are the Jig
documentation's ("Order the work"); this is the shape.

```json
{"next": {"ref": "task:booking-form", "kind": "task", "id": "booking-form", "level": null, "position": 100, "priority": 1, "started": false}, "reason": null, "waiting": [{"ref": "task:booking-message", "on": "task:booking-form", "state": "unknown", "reason": "The message quotes the form"}], "taken": [{"ref": "task:booking-report", "checkout": "/home/me/shop", "since": "2026-10-30T15:09:12Z", "idle_seconds": 960, "command": "task artifact write booking-report discovery --from notes.md"}], "in_progress": [{"ref": "task:booking-export", "id": "booking-export", "priority": 2}], "blocked": [], "not_queued": 1, "resume": [{"ref": "task:booking-invoice", "id": "booking-invoice", "priority": 0, "stopped_at": "2026-11-14T08:00:00Z", "answered_at": "2026-11-14T09:30:00Z"}], "slots": {"limit": 2, "building": 1, "free": 1}, "runner": "subagent", "hotfix": []}
```

| Field | Type | Value |
|---|---|---|
| `next` | object or null | the task advised; `null` when there is none |
| `next.ref`, `next.kind`, `next.id` | string | `task:<id>`, `task` and the task id |
| `next.level` | string or null | as `item.level` of a write: `epic:<spec-id>`, or `null` on the top level |
| `next.position` | integer | its place within its level, as stored |
| `next.priority` | integer or null | `0` to `5`; `null` when not set |
| `next.started` | boolean | always `false`: kept for readers. A started task is never advised (it is listed in `in_progress`), so the task advised has no branch yet |
| `reason` | string or null | `null` when `next` is set; otherwise why there is none: `waiting` (a candidate waits for a dependency), `taken` (the candidates left are taken by another session), `in_progress` (the candidates left are all started already), `blocked` (what is left is held by a stop: see `blocked`), `paused` (the queued tasks left are paused or have a pause request) or `empty` (nothing queued is a task to take), the first that holds in that order |
| `waiting` | array | every dependency not finished that holds back a candidate not taken by another session, each `{"ref", "on", "state", "reason"}`; `ref` is the one that waits as the queue stores it (a task, or the epic its tasks inherit the dependency from), `on` what it waits for, `reason` the reason given, `[]` for none |
| `waiting[].state` | string | `waiting` (its autopilot run is stopped for a person, answered or not: `jig status`), `open` (not done yet), `broken` (the target was abandoned, is archived or is gone, so the wait never ends: drop it with `jig queue undepend`) or `unknown` (none of the above: the text answer says which of `not started`, `in progress` or `paused` it is, and otherwise nothing says and `jig housekeeping` may) |
| `taken` | array | every candidate another session is working on, which is therefore not advised, each `{"ref", "checkout", "since", "idle_seconds", "command"}`; `[]` for none |
| `taken[].checkout` | string or null | the checkout that session ran its last command in |
| `taken[].since` | string or null | when that session took the task, UTC; kept while its record is live |
| `taken[].idle_seconds` | integer | seconds since that session last worked on the task |
| `taken[].command` | string or null | the jig command it last ran on the task, without `jig` |
| `blocked` | array | every task a watcher could not start or go on with now, which is therefore not advised and not in `in_progress`, each `{"ref", "id", "kind"}`, in queue order; a stopped run a candidate waits for is listed once, whether it is queued or not. `kind` is `not_merged` (its autopilot run ended with an `end` line starting `not merged` and housekeeping has not seen the change merged; at `active` or `ready`), `stopped` (its autopilot run is stopped for a person who has not answered, at `active` or `ready`; a draft of the repair limit is one: `jig status`), `stub` (not started, and task.md holds only the template's `## Goal` heading with no goal) or `version` (not started, a release's notes task: the id `release-notes-*` or a recorded `notes_through`; it raises the version and stays a person's). `[]` for none. A stopped run was listed in `in_progress` before this field (adr-20261022-the-next-task-is-advised-from-the-queue, amendment of 2026-11-16) |
| `in_progress` | array | every queued task that is `active`, not paused and not taken by another session and already has its branch and base commit, in queue order, each `{"ref", "id", "priority"}` (`priority` `0` to `5`, or `null`); never advised, since the advice is what to start. `[]` for none |
| `not_queued` | integer | how many active, unpaused tasks have no item in the queue |
| `resume` | array | every task of the clone, queued or not, that is `active` with an autopilot run `stopped` which a person already answered (`jig task autopilot <id> answer`) and that no other session holds, each `{"ref", "id", "priority", "stopped_at", "answered_at"}`, in the order they resume: priority (a task with none, or not queued, last), then the earlier stop, then the ref. `priority` is `0` to `5` or `null`; `stopped_at` is when the run last stopped, UTC, or `null` without a journal; `answered_at` is when it was answered, UTC. An answered run waits for a free slot and is **not** in `in_progress`; it resumes before a new task is started. `[]` for none |
| `slots` | object | `{"limit", "building", "free"}`: `autopilot.parallel` (a value Jig rejects reads `1`), how many tasks of the clone an agent is building (autopilot `on`, knowledge not yet consolidated), and `max(limit - building, 0)`. A run stopped for a person holds no slot (adr-20261114-a-waiting-run-holds-no-slot) |
| `runner` | string | the effective `autopilot.runner`, `subagent` or `session`: the personal setting, `subagent` when it is unset or not a runner. The coordinator of a set reads it here to know where each task runs |
| `hotfix` | array | the ids of the live hotfix tasks (`route_depth: hotfix`, started, `active` or `ready`, not paused, its run not stopped for a person, knowledge not yet consolidated); while there is one `slots.free` is `0`, since a hotfix runs alone (adr-20261217-an-urgent-fix-runs-the-hotfix-route). `[]` for none |

A candidate is a queued task whose state is `active`, not paused, with no pause request and not started yet. Tasks
that are ready, closed, abandoned or gone, and epics, are never advised and never listed.
`waiting` holds the dependencies of candidates only. A candidate is taken when the newest live record
under `.ai/runtime/taken/<id>/` in the clone's main checkout belongs to a session other than the
caller's (adr-20261030-a-task-another-session-works-on-is-not-advised): a record is live for
`checkout.busy_ttl`, it is written only by a session the runtime names, and a caller with no name
of its own holds no task. The failures are the producer's alone and add
no code: `usage` for an argument after `next`, `not-initialised` without Jig, `failed` for a queue
file of another format version. Without a queue the answer is `"next":null,"reason":"empty"`.

## `jig task new --json`

`jig task new <id> … --json` files a task and answers with it. `--goal <text>` gives the task's
goal on the command line, so a program files a task without writing a file for `--from` first: the
text, trimmed, becomes the paragraph under `## Goal` in the template's `task.md`, the one the task's `goal`
reads back. `--json` may stand anywhere among the arguments; without it the command prints
the workspace's path, as it always has.

```json
{"task": <task>}
```

`task` is the filed task as `jig task list --json` lists it — the same object, every field and its
`actions`. A task just filed has no branch, so `branch`, `worktree`, `autopilot` and `pull_request`
are `null` and `housekeeping_flags` is `[]`. Filed without `--goal`, the brief is the template's, whose
placeholder under `## Goal` is an HTML comment, so `goal` is `null`. The envelope's `revision` is
taken before the task is written; the write raises it, so read again for the new one.

Refusals: `already-exists` when a task — or a directory under `.ai/workspace/tasks/` — already holds
the id, including the second of two `task new` racing for one; `usage` for an id outside the grammar
(ASCII letters, digits, `.`, `_` and `-`, not starting with `.` or `-`; `jig_valid_id`,
`scripts/lib/common.sh`), an argument the command does not take, an option without its value, a class or
domains it does not accept, and a `--goal` that is empty, holds a line break, starts with `#`, or
stands beside `--from`; `not-initialised` and `not-a-repository` as everywhere. Any other refusal —
a worktree that keeps a task directory of its own, a `--from` file that cannot be read — reads
`failed`. Nothing is written on a refusal.

## `jig task pause --json`

`jig task pause <id> [--reason <text>] [--stash] [--revision <n>] --json` pauses a task at once and
answers with the task. It is what a board calls for a task whose `request-pause` action is withheld
because nobody started it: a request would wait for a stage that never begins. The write is checked
against a revision as `jig task resume`'s is: with `--revision <n>`, the `revision` of the read the
caller decided on; without it, the revision the command reads as it starts. When anything was
written in the clone since, the pause is refused with `stale-revision` and changes nothing. A landed
pause raises the revision by two (the claim and the write), and by two more when it took a pending
pause request out of the queue with it (`jig queue cancel`). `--json` may stand anywhere among the
arguments; without it the command prints its report, as it always has.
`jig task pause <id> --if-requested --stage <name>`, the stage's form, takes neither.

```json
{"task": <task>, "pause": {"stash": null, "request": {"requested_at": "2026-11-12T09:30:00Z", "reason": "standup"}}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it, read after the write: `paused` is `true`, `pause_request` is `null` |
| `pause.stash` | string or null | the stash `--stash` made of this checkout's changes; `null` without `--stash`, or when there was nothing to stash |
| `pause.request` | object or null | the pause request that was pending and went with the pause, `{"requested_at", "reason"}` as `pause_request` carried it; `null` when none was pending |

Refusals: `usage` for an argument the command does not take, a `--revision` without a value or that
is not a revision, a `--reason` with a line break, `--if-requested` beside `--json` or `--revision`,
and an id outside the grammar; `not-found` for no such task; `already-paused`, `wrong-checkout` and
`stale-revision` as in the table above; `not-initialised` and `not-a-repository` as everywhere. Each
of them happens before anything is written. A failure after the claim reads `failed` and leaves the task not
paused: a pending request that could not be taken out of the queue stays, and the revision is raised
by one; a `git stash push` that fails comes after the request went, and puts it back in the queue
with its reason and the time it went back (a warning says when it could not).

## `jig task resume --json`

`jig task resume <id> [--revision <n>] --json` ends a task's pause, or takes a task parked at the
staging branch back for a fix (its `status` goes from `ready` to `active` and `park_resumed_at` is
recorded, so it is not parked again until its next `jig task ship` or a `jig task park` — schemas/state.md), and answers with the
task and what the resume found. The write is checked against a revision as a `jig queue` write is: with
`--revision <n>`, the `revision` of the read the caller decided on; without it, the revision the
command reads as it starts. When anything was written in the clone since, the resume is refused with
`stale-revision` and changes nothing. A landed resume raises the revision by two (the claim and the
write). `--json` may stand anywhere among the arguments; without it the command prints its report,
as it always has.

Without a stash the resume writes only the task's state, so it runs in any checkout: a task in its
own worktree is resumed from the clone's main checkout. When the pause recorded a stash
(`jig task pause --stash`), the stash is applied in this checkout, which must then be on the task's
branch.

```json
{"task": <task>, "resume": {"paused_days": 3, "stash": {"sha": "9f2c…", "applied": true}, "uncommitted": 2, "overlap": ["scripts/lib/task.sh"], "parked": null, "checkout": {"branch": "task/booking-message", "task_branch": "task/booking-message", "path": "/srv/app", "ready": true}}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it — the same object, every field and its `actions` — read after the write: `paused` is `false` |
| `resume.paused_days` | integer | whole days since the task was paused; `0` when the pause has no date |
| `resume.stash` | object or null | the stash the pause recorded, `{"sha", "applied"}`; `applied` is always `true` in an answer, since a stash that does not apply is a refusal. `null` when the pause recorded none |
| `resume.uncommitted` | integer or null | files that differ from HEAD in the checkout the task's branch is checked out in — this one, or its worktree; `null` when the branch is checked out nowhere, or for a task never started, this checkout's count |
| `resume.overlap` | array of strings or null | files the task changed that also changed on its base since they parted, sorted; `[]` when none; `null` when no base or merge base was found. Read in the task's checkout, its uncommitted changes counted; from the branch's commits alone when it is checked out nowhere |
| `resume.parked` | string or null | the reason the task was parked for, `review` or `signal`, when this resume took it back from the staging branch: a task that was not paused. Then `paused_days` is `0` and `stash`, `uncommitted` and `overlap` are `null`, and `task.status` is `active`. `null` for a resume that ended a pause, which leaves the status as it was (a task paused while parked is parked again, and a second resume takes it back) |
| `resume.checkout` | object or null | where the task can be worked on, seen from the checkout the command ran in: `branch` the branch checked out here (`null` on a detached HEAD), `task_branch` the task's branch, `path` the checkout that has the task's branch out (`null` when none has), `ready` whether that is this one. A resume moves no branch: with `ready` `false` and `path` `null`, `jig checkout task <id>` brings a checkout to it. `null` for a task never started |

Refusals: `usage` for an argument the command does not take, a `--revision` without a value or that
is not a revision (digits without a leading zero), and an id outside the grammar; `not-found` for no
such task; `not-paused` (neither paused nor parked), `wrong-checkout`, `stash-conflict` and `stale-revision` as in the table
above; `not-initialised` and `not-a-repository` as everywhere. Every refusal but `stash-conflict`
happens before anything is written. `stash-conflict` for unresolved conflicts already in the checkout
happens before anything is written too; for an apply that fails it happens after the revision was
claimed (it is raised by one). An apply that refused leaves the state as it was; one that merged the
stash with conflicts, or wrote part of it, records `paused_stash_applied` (schemas/state.md), so the resume after the
person resolved them ends the pause without applying the stash again.

## `jig task set <id> status consolidated --json`

`jig task set <id> status consolidated [--revision <n>] --json` closes a task — the person's yes that
the `close` action waits for — and answers with the task. The write is checked against a revision as
a `jig queue` write is: with `--revision <n>`, the `revision` of the read the caller decided on;
without it, the revision the command reads as it starts. When anything was written in the clone
since, the close is refused with `stale-revision` and changes nothing. A landed close raises the
revision by two (the claim and the write). `--json` may stand anywhere among the arguments; without
it the command prints nothing, as it always has, and `--revision` alone checks the write the same
way.

The two flags are the close's alone. On any other key or value (`jig task set <id> class T2
--revision 7`) they are refused with `usage` and nothing is written, so a program never believes a
write it sent with a revision was checked when it was not.

```json
{"task": <task>}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it — the same object, every field and its `actions` — read after the write: `status` is `consolidated` |

Refusals: `usage` for an argument the command does not take, a key other than `status` or a value
other than `consolidated` beside `--revision` or `--json`, a `--revision` without a value or that is
not a revision (digits without a leading zero), and an id outside the grammar; `not-found` for no
such task; `not-closable` when the close is not offered, as above; `stale-revision` as in the table
above; `not-initialised` and `not-a-repository` as everywhere. Any other refusal — an archived task,
a finding or a missing stage of the route that blocks a bare triage task's close — reads `failed`.
Every refusal happens before anything is written. Unlike the `close` action, which is judged by the
forge cache housekeeping wrote, the command asks the forge now: a cache behind the forge withholds
the action while the command would allow it. A pull request that is not merged, or a forge that
cannot be reached, is `not-closable`. Closing a task that is already `consolidated` lands again and
raises the revision.

A bare triage task (one `jig task ship` filed for open findings) is closed in the same write, its
knowledge decision recorded with it.

## `jig task gate --json`

`jig task gate <id> approved [--by human|agent] [--revision <n>] --json` records the approval of a
T3/T4 design as it is now and answers with the task: what a board's approve button calls, without
`--by`, so the approval is a human's (`gate_by: human`). The write is checked against a revision as
a `jig queue` write is: with `--revision <n>`, the `revision` of the read the caller decided on;
without it, the revision the command reads as it starts. A design rewritten since that read
(`jig task artifact write` raises the revision) is refused with `stale-revision` and nothing is
approved, so the design a person approved is the one they saw. The three keys the approval writes
(`gate`, `gate_design`, `gate_by`) land as one write: a landed approval raises the revision by two
(the claim and the write). `--json` may stand anywhere among the arguments; without it the command
prints its report, as it always has, and `--revision` alone checks the write the same way.

`--by agent` is the self-approval of an unattended run (`autopilot` journals it) and is refused
anywhere else with the plain `failed`: outside such a run the gate is a person's, and no program
acts on that.

```json
{"task": <task>, "gate": {"state": "approved", "by": "human", "design": "069789757ba120c7030986efcf80aeee2b2e7c26"}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it — the same object, every field and its `actions` — read after the write: `gate` is `approved` |
| `gate.state` | string | `approved` |
| `gate.by` | string | who the approval is recorded as: `human` or `agent` |
| `gate.design` | string | the hash of the design documents that were approved, the value `gate_design` holds and a review receipt pins |

Refusals: `usage` for an argument the command does not take, a decision other than `approved`, a
`--by` other than `human` or `agent`, a `--revision` without a value or that is not a revision, and
an id outside the grammar; `not-found` for no such task; `no-gate` for a class without a gate or a
task with no `design.md`; `autopilot-running` and `autopilot-stopped` for a human approval inside the
task's unattended run, as in the table above; `stale-revision` as above; `not-initialised` and
`not-a-repository` as everywhere. Each of them happens before anything is written. The refusal
the command makes is the one the `approve-gate` action carries as its `reason`.

`jig task gate <id> answered --answer <text> [--revision <n>] --json` records a person's answer to the
design instead (adr-20261119-a-gate-takes-an-answer): `gate: answered`, `gate_design` (the design
answered), `gate_by: human` in one write under the same revision check, and a line
`<at><TAB><design><TAB>human<TAB><text>` appended to the task's `gate-answers` journal. An answer is
not an approval: the route's gate stays unrecorded, and once the design is rewritten the gate is
`waiting` again. The answer is one line with no tab, as `jig task autopilot <id> answer` takes it; a
board joins the lines of a longer answer itself.

```json
{"task": <task>, "gate": {"state": "answered", "by": "human", "design": "069789757ba120c7030986efcf80aeee2b2e7c26", "answer": "1 — b; 2 — keep the old name"}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task after the write: `gate.state` is `answered`, `gate.answer` the answer just recorded |
| `gate.state` | string | `answered` |
| `gate.by` | string | `human` |
| `gate.design` | string | the hash of the design that was answered |
| `gate.answer` | string | the answer as recorded |

Refusals: those of `approved`, and `usage` also for a missing, empty or multi-line `--answer`, one
holding a tab, `--answer` with `approved`, and `--by agent` (in an unattended run a fresh
reader decides on the design, and nobody answers it). An approved design that has not changed since is refused with
the plain `failed`: the `answer-gate` action is not offered there, and a race is `stale-revision`.

Either decision, given while the task's attended autopilot run is `stopped` at this gate, also
answers the run as `jig task autopilot <id> answer` does — an `answer` line `gate approved` or
`gate answered: <text>` in its journal and `autopilot_answered` — so `jig queue next` lists it under
`resume`. An unattended run is refused as above.

## `jig task abandon --json`

`jig task abandon <id> [--reason <text>] [--moved-to <ref>] [--revision <n>] --json` gives a task up
and answers with the task. The new state — `status`, `abandoned_at`, `abandoned_reason` and
`moved_to`, each set or removed — lands as one write checked against a revision as `jig task pause`'s
is (`--revision <n>`, else the revision the command reads as it starts), and raises it by two, plus
one more when the task left the queue with it (`jig queue prune`). A task abandoned already is
abandoned again, its reason and move replaced, and has nothing to leave the queue. `--json` may stand
anywhere among the arguments.

The command writes the task's state and nothing else: no checkout is touched and the roadmap is not
edited. A task linked to a spec, whose roadmap item the text form closes by running `jig spec drop`,
leaves that item open here: it waits, unchecked and visible, and the table's `drop-item` action
closes it in Jig's own tree (`jig spec drop <id> --json`, below). The text form is as it was.

```json
{"task": <task>, "abandon": {"reason": "lives in monitoring", "moved_to": "../monitoring#sentry-errors", "note": null, "spec": "idea-x"}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it, read after the write: `status` is `abandoned` |
| `abandon.reason` | string or null | the reason recorded; `null` for none |
| `abandon.moved_to` | string or null | the move's target recorded (`<repo>#<task-id>` or `<repo>#spec/<spec-id>`); `null` for none |
| `abandon.note` | string or null | what the text form prints about a target that is not there: the command that files the task there, or the word that nothing is written to a spec there; `null` when there is nothing to say. Nothing is ever written to the other repository |
| `abandon.spec` | string or null | the spec the task is linked to, whose roadmap item is still open; `null` for a task linked to none (or to two) |

Refusals: `usage` for an argument the command does not take, a `--reason` that is empty, has a line
break or a tab, or is missing for a task linked to a spec, a `--moved-to` that is not a reference
(an absolute path, no `#`), a `--revision` without a value or that is not a revision, and an id
outside the grammar; `not-found` for no such task; `wrong-status` for an archived task
(`jig task unarchive` first); `stale-revision` as above; `not-initialised` and `not-a-repository` as
everywhere. Each of them happens before anything is written.

## `jig task archive --json`, `jig task unarchive --json`

`jig task archive <id> [--revision <n>] --json` puts an unfinished task (`active`, `ready` or
`abandoned`) away and `jig task unarchive <id> [--revision <n>] --json` returns it to the status it
had. Both answer with the task, and each lands the new state as one write checked against a revision
as `jig task pause`'s is: `--revision <n>`, else the revision the command reads as it starts. A landed
write raises the revision by two (the claim and the write); an archive raises it by one more when the
task left the queue with it (`jig queue prune`: its entry goes, as for a close, and a warning on
stderr says so). The queue is pruned after the state is moved, so a task never sits archived and
queued for a refused prune. `--json` may stand anywhere among the arguments.

An archive records `archived_from`, `archived_reason` (`manual`) and `archived_at`; an unarchive takes
them away with `absorbed_into`, so a task absorbed into another is its own task again. A reminder that
the task is not queued goes to stderr when it comes back to live work.

```json
{"task": <task>}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it, read after the write: `status` is `archived`, or the status it had |

Refusals: `usage` for an argument the command does not take, a `--revision` without a value or that
is not a revision, and an id outside the grammar; `not-found` for no such task; for `archive`,
`already-archived` and `wrong-status` (a `consolidated` task); for `unarchive`, `not-archived`;
`stale-revision` as above; `not-initialised` and `not-a-repository` as everywhere. Each of them
happens before anything is written. Housekeeping archives a stale task through the same state, once
per run and not checked against a revision, and prints no JSON.

## `jig spec drop --json`

`jig spec drop <task-id> [--revision <n>] --json` closes the roadmap item that names an abandoned task,
the one `jig task abandon --json` left open, and answers with the item. It is the same edit the text
form makes — the item is checked and ends with ` — dropped (<day>)` or ` — moved to <ref> (<day>)` and
the task's reason — but made in Jig's own tree on the spec's own branch, `spec/<sid>`, reaching the
base (the default branch, or an open epic) through a pull request, like `jig spec item`
(adr-20261104-a-write-goes-in-jigs-own-tree): nobody's checkout moves, so none of the text form's
refusals about the checkout (the task's own branch, a phase run, the base not being checked out)
apply. `--revision <n>` as the queue writes take it, and the same `stale-revision`; without it the
write checks against the revision it reads once its tree stands. `--revision` alone, without `--json`,
checks the same write and answers in text. The text form without either flag is unchanged: it edits the
roadmap in this checkout.

The task must be `abandoned` or archived from `abandoned`, and linked to one spec. When several items
name the task, every unchecked one is closed in the one commit, and the answer holds the first.

```json
{"spec": "idea-x", "task": "export-page", "item": {"id": "i-62ba30755b17", "text": "`export-page` — Export a page — dropped (2026-11-14): superseded", "checked": true, "task": "export-page", "fog": false, "phase": 2}, "write": <write>}
```

| Field | Type | Value |
|---|---|---|
| `spec` | string | the spec the task is linked to |
| `task` | string | the task |
| `item` | object | the item as the roadmap on the branch now has it, as in `jig spec item`: `id` (its handle after the edit, which changes with the text), `text`, `checked`, `task`, `fog` and `phase` |
| `write` | object | where the edit went, [below](#jig-writes---json) |

Refusals: `usage`; `not-found` for no such task, a task linked to no spec, a spec with no roadmap on the
branch or the base, and a roadmap with no item that names the task; `wrong-status` for a task that is
not abandoned; `already-closed` for a roadmap whose every item that names the task is checked;
`epic-missing` for an open epic neither here nor on origin; and the refusals of every write, below
(`git-not-allowed` at `agent.git: none`, `write-busy`, `stale-revision`, …). A task linked to two
specs is the plain `failed`. The table's `drop-item` offers the command only when it would find an
open item.

## `jig task land --by human --json`

`jig task land <id> --by human [--without-review] [--revision <n>] [--json]` lands the task's pull
request on the staging branch as a person's decision (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git).
It is the agent's landing (`jig task land <id>`) with these differences: the git level
(`agent.git`) is not read; an unattended run's silence is not applied; CI is looked at once and never
waited for; a conflict is never merged directly (no temporary tree: refused `conflict`, the agent lands it);
under `git.staging_review: ask` an unapproved pull request is refused `not-approved` and lands with
`--without-review`, which comments on the pull request that it landed at the person's word. `--json`
may stand anywhere; `--resolved`, `--note-file` and `--asked` are refused `usage`, `--abort` has no JSON form.
The write is checked against a revision as in `jig task resume`: `--revision <n>`, or the revision read as
the command starts; it is claimed right before the first thing is sent to the forge, so `stale-revision`
means nothing was sent. A text landing without `--revision` does not check.

```json
{"task": <task>, "land": {"outcome": "landed", "pull_request": "<url>", "staging": "staging", "without_review": null}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it, read after the landing |
| `land.outcome` | string | `landed`, or `already-landed` when the forge already had the pull request merged |
| `land.pull_request` | string or null | the task's pull request |
| `land.staging` | string or null | the staging branch it landed on |
| `land.without_review` | string or null | `null` for an approved landing; `"person"` for `--without-review`; `"git.staging_review is none"` where the project asks for no approval |

Refusals: `usage`, `not-found`, `wrong-flow`, `no-pull-request`, `pull-request-closed`, `not-ready`,
`not-shipped`, `carries-staging`, `not-approved`, `review-required`, `conflict`, `mergeable-unknown`,
`draft`, `ci-red`, `ci-pending`, `ci-none`, `forge-refused`, `forge-unavailable`, `autopilot-running`,
`ship-running` and `stale-revision`, as in the table above. All but `stale-revision` and the
forge's own answers are given before anything is sent.

## `jig task promote --json`

`jig task promote <id> [--by human] [--commit <sha>] [--title <t>] [--body-file <file>] [--revision <n>] --json`
opens the promotion's pull request for one task tested on the staging branch, as `jig task promote`
does. `--by human` does not read the git level and lets `git.promote_merge: auto` switch auto-merge
on; without it the level stays what it was, and below `pr` the refusal is `git-level`. Several ids or
`--all` are `usage`. The lines a person reads go to stderr; stdout carries the envelope. The revision is
claimed right before the first push or pull request, as for `jig task land`.

```json
{"task": <task or null>, "promote": {"pull_request": "<url>", "already_open": false, "pushed": true, "tested_commit": "<sha>", "in_base": false, "merge": {"outcome": "person", "reason": "git.promote_merge: human"}}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object or null | the task as `jig task list --json` lists it; `null` when the project has no workspace for it (a CI runner) |
| `promote.pull_request` | string or null | the promotion's pull request; `null` when the work is in the base already |
| `promote.already_open` | boolean | the pull request was open before this run |
| `promote.pushed` | boolean | this run pushed the task's branch |
| `promote.tested_commit` | string or null | the staging commit the promotion was judged against |
| `promote.in_base` | boolean | the branch is in the base already: nothing to promote |
| `promote.merge` | object or null | who merges: `outcome` `person` (the person merges), `auto-merge-on`, `auto-merge-already-on`, `merged` (the forge merged it at once) or `not-switched-on`, with `reason` in the words of the report line. `null` when `in_base` |

Refusals: `usage`, `autopilot-running`, `git-level`, `base-conflict` (paths in `message`),
`forge-unavailable`, `stale-revision`, and the promotion's own — `not-on-staging`, `behind-staging`,
`carries-staging`, `shallow-clone`, `not-found` — as in the table above; `failed` for the rest.

## `jig task request-review --json`

`jig task request-review <id> --reviewer <login|name>... [--by human] [--revision <n>] [--json]` asks
the forge to add people as reviewers of the task's open pull request, and takes none off. Names resolve
as `jig task ship --reviewer` resolves them (adr-20261113-reviewers-are-read-from-the-forge): a login
as it is, a part of a login or name that fits exactly one person the repository may ask; a team is
refused. The author of the pull request, the clone's own account, is left out, and said. GitHub:
`gh pr edit <url> --add-reviewer a,b`; GitLab: `glab mr update <iid> --reviewer +a --reviewer +b` (the
`+` adds; without it glab replaces the list). The pull request is read live first: merged or closed is
refused. `--by human` does not read the git level; without it the level must be `pr` or `merge`. The
revision is claimed right before the forge is written: `--revision <n>`, or the one read as the command
starts. The text form prints one line per login asked.

```json
{"task": <task>, "review_request": {"pull_request": "<url>", "requested": ["alice"], "author_left_out": false}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it |
| `review_request.pull_request` | string | the pull request |
| `review_request.requested` | array of strings | the logins asked, in the order given, once each |
| `review_request.author_left_out` | boolean | a `--reviewer` named the author, who was not asked |

Refusals: `usage` (no `--reviewer`; every name was the author), `not-found`, `no-pull-request`,
`pull-request-closed`, `reviewer-unknown`, `forge-unavailable`, `forge-refused`, `autopilot-running`,
`git-level` and `stale-revision`. All but `forge-refused` and `stale-revision` are given before anything
is sent.

## `jig task merge-pr --json`

`jig task merge-pr <id> [--by human] [--revision <n>] [--json]` merges the task's pull request into its
own base on the forge: the direct flow's, or an epic task's, where `jig task land` is the staging
flow's. (`jig task merge` is another command, which merges task branches.) On a staging flow a task whose pull request went
into the base is accepted with `--by human`, and without it only when it changes the flow itself: merging a promotion is the
human's (`wrong-flow`, naming the command with `--by human`); a pull request that goes into the staging branch (as `pr_into` says, or as the
forge says once it is read) is refused `wrong-flow`, naming `jig task land <id> --by human`. The forge is
read now, once, in this order, each a refusal that names its reason: merged (the outcome is
`already-merged`, and the close below follows), closed, draft, conflict, mergeability unknown, review
(`not-approved`: changes requested, or the reviewers it still waits for; no review at all goes on, and
branch protection decides), CI looked at once and never waited for, and on GitLab anything else that
holds the merge (`merge-blocked`, or `not-approved` where an approval is missing). A GitLab that has not
worked mergeability out is asked again for about ten seconds first. Then, without `--by human`: the forge
must name the branch the pull request goes into, this clone must get that branch from origin and, for a pull request into the base branch,
have a common commit of origin's and the head (fetched when the clone lacks it), else the merge is refused `forge-unavailable`
(it cannot be told whether it is a release); a round on an epic's final pull request, a `finish/` branch into any branch included, is refused
`persons-merge`. Then, for a pull request into the base branch that raises the version, its release notes (`notes-stale`) and,
without `--by human`, the rule `jig task ship` merges a release by: outside an unattended run, under
`release.merge: human`, or for a `major` release it is refused `persons-merge`. Then the
revision is claimed, and the forge merges the pull request at the head it was read at, by any method the
repository allows, never with `--admin` and never to merge later; a refusal is `forge-refused`. The
checkout is not touched: no branch is left or deleted. After the merge a task whose knowledge decision
is recorded is closed (`status consolidated`) in one write under the same claim; otherwise it stays
open and `close_blocked` says why. `--by human` does not read the git level; without it the level must
be `merge`.

```json
{"task": <task>, "merge": {"pull_request": "<url>", "outcome": "merged", "closed": true, "close_blocked": null}}
```

| Field | Type | Value |
|---|---|---|
| `task` | object | the task as `jig task list --json` lists it, read after the command |
| `merge.pull_request` | string | the pull request |
| `merge.outcome` | string | `merged`, or `already-merged` when the forge already had it merged |
| `merge.closed` | boolean | the task is `consolidated` now |
| `merge.close_blocked` | string or null | `knowledge-not-recorded`: the pull request is merged and the task waits for its knowledge decision (`jig task set <id> knowledge_consolidated true`); `not-in-base`: the pull request is merged but, on the staging flow, the task's work is not in the base yet, so the close waits for the promotion; `null` otherwise |

Refusals: `usage`, `not-found`, `wrong-flow`, `no-pull-request`, `pull-request-closed`, `draft`,
`conflict`, `mergeable-unknown`, `not-approved`, `ci-red`, `ci-pending`, `ci-none`, `merge-blocked`, `persons-merge`, `notes-stale`,
`forge-refused`, `forge-unavailable`, `autopilot-running`, `ship-running`, `git-level` and
`stale-revision`. All but `forge-refused` and `stale-revision` are given before anything is sent.

## `jig task pr-status --json`

`jig task pr-status <id> --json` reads where the task's pull request stands on the forge now, for the
person about to decide: the second read that asks the forge (after `jig pr reviewers --json`), so call
it when a person presses a button, never on a timer. It writes nothing and does not raise the
revision. `--json` is required (the text form is `usage`).

```json
{"task_id": "x", "pull_request": {"url": "<url>", "state": "open", "draft": false, "base": "main", "head": "<sha>", "mergeable": "clean",
  "checks": {"state": "pending", "list": [{"name": "test (ubuntu)", "state": "pending", "url": "<job url>", "started_at": "2026-11-13T10:00:00Z", "completed_at": null, "duration_s": 420}]},
  "review": {"state": "waiting", "waiting_for": ["alice"]},
  "protection": {"merge_state": "blocked", "required_approvals": 1, "required_checks": ["test"]},
  "blockers": ["ci-pending", "not-approved"]}}
```

| Field | Type | Value |
|---|---|---|
| `task_id` | string | the task |
| `pull_request.url`, `.head`, `.base` | string | the pull request, the commit at its head, the branch it goes into |
| `pull_request.state` | string | `open`, `merged`, `closed` |
| `pull_request.draft` | boolean | |
| `pull_request.mergeable` | string | `clean`, `conflict`, `unknown` (the forge has not worked it out yet) |
| `checks.state` | string | `red` (a check failed or was cancelled), `pending` (one is running), `green` (every one passed or was skipped), `none` (no check ran). On GitLab it is the status of the head commit's pipeline: a job allowed to fail may be `fail` in `list` beside `green`, and another commit's pipeline reads `pending` |
| `checks.list[].name`, `.url` | string, string or null | GitHub's checks (`gh pr checks`), GitLab's jobs of the head commit's pipeline (none while the pipeline is still another commit's); `url` the check's page |
| `checks.list[].state` | string | `pass`, `fail`, `pending`, `skipped`, `cancel` |
| `checks.list[].started_at`, `.completed_at` | string or null | UTC; `null` when the forge does not say |
| `checks.list[].duration_s` | integer or null | seconds from start to completion, or to now for a check still running; `null` without a start |
| `review.state` | string | `approved`, `changes`, `waiting`, `none`, `unknown`, as the landing reads it (`jig_pr_approval_v`) |
| `review.waiting_for` | array of strings | the reviewers still waited for; `[]` when none, or when the forge names nobody |
| `protection.merge_state` | string or null | GitHub's `mergeStateStatus` in lower case (`clean`, `blocked`, `behind`, `dirty`, `draft`, `has_hooks`, `unknown`, `unstable`); GitLab's `detailed_merge_status` as it says it |
| `protection.required_approvals` | integer or null | what the base branch's rules ask (GitHub's `rules/branches`, GitLab's `approvals_required`); `null` when the forge would not say |
| `protection.required_checks` | array of strings or null | the checks the base branch's rules require; `null` when the forge would not say, and always on GitLab |
| `blockers` | array of strings | what holds the merge back now, among `draft`, `conflict`, `mergeable-unknown`, `ci-red`, `ci-pending`, `ci-none`, `not-approved` (changes requested or a reviewer awaited; on GitLab also a missing approval), `merge-blocked` (GitLab only: something else holds the merge; `protection.merge_state` says what), as `jig task merge-pr --by human` refuses them; `[]` for a pull request ready to merge, and for one that is not open |

Refusals: `usage` (no `--json`, a task id missing), `not-found`, `no-pull-request`,
`forge-unavailable` (no forge for this clone, its CLI missing or not signed in, or the call failed:
`message` holds why).

## `jig task artifacts --json`

`jig task artifacts <id> --json` lists the documents in a task's workspace — the one
`_task_workspace_root` resolves, so a task in its own worktree is read where Jig keeps it, from that
worktree or from the main checkout. `--json` may stand anywhere among the arguments. It is a listing,
not the route report the text form prints: it asks nothing of the task's class, and `--provided` (a
caller's claim) cannot be combined with it.

```json
{"task": "<id>", "artifacts": [<artifact>, ...]}
```

`artifacts` holds every kind `jig task artifact` writes, always all twelve, in this order: `task`,
`discovery`, `spec`, `alternatives`, `design`, `plan`, `review`, `verification`, `handoff`,
`knowledge-map`, `commit-message`, `pr-body`. A kind not written yet is listed as `missing`, never
left out; a kind added later is added to the list, which is compatible.

| Field | Type | Value |
|---|---|---|
| `kind` | string | one of the kinds above |
| `state` | string | `present` (a readable, non-empty regular file in the workspace), `empty` (a regular file with nothing in it), `missing` (no file), `unavailable` (something Jig will not read: a link out of the workspace or one it cannot follow, a directory, a file it may not read) |
| `reason` | string or null | for `unavailable`, why, in the words the text form prints in parentheses (`outside workspace`, `symlink loop`, `unreadable link`, `missing parent`, `missing or not a regular file`, `unreadable`); `null` otherwise |
| `updated_at` | string or null | the file's modification time, UTC `YYYY-MM-DDTHH:MM:SSZ`, for `present` and `empty`; `null` otherwise |
| `bytes` | integer or null | the file's size in bytes, for `present` and `empty`; `null` otherwise |

`present` is the fact the text form reports as `present`: presence proves nothing about approval
or quality (ADR-0020). The read writes nothing and does not raise the revision.

Refusals: `not-found` for no such task; `usage` for a missing id, an id outside the grammar, an
unknown argument and `--provided` beside `--json`; `not-initialised` and `not-a-repository` as
everywhere. A workspace link Jig does not accept (one leading anywhere but this task's workspace in
another worktree of this repository) reads `failed`.

## `jig task artifact read --json`

`jig task artifact read <id> <kind> --json` answers with one document of a task's workspace,
resolved as `jig task artifacts --json` resolves it. `<kind>` is one of the twelve kinds above.
`--json` may stand anywhere among the arguments; without it the command prints the document's bytes
as they are.

```json
{"task": "<id>", "kind": "plan", "updated_at": "2026-10-29T09:12:40Z", "bytes": 2221, "content": "# Plan\n..."}
```

| Field | Type | Value |
|---|---|---|
| `task` | string | the task id |
| `kind` | string | the kind asked for |
| `updated_at` | string or null | the file's modification time, UTC; `null` when it cannot be read |
| `bytes` | integer or null | the file's size in bytes; `null` when it cannot be read |
| `content` | string | the whole file as a string, trailing newlines included; `""` for an `empty` document |

The envelope's `revision` is the one `jig task artifacts --json` reports while nothing is written,
so a consumer reads the list and a document under one revision. The read writes nothing.

Refusals: `not-found` for no such task, and for a kind the task has no document of (`missing`);
`usage` for an unknown kind, a missing or extra argument, an id outside the grammar, and `--json`
with `write` or `append` (it goes with `read` only); `not-initialised` and `not-a-repository` as
everywhere. A document Jig will not read (`unavailable` in the list) reads `failed`, its reason in
the message.

## `jig knowledge proposed --json`, `jig knowledge sources --json`

The knowledge waiting for a person, and the files its stubs link. Both read the documents under
`.ai/knowledge/` and git, write nothing and raise no revision. `--json` follows the subcommand
(`jig knowledge proposed --json`); the text forms print what they always did.

```json
{"proposals": [<proposal>, ...], "waiting": <write or null>}
```

| Field | Type | Value |
|---|---|---|
| `proposals` | array | every document whose status is `proposed`, in the order the text form lists them; `[]` when none |
| `proposals[].id`, `.type` | string | the document's `id` and `type` |
| `proposals[].domains`, `.paths` | array of strings | its `domains` and `paths` as written; `[]` for none |
| `proposals[].path` | string | the document's file, relative to the repository |
| `proposals[].summary` | string or null | its `summary`; `null` when it has none |
| `proposals[].source` | string or null | for a stub, the file it links, relative to the repository; `null` for any other document |
| `proposals[].waiting` | object or null | a decision on this document committed in Jig's own tree that has not landed: `decision` (`accepted`, `rejected`), `branch` and `pr` (string or null). The document here still says `proposed`, and it is until that lands. `null` when none waits |
| `proposals[].decidable` | boolean | a decision sent now (`accept` or `reject` with `--json`) would be judged on this document: its file is on the tip of the decisions waiting, or, when none waits, on the base as `origin/<base>` has it (the local base without origin), as of the last fetch. The write asks the same question of the commit its tree stands on. Whether it was decided already is `waiting`'s to say, and an id that differs there is still `not-found` |
| `proposals[].reason` | string or null | `null` when `decidable`; otherwise the code the decision would be refused with: `not-on-base` (only in this checkout or in commits the base does not have: commit and push it), or `landed` (`origin/<base>` decided it already — the proposal is no longer `proposed` there — and this checkout is only behind: no decision is owed, `jig refresh` brings it here; a decision sent anyway is refused by the checks the write makes where it is judged) |
| `proposals[].lossy` | boolean | `true` when a string of this proposal held bytes that are not UTF-8 and they were dropped: a `path` or `source` read without them may name another file. `false` otherwise |
| `waiting` | object or null | the [write](#jig-writes---json) those decisions are on; `null` when none waits |

```json
{"sources": [<source>, ...], "counts": {"linked": 2, "changed": 1, "unrecorded": 0, "missing": 0, "landed": 0}, "waiting": <write or null>}
```

| Field | Type | Value |
|---|---|---|
| `sources` | array | every stub that links a source, in the text form's order; `[]` when none |
| `sources[].id` | string | the stub's `id` |
| `sources[].state` | string | `ok` (the source is the text that was approved), `changed` (it is not), `unrecorded` (no `source_hash` was ever recorded, so nothing approved the current text), `missing` (the source is not a readable file inside the repository), or, for a stub that is not accepted, its own status (`proposed`, `rejected`, ...) |
| `sources[].status` | string or null | the stub's `status` |
| `sources[].path` | string | the stub's file, relative to the repository |
| `sources[].source` | string | the linked file, relative to the repository |
| `sources[].bytes` | integer or null | the linked file's size in bytes; `null` when it is `missing` or not a file |
| `sources[].waiting` | object or null | a decision on this stub waiting on a branch, as on a proposal; `decision` is also `reviewed` here, and `rejected` for a dropped link. `state` stays what it is here until that lands. `null` when none waits |
| `sources[].decidable`, `.reason` | boolean, string or null | as on a proposal. For a `changed` or `missing` source the change is judged too: the stub has to be there with its source there not the approved text, or a `reject` there would find nothing to drop. `landed` when `origin/<base>` has the stub rejected (its link dropped), or approved at the text its source has there and here. Never for a document this checkout changed since it forked from the base |
| `sources[].lossy` | boolean | as on a proposal: `true` when a string of this record lost bytes that are not UTF-8, so its `path` or `source` may name another file |
| `waiting` | object or null | the [write](#jig-writes---json) those decisions are on; `null` when none waits |
| `counts` | object | `linked` (the length of `sources`), `changed`, `unrecorded` and `missing`: the figures the text form's last line prints, the states in this checkout; `landed`, how many of the `changed` and `unrecorded` ones have `reason` `landed`. What `jig status` counts as changed is `changed` plus `unrecorded`, less the `landed` ones |

`jig knowledge sources --diff <id> --json` answers for one stub:

```json
{"id": "convention-coding-style", "source": "docs/coding-style.md", "state": "changed", "approved_hash": "d9dc8059e3a61983d9e3ab6d32dfabc8aa7feb2d", "diff": "--- docs/coding-style.md (approved)\n+++ docs/coding-style.md\n@@ ...", "lossy": false}
```

| Field | Type | Value |
|---|---|---|
| `id`, `source` | string | the stub and the file it links |
| `state` | string | as `sources[].state` above, the same word for the same stub: `ok`, `changed`, `unrecorded` or `missing`, or for a stub that is not accepted its own status; the text form refuses a missing source, this answers it |
| `approved_hash` | string or null | the git blob hash of the approved text (`source_hash`); `null` when none was recorded or the source is `missing` |
| `diff` | string or null | the unified diff from the approved text to the file now, as `diff -u` prints it with the labels `<source> (approved)` and `<source>`; `null` unless the file changed since a recorded approval (`state` is `changed`, or a status for a stub that is no longer accepted) and git still has the approved text. A `changed` state with a `null` diff, like `unrecorded`, means the file is to be reviewed whole |
| `lossy` | boolean | `true` when `diff` or `source` held bytes that are not UTF-8 and they were dropped: a `source` read without them may name another file. Not set for the carriage return Git Bash drops from a CRLF line, or for a lone one a platform's `diff` turns into a line break |

Every string escapes as the envelope says. A source file is whatever a person committed, so a
diff may hold quotes, backslashes, tabs, control bytes or bytes that are not UTF-8: the first
three kinds come out escaped and read back unchanged; bytes that are not valid UTF-8 are dropped
from the answer, so the line is always valid JSON in UTF-8. The object they were dropped from says
so with its `lossy`: a proposal, a source, the `--diff` answer; a string outside those (the
`branch` of a write waiting) carries no flag. A character from U+100000 to U+10FFFF is valid and
kept; a lead byte above that range is dropped with the bytes that follow it. Without `iconv` on the
machine, every byte outside ASCII is replaced by `?` instead, one `?` per byte (a Cyrillic letter is
two), and `lossy` is set wherever one was.

Refusals: `not-found` for an id no document has, and for a document that links no source;
`usage` for an argument these commands do not take (`jig knowledge proposed x --json`, `sources
--diff` without an id, a second id); `not-initialised` and `not-a-repository` as everywhere.

## `jig knowledge read --json`

`jig knowledge read <id> --json` answers with the text of one knowledge document, whatever its
status, so a person can be shown what they are asked to decide: a proposed document as written, or
the file a stub links as it is now. It reads the checkout, writes nothing and raises no revision.
`--json` may stand anywhere among the arguments; the command has no text form (without it, it is
refused as `usage`).

```json
{"id": "feature-alpha", "status": "proposed", "path": ".ai/knowledge/features/alpha.md", "bytes": 1234, "content": "---\nid: feature-alpha\n...", "lossy": false, "source": null}
```

For a stub, `source` is the linked file:

```json
{"id": "convention-coding-style", "status": "proposed", "path": ".ai/knowledge/sources/coding-style.md", "bytes": 261, "content": "---\nid: convention-coding-style\n...", "lossy": false,
 "source": {"path": "docs/coding-style.md", "bytes": 900, "content": "# Style\n...", "lossy": false}}
```

| Field | Type | Value |
|---|---|---|
| `id` | string | the document's `id` |
| `status` | string or null | its `status`; `null` when it has none |
| `path` | string | the document's file, relative to the repository |
| `bytes` | integer | the file's size in bytes, as it is on disk (the dropped bytes of a `lossy` text included) |
| `content` | string | the whole file, frontmatter included, trailing newlines included; `""` for an empty file |
| `lossy` | boolean | `true` when `content` or `path` held bytes that are not UTF-8 and they were dropped. A NUL byte is dropped without it |
| `source` | object or null | for a stub, the file it links as it is now; `null` for any other document, and for a stub whose source is not a readable file inside the repository (missing, unreadable, a link, outside the repository: the states `jig knowledge sources` calls `missing`) |
| `source.path` | string | the linked file, relative to the repository |
| `source.bytes` | integer | its size in bytes, as it is on disk |
| `source.content`, `source.lossy` | string, boolean | its text and whether bytes were dropped from it or from `source.path`, as `content` and `lossy` |

Strings escape as the envelope says, and bytes that are not valid UTF-8 are dropped as in
`sources --diff` (or, without `iconv`, every byte outside ASCII becomes `?`, one per byte), so the line is always
valid JSON in UTF-8. A source is read whatever its state: `jig knowledge sources --json` says
whether it changed since it was approved. The text is the checkout's: a decision waiting on
`knowledge/decisions` is not applied to it (see `waiting` in `proposed --json`).

Refusals: `not-found` for an id no document has; `usage` for a missing id, a second argument, an
argument that starts with `-`, and for the command without `--json`; `not-initialised` and
`not-a-repository` as everywhere.

## `jig upgrade --json`

`jig upgrade … --json` runs the upgrade as it always does and answers with what it did. `--json` may
stand anywhere among the arguments and goes with `--dry-run` and `--from`; the text the command
prints for a person goes to stderr, unchanged. When the run is handed to a newer jig (the project's
source holds a newer version than the jig that was called), that jig's data is this envelope's.

```json
{"mode": "copy", "dry_run": false, "from": "0.32.0", "to": "0.33.0", "outcome": "upgraded",
 "files": {"placed": 12, "kept": 100, "removed": 0, "conflicts": 0},
 "git": {"level": "merge", "branch": "jig/upgrade-0.33.0",
         "commit": "<sha>", "pushed": true, "pull_request": "<url>", "merged": true,
         "level_key": "upgrade.merge", "path": "tree", "ignored": [], "fell_back": null, "merge_by": "agent", "not_merged": null,
         "base": "fast-forwarded", "superseded": []},
 "manual_steps": [], "would_stop": [],
 "hooks": [{"runtime": "claude", "hook": "check-on-edit", "file": ".claude/settings.json", "action": "install"}],
 "branches": [{"branch": "task/foo", "base": "main", "version": "0.51.2", "worktree": "/path/to/foo", "conflicts": []}]}
```

| Field | Meaning |
|---|---|
| `mode` | `copy`, or `link` for a project installed with `jig init --link` |
| `dry_run` | `true` for `--dry-run`, which changes nothing |
| `from`, `to` | the project's Jig before the run (the manifest's `jig.version`) and the version it upgrades to; `null` when unknown. Either carries `+<short sha>` (`0.40.0+278958c`) for unreleased code, taken with `--unreleased`. In link mode `to` is the version the run records: the project's old one while `.ai/scripts` leads elsewhere than the checkout upgraded from |
| `outcome` | `planned` (a dry run), `linked` (link mode, every link in place), `nothing-to-do`, `incomplete` (the self-check failed, so nothing was committed; run again), `staged` (changed and left for the person to commit: `agent.git` is `none`, or the repository has no commit yet), `upgraded` (committed) |
| `files` | how many framework files the run placed, kept as they were, removed and left in conflict; `null` in link mode |
| `git` | how far git went: the `level` every step shipped at and the key it was read from (`level_key`: `upgrade.merge`, which makes it `merge` whatever `agent.git` says, or `agent.git`); the upgrade's `branch` (`null` when the project works on one branch), the `commit` (`null` when staged), `pushed`, the `pull_request` URL or `null`, and `merged`; `merge_by`, `agent` or `human`, the value of `upgrade.merge` (an invalid one reads `human`); `not_merged`, `{"code", "reason"}` when Jig tried and did not merge (`code` one of `forge-unavailable`, `no-pull-request`, `draft`, `forge-refused`, `ci-red`, `ci-none`, `ci-pending`, `notes-stale`; `reason` its text) and `null` otherwise; `base`, what became of the base branch here after a merge (`fast-forwarded`, `up-to-date`, `blocked-by-changes`, `checked-out-elsewhere`, `verify-running`, `diverged`, `missing`) and `null` otherwise, the values being those of `jig refresh --json`'s `base.outcome` plus `verify-running`; `superseded`, the names of older, unmerged `jig/upgrade-*` branches the merge overtook (the upgrade never deletes them; `jig housekeeping` does, when only Jig's commits are on them). `path`, `tree` or `checkout`: where the run worked; a project that gitignores a framework path the upgrade places has the run work in the checkout, at `agent.git` (`level_key` says so; `upgrade.merge: human` never merges there either), and `ignored` lists those paths (empty otherwise). `fell_back` says why a run that began in Jig's tree went on in the checkout: `"gitignored"` for the gitignored framework paths above, `"pre-commit-hook"` when the project's pre-commit hook refused the commit in Jig's tree, which has none of the project's installed dependencies (the run then works in the checkout at `agent.git`, with `ignored` empty); `null` when it did not fall back. A repeat that carries on an upgrade branch already waiting reports `tree` with an empty `ignored`: it works on that branch and touches nothing in the checkout. `null` when nothing was staged or committed |
| `manual_steps` | the steps left to do by hand, as the upgrade commit lists them: what this release asks for, and the lines of `.gitignore` and `.gitattributes` the project lacks (copy mode; those are the person's to agree to); empty when there are none, and in a run that made no commit message (`nothing-to-do`, `incomplete`, `staged` in a repository with no commit yet), which names the lacking lines in its text only. A run that carries on an upgrade already waiting gives the steps of that upgrade's commit, none when the branch holds no commit of Jig's |
| `would_stop` | for a dry run, every reason a real run would refuse, as `upgrade-blocked` would name it; empty otherwise |
| `hooks` | the hooks of the runtimes the run acted on, each `{"runtime", "hook", "file", "action"}`: `runtime` is `claude` or `codex`, `hook` is `check-on-edit`, `file` the runtime's own file (`.claude/settings.json`, `.codex/hooks.json`), `action` what the run did or would do (a dry run too): `install`, `replace`, `already-placed`, or one of `keep-ignored` (the project's `.gitignore` hides the file, so an upgrade does not write it; `jig init --hooks` connects the hook in one copy), `keep-removed`, `keep-modified`, `keep-conflict`, `keep-malformed` (Jig will not edit the file: it is not plain JSON, a symbolic link, not UTF-8 text, or in a path that is not a directory, or it could not be written; the lines to add are in `manual_steps`, and for a file git ignores `jig init --hooks` prints them). A hook already connected and left alone has no row. `[]` when there is none (compatible addition, schema unchanged) |
| `branches` | the last key. Local branches of open tasks (and the staging branch) whose manifest records a release older than `to`; `[]` when there are none. Each: `branch`, its `base`, its `version`, the `worktree` that has it out (`null` when none), and `conflicts`, the files a merge of the base (or, when the base does not carry `to` yet, of this run's commit) would conflict in (`[]` clean; `null` when not known, as in a dry run with no commit). Nothing in them is changed; `jig upgrade --branches` does that |

A run that works in Jig's own tree (a project with an `origin`; `upgrade.merge: agent`, or
`agent.git` `push` or above) touches nothing in the checkout (unless a pre-commit hook refuses its commit there and it goes on in the checkout, `fell_back`), and may last as long as CI does
(`agent.ci_timeout`, 30 minutes by default, plus a grace); `jig status` shows the upgrade as waiting
meanwhile. A `commit-refused` failure (`not committed: git refused the commit in Jig's tree: …`, with no pre-commit hook involved) leaves no branch and no tree; `write-busy` means a write holds the clone's lock, and a
retry succeeds. `branch-has-other-commits` means the unmerged `jig/upgrade-<version>` branch to carry on
holds commits Jig did not write (a commit of Jig's has the subject `Upgrade Jig <from> -> <to>` and
touches only the manifest's paths, the runtime files its `hook.*` header lines name, `.ai/manifest` and `AGENTS.md`), and the person's own `agent.git` is not
`merge` (at `merge` too when the two tips differ, `--accept-commits` is refused over them, or Jig's commits disagree on Jig's
files): nothing was pushed or merged, and the message names the branch, its pull request when known, the commits and the command
that accepts them. `jig upgrade --accept-commits <sha>` is refused `usage` where it does not apply, a sha that is not the tip of a
branch with nothing to accept included, `forge-unavailable` when the
forge cannot say the pull request's state, and `failed` when it is closed or merged or no branch of this version waits.
A project that gitignores a framework path the upgrade places has the run work in the checkout instead,
with a `note:` line; a second clone finds the branch names origin holds.

Refusals: `upgrade-blocked` before anything is touched; `not-merged` when `upgrade.merge` is `human`
and the upgrade to this version
is already on an unmerged `jig/upgrade-<version>` branch whose pull request the forge reports open
(the forge is asked once, only then; without its answer, or for a merged or closed pull request, the
refusal reads `failed`); `usage` for an argument the command does
not take or `--from` without its value; `not-initialised` and `not-a-repository` as everywhere. Any
other refusal — a source that is not a Jig checkout, a project in link mode where links cannot be
made — reads `failed`. A failure after the commit (the push, the pull request or the merge) also
reads `failed` and carries no data: the commit and the branch are already there, and the push or
the pull request is left to the person — a second run stages nothing and ends `nothing-to-do`.

## `jig upgrade --land --json`

`jig upgrade --land` brings an upgrade that ended in a pull request here once the forge has merged
it: it asks the forge for the pull requests of `jig/upgrade-*` branches into `git.base_branch`,
fetches the base, checks the base branch out (from the base or from the upgrade's own branch),
fast-forwards it to `origin/<base>` — from any other branch or a detached HEAD it moves only the
base's ref, never the checkout — and lets the upgrade's branch go the way a merge Jig made itself
does — here when git sees its work merged, and on origin, at the head the forge merged, only at
`agent.git` `push` or above. It never stashes and never forces. `--land` takes no other argument
but `--json`, and reads no framework source. When the `jig` this machine's PATH selects is newer than
the project's installed one, the run is handed to it, as an upgrade is, and its answer is the
envelope.

The upgrade it lands is the newest merged one with something left to do here: its version not yet
on the base branch here, or its branch still here. Standing on an upgrade branch, only that
branch's pull request counts.

```json
{"mode": "copy", "dry_run": false, "from": "0.38.1", "to": "0.39.0", "outcome": "landed",
 "files": null,
 "git": {"level": "pr", "branch": "jig/upgrade-0.39.0", "commit": "<sha>", "pushed": true,
         "pull_request": "<url>", "merged": true},
 "land": {"base": "main", "checkout_on_base": true, "branch_deleted": true, "origin_branch_deleted": true},
 "manual_steps": [], "would_stop": []}
```

| Field | Meaning |
|---|---|
| `mode`, `dry_run`, `files`, `manual_steps`, `would_stop` | as in `jig upgrade --json`; `dry_run` is `false`, `files` `null`, the two lists empty |
| `from`, `to` | the Jig the base branch here recorded before (`jig.version` in its manifest) and after the fast-forward; on `nothing-to-do` both are the base's. A value may carry `+<short sha>` for unreleased code |
| `outcome` | `landed`, or `nothing-to-do` when no merged upgrade waits to be brought here (and none is open) |
| `git` | on `landed`: `level` (`agent.git`), the upgrade's `branch`, the `commit` the base branch is at now, `pushed` and `merged` (both `true`), and the `pull_request` URL or `null`. `null` on `nothing-to-do` |
| `land` | on `landed`: the `base` fast-forwarded; `checkout_on_base`, `true` when this checkout is on it now, `false` when it stayed on another branch or a detached HEAD and only the base's ref moved (that branch takes the upgrade when it merges the base); and whether the upgrade's branch was deleted here (`branch_deleted`) and on origin (`origin_branch_deleted`). A branch kept says why in the text on stderr. `null` on `nothing-to-do` |

Refusals: `not-merged` when the pull request is still open; `upgrade-blocked` with every reason at
once; `usage` for any other argument. Both change nothing. No origin, no signed-in forge CLI, or a
forge that did not answer read `failed` and change nothing either.

## `jig upgrade --branches --json`

`jig upgrade --branches` merges each open branch's base into it, for the branches `jig upgrade` named as
left on an older Jig: the branch of every open task whose manifest records an older release than the
base's, and the staging branch when the staging flow is in use. It is a separate mode, like `--land`:
it installs nothing and reads no framework source. It takes only `--dry-run`, `--quiet`, `--json` and
`--by human`. One merge commit per branch, locally: it never pushes, never forces, never deletes a
branch and never switches a checkout; hooks run. A branch it must not touch is skipped with a reason,
and the command still exits 0.

```json
{"mode": "branches", "dry_run": false, "to": "1.0.0", "outcome": "merged",
 "branches": [{"branch": "task/foo", "base": "main", "from": "0.51.2", "to": "1.0.0",
               "worktree": "/path/to/foo", "action": "merged", "commit": "<sha>", "code": null, "reason": null}]}
```

| Field | Meaning |
|---|---|
| `dry_run` | `true` for `--dry-run`: every check is made, nothing is written, no lock, no tree |
| `to` | the Jig version `git.base_branch` carries; `null` when it records none |
| `outcome` | `nothing-to-do` (no branch is behind), `planned` (a dry run with branches), `merged` (at least one merged), `skipped` (all skipped) |
| `branches` | in order: the staging branch, then tasks by branch name. `from` is the branch's version, `to` its base's; `worktree` where it is out (`null` when Jig's own tree was used or it is out nowhere) |
| `action` | `merged`, `would-merge` (a dry run), or `skipped` |
| `commit` | the sha the branch is at after the merge; `null` otherwise |
| `code`, `reason` | for `skipped`, the code below and the sentence that says what to do; `null` otherwise |

Skip codes: `base-behind` (the branch's base is itself on an older Jig, or is not here; bring the upgrade into it first), `behind-origin` (origin has commits the branch lacks), `checked-out-elsewhere` (out in a checkout that is neither a task worktree nor the one the command runs in, or in a locked or missing worktree), `dirty` (uncommitted changes to tracked files in its worktree), `in-progress` (a merge, rebase, cherry-pick, revert or bisect there), `busy` (a live work record under `.ai/runtime/working/` of that worktree, or a running `jig verify` there), `conflict` (a merge would conflict; the files are in `reason`), `merge-refused` (git or a hook refused; the merge was aborted), `merge-left` (git or a hook refused and `git merge --abort` failed too: the task's worktree is left in the middle of the merge for the person; in Jig's own tree, which is removed after each merge, the same case reads `merge-refused`). A branch merged in Jig's own tree takes the clone's lock for that one merge only; when a write holds it, or Jig's tree cannot be made, that branch is skipped with the failure's own code (`write-busy`, `tree-in-the-way`, `failed`) and the run goes on.

Refusals: `usage` for any other argument, or with `--land`; `git-level` when `agent.git` is below `commit`
and `--by human` was not given (a dry run needs neither).

## `jig version --json`

Jig's version on this machine and the newest release, for a header that shows both. Machine level:
it needs no project and works outside a repository (`revision` is `0` there). Takes no argument but
`--json`.

```json
{"installed": "0.45.0", "latest": "0.46.0", "checked_at": "2026-11-15T12:00:00Z"}
```

| Field | Type | Value |
|---|---|---|
| `installed` | string | what `jig version` prints after `jig `: `X.Y.Z`, or `X.Y.Z+<sha>` for unreleased code. Compare as `upgrade-available` does: the `+<sha>` part takes no part in the order |
| `latest` | string or null | the newest release tag at the global Jig's origin, without the `v`; `null` when it is not known: no global Jig, no network, or the last check failed. Never an error |
| `checked_at` | string or null | when the network was last asked, UTC; `null` when never. Set with `latest: null` after a check that failed |

A read that may touch the network: the answer is kept on the machine in `$XDG_CACHE_HOME/jig/latest-release` (`~/.cache/jig/`
by default), for 6 hours, or 1 hour after a failed check, and only then asked again, within 5
seconds. 
## `jig config keys --json`

Every key Jig reads, in the order of its registry (`jig_config_key_rows`, `scripts/lib/config.sh`),
with what the clone answers for it. Reads `.ai/config.yaml` and `.ai/config.local.yaml` and
nothing else; changes nothing. Takes no argument but `--json`.

```json
{"keys": [{"key": "agent.git", "value": "none", "set": false, "source": "default", "scope": "local only", "kind": "choice", "allowed": ["none", "commit", "push", "pr", "merge"], "default": "none", "description": "How far your agent takes a finished task with git.", "secret": false}]}
```

| Field | Type | Value |
|---|---|---|
| `key` | string | the key as it is written in the file |
| `value` | string or null | what a reader of Jig gets (for `git.worktree_root`, whose reader builds its own default, the registry's placeholder): the first non-empty answer of the local file (for a key it may answer), then `.ai/config.yaml` (never for a local-only key), then the default; always a string, as the file writes it (`"true"`, `"30"`, `"[claude, codex]"`). `null` when nothing answers and there is no default. Always `null` for a secret |
| `set` | boolean | a file answers for the key (`source` is not `default`). For a secret this is all a reader learns |
| `source` | string | `local`, `project` or `default`: the layer `value` came from |
| `scope` | string | who may answer the key, as `jig config keys` prints it: `project` (only `.ai/config.yaml`), `local` (the local file wins, the project's answers when it is silent) or `local only` (the local file alone) |
| `kind` | string | `boolean` (`true` or `false`), `choice` (one of `allowed`), `duration` (`<n>d`, `<n>h`, `<n>m` or `<n>s`), `number`, `text` (anything the file can hold) or `list` (an inline list such as `[a, b]`). A kind a reader does not know is `text` |
| `allowed` | array or null | the values of a `boolean` or a `choice`, in the order a page offers them; `null` for the other kinds. Every value of a local key is one `jig config set` accepts |
| `default` | string or null | the value used when no file answers; `null` for a key that is off until set |
| `description` | string | one line, for a person |
| `secret` | boolean | `true` for `notify.telegram.token`: its value is never printed by any `--json` read or write, only whether it is `set` |

A key written in the local file that no reader answers from (a misspelling, a project key) is not
listed. Refusals: `usage` for an argument; `not-initialised` and `not-a-repository` as everywhere.

## `jig metrics --json`

What the tasks of this clone cost, and what they left: stage time, waiting for a person, tokens and their
price, review rounds, findings, the size of the change, and what reviewers said on the pull request. `jig metrics [--task <id>] [--since YYYY-MM-DD] --json`.
It reads the metrics store (`.ai/runtime/jig.db`, a SQLite database in the clone's main checkout) and the live task
workspaces, never the network (the reviews on a pull request are read from the forge by `jig housekeeping`, GET calls only, when it files a closed task) and never a transcript, and writes only that database, and only when it creates it, brings
it to this Jig's schema, imports into it what the older journal `.ai/runtime/extract.jsonl` holds past the last import
(the journal itself is never changed), or records the project id and origin the first time the clone has a commit: the workspaces and the revision stay as they were. A live task is worked out on the
spot by the function that writes a closed task's row, so the two never disagree. `--task` names one task, live or closed;
`--since` keeps the tasks created (live) or closed (from the store) on or after that day. Tasks are listed by id, in byte order.

The contract is this answer, not the database: the layout of `.ai/runtime/jig.db` may change in any release, whatever
`journal_version` says. Data a reader misses is added here as a field.

```json
{"journal": ".ai/runtime/jig.db", "journal_version": 1, "project_id": "9f1c0a7e5b3d4c2a8e6f1b0d7c9a3e5f4b2d1c08", "unplaced_lines": 0, "prices_as_of": "2027-01-02", "cost_basis": "anthropic-api-list-price", "project": "shop", "tasks": [{"task": "booking-form", "live": true, "class": "T2", "depth": "full", "route": ["analyze", "plan", "implement", "review", "verify", "consolidate"], "status": "active", "created": "2026-11-27", "closed": null, "week": "2026-W48", "autopilot": {"mode": "attended", "started": "2026-11-27T14:00:00Z", "ended": "2026-11-27T14:12:00Z", "end_reason": "done", "stops": [{"at": "2026-11-27T14:04:00Z", "reason": "need a person"}], "repairs": 0, "resumes": 1, "decides": 0, "approves": 0, "runner": "session", "pickups": 0}, "stages_source": "autopilot journal", "stages": [{"stage": "implement", "from": "2026-11-27T14:01:00Z", "to": "2026-11-27T14:03:00Z", "seconds": 120}], "seconds": {"total": 720, "waiting_person": 300, "waiting_ci": 60, "waiting_ci_source": "claude-code transcripts"}, "review_rounds": 2, "external_review": null, "ci": null, "pull_request": null, "findings": {"by_severity": {"P0": 0, "P1": 1, "P2": 2, "P3": 1}, "by_status": {"open": 1, "fixed": 1, "closed": 1, "dismissed": 1}, "by_finder": {"review": 3, "verify": 0, "ci": 0, "pull-request": 0, "after-merge": 0, "unknown": 1}, "items": [{"finding": "F1", "severity": "P1", "status": "fixed", "finder": "review", "round": 1, "missing": {}}, {"finding": "F2", "severity": "P2", "status": "open", "finder": "review", "round": 2, "missing": {}}, {"finding": "F3", "severity": "P2", "status": "closed", "finder": "review", "round": 2, "missing": {}}, {"finding": "F4", "severity": "P3", "status": "dismissed", "finder": null, "round": null, "missing": {"finder": "recorded before Jig kept who found a finding", "round": "recorded before Jig kept the review round"}}]}, "implement_model": "claude-sonnet-5-5", "first_review_findings": null, "gate": null, "change": {"commits": 3, "files": 4, "added": 50, "deleted": 6}, "pr_url": null, "tokens": [{"model": "claude-sonnet-5-5", "speed": "standard", "messages": 2, "input": 1000000, "output": 100000, "cache_read": 2000000, "cache_write_5m": 400000, "cache_write_1h": 100000}], "tokens_total": 3600000, "context_start": 100000, "stages_tokens": [{"stage": "implement", "from": "2026-11-27T14:01:00Z", "to": "2026-11-27T14:03:00Z", "seconds": 120, "tokens": [{"model": "claude-sonnet-5-5", "speed": "standard", "messages": 2, "input": 1000000, "output": 100000, "cache_read": 2000000, "cache_write_5m": 400000, "cache_write_1h": 100000}], "tokens_source": "claude-code: 2 transcripts", "source": "autopilot journal", "session": "7d1c4b9e-2a3f-4c5d-8e6f-0a1b2c3d4e5f", "subagents": 1, "tool_calls": {"Agent": 1, "Bash": 12, "Edit": 3, "Read": 7, "Write": 1}, "tool_errors": 1, "edits": {"claude-sonnet-5-5": {"calls": 4, "repeated": 1}}, "agents": [{"agent": "a1f3c9", "type": "general-purpose", "model": "claude-sonnet-5-5", "speed": "standard", "start": 79357, "calls": 1, "reread": 79357}], "agent_seconds": 50, "person_seconds": 10, "ci_seconds": 60, "split_source": "person = idle before a person's prompt in the main thread of the owned transcripts; CI = Bash calls of task ship, run watch and pr checks, from the call to its result; agent = the rest", "effort": "high", "effort_source": "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known"}], "context_given": [{"stage": "implement", "documents": 4, "bytes": 97814}], "start_reread": {"agents": 1, "tokens": 79357, "cost_usd": 0.007936, "cost_share": 0.001725}, "verify": null, "sessions": ["7d1c4b9e-2a3f-4c5d-8e6f-0a1b2c3d4e5f"], "subagents": 1, "tool_calls": {"Agent": 1, "Bash": 12, "Edit": 3, "Read": 7, "Write": 1}, "refusals": {"failed": 2}, "cost_usd": 4.6, "cost_note": null, "ships": {"count": 1, "repeated": 0, "by_cause": {"ci": 0, "conflict": 0, "refused": 0, "unknown": 0}, "items": [{"n": 1, "from": "2026-11-27T14:08:00Z", "at": "2026-11-27T14:09:00Z", "level": "merge", "draft": false, "outcome": "merged", "code": null, "cause": null, "cause_code": null}]}, "after_pr": {"from": "2026-11-27T14:08:00Z", "merged": "2026-11-27T14:09:00Z", "seconds_before": 480, "seconds": 60, "tokens": [{"model": "claude-sonnet-5-5", "speed": "standard", "messages": 1, "input": 500000, "output": 0, "cache_read": 0, "cache_write_5m": 0, "cache_write_1h": 0}], "tokens_total": 500000, "cost_usd": 1, "cost_before_usd": 3.6, "cost_share": 0.217391}, "missing": {"first_review_findings": "no ended review stretch was captured", "pr_url": "no pull request is recorded for the task", "gate": "not a T3 or T4 task with a design", "external_review": "no pull request is recorded for the task", "ci": "no pull request is recorded for the task", "pull_request": "no pull request is recorded for the task", "verify": "no jig verify run was recorded for the task"}}], "summary": {"by_class": {"T2": {"tasks": 1, "seconds": {"n": 1, "mean": 720, "median": 720, "p90": 720}, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}, "review_rounds": {"n": 1, "mean": 2, "median": 2, "p90": 2}, "external_reviews": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_rounds": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_comments": {"n": 0, "mean": null, "median": null, "p90": null}, "first_review_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_red": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_reruns": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_run_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runner_wait_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "seconds_to_merge": {"n": 0, "mean": null, "median": null, "p90": null}, "waiting_share": 0.416667, "after_pr_cost_usd": {"n": 1, "mean": 1, "median": 1, "p90": 1}, "after_pr_share": 0.217391, "ships_repeated": {"n": 1, "mean": 0, "median": 0, "p90": 0}, "ships_by_cause": {"ci": 0, "conflict": 0, "refused": 0, "unknown": 0}}}, "by_week": {"2026-W48": {"tasks": 1, "seconds": {"n": 1, "mean": 720, "median": 720, "p90": 720}, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}, "review_rounds": {"n": 1, "mean": 2, "median": 2, "p90": 2}, "external_reviews": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_rounds": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_comments": {"n": 0, "mean": null, "median": null, "p90": null}, "first_review_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_red": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_reruns": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_run_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runner_wait_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "seconds_to_merge": {"n": 0, "mean": null, "median": null, "p90": null}}}, "by_runner": {"session": {"tasks": 1, "seconds": {"n": 1, "mean": 720, "median": 720, "p90": 720}, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}, "review_rounds": {"n": 1, "mean": 2, "median": 2, "p90": 2}, "external_reviews": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_rounds": {"n": 0, "mean": null, "median": null, "p90": null}, "external_review_comments": {"n": 0, "mean": null, "median": null, "p90": null}, "first_review_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_red": {"n": 0, "mean": null, "median": null, "p90": null}, "verify_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runs": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_reruns": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_run_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "ci_runner_wait_seconds": {"n": 0, "mean": null, "median": null, "p90": null}, "seconds_to_merge": {"n": 0, "mean": null, "median": null, "p90": null}, "context_start": {"n": 1, "mean": 100000, "median": 100000, "p90": 100000}, "picked_up": 0, "pickups": 0}}, "by_model": {"claude-sonnet-5-5": {"tasks": 1, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}}}, "by_stage": {"implement": {"stages": 1, "seconds": {"n": 1, "mean": 120, "median": 120, "p90": 120}, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}, "agent_seconds": {"n": 1, "mean": 50, "median": 50, "p90": 50}, "person_seconds": {"n": 1, "mean": 10, "median": 10, "p90": 10}, "ci_seconds": {"n": 1, "mean": 60, "median": 60, "p90": 60}}}, "by_stage_model": {"implement": {"claude-sonnet-5-5": {"stages": 1, "tokens": {"n": 1, "mean": 3600000, "median": 3600000, "p90": 3600000}, "cost_usd": {"n": 1, "mean": 4.6, "median": 4.6, "p90": 4.6}, "edit_calls": 4, "repeated_edits": 1, "repeated_edit_share": 0.25, "missing": {}}}}, "by_implement_model": {}, "by_context_stage": {"implement": {"tasks": 1, "documents": {"n": 1, "mean": 4, "median": 4, "p90": 4}, "bytes": {"n": 1, "mean": 97814, "median": 97814, "p90": 97814}}}, "by_agent_type": {"general-purpose": {"agents": 1, "start": {"n": 1, "mean": 79357, "median": 79357, "p90": 79357}, "calls": 1, "reread_tokens": 79357, "cost_usd": 0.007936}}}}
```

Top level (`data`):

| Field | Type | Value |
|---|---|---|
| `journal` | string | the metrics store's path, relative to the clone's main checkout: `.ai/runtime/jig.db` (the name is the one the older journal had) |
| `journal_version` | integer | the store's schema version (`PRAGMA user_version`) this Jig reads and writes: `1`. A store of a newer schema is not read: `jig metrics` refuses (`failed`) and names both versions |
| `project_id` | string or null | the project's stable id: its oldest root commit (`git rev-list --max-parents=0 HEAD`, the last line), the same in every clone of the project. Written once, into the store's `clone` row; `null` while the clone has no commit |
| `unplaced_lines` | integer | how many lines of the older journal `.ai/runtime/extract.jsonl` could not be placed in a table (not JSON, not an object, a version other than `1`, no `kind` or `at`, a known kind without its key). They are kept as events of kind `unplaced`, not dropped. `0` when all were placed |
| `prices_as_of` | string | the day the price table in this Jig was taken from Anthropic's price list; a release of Jig updates it, and `cost_usd` follows (only tokens are stored) |
| `cost_basis` | string | `anthropic-api-list-price`: `cost_usd` is an estimate at the API's list prices. Under a Claude Code subscription no money is charged per token |
| `project` | string | the name of the directory of the clone's main checkout: one value for the whole answer. A summary over several projects is the reader's (Jig UI's) to make |
| `tasks` | array | one object per task, below; `[]` for none |
| `summary` | object | `by_class`, `by_week`, `by_runner`, `by_model`, `by_stage`, `by_stage_model`, `by_implement_model`, `by_context_stage` and `by_agent_type`, below |
| `spend` | object | the project's whole spend by day and model, and the part no task carries, below. Not narrowed by `--task` (it is the project's, not a task's); `--since` keeps the days on or after that day |

A `tasks[]` object. A value Jig has no record of is `null`, never `0`, and its field is named in `missing` with the reason:

| Field | Type | Value |
|---|---|---|
| `task` | string | the task id |
| `live` | boolean | `true`: the task has a workspace and every field is worked out now. `false`: the task left (its workspace went to the trash) and the fields are its last `task` row of the store |
| `class` | string or null | `T0` to `T4`; `null` for a task with no class (a missing class is never `T0`) |
| `depth` | string or null | `full`, `lean` or `hotfix`: the route's depth, as `jig task route` says it |
| `route` | array of strings or null | the stages of the class at that depth, in order; `null` without a class |
| `status` | string or null | `active`, `ready`, `consolidated`, `abandoned` or `archived` |
| `created` | string or null | the task's `created_at`, `YYYY-MM-DD` |
| `closed` | string or null | the day the task's line was written, which is the day housekeeping moved its workspace to the trash, `YYYY-MM-DD`; `null` for a live task |
| `week` | string or null | the ISO week (`2026-W48`) of `closed`, of `created` for a live task; `null` when there is no day |
| `autopilot` | object or null | the task's last autopilot run; `null` for a task with none |
| `autopilot.mode` | string | `attended` or `unattended` |
| `autopilot.started`, `autopilot.ended` | string, string or null | UTC; `ended` is the run's last `end` or `handover`, `null` while it has neither |
| `autopilot.runner` | string or null | where the coordinator of a set ran the task: `subagent` or `session`, the text of the last `runner` line of the run (written by `jig task autopilot <id> start --runner`); `null` for a run that named none (not a run of a set) |
| `autopilot.pickups` | integer | how many `pickup` lines the run has: each is something the run left undone and the coordinator finished itself (`jig task autopilot <id> pickup --reason`) |
| `autopilot.end_reason` | string or null | the `end` line's text, `handover` for a person's takeover; `null` for none |
| `autopilot.stops` | array | `[{"at", "reason"}]`: every stop of the run, UTC and the agent's one-line reason |
| `autopilot.repairs`, `.resumes`, `.decides`, `.approves` | integer | how many journal lines of each kind the run has |
| `stages_source` | string or null | where `stages` come from: `autopilot journal` for a task with a run, `stage marks` for one with no run but with marks (the workspace file `stages`, below), `autopilot journal and stage marks` for a task a person took over from its run and went on marking, `null` for a task with neither (`missing.stages_source`: `the task has neither an autopilot run nor stage marks`; a closed task's line written before Jig kept it says `the line was written before Jig kept where the stages came from`) |
| `stages` | array | the stretches in which the agent worked, from the autopilot journal, or from the stage marks for a task with no run: `{"stage", "from", "to", "seconds"}`, `from` and `to` UTC. A stretch runs from one boundary to the next and belongs to the stage entered last before it (`start` before the first for a run; a task with marks begins at its first mark); a wait for a person (from a `stop`) is not a stage, and a stretch of no length is not listed. `[]` for a task with neither |
| `seconds.total` | integer or null | from the run's `start` to its `end` or `handover`; `null` when the run has not ended or there is none. For a task with no run but with stage marks: from the first mark to the last `end` (the commit of a `jig task ship` that is not a draft), whatever marks trail it; `null` while there is no `end` (`missing.seconds.total`: `no ship ended the stage marks`). A run that stopped at `merge` ends at its `end` after the merge, so the time is the time to merge; after a pickup it ends at the coordinator's `end`. It runs from the run's start to its `end`: when the coordinator picks up a run its agent already ended, the coordinator's finishing is not in it |
| `seconds.waiting_person` | integer or null | seconds from each `stop` to the next `answer`, `resume` or `handover`; `null` for a task with neither a run nor marks. A stop nobody has answered yet counts for nothing. For a task with marks and no run: the sum of the `person_seconds` of its stage rows of `source` `stage marks` (the idle time before a person's prompt, below); `null` when none was captured or one row does not have it (`missing.seconds.waiting_person` says why) |
| `seconds.waiting_ci` | integer or null | for a task of either kind, the sum of the `ci_seconds` of its stage rows, when every row has a number; `null` otherwise. `seconds.waiting_ci_source` is `claude-code transcripts` when it is a number, else why not: `no stage was captured`, `activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex` or the `tokens_source` of the first row whose transcripts were not read, or `not recorded` for a row written before Jig kept it. It is not in `missing`: the source is its reason. A ship's own wait for CI runs after the commit that ends the stage marks, and is in no stretch of a task with no run |
| `review_rounds` | integer or null | how many times the run (for a task with no run, its stage marks; for a handed-over task, both added) entered `review`, `architecture-review` or `independent-review`; `null` without either |
| `external_review` | object or null | what the forge holds of the reviews of the task's pull request, read by `jig housekeeping` when it moves the closed task's workspace to the trash (one set of GET calls through the clone's own forge account; kept in the workspace file `external-review`, then in the task's row) and never by `jig metrics`: `{"forge", "reviews", "by_kind", "reviewers", "comments", "changes_requested", "approvals", "rounds", "first_review_seconds"}`. `forge` is `github` or `gitlab`. `reviews`: the reviews submitted by anyone but the pull request's author (GitHub: a review; GitLab: an approval, a request for changes, or one person's run of notes on one revision); the author's own replies in a thread and an unsubmitted review are not counted. `by_kind`: `{"human", "bot"}`, the same reviews by whether the reviewer is a bot (GitHub `user.type` of `Bot`; GitLab a bot user). `reviewers`: `[{"login", "kind", "reviews", "comments"}]` by login in byte order. `comments`: the inline review comments of non-authors. `changes_requested` and `approvals`: reviews of that state. `rounds`: how many runs of reviews of one revision there were, a review of another revision after a push starting the next; `0` with no review. `first_review_seconds`: from the pull request being open for review (its last ready-for-review event before the first review, else its creation) to the first review, `null` with no review. `null` for the whole field when the forge was not read: a task with no pull request, a live task, no forge, a forge that did not answer, a pull request on another forge than this clone's or another host than origin's, or one with a full page (100) of reviews or review comments, which Jig will not undercount; the reason is in `missing.external_review`. `findings.by_finder.pull-request` counts the findings someone entered in the task's ledger, `external_review.comments` what the forge holds: the two are never added up, and the internal `review_rounds` and `external_review.rounds` are separate counts |
| `ci` | object or null | what the forge holds of the CI of the task's pull request, read by `jig housekeeping` together with `external_review` (GET calls only, through the clone's own forge account; kept in the workspace file `ci-runs`, then in the task's row) and never by `jig metrics`: `{"forge", "runs", "reruns", "red_runs", "red_jobs", "red_job_names", "run_seconds", "runner_wait_seconds", "wall_seconds"}`. The repository (GitHub) or project (GitLab) asked is the one the pull request's address names, on the address's host, which must be origin's where the two can be compared (`missing`); on GitLab an address whose path is origin's project is asked as origin's project (glab's `:id`; with an https origin that includes a GitLab served under a path of its host), and another project's by its path, which on a GitLab served under a path of its host is not found (with an SSH origin, whose path lacks that prefix, origin's own project too); `gh api` is sent there with `--hostname` when it is not github.com. GitHub: `runs` are the workflow runs of the pull request's branch of the events `pull_request` and `push`, both lists read and counted as one: a run that names this pull request (or none), ran on its repository and was created no later than its closing or merge. A `pull_request` run was also created no earlier than its opening (GitHub empties a run's pull requests once the pull request is closed, so the window is what keeps an earlier pull request's runs of the same branch out). A `push` run is dropped when a counted `pull_request` run of the same workflow is on the same commit (a workflow on both events is one run of it); of the others, one created since the opening counts, and one created before it, or with no time, counts when its commit is one of the pull request's (`jig task ship` pushes before it opens the pull request), which costs one more GET, of the pull request's commits, only when there is such a run. A limit: a push made before the opening whose commit a later rebase and force-push replaced cannot be told from an earlier pull request's, and is not counted. `reruns` the attempts beyond each run's first (`run_attempt`). `workflow_run` runs are not counted: a workflow that reruns another one shows as the original run's `run_attempt`. GitLab: `runs` are the merge request's pipelines, `reruns` the pipelines on a commit an earlier one ran on plus the jobs that ran again under one name in a pipeline. A GitLab job retried stays in its pipeline, so a pipeline's attempts are the stretches in which some job of it was queued or running: a time with nothing queued or running starts the next one, and idle hours are in no time. A job counts from when it was queued, `started_at` less `queued_duration`, else from `created_at`; without `queued_duration` a job of a later stage, or a manual one, counts from the creation of its pipeline and can hold two stretches together. A job cancelled without ever starting still reaches from its creation to its cancellation. Less than 30 seconds with nothing queued or running (a stage GitLab queues a moment after the one before it finished) starts none. `red_runs`: attempts (a GitHub run's attempt, such a stretch of a GitLab pipeline) with a red job (a job GitHub lists again under a later attempt with the times of an earlier one, because only the failed jobs were rerun, is not an execution of that attempt and counts nowhere); `red_jobs`: executions of jobs that ended red (GitHub `failure`, `timed_out`, `startup_failure`; GitLab `failed` unless `allow_failure`), so a job that failed and passed on a rerun counts; `red_job_names`: `[{"name", "failures"}]` by name in byte order. `run_seconds`: summed over attempts, from the start of the first job to the end of the last; `runner_wait_seconds`: summed over the jobs that started and were not skipped, start minus creation, on GitLab minus the moment it was queued (the wait for a runner); `wall_seconds`: the length of the union of the attempts' windows, so attempts that overlap count once: the whole time the pull request's CI was queued or running, after the run ended too (`seconds.waiting_ci` is another measure, the agents' own waits for CI in the transcripts). `null` for the whole field when the forge was not read, or did not give a list, `push` included (it may hold runs), or gave a page that may be cut short: more than 30 runs counted, a full page (100) of runs in either list, or, on GitHub only, more than 1000 jobs in one run (jobs are read a page of 100 at a time); Jig will not undercount; the reason is in `missing.ci`. The pull request's times are read apart: a list of runs the forge did not give leaves `pull_request` as it is |
| `pull_request` | object or null | `{"forge", "opened", "merged", "seconds_to_open", "seconds_to_merge"}`: when the pull request was opened and merged (UTC, the forge's own, `merged` `null` when it was not), and the seconds from the task's first autopilot `start` to each (not the last run's: a task resumed in a later run counts from its first), or, for a task with no run, from its first stage mark. `seconds_to_open` and `seconds_to_merge` are `null` with neither a run nor marks, with a pull request not merged, or one opened or merged before that first start or mark; the reasons are in `missing["pull_request.seconds_to_open"]`, `missing["pull_request.seconds_to_merge"]` and `missing["pull_request.merged"]`. `null` for the whole field when the forge was not read; the reason is in `missing.pull_request` |
| `findings` | object | `by_severity` (`P0` to `P3`) and `by_status` (`open`, `fixed`, `closed`, `dismissed`): the counts of the task's findings ledger; all `0` for a task with no ledger, and for a ledger that could not be read, which `missing.findings` then says (`first_review_findings` is `null` there). `by_finder`: the counts by who found them, always the six keys `review`, `verify`, `ci`, `pull-request`, `after-merge` and `unknown` (no finder is known). `items`: one object per finding, ordered by the number of its `F` id — `finding` (`F<n>`), `severity`, `status`, `finder` (string or `null`), `round` (the review round it was found in, integer or `null`) and `missing`, an object with a `finder` and/or a `round` key holding the reason for each one that is `null` (`recorded before Jig kept who found a finding`, `nobody said who found it: no --found-by, and no review or verify stage was in progress`, `recorded before Jig kept the review round`, `the task had neither an autopilot run nor stage marks when the finding was recorded`; `not recorded` for a stored row that has no reason), `{}` when both are known. A live task reads them from its ledger, a closed one from the findings kept in the metrics store |
| `implement_model` | string or null | the model that made the most edits (the `edits[*].calls` summed) in the task's `implement` stretches that began before its first review stretch (`review`, `architecture-review` or `independent-review`; all of them with none): later edits repair what the review read. `null` with no such stretch, when one of them ran in Codex (a token row with `runtime`, or no token row and a `codex:` `tokens_source`: its edits are counted nowhere), when one of them has no `edits` (never a partial sum), when none made an edit, and when the models are tied; the reason is in `missing.implement_model` |
| `first_review_findings` | integer or null | the findings of the task's first review round: those of finder `review`, round `1`, severity `P0`, `P1` or `P2`, not `dismissed`; `0` is a clean round. `null` when `review_rounds` is not known or `0`, when no ended review stretch of the task was captured (the first round is still running, or its stretches were never captured), or when a finding that could count has no known finder or round; the reason is in `missing.first_review_findings` |
| `gate` | object or null | for a T3 or T4 task with a `design.md`; `null` otherwise |
| `gate.state` | string | `waiting`, `approved`, `answered` or `changed`, as `jig task list` says it |
| `gate.by` | string or null | `gate_by` of the task's state: `human` or `agent`; `null` when nobody decided |
| `gate.questions` | integer or null | how many `###` questions the design's `## Gate questions` section holds; `null` without the section |
| `change` | object or null | `{"commits", "files", "added", "deleted"}` of `base_commit..<branch>`, with renames counted as two files (`--no-renames`). From the branch while it exists, else from what `jig task ship` (or, failing that, `jig task autopilot <id> end`) kept in the workspace; `null` when neither is there |
| `pr_url` | string or null | the task's `pr_url` |
| `tokens` | array or null | the tokens of all the task's stages, summed by model, speed, runtime and effort: `[{"model", "speed", "messages", "input", "output", "cache_read", "cache_write_5m", "cache_write_1h"}]`, sorted by model, then speed, runtime and effort. A row read from Codex's logs also carries `"runtime": "codex"` and, when the log names it, `"effort"` (`low`, `medium`, `high`…); a Claude Code row carries neither. `[]` is a measured zero; `null` when no stage was captured or any stage's tokens are not known (a partial sum is never given) |
| `tokens_total` | integer or null | the sum of every number of `tokens` except `messages`; `null` when `tokens` is |
| `context_start` | integer or null | the size of the context the run's agent began with: the input and cache tokens (`input + cache_read + cache_write_5m + cache_write_1h`) of the first request at or after the run's start of the task's root transcript, read at the first stage mark and kept on the store's `stage` row of the `start` stretch (`context_start`, with `context_start_source`: `claude-code`, `codex` or `unavailable: <why>`; the first request of the run's own agent, whichever runtime it ran in). The last such line of the task is the one used; `null` when there is none or it did not know (the reason is in `missing.context_start`: the line's `context_start_source`, or `no start stretch was captured`) |
| `stages_tokens` | array | the task's captured stages from the store, one per stretch of `stages` that was captured: `{"stage", "from", "to", "seconds", "tokens", "tokens_source", "source", "session", "subagents", "tool_calls", "tool_errors", "edits", "agents", "agent_seconds", "person_seconds", "ci_seconds", "split_source", "effort", "effort_source"}`. `tokens` is as above for the one stage; `tokens_source` is `claude-code: <k> transcript(s)`, `codex: <k> session log(s)` (an autopilot stage only), both joined with `; ` when the stage had agents in both runtimes, or `unavailable: <why>`. `source` is `autopilot journal` or `stage marks`: which boundaries closed the stretch. The rest is read from the owned transcripts when the stretch is captured (`jig metrics` opens none): `session` (the Claude Code session id searched), `subagents` (how many subagent transcripts of the task have a line in the stretch), `tool_calls` (`{tool name: n}`, the `tool_use` blocks in the stretch, once per id, keys in byte order), `tool_errors` (the `tool_result` blocks with `is_error`), `edits` (`{model id: {"calls", "repeated"}}`, keys in byte order, `{}` for a stretch with no edit; read from Claude Code's transcripts only, so a Codex agent's edits are in no stretch: an edit is a `tool_use` of `Edit`, `MultiEdit`, `Write` or `NotebookEdit`, counted once per id in the stretch like `tool_calls`, so the `calls` of all models add up to those four tools' `tool_calls`; its model is the one of its transcript line, `unknown` for `<synthetic>` or none; `repeated` counts the edits whose previous edit of the same file in the same transcript, whatever other calls lie between, was by the same tool and got an error back, the failed call possibly before the stretch; a call that names no file counts in `calls` and never repeats), and the split of the stretch's `seconds`: `person_seconds` (in the main thread of each owned transcript, the time from the previous line to each prompt of a person, not a tool result nor a line the runtime wrote, clipped to the stretch), `ci_seconds` (Bash calls of `task ship`, `run watch` or `pr checks`: from the call to the line holding its result, clipped to the stretch; a call whose result is not in the transcript counts nowhere), `agent_seconds` (`seconds` less the two, not below 0), `split_source` (the method, in words). `effort` is the `CLAUDE_EFFORT` of the process that closed the stretch, `effort_source` says so (`CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known`), or `effort` is `null` with `unavailable: the runtime named no effort (CLAUDE_EFFORT is unset)`. With no session, no transcript of the task, or an error, everything read from transcripts is `null` (never `0`) and `tokens_source` says why; `effort` does not depend on them. A stretch whose agents ran only in Codex has its tokens, and `null` in every other field read from transcripts, with a `codex:` `tokens_source`: the task's fields made of them give `activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex` as the reason. Each is `null` for a row written before Jig kept it. `agents` is one object per subagent, model and speed with a request in the stretch: `{"agent", "type", "model", "speed", "start", "calls", "reread"}`: `type` is the `agentType` the runtime recorded (`unknown` without one), `start` the input and cache tokens of the agent's first request (also when that was in an earlier stretch), `calls` its requests in the stretch, `reread` the sum of `min(start, cache_read)` of those requests, the agent's first one left out. Each message counts once over all transcripts. `null` when `tokens` is, and when the Claude Code transcripts are not known. A forked agent's transcript begins with a copy of what it was forked from, up to the call that started it: the copy is no token, call or request of the fork's, so its `start` is its first request after that call |
| `context_given` | array or null | the knowledge `jig context resolve --task <id> --stage <stage>` named to be read, by stage in the order first resolved: `[{"stage", "documents", "bytes"}]`. `documents` counts the distinct documents over all the stage's resolves (the global and `required:` ones; a stub by its source), `bytes` is their size, of a document that changed between two resolves the later one (a resolve that repeats an earlier one, the same documents at the same sizes, is not recorded again, so a document that went back to an earlier size keeps the size in between). Named is not read. Not counted: the documents the first-edit hook names, a resolve with `--no-task` or without `--stage`, one a pause refused, one after the run's own `end` (the coordinator closing the task), `Linked:` documents of other projects and the task's own files. `bytes` is `null` for a stage with a document that could not be read (`missing.context_given.bytes`); the whole field is `null` when nothing was recorded (`missing.context_given`) |
| `start_reread` | object or null | `{"agents", "tokens", "cost_usd", "cost_share"}`: the task's subagents (Claude Code), each once, and how much of the context each started with its later requests read again from the cache (`stages_tokens[].agents[].reread` summed), priced as cache reads; `cost_share` is `cost_usd` over the task's `cost_usd`. The main thread is not counted: its first request carries the whole conversation before the task. An estimate: it takes `min(start, cache_read)` of each request but the agent's first, so a cache miss is not counted. `null` with its reason in `missing.start_reread` when any stretch's agents are not known, never a part of the sum: no stage captured, a stretch with no `tokens` (one the coordinator closed after a pickup is skipped, as in `tokens`), a stretch with a token row of Codex, or a row that keeps no `agents` (`not recorded` for one older than the field). `cost_usd` is `null` for a model or speed with no price (`missing.start_reread.cost_usd`), and `cost_share` then or when the task's cost is not known (`missing.start_reread.cost_share`) |
| `sessions` | array or null | the distinct `session` ids of the task's stage rows, in byte order; `null` when none has one (`missing.sessions`: `no stage was captured`, for the first row `activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex` or its `tokens_source`, or `not recorded`) |
| `subagents` | integer or null | the sum of the `subagents` of the stage rows; `null` when there is no row or any row has none (a partial sum is never given; `missing.subagents`, which says `activity is read from Claude Code's transcripts only, and this stage's agents ran in Codex` for a Codex stretch) |
| `tool_calls` | object or null | the `tool_calls` of the stage rows added up by tool, keys in byte order; `null` as `subagents` is, with the same reasons (`missing.tool_calls`) |
| `refusals` | object | the refusals of Jig for this task by code: `{"failed": 2}`. Each refused `jig task <verb> <id>` of `ship`, `set`, `gate`, `land`, `receipt`, `finding`, `artifact`, `autopilot`, `start`, `pause`, `resume` and `waive`, with a task id that has state, writes an `event` row of kind `refusal` (`{"verb", "code"}`) whatever the task is doing, in silence; a question (`receipt --check`, `--since-review`, `artifact read`) is not one. `{}` when there are none, and for every refusal before this field existed |
| `verify` | object or null | what the task's `jig verify` runs add up to: `{"runs", "red", "incomplete", "seconds", "seconds_waiting"}`. Each run is an `event` row of kind `verify_run` in the metrics store, written by `jig verify` in a checkout that has exactly one current task (a clone with no task, or with several candidates on the branch, writes nothing), so a closed task has its runs too. `--list`, `--explain` and an argument `jig verify` refuses are not runs. `runs`: how many; `red`: the runs that failed (exit status 1); `incomplete`: the runs that did not finish (exit status 3, which asks to be run again and is not red); `seconds`: the sum of the runs' wall time, the wait for the clone included; `seconds_waiting`: the sum of the seconds the runs waited for the clone, `null` when no run knew it (a run that never took the clone started no checks: a carried green run, an inert change, a refusal before the checks). `null` for a task with no recorded run |
| `cost_usd` | number or null | the cost of `tokens` at the price table of `prices_as_of`: input, output, cache reads at the model's cache-read price, cache writes at 1.25 times (five minutes) and 2 times (one hour) the input price; rounded to 6 decimals. `null` when `tokens` is, or a row has a model Jig has no price for or a `speed` other than `standard` (the reason is in `missing.cost_usd`) |
| `cost_note` | string or null | what to know about a number that is given, such as a model priced at its first step |
| `ships` | object | the task's `jig task ship` runs that got as far as their commit (a refusal before it, and a ship at level `none`, leave nothing). `count` (integer) and `repeated` (`count - 1`, at least `0`); `by_cause`, always the four keys `ci`, `conflict`, `refused` and `unknown`: how many ships after the first were caused by each; `items`, one object per ship ordered by `n`, `[]` for none: `n` (the ship's number among the task's), `from` and `at` (UTC: when the ship began and when it ended), `level` (the git level in effect), `draft` (boolean), `outcome`, `code` and `cause`, `cause_code`. `outcome` is `committed` (stopped at the commit), `pushed`, `opened` (a pull request is open and this ship did not merge it: level `pr`, a draft, a hold such as a release that needs a person, or a gate before the merge said no), `merged`, `not-merged` (the merge was tried and refused), `landed` and `not-landed` (the staging flow's landing) or `failed` (an exception ended the ship after its commit). `code` is the forge's code beside a `not merged:` line (`ci-red`, `ci-none`, `ci-pending`, `forge-refused`, `notes-stale`, ...), `conflict` or `review` (a person decides) or the landing's own code for `not-landed`, else `null`. `cause` says why this ship was needed, from the ship before it: `ci` (that one's code was `ci-red`, `ci-none` or `ci-pending`), `conflict`, `refused` (`forge-refused` or `notes-stale`) or `unknown`; `null` for the first ship. `cause_code` is that code, or the outcome when it had none. Compatible addition |
| `after_pr` | object or null | the task from its first ship, the pull request, until a ship merged it; `null` when no ship was recorded (`missing.after_pr`). A merge outside Jig is not seen. Compatible addition |
| `after_pr.from` | string | UTC: when the first ship began, the boundary |
| `after_pr.merged` | string or null | UTC: when the first ship that merged (`merged`) or landed (`landed`) the pull request ended; `null` when none did (`missing["after_pr.merged"]`) |
| `after_pr.seconds_before` | integer or null | from the start of the last autopilot run to `from`; `null` without a run, or when the run began after `from` (`missing["after_pr.seconds_before"]`) |
| `after_pr.seconds` | integer or null | from `from` to `merged`; `null` when there is no `merged` (`missing["after_pr.seconds"]`) |
| `after_pr.tokens` | array or null | the tokens spent from `from` on, summed as `tokens` is: each stretch is split where the first ship began when it is captured, so a stretch that began before it counts only its part after. `[]` is a measured zero (no captured stretch reaches past the ship); `null` when any stretch past the ship is not known: no stage was captured, the capture could not read its tokens, the stretch was captured by a Jig that did not split it, or a later ship began outside every captured stretch after a stretch of the stage marks (the work before it, a fix after a red CI made with no stage entered, is in none) (`missing["after_pr.tokens"]` says which). A partial sum is never given |
| `after_pr.tokens_total` | integer or null | as `tokens_total`, of `after_pr.tokens` |
| `after_pr.cost_usd` | number or null | the cost of `after_pr.tokens` as `cost_usd` is taken; `null` when the tokens are not known or not priceable (`missing["after_pr.cost_usd"]`) |
| `after_pr.cost_before_usd` | number or null | the task's `cost_usd` less `after_pr.cost_usd`, rounded to 6 decimals; `null` when either is |
| `after_pr.cost_share` | number or null | `after_pr.cost_usd` over the task's `cost_usd`, rounded to 6 decimals; `null` when either is `null` or the task's cost is `0` |
| `missing` | object | field name to reason, one entry for every field above that is `null` for want of a record, nested ones by dotted name (`class`, `route`, `status`, `created`, `autopilot`, `autopilot.ended`, `autopilot.end_reason`, `autopilot.runner`, `seconds.total`, `seconds.waiting_person`, `review_rounds`, `stages_source`, `gate`, `gate.by`, `gate.questions`, `change`, `pr_url`, `external_review`, `external_review.first_review_seconds`, `ci`, `pull_request`, `pull_request.merged`, `pull_request.seconds_to_open`, `pull_request.seconds_to_merge`, `tokens`, `context_start`, `verify`, `verify.seconds_waiting`, `sessions`, `subagents`, `tool_calls`, `context_given`, `context_given.bytes`, `start_reread`, `start_reread.cost_usd`, `start_reread.cost_share`, `implement_model`, `first_review_findings`, `cost_usd`, `after_pr`, `after_pr.merged`, `after_pr.seconds_before`, `after_pr.seconds`, `after_pr.tokens`, `after_pr.cost_usd`); `external_review` says `no pull request is recorded for the task`, `read from the forge when housekeeping files the closed task` (a live task), `the forge did not answer: <its first line>`, why there is no forge (`forge: none`, or `the forge did not answer housekeeping's list of pull requests`), `the pull request is on <x>, not on this clone's forge <y>` (`<x>` is `none` for a self-hosted forge's address in a clone with no origin to compare hosts with), `the pull request is on <host>, not on origin's host <host>`, `the pull request has more reviews, review comments or events than one page Jig reads (100)`, `the forge's answer was not JSON Jig can read`, `the pull request address is not one Jig reads: <url>` (`merge request` on GitLab), or `recorded before Jig read external reviews` for a row stored before this field; `implement_model` says `no implement stretch was captured`, `no implement stretch was captured before the first review`, `an implement stretch ran in Codex, whose edits Jig does not count`, `an implement stretch was captured before Jig counted edits` or, for a stretch whose transcripts were not read, its `tokens_source`, `no edit was made in implement`, or `the edits of implement are split evenly between models`; `first_review_findings` says `the task's review rounds are not known`, `the task had no review round`, `no ended review stretch was captured` or `a finding's finder or review round is not known`; `external_review.first_review_seconds` says `nobody but the author reviewed the pull request`, or `the forge gave no usable time for the pull request or its first review`; `verify` says `no jig verify run was recorded for the task`, and `verify.seconds_waiting` says `no run of the task took the clone, so none started its checks`; `ci` and `pull_request` say the same as `external_review` for a pull request not read, `the pull request has more CI runs than Jig reads (30)`, `the pull request has more CI runs than one page Jig reads (100)` or `the pull request has more CI jobs than Jig reads (1000 a run)` (`ci` only, GitHub's cap alone), `the pull request has more commits than one page Jig reads (100)` (`ci` only, asked when a push run was created before the pull request was opened or has no time), `the forge gave no usable time or branch for the pull request` (GitHub) or `the forge gave no usable time for the merge request` (GitLab) (both fields), `no CI run of the pull_request or push event is on the pull request's branch` (`ci` only: a project with no CI run on GitHub is not a measured zero), or `recorded before Jig read CI runs` for a row stored before these fields; `pull_request.seconds_to_open` and `pull_request.seconds_to_merge` say `the task has no autopilot run to count from`, `the pull request was opened before the task's first autopilot run started` or `before the task's first stage mark` (`merged` for the merge) or `the pull request was not merged`; `seconds.waiting_ci` says why it is `null` in `waiting_ci_source` |

`tokens` come from Claude Code's transcripts and Codex's session logs on the machine that ran the task, read at the end of each stretch (an autopilot
stage, by that command; for a task with no run, a stage mark, below): the transcripts of the agents that ran `jig task autopilot <id> stage` for the task and of their
subagents, never a coordinator's that only started it (the second kind of root, for a task with no run: the agents whose Bash call was `jig context resolve --task <id> … --stage <s>`, the id as its own word); a run on another machine, or one with neither a Claude Code session id nor a Codex
log that marked a stage, has `tokens: null` and a `tokens_source` that says why. Codex's logs are read for autopilot stages, found under `${CODEX_HOME:-~/.codex}/sessions`
by their content, with no session id: the log in which the agent ran `jig task autopilot <id> stage` (a mention of the command in a message, in the call that spawns an agent, in a command's output or in a brief as Jig writes one does not count) and the logs of the threads it
spawned. Only a log that ran here is a root: the directory its session started in, or the `workdir` of the stage call itself, is inside the clone's main checkout or one of its worktrees (a `cd` inside the command is not followed; a log that names no directory may be a root). A stage the route's `executor:` line handed to another runtime's own process (`codex exec`, `claude -p`) is `tokens: null` with a `tokens_source` that starts `unavailable: an executor's work was not read` when that runtime's own logs did not show the task in the stretch, so the coordinator's part is never given as the stage's (`implement`, a review stage, and a stretch after a `repair` of the run when the implementer is such a process; a fix that spends no repair, such as a P2 fixed after a review, is not seen, and a task with no run records no repair). This reading follows the log format of Codex's published source and is tested on synthetic logs; it is not yet checked against a live Codex run. A Codex row's `input` is the input that was not cached, the cached input is `cache_read`, and its `output` includes the reasoning tokens; Codex's cache writes are not
recorded apart (they stay in `input`), so `cache_write_5m` and `cache_write_1h` are `0`. The price table is Anthropic's: a task with a Codex model has `cost_usd: null`
(`unknown model <name>`). After a pickup the coordinator that finishes the task spends tokens that are not the task's, and it marks no stage (a stage mark
would make its transcript the task's root): a picked-up run's tokens leave out the coordinator's finishing stretch, and how much
finishing a run cost is read from `autopilot.pickups`, not from `tokens`. The stretch the run's agent closed is written as `tokens: null` with a `tokens_source` that starts
`unavailable: after a pickup, closed by the coordinator`, when no transcript of the task's agents marked it; `tokens` skips such a line instead of becoming `null`.

**Stage marks.** A task that never had an autopilot run, or whose run a person took over (`handover`), has its stages told by `jig context resolve --task <id> --stage <s>`, which every stage skill calls on entering: after it has printed what it prints (not when it exits `4` for a pause, and not for a stage already in progress), it appends `<UTC time>\tstage\t<s>` to the workspace file `stages` and writes the `stage` row of the stretch that mark closed (`source`: `stage marks`), with tokens read by the second root kind and the fields above. A non-draft `jig task ship` appends `<UTC time>\tend\t` after its commit and closes the last stretch; a draft, and a ship refused before the commit, write nothing. The marks are best-effort: they never change the command's output or exit status, and a store that cannot be written costs one line on stderr. Plan and design have no `resolve` of their own, so their time is in the stage before them; a ship's own wait for CI is after the `end`, in no stretch. A run that is `on` or `stopped` is the source of its own stages, and after a run's own `end` nothing is marked (a resolve then is the coordinator closing the task). A task that was handed over has its stages from the run followed by its marks at or after the `handover` (a resolve of the route's first stage made before `autopilot start` is the run's time and never a stretch of the marks), and its review rounds are the two added; the run's total and waiting time stay the run's (start to handover). A resolve after the task's last `end` (closing the task once it landed) opens a stretch nothing closes and leaves the total as it was. A subagent that enters another stage (a reviewer's `review`) is a stage entered by that skill's own rule.

The ships are kept in the store as events of kind `ship` (the `ship` table has only its keys until a later migration gives it
columns), written by `jig task ship` itself. The split at the pull request is made when a stretch is captured: a stretch the first
ship began inside, or that began after it, gets the tokens of its part after the ship beside the whole (`tokens_after_pr`,
`tokens_after_pr_source`, `after_pr_from` among the stage row's extra fields). A stretch captured by an older Jig after a ship has no
such field, so its part after the ship is reported unknown, not zero. In a phase run, or whenever a coordinator ships and fixes the
pull request itself, the coordinator marks no stage of the task, so `after_pr.tokens` holds only the task's own agents and may read
near zero: that is not "no follow-up work". A later ship that began outside every captured stretch, the last stretch before it being one of the stage marks, makes `after_pr.tokens` `null`, never a zero: the marks' `end` at a ship's commit closes nothing when the last mark is the previous ship's `end`, so a fix made between two ships with no stage entered (CI red, a fix, a second ship) is in no stretch. After a run's own stretch that work is the coordinator's, as above. A stretch closed while the first ship ran, such as the stage marks' `end` at its commit, could not see the ship's line, which is written as the ship ends: it counts before the pull request, since no agent works while its ship command runs.

`summary`: each group is keyed by its name and holds `{"n", "mean", "median", "p90"}` statistics, each taken
over the tasks (or stages) whose value is not `null`, with `n` the number that went in. The mean is rounded to 6
decimals; the median is the lower one of an even count (as `jig measure` takes it); p90 is the nearest rank, the
`ceil(0.9 * n)`-th value in ascending order. With no value every statistic but `n` is `null`.

| Group | Key | Value |
|---|---|---|
| `by_class` | `T0` to `T4`, `unclassified` | `tasks` (integer), `seconds` (`seconds.total`), `tokens` (`tokens_total`), `cost_usd`, `review_rounds`, `external_reviews` (`external_review.reviews`), `external_review_rounds`, `external_review_comments`, `first_review_seconds` (each a statistics object, over the tasks whose `external_review` is not `null`; `first_review_seconds` over those whose own value is not `null`, so a task nobody reviewed counts in `external_reviews` but not there), `verify_runs`, `verify_red` and `verify_seconds` (`verify.runs`, `verify.red`, `verify.seconds`, over the tasks whose `verify` is not `null`: a task with no run is absent, not a zero), `ci_runs`, `ci_reruns`, `ci_run_seconds`, `ci_runner_wait_seconds` (`ci.runs`, `ci.reruns`, `ci.run_seconds`, `ci.runner_wait_seconds`, over the tasks whose `ci` is not `null`) and `seconds_to_merge` (`pull_request.seconds_to_merge`, over the tasks that have one) and `waiting_share`: the sum of `waiting_person` over the sum of `total`, across the tasks that have both, or `null`; and, compatible additions, `after_pr_cost_usd` (a statistics object over the tasks whose `after_pr.cost_usd` is known), `after_pr_share` (the sum of `after_pr.cost_usd` over the sum of `cost_usd` across the tasks that have both, or `null`), `ships_repeated` (a statistics object of `ships.repeated` over the tasks with at least one ship) and `ships_by_cause` (`ci`, `conflict`, `refused`, `unknown`, summed over the tasks). Classes in that order, then any other |
| `by_week` | `2026-W48` or `unknown` | `tasks`, `seconds`, `tokens`, `cost_usd`, `review_rounds`, `external_reviews`, `external_review_rounds`, `external_review_comments`, `first_review_seconds`, `verify_runs`, `verify_red`, `verify_seconds`, `ci_runs`, `ci_reruns`, `ci_run_seconds`, `ci_runner_wait_seconds`, `seconds_to_merge`; weeks in ascending order |
| `by_runner` | `subagent`, `session`, `none` | only the tasks that have an autopilot run; `none` is a run that named no runner. `tasks`, `seconds`, `tokens`, `cost_usd`, `review_rounds`, `external_reviews`, `external_review_rounds`, `external_review_comments`, `first_review_seconds`, `verify_runs`, `verify_red`, `verify_seconds`, `ci_runs`, `ci_reruns`, `ci_run_seconds`, `ci_runner_wait_seconds`, `seconds_to_merge`, `context_start` (each a statistics object), `picked_up` (how many tasks have at least one pickup) and `pickups` (their sum). Keys in that order, then any other word |
| `by_model` | the model id | `tasks` (how many tasks used it), `tokens` and `cost_usd` (what each task spent on that model) |
| `by_stage` | the stage name | `stages` (how many captured stretches), `seconds`, `tokens`, `cost_usd`, `agent_seconds`, `person_seconds`, `ci_seconds` (each captured stretch that has the value) |
| `by_stage_model` | the stage name, then the model id | the captured stretches in which the model has `tokens` or `edits`: `stages` (how many), `tokens` and `cost_usd` (statistics over the stretches that have tokens of the model, that model's part alone), `edit_calls` and `repeated_edits` (sums over those of the stretches that recorded `edits`, a stretch with none by this model adding `0`, and a stretch where the model's tokens all came from Codex's session logs adding nothing, since edits are read from Claude Code's transcripts only; `null` when no stretch is left) and `repeated_edit_share` (`repeated_edits` over `edit_calls`, 6 decimals, `null` when `edit_calls` is `null` or `0`), and `missing` (`{}`, or `edit_calls` and `repeated_edits` with the reason they are `null`: `edits are read from Claude Code's transcripts only, and this model's tokens came from Codex's session logs` or `no stretch of it recorded edits`). Stages and models in byte order; a stretch with neither tokens nor edits adds nothing |
| `by_implement_model` | the model id | the tasks whose `implement_model` and `first_review_findings` are both known: `tasks` (how many), `first_review_findings` (statistics of the counts) and `first_review_clean_share` (the share of those tasks with `0`, 6 decimals). `{}` when none; keys in byte order |
| `by_context_stage` | the stage name | the tasks with a `context_given` of that stage: `tasks` (how many), `documents` and `bytes` (statistics; a task whose `bytes` is `null` is not in the latter). Keys in byte order |
| `by_agent_type` | the agent type | the subagents of the tasks whose `start_reread` is known: `agents` (how many, each once), `start` (statistics over them), `calls` and `reread_tokens` (sums), `cost_usd` (the price of `reread_tokens`, `null` when a model or speed has none). Keys in byte order |

`spend`: what the project spent altogether, by UTC day, and how much of it no task carries. `jig metrics` opens no transcript
for it: `jig housekeeping` (outside `--dry-run`, so about once a day from the session hook) reads Claude Code's transcripts of
**this project only** and keeps one row per day and runtime in the store. Whose transcripts count is told first by the name of the
folder Claude Code keeps them in, under `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/`: the folder of the clone's main checkout, of
each path `git worktree list` gives, of `<worktree root>/<id>` for every task Jig knows (its workspace, or its rows in the
store), and of every directory git tracks at the HEAD of any of those worktrees, below each of them, each by its exact name (every
character outside `[A-Za-z0-9]` of the path becomes `-`; the runtime's own, undocumented layout). Any other folder is only listed,
never opened, so a session started in a directory git does not track is not counted. The encoding loses information: another
directory whose path encodes to the same name (`/P/shop.api` beside `/P/shop-api`) shares the folder, which is opened. A session
of a matched folder, its subagents included, therefore counts only when the first `cwd` of its main transcript is one of the
project's directories or inside one; a session with no main transcript or no `cwd` in it counts. When every session of those
folders is rejected so, nothing is recorded and `missing` says why. Every main thread and subagent transcript of the counted sessions counts, each message once by its id
(a resumed session copies the ones before it), on the UTC day of its line. A day is captured again until an hour after its
end, then it is `final` and never rewritten; a later capture never makes a day smaller (Claude Code deletes transcripts after
about 30 days). The rows are trimmed with the rest of the store after `housekeeping.extract_ttl`. Only Claude Code is read;
another runtime's days would be added to the same days.

| Field | Type | Value |
|---|---|---|
| `runtimes` | array | the runtimes whose spend is read: `["claude-code"]` |
| `source` | string | where the numbers come from, in words |
| `from`, `to` | string or null | the first and last recorded day in the answer, `YYYY-MM-DD`; `null` with no day |
| `days` | integer | how many recorded days the answer holds |
| `captured_at` | string or null | when the latest of those days was captured (UTC); today's figure is as of then |
| `tokens` | array or null | the period's tokens by model and speed, as a task's `tokens`; `null` with no recorded day |
| `tokens_total` | integer or null | input, output and every cache token of `tokens` |
| `cost_usd` | number or null | `tokens` at the price table; `null` for a model with no price or a speed that is not priced, with the reason in `missing.cost_usd` |
| `cost_note` | string or null | as a task's |
| `tasks_cost_usd` | number or null | the cost of the tasks' stage rows on the recorded days: a stage's whole tokens count on the day its stretch ended (`to`, UTC). Only the token rows of a runtime in `runtimes` count: a Codex row (`"runtime": "codex"`) is in no recorded day, so it is left out here as it is from `cost_usd` |
| `stages_unknown` | integer | stage rows on those days whose tokens are not known (a stretch the coordinator closed after a pickup is not one): with any, `unattributed_cost_usd` is an upper bound |
| `unattributed_cost_usd` | number or null | `cost_usd` less `tasks_cost_usd`: the coordinator between tasks and its own work on them, research, reviews of colleagues' pull requests, empty sessions. Not clipped at `0`: a negative one says a task's transcripts lay outside the project's folders |
| `unattributed_share` | number or null | `unattributed_cost_usd` over `cost_usd`, 6 decimals; `null` when either is `null` or the cost is `0` |
| `models` | object | by model id: `{"tokens_total", "cost_usd"}` (named apart from `summary.by_model`, whose `cost_usd` is a statistics object) |
| `by_day` | array | one object per recorded day, ascending: `day`, `models` (as `models` above), `tokens_total`, `cost_usd`, `final`, `partial` (`true` for the days of the first capture that may miss transcripts deleted before it: its earliest day, and every day up to and including the UTC day on which the oldest counted session was last written), `captured_at`, `tasks_closed` (ids of the tasks whose row in the store was written that day, in byte order), `tasks_cost_usd`, `stages_unknown`, `unattributed_cost_usd`, `unattributed_share`. A stage across midnight counts whole on its `to` day, so the per-day share is approximate; the period's is not |
| `missing` | object | the reason for each `null` above: `tokens` when no day was recorded (and why the last capture read nothing, when it said), `cost_usd`, `tasks_cost_usd`, `unattributed_cost_usd`; `capture` when days are recorded but the last capture could not read; `{}` for none |

Refusals: `usage` for an argument `jig metrics` does not take, an option without its value or a `--since` that is
not a day; `not-found` for a `--task` that is neither a live task nor in the store; `failed` for a store of a schema
version newer than this Jig reads; `not-initialised` and
`not-a-repository` as everywhere. Without `--json` the same facts print as text.

## `jig config` writes

`jig config set <key> <value> [<key> <value>...] --local --json` and `jig config unset <key>
[<key>...] --local --json` change the clone's own `.ai/config.local.yaml` and answer in the
envelope; `.ai/config.yaml` is the team's, and neither writes it. Both take `--revision <n>`, the
`revision` of the read the caller decided on: when anything was written in the clone since, the
write is refused with `stale-revision` and nothing is changed. Without it the command checks
against the revision it reads itself as it starts. A landed write raises the revision (by two: the
claim and the write), so read again for the new one. `--dry-run` cannot be combined with `--json`
(`usage`). The same flags work without `--json`; there, a write without `--revision` is not checked.

```json
{"keys": [<key>, ...]}
```

`set` answers with the object of each key it wrote (as `jig config keys --json` lists it, in the
order given), as the clone now reads it. A value `set` accepts is exactly what the key's `kind` and
`allowed` describe.

```json
{"keys": [<key>, ...], "removed": ["agent.git"]}
```

`unset` answers with the object of each key given that Jig reads, as it now stands (so back on its
default, or on the project's value), and `removed` lists the keys it took out of the file,
including a key no reader answers from, which has no object. A key the file did not hold costs
nothing: nothing is written and the revision does not move. `unset` accepts any key the file may hold,
as the text form does.

Refusals, all before anything is written: `unknown-key` and `not-local` for a key `set` may not
write, `invalid-value` for a value its key does not accept, `secret-key` for the token, which is
never set on a command line; `usage` for a missing key or value, an unknown flag, a missing `--local`,
a name a file cannot hold, a malformed `--revision` or `--dry-run`; `stale-revision` as above. One
bad pair refuses the whole call.

## `jig pr reviewers --json`

Who may be asked to review a pull request into a branch (adr-20261113-reviewers-are-read-from-the-forge):
the people a UI offers before `jig task ship <id> --reviewer <login>`. The one read that asks the
forge, since what it answers lives only there: call it when a person is about to choose, never on a
timer. It writes nothing.

```json
{"base": "staging", "source": "history", "author": "me", "candidates": [{"login": "alice", "name": "Alice Smith", "reviews": 2}, {"login": "bob", "name": null, "reviews": 1}]}
```

| Field | Type | Value |
|---|---|---|
| `base` | string | the branch the pull request goes into: `--base`, else the staging branch on a sound staging flow, else `git.base_branch` |
| `source` | string | `history`: the people who reviewed the last 30 merged pull requests into `base`, most frequent first; `assignable`: nobody the repository may still ask did, so everyone it may ask, in the forge's order |
| `author` | string | the login this clone asks the forge as — the author of a pull request `jig task ship` opens, never among the candidates |
| `candidates` | array | `[]` when there is nobody to ask |
| `candidates[].login` | string | what `--reviewer` takes |
| `candidates[].name` | string or null | the person's name on the forge; `null` when it has none |
| `candidates[].reviews` | integer or null | under `history`, how many of those pull requests the person reviewed (once per pull request, never its author); `null` under `assignable` |

Only people: no team, no bot. GitHub: the reviews submitted and the repository's assignable users.
GitLab: the reviewers each merge request named and the project's active members. Refusals: `usage`
for an unknown argument or `--base` without a value, `not-a-repository`, `forge-unavailable`.
