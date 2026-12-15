---
id: adr-20261216-forge-facts-are-refreshed-without-housekeeping
type: adr
status: accepted
date: 2026-12-16
domains:
  - housekeeping
paths:
  - next/ts/src/core/staging/forgecache.ts
  - next/ts/src/core/housekeeping/forgefacts.ts
  - next/ts/src/core/owntree/refresh.ts
summary: Why jig refresh --forge refreshes only the forge cache, and why ship, land, merge-pr, request-review and promote note their own forge actions there, from task worktrees too.
reviewed_at: 2026-12-16
---
# ADR: forge facts are refreshed without housekeeping — `jig refresh --forge`, and a note after Jig's own forge action

## Context

The forge cache (`.ai/runtime/forge-cache`) is what `jig task list --json`, `jig status` and Jig UI's
board know about pull requests: reads never ask the forge (adr-20261015-a-read-is-one-json-envelope).
Until now it was written whole by `jig housekeeping` and one line at a time by `jig upgrade`. `ship`,
`land`, `promote`, `merge-pr` and `request-review` changed pull requests on the forge and left the cache
as it was. In fapost-core (2026-12-14..15) a pull request already on the staging branch read as
`parked=review` from a stale `open` line, and a card showed the previous pull request with an unknown CI
dot until a person ran housekeeping by hand. Housekeeping cannot run on a timer: it deletes branches and
archives tasks. And `forgeCacheRecord` wrote nothing in a task worktree that borrows the main checkout's
task directory, which is where autopilot ships from.

## Decision

- `jig refresh --forge [--json]` reads the forge the way housekeeping does (the same code,
  `core/housekeeping/forgefacts.ts`: the list of pull requests, then the checks and review of the open
  ones — two calls on GitHub whatever the number of tasks; on GitLab's staging flow the reviews with the
  same 15-minute reuse) and replaces the cache whole, atomically. Nothing else: no fetch, no base
  fast-forward, no write judging, no branch, task, housekeeping log, lock or stamp. It runs at every
  `agent.git`. A forge that does not answer, or no forge, leaves the last cache and is an answer, not a
  failure: exit 0, `forge.outcome` `unavailable` or `none`. Checks that do not answer after the list did
  leave the states written and each open pull request's checks, mergeability and review as the last
  cache heard them at the same commit (housekeeping too), with a `message` saying so.
- A rewrite of the cache raises the clone's revision only when a row changed beyond its `fetched_at` and
  GitLab's `reviewed_at`
  (adr-20261016-the-clone-revision-is-a-claimed-name): a program polling `--forge` while it holds a
  revision it read for `merge-pr` or `request-review` is not refused `stale-revision` for a time
  that moved alone, as adr-20261112 keeps `origin.fetched_at` from raising it. A note always raises it. `jig refresh` without `--forge` is unchanged
  (adr-20261112-refresh-brings-the-clone-up-to-origin); a program polls with `--forge`.
- After its own action on the forge, a command notes what it did in the cache (`forgeCacheNote`,
  `core/staging/forgecache.ts`), from what it already knows and with no further call to the forge:
  `task ship` and `task promote` an open pull request (head commit, url), `task ship`'s merge,
  `task land` (on the forge or by its push to the staging branch) and `task merge-pr` a merged one,
  `task request-review` an open one waiting for the requested reviewers, added to those already
  waited for, and a review that asked for changes stays `changes`. The note replaces the lines of
  the same head and base at the top of the cache; the columns it does not know are carried from the old
  line only when that line was open at the same commit, and a merged or closed line has none, as
  housekeeping writes it. `jig upgrade`'s line is such a note. A note never fails its command.
- Both write the cache `forgeCacheFile` resolves to: from a worktree that borrows the main checkout's
  task directory, the owner's cache — the same origin, the same facts. Housekeeping keeps its rule and
  writes only its own checkout's cache.

## Alternatives

- A new top-level command (`jig forge-refresh`): a second verb for "make what you show current" next to
  `jig refresh`; an older Jig refuses `--forge` with a usage error, which is how a program tells it is
  missing.
- `jig housekeeping --forge-only`: a safe mode of a command that deletes branches; one wrong flag on a
  timer and it would.
- Plain `jig refresh` always writing the forge cache: a fetch and two forge calls on every poll, and a
  change to an answer programs already read.
- Refreshing the whole cache after every action: more forge calls in every ship and land, against
  asking the forge once per run (task forge-answers-once).
- Recording inside `Forge.shipPr`/`shipMerge`: would catch spec ship and owntree writes too, but
  `shipMerge` knows no head or base, and `core/forge` would depend on `core/staging`.

## Consequences

- The board stays current without housekeeping: Jig UI polls `jig refresh --forge` while a task has an
  open pull request (jig-ui task board-live-pr-facts), and Jig's own actions show at once.
- Two read-modify-write writers can lose a note to each other; the rename is atomic, so the file is
  never torn, and the next refresh or housekeeping heals it.
- `spec ship` and writes in Jig's own tree leave no note; their pull requests show as of the last
  refresh or housekeeping.
- A pull request the cache never heard of gets a note only when its command knows head and base.
