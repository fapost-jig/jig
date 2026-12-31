---
id: adr-20261231-staging-divergence-is-named-in-context
type: adr
status: accepted
date: 2026-12-31
domains: []
paths:
  - next/ts/src/core/staging/files.ts
  - next/ts/src/core/context/resolve.ts
  - next/ts/src/core/task/start.ts
summary: Why jig context resolve names, on the staging flow, the files of the call that staging changed and the base has not, with what brought the work; what is compared, why it never fetches, and the bounds of the content check.
reviewed_at: 2026-12-31
---
# `jig context resolve` names the files of a task that staging already changed

## Context

On the staging flow a task's branch is cut from the base branch, and its pull request goes into staging, which the branch
never merges (adr-20261111-a-task-lands-on-staging-through-its-pull-request). Work that waits on staging is therefore not in
the task's checkout at all. A task that changes the same files learns of it from a conflict, after the code is written
(owner, 2026-12-16: a client task made compromises in its design to fit work it could not see). The staging drift report
(adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged) is about the state of staging: it names tasks
and the reader's own commits, not files, and never another person's commit.

## Decision

- **Work on staging in a file of the task is named, whoever made it.** `jig context resolve --task <id> --files <files>`
  prints `staging:` lines: the file, and the merge, squash or commit of staging's first-parent line that brought the work,
  with its date and subject. The person is about to change that file, so a colleague's work there is theirs to know.
- **In `resolve`, not in `task start`.** Only `resolve` is given the files of the plan. It is a hint: no command refuses,
  and the exit status does not change.
- **What is compared.** A file of the call (itself, or under a directory given) that differs on origin's staging both from
  the base and from their common ancestor: the first alone would name files the base merely moved on, the second alone work
  the base already has as it is. The names come from the non-merge commits of staging that are in neither the base nor the
  task's own branch, and a commit whose work the base has by content is left out
  (adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent).
- **No fetch.** `resolve` reads the refs as they are and names the commit it compared with. `jig task start` refreshes
  `origin/staging` with a 15 second deadline; a failure is a warning.
- **Silent** when the question does not stand: not the staging flow, no task or files, a task already sent (`shipped_head`
  or `pr_url`), a base other than `git.base_branch`, an adopted branch, and the stages `review`, `architecture-review`,
  `verify` and `consolidate`. None of this asks git about staging. With no such file it costs at most 5 git processes.
- **Cannot tell is said**, in one line: no `origin/staging`, no base or common ancestor, a shallow clone, or a command of
  its own that did not answer.
- **The content check is bounded**: at most 200 commits on the longest line it has to follow, and 50 commits to judge. Its
  cost grows with the square of that line. Work that came by a merge has its task branch's short line; a squash or a direct
  commit has staging's own (1000 commits: 0.9 s and 0.6 GB; 4000: it failed to read). Past a bound, in a
  partial clone (git would download the contents it compares), or when the check fails, the names are printed without it, and a line
  says that some may already be in the base.

## Alternatives

- **Say it at `task start`.** No files are known there.
- **Cut the branch from staging, or merge staging into it.** Forbidden by the clean-branch rule: it would carry untested
  work to the base.
- **Name only the files.** The person needs to know what to wait for or merge.
- **Fetch in `resolve`.** A read must not reach the network, and `resolve` runs at every stage.
- **Bound every commit outside the base, or staging's own line whatever is judged.** A merge landing stays on that line
  after its task is promoted, so either would switch the check off for good on a long-lived staging branch.

## Consequences

- A person who sends work themselves (`agent.git: none`) records no `shipped_head`, so a squash of their task into staging
  may be named to it.
- Work that lives only in a conflict resolution of a merge on staging is not named; neither are files first touched in a
  round of fixes after the ship.
- A staging branch that takes squashes or direct commits and is over 200 commits away from the base gets the names of that
  work unfiltered.
- A squash promotion whose diff differs from the branch's is read as not in the base, and so is a git failure inside the
  content check, which does not report one.
- The content check has two limits. Work promoted by a squash and then reverted in the base is not named, though staging
  still has it. Two rounds of a task squashed into staging separately and promoted as one squash may be named, though the
  base has them.
