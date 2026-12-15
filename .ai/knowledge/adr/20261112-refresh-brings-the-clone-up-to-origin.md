---
id: adr-20261112-refresh-brings-the-clone-up-to-origin
type: adr
status: accepted
date: 2026-11-12
domains:
  - housekeeping
  - knowledge
paths: []
summary: Why jig refresh fetches and fast-forwards the base without moving the checkout or refusing a dirty one, why reads say how old the clone's view of origin is, and why a decision origin's base already holds reads as landed.
reviewed_at: 2026-12-16
---
# ADR: `jig refresh` brings the clone up to origin, and reads say how far behind it is

## Context

Jig's `--json` reads never touch the network (adr-20261015-a-read-is-one-json-envelope), so whether
anything landed on origin is as of the last fetch, and a fetch happened only in housekeeping (once a
day by default) or in commands that need one. On 2026-11-12, in fapost-lab/core, a person merged the
pull request of `knowledge/decisions` (#346, by squash). Jig UI went on showing the four decisions as
"Kept, waiting; pushed, no pull request yet", since neither clone had fetched since. After a fetch
the waiting write was gone, but the base here was still five commits behind: the four stubs in the
checkout still held the old `source_hash`, read as `changed`, and were offered to be decided again,
`decidable: true`. Nothing in the reads said the view was old, and Jig UI may run no git of its own
(every change it makes is a jig command), so the only way out was a terminal — what the page exists
to spare a person.

## Decision

- `jig refresh [--json]` is the one command a program runs to make what it shows current. It fetches
  origin as housekeeping does (`_hk_fetch`: the clone's account, no prompt, `--no-prune`), bounded by
  `jig_net`, then fast-forwards `git.base_branch` to `origin/<base>`, then closes the writes in
  Jig's own tree that are over, and does nothing else.
  (Amended 2026-12-16: `jig refresh --forge` is a second mode that only rewrites the forge cache —
  adr-20261216-forge-facts-are-refreshed-without-housekeeping; plain `jig refresh` is as described here.)
- Closing a write: after a fetch that reached origin, each write `ot_waiting` still counts is judged
  as `jig writes ship` judges it (`ot_judge`, asking the forge about its pull request), under the
  writes' lock, and one that is `gone` gets its record marked (`ot_record_over`). It commits and
  pushes nothing, so it runs at every `agent.git`. Anything `ot_judge` refuses, a lock another write
  holds, or a forge that does not answer leaves the record as it was: the write goes on showing as
  waiting, and `jig writes ship` says why. Without a fetch, nothing is judged: on an old view, an
  open write could read as over.
- The base moves only forward, and never by moving the person's checkout. Checked out here, by
  `git merge --ff-only` with `merge.autoStash` off (a `post-merge` hook of theirs still runs, as on
  any merge); checked out nowhere, by `git branch -f`, which git itself refuses for a branch any
  worktree has checked out, rebases or bisects — so a person on a task branch keeps their branch and
  files; checked out in another worktree, or when git cannot list the worktrees, not at all
  (`checked-out-elsewhere`, naming it). Ahead or diverged, not at all. Never stash, reset or force.
- A dirty checkout is not refused. Git refuses a fast-forward that would overwrite a change —
  staged, unstaged, or an untracked file it would create — and that refusal is the answer
  (`blocked-by-changes`, git's message naming the files); changes it does not touch do not stop it.
  `jig upgrade --land` refuses any tracked change where it switches or moves the checkout (on the
  base or the upgrade's branch; from any other branch it moves only the base's ref, amended in
  adr-20261029-an-upgrade-pull-request-is-landed-by-jig); refresh never switches.
- Refresh is not a git right of `agent.git`: it commits and pushes nothing, and fetches as
  housekeeping does at every level, so it runs at `none` too. adr-20261104's "a write never moves
  the person's checkout" is about Jig's own write branches; refresh moves the person's base, only
  forward, and never their checkout.
- A base that cannot move is an answer, not a failure: the command exits 0 and `base.outcome` says
  why, so a program shows it in words. A fetch that fails is an answer too (`fetch.outcome:
  failed`); the base step then works on what the last fetch left.
- A refresh that changed what the clone knows of origin raises the clone's revision once
  (adr-20261016-the-clone-revision-is-a-claimed-name): when any `refs/remotes/origin/*` ref or the
  base differs after it from before the fetch, since `origin.behind`, `landed` and a write's
  `pushed` are read from those refs — whether or not the base itself could move. One that changed
  neither (nothing new, a failed or skipped fetch) raises nothing: only `origin.fetched_at` moved,
  a time, as `knowledge_counts_at` moving alone raises nothing; a person's own `git fetch` moves it
  with no raise anyway; and a raise on every refresh would make a program that refreshes when its
  page opens fail its own writes sent with the revision it read (`stale-revision`). A write the
  refresh closed raises it on its own (`ot_record_write`), so a refresh that did both raises twice:
  two changes, not a double count to fix.
- `jig status --json` carries `origin`: `fetched_at` — the newest non-empty `FETCH_HEAD` of every
  worktree of the clone, Jig's own trees included, since each worktree keeps its own. Any fetch
  writes it, of any branch, so it says when the clone last reached origin, not that the base came
  back with it; a failed fetch empties its file, which loses the fetch before it there. Jig keeps no
  stamp of its own — and `behind` / `ahead` of the base against `origin/<base>`. While `behind` > 0 an
  attention item `base-behind-origin` names `jig refresh`. Still no network.
- The knowledge reads give a document that waits for a decision here, and that `origin/<base>`
  already decided, `decidable: false` with `reason: landed`: a proposal no longer `proposed` there,
  a stub rejected there, or a stub approved there at the text its source has there and here. The
  difference must be the base's: a document this checkout changed since its fork point (a branch
  that proposes it again) is never landed. Only documents that differ from the base are read. `jig status`'s `proposals:` and `sources changed:` leave them
  out. This is what keeps a person on a task branch from being asked again after a refresh that
  moved the base by `update-ref`, whose files in the checkout did not change.

## Alternatives

- **Jig UI runs `git fetch` / `git pull` itself**: its own rule is that every change it makes is a
  jig command, and every program would repeat the same refusals.
- **Reads fetch on their own**: every refresh of a page would reach the forge, and a read stops
  being something one runs as often as one likes.
- **`jig housekeeping` as the button**: it also sweeps branches and trash, refreshes the forge
  cache, checks for a release, and runs on a cadence; it does not fast-forward the base.
- **Refuse any dirty tree, as `jig upgrade --land` does on the base**: a person nearly always has a change
  somewhere, so the button would nearly never work; git already protects every change the
  fast-forward would touch.
- **Check the base out when the person is on another branch**: it moves their checkout;
  `git branch -f` moves the branch alone.
- **`git update-ref` with the old value**: guards the race between the check and the move, but
  moves a branch a worktree is rebasing or bisecting, which `worktree list` shows as detached;
  `git branch -f` refuses those, and the old value is checked just before it.
- **Exit with a refusal code when the base cannot move**: a program would read an expected state
  (changes in the checkout) as a failure.
- **Raise the revision on every refresh, or on every fetch that reached origin**: covers
  `fetched_at`, but a program that refreshes as its page opens would see its own writes refused as
  stale each time, for a change that is only a time.
- **A stamp file Jig writes on each fetch**: misses every fetch Jig did not make (a person's `git
  pull`, an editor's background fetch); `FETCH_HEAD` sees them all.

## Consequences

- A program shows how old its view is (`origin.fetched_at`), offers `jig refresh` while
  `base-behind-origin` stands, and may run it when its page opens.
- `landed` is a third reason beside `not-on-base` and `not-on-branch`; a decision sent anyway is
  refused by the checks the write makes in its own tree, as a decision already made.
- A write that merged by squash and whose files the base changed again afterwards stops reading as
  waiting at the next refresh; reads stay offline and go on judging by ancestry and content alone.
- A refresh asks the forge once per waiting write, bounded by `jig_net`; writes are few (knowledge
  and one per spec).
- The counts `jig status` saved for the page are as old as that run; `knowledge_counts_at` says so.
