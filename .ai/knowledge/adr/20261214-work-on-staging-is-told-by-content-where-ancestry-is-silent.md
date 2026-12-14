---
id: adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent
type: adr
status: accepted
date: 2026-12-14
domains:
  - task
  - housekeeping
paths:
  - "next/ts/src/core/staging/**"
  - next/ts/src/core/task/promote.ts
  - next/ts/src/core/task/promote-branch.ts
  - next/ts/src/core/task/promote-merged.ts
summary: How Jig tells a task squashed or rebased into staging by comparing whole diffs where ancestry finds nothing, why promote --all asks the forge's merged pull requests and never content what the base has, and how long it waits for a slow forge.
---
# Work on staging, and in the base, is told by content where ancestry is silent

## Context

On the staging flow "this task is on staging" and "this work is in the base" were asked of git's
ancestry alone. A squash or a rebase merge makes new commits, so a task squashed into staging read as
not there (`jig task promote` refused it), a task promoted by a squash left its commits on staging as
nobody's, and `jig task promote --all` took it again. In a real project all 8 commits the drift report
named were already in the base: five as the same commit made again, two as one squash of a branch, and
one a squash into staging of what the base took as two commits. The base had also been merged back into
staging since, so most of the squashes were ancestors of staging.

## Decision

- **Ancestry first, content after.** `core/staging/content.ts` is asked only about what ancestry left
  undecided. A project that merges with merge commits starts no new process for a task found on staging.
- **Two changes are equal** when their diffs are: the same files, modes and patch, blob ids aside. A hunk
  may stand at another line only where the text it replaces occurs once in the file on both sides, so the
  same edit made at a second place is not the first one. Whitespace counts, unlike in `git patch-id` and
  `git cherry`, so a fix to indentation made after the test is not called tested.
- **A branch is read as a line**, its first-parent commits. A prefix of it is found when each step is a
  commit of the history, or the whole prefix is (a squash), or what follows a found commit is. Commits after
  the found prefix are the task's own, untested ones: `behind`, and `behind-staging` names only them.
- **What came before the work cannot hold it.** A commit of staging older (committer date) than the task's
  commit does not stand for it, nor does a commit of the base older than the judged work or already below
  it: a change made again after its revert is new work. A task branch rebased after its squash landed
  therefore reads as untested until it lands again, by a merge commit: a second squash of it is empty.
- **A squash may bring the base's newest commits too**, where the task was cut from a base newer than
  staging's: the branch is also compared from what staging had of the base then.
- **The base is searched from the oldest fork point** of the judged commits, not from its merge-base with
  staging: the base merged back into staging hides the squash from the latter.
- **A commit on staging is nobody's only when** no live task's line matches it and its work is not in the
  base: by its own diff, by the branch that brought it, or file by file, where the base's first-parent line
  took each file from exactly the content it found to exactly the content it left.
- **`promote --all` asks the forge, not the content, what the base has.** Ancestry is asked first. Then a
  task is left out only for a merged pull request from its branch into the base, of this repository and not
  of a fork, whose head commit holds every commit the branch on origin has and the base does not. No commit
  is excepted, a merge of the base neither: it may hold a resolved conflict. The branch's name only finds
  the pull request: commits added after the merge, or a name used again, are judged by that commit. One
  question brings the newest merged pull requests (200 on GitHub, 100 on GitLab); a branch not among them is
  asked for by name only when that list was full. No answer, no forge, or a head commit that is not in the
  clone takes the task and says so in one line, and never fails the run; a task left out is named with its
  pull request. A task branch this clone lacks is fetched first; one that cannot be fetched cannot be
  promoted either, and is named as not judged. The dependency warning of a promotion asks the same, and
  stays where there is no answer.
- **Content was dropped there** after five wrong answers in reviews, all in one direction: part of a task's
  work in the base, a change made again after its revert, work another branch had taken back, work made
  while resolving a conflict with the base, a change made on, off and on again were each called "in the
  base", and the task was left out in silence. Content says that a change was once made, not that this work
  is there. A wrong "on staging" or a wrong line in the drift report is seen and corrected; tested work that
  never reaches the base is not.
- **`promote --all` leaves a task to its epic** when it carries commits of an `epic/*` branch of origin,
  such a branch has its whole work by content, or its workspace records another base. This is said, and
  changes no exit code. A task named by its id is promoted as before.
- **A forge slow after a push is asked again**, for up to ten seconds each: while it shows exactly the head
  the branch had before this run's push, and while it has not confirmed an auto-merge it accepted. Any other
  head is judged at once, and switches auto-merge off as before.

## Alternatives

- **`branchInBase` of housekeeping.** It asks two processes per commit of the base for each branch, ignores
  whitespace, and finds nothing once the base was merged into the task branch. It stays what housekeeping
  and the close of a task ask.
- **Ask the forge for `staging=on`, the status and the drift report too.** They are reads, a read never asks
  the forge, and a squash into staging made by CI or by hand has no pull request to ask about.
- **Compare trees, or try the merge and see whether it changes anything.** The answer turns back as soon as
  the base changes the same lines.

## Consequences

- A squash whose diff differs from the branch's (a conflict resolved in it, or the lines around changed on
  the target) is not recognised, nor is one that brought newer commits of the base of which staging had a
  part already (another task's work promoted by a squash, beside a hotfix); merging the base into staging
  first, or landing by a merge commit, avoids it. Two more are not recognised: the squash of a branch that
  merged in another task whose work the target had already, and one squash of fixes made before and after a
  merge of the base into the branch. Only a merge commit avoids these. Comparing the squash with what `git
  merge-tree` makes of the two would tell all of them, at the cost of git 2.38 and of objects written by a
  read; it was left out. Such a squash reads as before this decision; `jig staging ack` still marks it.
- A task the base got inside another task's squash has no merged pull request of its own, so `--all` takes
  it, with a needless or conflicting pull request. No work is lost; deleting its branch on origin ends it.
  So it is with a task whose branch was rebased, or had the base merged into it, after its promotion merged.
- A promotion merged by a squash and then reverted in the base stays left out by `--all`, as one merged by a
  merge commit does; its name still promotes it.
- In the drift report a commit made on the base first and copied to staging later counts as the person's own
  work, as before this decision: it is older than the copy.
- Like ancestry, content says the work arrived, not that it is still there: a revert on staging or in the
  base does not take it back. Only work made again after the revert is told apart.
- A task merged into an epic as a dependency is left out by `--all` while the epic branch is on origin; its
  name still promotes it. Once an epic's branch is gone, its tasks are told only by the base having them.
