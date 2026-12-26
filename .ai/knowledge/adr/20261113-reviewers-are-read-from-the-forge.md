---
id: adr-20261113-reviewers-are-read-from-the-forge
type: adr
status: accepted
date: 2026-11-13
domains:
  - task
paths: []
summary: Why an approval waits for every reviewer the forge records as requested, why jig task ship --reviewer resolves people (never teams) against the forge before the push, and why reviewer candidates are read from the forge's recent reviews, never a setting, by the one --json read that asks the forge.
reviewed_at: 2026-12-25
---
# Reviewers are read from the forge, requested by the ship, and an approval waits for each of them

## Context

On the staging flow a task's pull request lands once it is approved
(adr-20261111-a-task-lands-on-staging-through-its-pull-request). In a team project two reviewers were
requested, one approved, and Jig read the pull request as approved and offered to merge it: without
branch protection GitHub's `reviewDecision` is empty, and one `APPROVED` in `latestReviews` decided;
on GitLab one entry in `approved_by` did. The reviewers a person asked for were never consulted.
Nor could Jig ask for them: the person added reviewers by hand after `jig task ship` opened the pull
request. The owner rejected a setting listing the people who review: a big team is too many names
to keep, and who reviews changes from one landing to the next.

## Decision

- **An approval waits for every requested reviewer.** `jig_pr_approval_v` (common.sh) answers
  `changes` when anybody's latest review asks for changes, whatever else holds; `waiting` with the
  names when a reviewer the forge records as requested has not answered — GitHub's `reviewRequests`,
  people and teams, even under an `APPROVED` decision; GitLab's `reviewers` of the merge request not
  in `approved_by` — or, on GitLab, when somebody approved and `approvals_left` is above zero;
  `approved` only then; `none` when nobody approved. Who was requested is the forge's record, however
  they got there. GitHub drops a request once its reviewer submits any review, a comment included:
  that is what "answered" means there, and Jig does not read the timeline to second-guess it.
  `_land_approval_gate` names whom it waits for.
- **The ship requests reviewers it is given.** `jig task ship <id> --reviewer <login|name>`,
  repeatable, requests them on the pull request the ship opens (`gh pr create --reviewer`,
  `glab mr create --reviewer`). A value is resolved before the push against everyone the repository
  may ask (GitHub `assignableUsers`, GitLab `members/all`, read page by page and matched here, since
  free text on gh's command line does not survive Git Bash): a login as it is, any case; otherwise a
  part of a login or name must fit exactly one person; several are refused naming each, none is
  refused, a value with `/` (a team) is refused — a team is satisfied by one member's review, which
  is not what a person who named reviewers asked for. The account that opens the pull request is its
  author and is left out, said. (On a pull request already open: the amendment of 2026-12-25.) Nothing is requested below
  `pr`, under `git.staging_land: external` or without a forge, and the ship says so. The promotion's
  pull request (`jig task promote`) requests nobody.
- **Candidates are read from the forge, never kept.** `jig pr reviewers [--base <branch>] [--json]`
  (lib/reviewers.sh, shared by pr.sh and task.sh) lists who reviewed the last 30 merged pull requests
  into the branch — the staging branch on that flow, else the base — most frequent first, each counted
  once per pull request, never its author, a bot or someone the repository may no longer ask; with no
  such history, everyone it may ask. The agent offers the first three or four as the options of one
  question before an attended ship onto staging; an unattended run asks nothing and requests nobody.
- **The one read that asks the forge.** `jig pr reviewers --json` is a `--json` read whose subject is
  the forge, so it asks it, unlike every other read
  (adr-20261015-a-read-is-one-json-envelope). It is refused as `forge-unavailable` when the forge
  cannot be asked. A program calls it when a person is about to choose, never on a timer.

## Alternatives

- **A setting with the team's reviewers.** Rejected by the owner: too many names in a big team, a
  list that goes stale, and the choice belongs to each landing.
- **Teams as reviewers.** One member's review clears a team's request, so a team would read answered
  while the people the person meant had not looked.
- **Candidates in the forge cache, written by housekeeping.** Keeps every read offline, but costs
  every housekeeping run forge calls for a list asked for only at a ship, and is as old as the last
  run when someone was just added.
- **`waiting` read as `none`.** Loses whom the gate waits for, which is what the person needs to hear.

## Consequences

- An approval on a pull request with an unanswered request no longer lands: under `ask` the person
  is asked, under `require` and unattended it waits.
- `jig pr reviewers --json` is the exception to "a read never touches the network"; schemas/json.md
  names it, with its failure code.
- Adding reviewers to a pull request already open, and offering it from a UI, are left to the task
  that builds those actions on `jig_pr_approval_v` and lib/reviewers.sh.

> **Amendment (2026-11-14).** Adding reviewers to an open pull request is `jig task request-review <id> --reviewer <login|name>...`, resolved by the same functions as the ship; on GitLab each login is added with `+` (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git).

> **Amended 2026-11-14.** Housekeeping now keeps the review state of every open pull request in the forge cache (columns `<review>` and `<waiting_for>`), for the boards that read `task list --json` and `jig status` and never ask the forge. On GitHub it is the same call that already asks for the checks, widened with `reviewDecision`, `latestReviews` and `reviewRequests`; the decision is made in the shell by `jig_pr_approval_github_v`, the function `jig_pr_approval_v` uses, so a board and `task pr-status` cannot read a review apart. On GitLab, whose list has no approvals, housekeeping calls `jig_pr_approval_v` for each open merge request into the staging branch, on the staging flow only, except that it reuses the cached review while the merge request's head commit is unchanged and the cache's own optional eleventh column `<reviewed_at>` (when the review was asked, carried forward and not renewed by a run that reuses it) is under 15 minutes old. A review changed without a new commit is therefore seen up to 15 minutes late, a delay accepted so that a run over unchanged merge requests makes no call of its own. A review `unknown` is `-` in the cache and counts as not approved wherever the cache is read.

> **Amendment (2026-12-25, task ship-rerequests-review).** This decision used to say that nothing is requested on a pull request that was already open. A ship after a fix found one, dropped the reviewers it was given and left the person to call them back by hand. Now `jig task ship <id> --reviewer <login|name>` on an open pull request asks the named people again, through the function `jig task request-review` uses (`askReviewers`, core/task/prdo.ts); without `--reviewer` nobody is called. What follows:
> - The request goes out after the push and before the landing reads the review, so on the staging flow the ship waits for the new answer whatever was approved before, and says so. The direct flow's merge still waits for no reviewer.
> - A refused request never fails a ship whose push went through: the ship ends 0 and names the way to ask again. On the staging flow at `merge` it does not land either: an approval given before must not land work the person asked to be reviewed again. `jig task land <id>` is the way on.
> - GitHub documents the re-request (`gh pr edit --help`: "Add or re-request reviewers by their login"). On GitLab `glab mr update --reviewer +<login>` only sets the list of reviewers, and nothing found says that it asks one already on it again; so Jig names those people with GitLab's own ways ("Re-request a review", `/request_review @login`), claims no request for them and does not land over them. Neither forge was tried on a live pull request.
