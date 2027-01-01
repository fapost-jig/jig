# Rules and Invariants

## Invariants

- Scripts never invoke an LLM. (ADR-0001)
- Scripts never delete a path they have not validated to be inside `.ai/` and shaped
  like a workspace or trash entry. (ADR-0006) The one exception is a task worktree, and
  git deletes it, not the script. It is removed only by `git worktree remove` without
  `--force`, only when the task is closed and its branch landed on its own base, or its
  workspace is purged; and only when git lists it with the task's branch, it lies under
  `git.worktree_root`, it holds no workspace of its own, and it is not locked. (ADR-0029) Git's own
  refusals do not cover what the project ignores — it deletes that silently — so one more condition
  holds: no repository inside those ignored paths may hold work that is nowhere else, meaning
  uncommitted, or absent from every remote it knows.
  (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees) When git removed
  it and its directory is still there — Windows leaves the links behind — housekeeping
  (`jig_worktree_leftover`, common.sh) deletes only links (`find -type l`, never followed) and empty directories (`rmdir`) inside
  that path, and leaves anything else. (ADR-0037) The installer,
  `install.sh`, is the other: on a failed run it removes only what that run itself made — the
  install root, by a plain `mkdir` so that creating it and finding it absent are one act; the
  version directory it cloned and the temporary one it cloned it in, named with its own process
  id; the `.runtime.new-<pid>` directory it unpacked Node in and the `jig-install-node.*` temporary
  directory under `TMPDIR` that held the download, whatever the exit status, and a `runtime/` that
  this run itself placed when a later step failed; the `jig` link; and, by `rmdir`, which refuses a directory that is not empty, the bin
  directory and the install root's parent — never a path that existed before. On a run that
  succeeds it deletes the `mktemp -d` directory it probes `ln -s` in, whichever way the probe
  answers, and a version directory under `versions/` only when it is neither the current nor the
  previous version, is named `X.Y.Z`, is not a link, and is the clean root of a checkout of the
  repository it installs from; a branch directory, or one with any change, stays. (ADR-0033,
  adr-20261208-the-machine-wide-install-keeps-one-directory-per-version) Its Windows bootstrapper, `install.ps1`, removes only the
  Git installer it downloaded in that run, its Node step's own `%TEMP%\jig-install-node-<pid>` and
  `<root>\.runtime.new-<pid>` (named with its process id, removed whatever happens), and, on a run where links cannot be made, a `jig` link
  in the bin directory that points into the install root (its `scripts` or a version's); with `-Uninstall` it removes the `jig` link only
  when it points into the install root (its `scripts` or a version's), `runtime/` only when that is a
  directory, not a link, carrying the `.jig-runtime` marker the installer wrote, `cache/` (the launcher's Node
  compile cache) only when that is a directory, not a link, holding nothing but folders named `v<digit>...` as Node
  names them, otherwise the directory being named and kept whole
  (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own), and on the layout with a
  directory per version each directory of `versions/` only when it is not a link, is a jig source
  root and its `git status` (untracked files included) lists nothing -- then `versions/` and the
  install root only when empty, anything else being named and kept; on the single checkout of an
  older installer, that directory only when it is a jig source tree whose `git status` is clean.
  (ADR-0033, ADR-0037, adr-20261208-the-machine-wide-install-keeps-one-directory-per-version) The per-user `jig-pr-review`
  (`next/ts/src/core/install/global-skill.ts`, `scripts/lib/globalskill.sh` when 0.51.2's
  `self-update` sources it; run by `install.sh` and so by `jig self-update`) deletes nothing but its
  own, under `~/.claude/skills/` and `~/.agents/skills/`: a `jig-pr-review` directory carrying Jig's
  `.jig-global` marker, and only after it was moved aside and a fresh copy put in its place; a link
  into another version of the same install root (`<root>/versions/<X.Y.Z>/skills/jig-pr-review` — 0.51.2's `globalskill.sh` takes any name under
  `versions/` — or `<root>/skills/jig-pr-review`), replaced by one to the version being placed or by a marked copy;
  and the temporary paths it named with its own process id. It deletes no other link, and anything
  else at that path is left alone; `install.ps1 -Uninstall` removes
  that marked copy or a link into the install root's skill or a version's, and the `.jig-pr-review.placed` record
  beside a path that is then empty, nothing else.
  (adr-20261112-the-pr-review-skill-is-installed-per-user) The launchers (`scripts/jig`, `scripts/jig.cmd`), healing a
  machine's root left without Node, delete only their own lock: `<root>/.runtime.new-lock/owner` (a file, or under
  cmd.exe an empty folder), an `owner.gone.<pid>` they moved aside from a holder that is gone, and then
  `<root>/.runtime.new-lock` itself by a plain `rmdir` that fails unless it is empty — never recursively.
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment of launcher-heals-runtime) The TypeScript `jig self-update` removes only the
  `jig-self-update.*` directory it made itself under the temporary directory to hold the installer it runs; what the
  installer then removes is the installer's, above. On 0.51.2's layout (one checkout at the install root) it moves the
  root in place, as 0.51.2 does: `git checkout --detach <tag>` or `git pull --ff-only`, only after `git status` lists no
  change (untracked files included), so git replaces or removes only tracked files of the old release; `runtime/` is
  ignored and never touched (amendment of task machine-upgrade-0512).
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version) The TypeScript `jig version --json`
  writes the newest-release record through a temporary file named with its process id beside the record
  (`<cache>/jig/latest-release.tmp.<pid>`). The code creates that file exclusively and removes it only when its own
  write or rename fails; a file already at that name is another process's, and is neither overwritten nor deleted. `jig spec new` is the third: when a template copy fails it
  removes only the two temporary files it named in `.ai/specs/<id>/` and then `rmdir`s the
  directory it created with a plain `mkdir` in that run; `rmdir` refuses anything that is
  not empty. (ADR-0035) `jig upgrade` is the fourth: in copy mode it deletes a file only when the
  manifest records it with the hash jig installed, the file is unchanged, the new version no
  longer ships it, and the path — relative, without `..` — lies under `.ai/` or an adapter's
  skills directory (`.claude/skills/`, `.codex/skills/`) — in the TypeScript port also under an adapter's agents
  directory (`.claude/agents/`, `.codex/agents/`; adr-20261208-a-reviewer-starts-as-jigs-reader-agent); anything else
  is kept and reported `keep-outside`. (adr-20261221-jig-connects-its-hooks-into-the-runtime-config) `jig verify`'s record of a shared container is the fifth: it removes
  only `<cache>/jig/verify-env/<key>/busy/run` and then `rmdir`s `busy`, where `<cache>` is
  `XDG_CACHE_HOME` or `~/.cache`, `<key>` is one path component of `[A-Za-z0-9._-]` built by
  `_verify_env_dir`, and the path is checked to have exactly that shape before anything is removed
  — on its own release, and when it takes over a record whose holder is dead or expired. Nothing
  else under the cache is touched. (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass,
  amendment 2026-11-25) `jig verify` ends processes only in the environment its checks run in
  (`JIG_RUN_EXEC`), and only those whose environment holds exactly `JIG_VERIFY_RUN=<token>`, a token it
  made: its own run's, when that run is interrupted; and a token naming this machine whose host
  process answers neither `kill -0` nor `ps -p`, when a later run starts. It sends `TERM`, then `KILL` to what
  is left two seconds later. It never ends a process by name, pattern or user, never one whose environment
  it cannot read, and never one carrying a live run's token.
  (adr-20261125-verify-ends-the-processes-it-started) The edit hook is the one other that ends processes there,
  with the same sweep and only for the token it made itself, after a check it stopped at its limit or when it is
  told to stop. (adr-20261231-the-edit-hook-checks-in-a-running-container) The TypeScript `jig verify`'s record of a green run is the sixth: it removes only
  `<checkout>/.ai/runtime/verify/green`, checked to end in exactly that path, when a finished run follows it
  that did not pass or whose tree could not be taken, and the temporary index it made with `mktemp` for that run; reading a review receipt's tree (`reviewTrees`)
  likewise removes only the temporary index it named for that one reading.
  (adr-20261208-verify-carries-a-green-run-over-docs-and-comments) The carry into a task worktree adds a third shape rather than a
  seventh exception: `jig task start --worktree`, `jig task bootstrap` and the preparing of a landing's temporary
  tree (`jig task land`, `jig task ship`; the tree's own removal is below) delete nothing outside a
  worktree's `.ai/runtime/bootstrap`, the staging directory where they build a declared path
  before renaming it into place. Two deletions, guarded two ways. The staging directory itself
  goes whole — cleared on the way in and swept on the way out by a trap, so an interrupted carry
  leaves nothing to accumulate — after its path is checked to end in `.ai/runtime/bootstrap`.
  Everything else is a path under that directory, checked to resolve physically inside it and
  not to be it. A carried path at its destination is never deleted where it lies: a rename is
  what puts it there, so it only ever appears complete, and a placement git turns out to see is
  taken back by moving it into the staging directory and deleting it there. The staging
  directory sits under `.ai/runtime/` so that git ignores it: anything a carry leaves in a
  worktree that git does not ignore reads as untracked, and `git worktree remove` without
  `--force` — the only way jig removes a task's worktree — then refuses that worktree for good.
  (adr-20260924-a-worktree-carries-what-git-does-not) A shared directory adds no deletion: its
  mirror is built and taken back by the same steps, so what is deleted is a directory of links in
  the staging directory, and deleting a link — a symlink, or a junction under Git Bash — never
  touches the owner's entry it points at.
  (adr-20261002-a-worktree-shares-a-directory-by-mirroring-it) A branch is the other thing git
  deletes for jig, through `jig_branch_leave` (common.sh): one jig made
  (`jig_branch_deletable` — `jig/upgrade-*`, `finish/<id>`, `close/<id>`, the name `git.branch_template` gives a
  valid id after a non-empty prefix, or, with nothing before `{id}` and `git.branch_per_task` on, a
  branch a task record in the workspace or trash names and the template gives that record's own
  id; never the base branch,
  `epic/*` or `spec/*`; never, whatever the forge says, the branch a live task took with `jig task start
  --on-branch`, adr-20261007, amendment of 2026-12-26; a take that failed gives back only what that run made:
  the worktree it added, by `git worktree remove` without `--force`, the workspace link it placed, and the local
  branch it made from origin's, by `git update-ref -d` at that commit while no worktree holds it), checked out in
  no worktree, whose work landed, with `git.delete_merged_branches` not `false`. Locally `git
  branch -d`, never `-D`, run before origin is touched so that `-d` still compares the branch
  with its upstream; past a refusal of `-d` only a branch whose tip is the head of a pull
  request the forge reported merged, or an ancestor of it, by `git update-ref -d` at that tip
  (adr-20261010-a-gone-upstream-defers-to-the-merged-head). On origin a push with `--force-with-lease` at the head of a pull request
  the forge reported merged, so a branch that moved after the merge stays — one push for every
  branch a caller lets go, never `--atomic`, through `jig_branches_leave_origin`; when origin no longer
  has it, `git branch -d -r` drops the stale `origin/` ref once the local branch is gone — there,
  or in `_hk_branch_sweep` for an `origin/` ref with no local branch, checked by one `ls-remote`
  per run. Three callers: `jig_ship_leave`, right after a merge `jig upgrade`, `jig task ship` or `jig spec
  ship` made, in the main checkout only — and from `jig upgrade --land`, once the forge reports the
  upgrade's pull request merged and this checkout is on the base, fast-forwarded to origin's, with
  the merged head passed for origin only at `agent.git` `push` or above; `jig upgrade --land` from a
  checkout on a third branch, which moves only the base's ref and calls `jig_branch_leave` itself,
  with the merged head for the local branch at every level and for origin only at `push` or above
  (adr-20261029-an-upgrade-pull-request-is-landed-by-jig); `jig upgrade` right after a merge it made from
  Jig's own tree, which never switches a checkout and calls `jig_branch_leave` itself with the merged
  head, for origin at its effective level — `merge` under `upgrade.merge: agent`, whatever `agent.git`
  says (adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself); and housekeeping's `_hk_branch_sweep`, which leaves the
  branch of every workspace it keeps, touches origin only at `agent.git` `push` or above, and
  fetches with `--no-prune` so the upstream `-d` needs is still there.
  (adr-20261007-a-merged-branch-leaves-with-its-work) One branch leaves without landing: in that
  sweep, a `jig/upgrade-<v>` (or, from unreleased code, `jig/upgrade-<v>+<build>[.dirty][-<n>]`, counted as release `<v>`) branch the base has superseded with a newer Jig (`jig_upgrade_superseded`)
  whose every commit is Jig's own upgrade commit (`jig_upgrade_commits_are_jigs`), by `git update-ref
  -d` at the tip that was checked; origin's copy, judged on its own commits, in the same lease push,
  and never while the forge did not answer or a pull request is stacked on it; its open pull request
  closed with a comment before that, only at `pr` or above and only while its head is the checked
  commit. A branch with any other commit is named and kept, here and on origin.
  (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing)
  `jig verify`'s run record is the
  seventh, and it is the shape ADR-0035 already allows rather than a new one: the directory
  `<clone root>/.ai/runtime/verify/busy/` holds the record `run`, created exclusively by bash —
  the claim itself, so making it and finding it taken are one act
  (adr-20261023-a-claim-is-an-exclusive-create) — and given back by removing the one
  file the script named, `run`, and then `rmdir`, which refuses a directory that is not
  empty. The path is checked to end in `.ai/runtime/verify` before either runs, and the same
  two deletions take back a record whose holder is gone. Beside it the run that holds the record empties, and at its end removes by
  that one name, `counts`, the file its test programs count in, and only while the record still names its pid
  (adr-20261226-jig-monitor-reads-what-runs-now). Nothing else under that directory is
  touched, and there is no `rm -rf` on it.
  (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) The record of a `jig task
  ship` waiting for CI is the same shape: `<clone root>/.ai/runtime/shipping/<id>`, the path built
  by one function from a validated id, removed by `rm -f` of that one file only by the ship that
  wrote it — the record still names its own pid — when its wait ends or it exits; a record whose
  process is gone, or whose `deadline` (written by the ship, its CI timeout plus 15 minutes) has
  passed or is missing, is read as absent and never removed by a reader
  (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git). The step a running `jig verify`
  or `jig task ship` is at is `<clone root>/.ai/runtime/steps/<pid>`: the command removes its own file
  when it ends or cannot write its next step (a run marked as one that skipped the queue keeps the file then), and the next one of them removes, by `rm -f` of that one name, the file of a dead
  process that nobody touched for ten minutes and a dead process's half-written `.tmp.<pid>`; a reader
  removes nothing (adr-20261226-jig-monitor-reads-what-runs-now). A write in Jig's own tree holds
  its lock the same way, under `.ai/runtime/writes/lock/`, or `<git-common-dir>/jig/writes/lock/`
  where that directory is not named `.git`, the path checked to end so before either deletion: it
  gives back only a lock that still names its own pid, and takes back one whose holder is gone
  only under a claim of its own: `busy/clear.<pid>.<mtime>`, created exclusively and named after
  the record judged gone, under which that record is removed only while it is still that record
  and its holder is still gone; the claim is removed, `rm -f`, by the call that made it, and one a
  stopped writer left is never removed by jig — the refusal names it for a person to delete.
  Its tree is the eighth: git deletes it, with `git worktree remove --force`, one of the two `--force`s on a
  removal anywhere in jig, and one function builds the only path it is given,
  `<git-common-dir>/jig/tree`; `jig upgrade` takes the same tree under the same lock, through the
  same steps (`ot_tree_add`, `ot_close`), and removes it before it waits for CI
  (adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself); `jig upgrade --branches` takes it
  too, on an open branch checked out nowhere, for one merge at a time and removes it after each
  (adr-20261209-upgrade-branches-merges-the-base-into-open-branches). `--force` is what a refused write needs, and it is safe there because
  under that lock only Jig writes in the tree, nothing a person wrote is ever in it, and what was
  worth keeping is already a commit; a write removes the tree it made, while it still holds the lock,
  and under the lock, as housekeeping does too, a tree a killed write left; no such write or its sweep runs `git worktree prune`, which would drop any worktree whose
  directory is merely away; once git no longer knows that path, whether it left it or never had it,
  the links and empty directories there go as housekeeping's leftover does (`jig_worktree_leftover`: `find -type l`, never
  followed, then `rmdir`), and anything else that stands there and is no working tree stays for a
  person to delete, refused `tree-in-the-way`. The one ref it deletes is `refs/remotes/origin/<b>`, by `git update-ref
  -d`, at the commit, when `ls-remote` says origin has no such branch: what `git fetch --prune` does, and it holds
  no work. (adr-20261104-a-write-goes-in-jigs-own-tree) The temporary tree a task is merged into the staging branch in
  is the other `--force`, and the same shape: `_land_tree_remove` (land.sh) hands `git worktree remove
  --force` only `<git.worktree_root>/.land-<id>`, the path `land_tree_path` builds from a validated id
  and whose leading dot no task worktree can have, the root being the clone's main checkout's; and the same path as another
  checkout of the clone reads it, where a Jig up to 1.5.0 made the tree, only while git lists it there detached, and only by
  `--abort` or the landing that goes on in it. A detached `.land-<id>` git lists anywhere else is never removed.
  Only Jig makes it, and what it holds worth keeping
  is in git's rerere cache and the task's workspace: the rest is copies of the owner's untracked state, links to its shared
  directories, which git unlinks and never follows, and what `worktree.setup` made. A repository somebody clones into it by hand goes
  with it unasked, an accepted loss the user documentation names. Once git no longer knows that path, what it left
  goes as `jig_worktree_leftover` takes it, links and empty directories only. The four files a landing
  keeps between runs, `land-note.md`, `land-conflicts`, `land-without-review` and `land-agreed` in the task's workspace,
  are removed by `rm -f` at that path, built by `task_dir`, once the landing ended or was given up.
  (adr-20261111-a-task-lands-on-staging-through-its-pull-request) The clone's revision is the
  same shape: under `<clone root>/.ai/runtime/revision/`, or `<git-common-dir>/jig/revision/` where
  that directory is not named `.git`, a raise removes only digits-only names more
  than 16 below its own claim (`rmdir`, or `rm -f` for a file), and a claim that turns out stale —
  `jig_revision_bump`'s, or `jig_revision_claim`'s for a `jig queue` write — is withdrawn by
  `rm -f` of the one name, a file, that call created, except a claim of 0 that finds a name below its own,
  which stays as the highest name. (adr-20261016-the-clone-revision-is-a-claimed-name,
  adr-20261019-the-queue-is-one-file-written-against-a-revision) `jig pr cleanup` is the ninth, and git deletes what it takes back: a pull request's review tree only by `git worktree remove` without `--force`, only at `<git.worktree_root>/.pr-<n>`, the one path built from a number checked to be digits, and only while git lists that path detached and unlocked — the tree is only ever read, so what git deletes with it is the head's checkout and whatever the project ignores there; its links and empty directories left behind go as housekeeping's leftover does (`jig_worktree_leftover`). Its refs, `refs/jig/pr/<n>/head`, `/base`, `/pr-base` (GitHub's base commit of the pull request, when the fetch had to bring it) and a follow-up's `/reviewed` and no other, by `git update-ref -d` at the commit each holds when read. Its state, in `.ai/workspace/pr/<n>/` or `<git-common-dir>/jig/pr/<n>/`, by `rm -f` of the names jig writes there — `record`, `draft.md`, `payload.json`, `shown.md`, `shown`, `posted`, `post.json`, `part-<k>.json` (adr-20261109-a-review-is-posted-as-it-was-shown) and `followup` (adr-20261110-a-follow-up-answers-its-own-threads) — then `rmdir`, which refuses anything else. A worktree git refuses keeps the refs and the record with it. (adr-20261109-a-pull-request-is-read-in-a-detached-tree-of-the-clone) Moving to trash is not deleting, and it has three users: housekeeping moves
  a workspace, `jig spec` moves `.ai/specs/<id>/` — `remove`, `close` and `epic --finish` —
  while `epic --reopen` moves aside the partial restore it has just made itself, and an idea
  draft goes as `idea-<id>` by `jig spec draft drop` or the `jig spec ship` that committed its
  spec. `jig spec draft write` deletes only the temporary file it named, by `rm -f`, and `rmdir`s
  the draft's directory only when that run made it. A draft leaves by no other way: no
  housekeeping run and no age removes one (adr-20261110-an-idea-draft-waits-outside-git). Each is reached
  through a validated id, and that is what holds the path inside `.ai/specs/`, a valid id having
  no separator in it to climb out with. Two of them then resolve the directory and refuse one
  that lands outside anyway: `spec remove`, and housekeeping's own purge of a workspace.
  (ADR-0006, ADR-0035) The trial merge of `jig task promote` (`jig_merge_conflicts`, common.sh) adds
  one git deletion of the same shape as a task worktree's: the detached worktree it made in that run
  under a `mktemp -d` directory, after `git merge --abort`, by `git worktree remove` without
  `--force`; the directory itself goes with the exit cleanup, as every `mktemp` path does
  (adr-20261111-prepare-for-prod-opens-the-promotion-from-git-alone).
  **Nothing computes the agreement between this paragraph and the code, and the paragraph
  lapses.** #95 corrected it four times, each time from the single phrase somebody had found,
  and the pass after that found three more places at once: two `rmdir`s and a link probe in
  `install.sh` that no sentence had ever named, a staging directory called undeletable while the
  sweep removed it whole, and a check on the spec trash that one caller of four actually makes.
  Half of this is machine-readable — a deletion is a literal, and a detector could object to one
  this paragraph never names, which is exactly the `install.sh` case. The other half is not:
  whether a sentence describes the guard standing in front of a deletion is held only in the
  reading, so the paragraph has the standing `conventions/documentation.md` gives a
  `known-issues` entry — a reviewer notices, or nobody does. The obligation is therefore on the
  diff and not on the page: the change that adds, moves or re-guards a deletion is the change
  that re-reads this paragraph, because it is the one moment when somebody has both in front of
  them.
- The installer never prepares a project in a folder it must not own. `install.ps1` refuses
  the user's home folder, any folder that contains it, the root of a drive or of a UNC share,
  and a folder inside a repository whose root is some other folder — whichever way that folder
  arrived, and a folder that is itself a repository root stays allowed. `-Yes` means "take every
  default answer" and cannot turn this off: a flag that agrees with questions is not consent to
  a folder, and there is no flag that is. It refuses rather than warns, because the run this
  protects is `irm … | iex`, where a warning scrolls past unread. Beside the deletion paragraph
  above, this is the other half of the same idea: what the installer may remove, and where it
  may write at all. (adr-20260926-the-installer-refuses-a-folder-it-must-not-own)
- Housekeeping never destroys a workspace whose remote state is `unknown`, save a closed task that was
  never started (see below), and it never deletes a task
  nobody finished. A task a human ended with `jig task abandon` (directly, or through
  `jig spec remove --abandon-unstarted`), once older than `housekeeping.abandoned_ttl`, and an
  `active` or `ready` task untouched for longer than `housekeeping.stale_after` (no worktree, no
  other flag, remote state not `open`, `merged` or `closed`), is **archived**: its `status` becomes
  `archived` and its workspace stays where it is, without a time limit. Only `consolidated` and
  merged tasks are purged to trash (ADR-0006), and `consolidated` tasks that were never started:
  their `unknown` hides no change — no `branch`, no `base_commit`, no ref or pull request at the
  template branch name (a forge that was asked and failed keeps it; with no forge in use, git's
  refs alone decide), a branch template that names one, no triage source still in the workspace,
  no `commit-message.md` (a task ADR-0030 closed before its commit), and no roadmap still waiting
  on it (an unchecked item naming it, or a `Spec:` link whose current roadmap cannot be read here)
  (adr-20261114-a-closed-task-never-started-goes-to-trash). The worktree of an abandoned task goes only by
  `git worktree remove` without `--force`; branch, commits and pull request are never touched, and
  `jig task unarchive` undoes the archive. (adr-20261027-a-task-nobody-finished-is-archived-not-purged,
  `domains/housekeeping`)
- Nothing under `.ai/workspace/` or `.ai/runtime/` is ever committed.
- `init` and `upgrade` never overwrite existing knowledge or user-modified files. (ADR-0003)
  The regions of project-owned files either of them writes are two: `AGENTS.md`'s marked
  section (this paragraph) and Jig's own hook groups in a runtime's config (the paragraph after it). The marked
  section is between `<!-- jig:begin -->` and `<!-- jig:end -->`, and only when all four hold:
  a human consented to the markers being there (through the `jig-init` skill — `upgrade`
  never adopts a section, and `init` records one only when the region is byte for byte
  what jig itself would write, never re-deriving a record it already holds), the manifest header
  records the hash jig last wrote there, the region still hashes to it, and the marker pair
  reads unambiguously. Fail any one of the four and the project's text stays, reported and
  untouched. Removing the markers keeps the section removed, as deleting the session-hook
  line keeps the hook gone (in a file git hides, until a person gives `--session-hook` again)
  (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). One path moves the record without replacing any
  text: a region that already reads byte for byte what the source would write is recorded
  as `already-placed`, which is how a run interrupted between writing the section and
  writing the manifest is finished by repeating it. It is a stronger test than the third
  condition, not a way around it — a region a human changed cannot satisfy it
  (adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back).
  (adr-20260924-jig-owns-a-marked-section-of-the-instructions)
  The hook groups are Jig's own entries in `.claude/settings.json` and `.codex/hooks.json`, found by their script's name:
  `check-on-edit` is connected by `init` and `upgrade`, the session hooks only by `init --session-hook`. A file the
  repository's `.gitignore` hides is written only when a person asks for that copy of the project (the first `init`,
  `init --hooks`, `init --session-hook`), never by `upgrade`, and holds no record in the manifest, so what follows about a
  record and about showing an upgrade's write is of the other files. Jig inserts one
  new group at the end of the file's own list and changes no other byte, and only when all hold: the write is shown (the
  output, `--dry-run`, the upgrade's commit and pull request), the file reads as plain JSON whose path to the list is
  unambiguous, the result reads back as the old file plus that one group, the script's name is in no other settings file
  the runtime reads, and the manifest header holds no record of a group Jig wrote there that is now gone. A removed
  group stays removed (`keep-removed`); a group whose hash is the record's is replaced when the version writes it
  differently, one that is not is kept (`keep-modified`); in a hidden file a group is replaced only when `formerly`
  in `hook-entries.ts` lists its hash; anything ambiguous is a refusal that names the file and leaves it
  as it is (adr-20261221-jig-connects-its-hooks-into-the-runtime-config).
- Remote merge state is never written into a task `state` file. (ADR-0005)
- A capability is passed to a profile only when its `profile.yaml` declares it, and is
  explicitly unset for every profile that does not — never left to the ambient
  environment. A profile predating the capability must not be able to observe it.
  (ADR-0013)
- A narrowed check reports what it narrowed to, and an unhonoured scope is reported
  rather than silently dropped; a supporting profile given an empty file list reports
  `skip`, never `pass`. (ADR-0013; a skip is not a pass)
- No filesystem path is built from a name that has not been validated first: task ids,
  spec ids, profile names, adapter names and knowledge domain names are checked at the
  single function that builds the path (`task_dir` and its `task_dir_v`; common.sh's state
  readers `jig_task_state_var` and `jig_task_base_v`, which check with `jig_valid_id`; `spec_new` and the `spec_ids` walk,
  `spec_task_dir` and `spec_remove`, owntree.sh's `ot_spec_drop_refusal`, `profiles_dir`, `adapters_dir`, `km_domain_dir`, and for a pull request's number `_pr_state_dir` and `_pr_worktree_path`), before
  any read, write or `sed` expression that embeds them. A path supplied by a caller rather
  than derived from a name is validated the same way at the point it is joined to the
  project root — `_ctx_check_knowledge_path` for an
  acknowledged document (an absolute path there only when a `Linked:` line of the task reaches
  it now, or one inside the project that `_ctx_normalise_path_v` first made repository-relative
  and that is then checked as any other; `_ctx_check_revoked_path` for a withdrawn one, which
  must be in the ledger; the reference itself is parsed by `jig_task_ref` before `jig_task_ref_dir` builds a
  path from it), the `--scope` check in `km_inventory` for a directory, and
  `km_source_problem` plus `km_source_tracked` for a linked source, which also refuses a
  tracked symlink because it may point outside the repository (ADR-0036) — `km_source_problem`
  alone for the source of a retired stub, which nothing reads any more
  (adr-20261106-a-changed-link-is-dropped-by-reject) — and
  `jig_knowledge_read_path` each time a stub is resolved to its source — no symlink, no
  directory outside the repository, since a source can be swapped after it was accepted — and
  `km_copy_check` for the file `jig knowledge new --copy` copies, which is only ever read, and
  `exemplarProblem` for a path in `exemplars:` where the command writes it and `jig knowledge check` judges it, with
  `sourceReadable` again where `jig context` prints it. Each
  validates for the shape it needs; none may skip the check because another command
  already ran one. (ADR-0008, convention-shell)

## Scope invariants

What the framework deliberately does **not** do. Moved here when the product
specification was retired: the list outlived the document because non-goals are what proposals
of the form "while we're at it, let's also…" break against.

- Does not implement: its own LLM; its own coding agent; agent orchestration from scripts;
  an IDE; an issue tracker; mandatory multi-agent orchestration; permanent storage of the
  entire SDLC history; a mandatory external artifact repository; mandatory CI
  consolidation; LLM-based housekeeping; cleanup that requires manual discipline; support
  for more than two runtimes in the MVP.
- Does not implement its own scheduler. It ships examples in `.ai/templates/scheduler/`;
  adopting one is the user's action.
- **Routine maintenance never depends on a developer remembering to run it.** Repeatable
  mechanical operations are automated (formerly §3.8). Housekeeping exists for this
  reason, and so does the requirement that a flag nobody will see counts as work not done.

## Rules

- Shell code targets POSIX sh / bash 3.2; run `shellcheck` before committing. (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language)
- Knowledge documents under `features/`, `adr/`, `conventions/` carry frontmatter with
  `id`, `type`, `status`; `domains`/`paths` when applicable. (ADR-0004)
- An ADR is named `YYYYMMDD-<slug>` by the day it was written, and cited by its id; legacy
  `NNNN-` names stay valid and their numbers are never reused. (adr-20260918-adr-names-are-dated)
- Knowledge frontmatter is written through `jig knowledge new|paths|exemplars|reviewed|supersede`, never by
  hand: `paths` items are globs and hand-editing them is how they rot, and `exemplars` items are exact paths. (ADR-0001)
- Consolidation stamps `reviewed_at` on every knowledge document it edits, so
  `jig knowledge stale` keeps telling the truth. (ADR-0010)
- Skills reference `jig <command>` for mechanics instead of describing file operations.
- Whatever a skill asks a human to agree to is shown to them verbatim, with the agent's
  commentary after it; a summary is never what gets approved. (ADR-0031)
