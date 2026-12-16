---
id: adr-20261216-a-run-remembers-the-forges-answers-to-reads
type: adr
status: accepted
date: 2026-12-16
domains:
  - scripts
paths:
  - next/ts/src/core/exec.ts
  - next/ts/src/core/forge/forge.ts
  - next/ts/src/core/os/generation.ts
  - next/ts/src/cli/run.ts
summary: Why one run of Jig remembers the forge's answers to reads (gh, glab) under the git memo's generation, which calls count as reads, and why only successes are kept.
reviewed_at: 2026-12-16
---
# A run of Jig remembers the forge's answers to reads the way it remembers git's

## Context

adr-20261212-a-run-remembers-gits-answers-to-reads counted the forge's CLI (`gh`, `glab`) among the other programs: each
call moved the generation and none was remembered. Every `Forge` asks `auth status` in `forgeKind`, and one command builds
several of them and asks the same pull request's state from more than one step. Measured on a GitLab project
(2026-12-15): `jig task set <id> status consolidated` took 8.9 s, five `glab` calls of 1 to 2 s each — `glab auth status`
three times and `glab mr view <n> --output json` twice. On GitHub the same close asked `gh auth status` three times and
`gh pr view --json state` twice. One of each is the answer.

## Decision

- `forgeRead` (`next/ts/src/core/exec.ts`) names the forge's reads: `gh` `auth status`, `auth token`, `pr view`,
  `pr list`, `pr checks`, `repo view`; `glab` `auth status`, `mr view`, `mr list`, `repo view`; and `api` of either unless
  it names a method other than GET or carries a field or an input (`-f`, `-F`, `--field`, `--raw-field`, `--input`), which
  make it a POST. `--web` and `pr checks --watch` are not reads. What it does not name is a write.
- A forge read moves no generation, in `exec` and in `runExec`: it changes no repository. `runExec` remembers its answer
  under the same rule as a git read — keyed by program, arguments, directory and environment, good while the generation
  has not moved. Unlike a git read, an empty input (how `net` closes stdin) and a time limit are allowed, the limit no part
  of the key; and only a success is kept, since a failure or a cut-off may be gone on the next ask.
- What makes a remembered answer stale is what already moved the generation: a forge call that is not a read, any git
  write (a push among them), any other program, a removed directory and a wait (`waitSeconds`) — so the polls for CI and
  for mergeability ask again after each wait.
- Nothing is kept between runs: the memory lives in the run's executor. Freshness across runs is the forge cache's
  (`jig refresh --forge`, `core/housekeeping/forgefacts.ts`), which this does not touch.

## Alternatives

- **Remember inside `Forge`** (its `forgeKind`, its pull request state). Rejected: a command builds several `Forge`s
  (closing a task, prdo's reads, reviewers), so each would ask again; the executor sees every call of the run.
- **A generation of the forge's own**, moved only by forge writes, pushes and waits. Rejected for now: a local git write
  between two forge reads is rare within one command, and forgetting more than needed only costs a call.
- **Keep failures too.** Rejected: a forge that did not answer once may answer a moment later, and a stale "not signed in"
  would be wrong for the rest of the run.

## Consequences

- Closing a task asks the forge once per question: GitLab 1 `auth status` and 1 `mr view` (was 3 and 2); GitHub
  1 `auth status`, 1 `auth status --hostname`, 1 `pr view` (was 3, 1 and 2). `test/task-set.test.ts` counts them.
- A new forge subcommand that only reads is remembered only once `forgeRead` names it; one named wrongly would serve a
  stale answer after its own write, so a write never goes on the list. `test/exec-memo.test.ts` pins the list, that the real
  `exec` moves nothing for a read and moves the generation for a write, and what makes a forge answer stale.
- **Accepted risk**, as for git's reads: between two steps of this run with nothing started and no wait between them,
  another process — a colleague merging on the forge's page — may change what the forge would answer. A command that must
  see such a change asks after a wait, as the polls do.
