---
id: adr-20261212-a-run-remembers-gits-answers-to-reads
type: adr
status: accepted
date: 2026-12-12
domains:
  - scripts
paths:
  - next/ts/src/core/exec.ts
  - next/ts/src/core/os/generation.ts
  - next/ts/src/cli/run.ts
  - next/ts/src/core/task/receipt.ts
  - next/ts/src/core/status/world.ts
summary: Why one run of Jig remembers git's answers to ref, layout and config reads until something may have changed a repository, what moves that generation, why tree reads are never remembered, and how many git processes a run starts at once.
reviewed_at: 2026-12-27
---
# A run of Jig remembers git's answers to reads while nothing has changed a repository

## Context

A command of the TypeScript Jig asks git the same few questions many times: where a checkout's top is, which branch is
checked out, whether origin exists and what its URL is, which tag a framework source stands on, the git directory.
Measured on the upgrade and init tests (task ci-ts-suite, 2026-12-12): 14,001 git processes started by Jig in 15 test
files, of which 3,389 repeated an earlier read with no write between them, plus 785 `git hash-object --stdin` for the
instructions section and 472 repeated `status` of a framework source that the run never writes into. `jig upgrade` started
about 160 git processes in one test. Every process costs a Windows user 50 to 100 ms under Git for Windows, which is the
audience the rewrite is for (stack-migration spec, "Goal and problem"), and it is what made the suites slower than the bash
tests they replaced.

## Decision

- `runExec` (`next/ts/src/core/exec.ts`) wraps the executor once per run (`next/ts/src/cli/run.ts` `run`). A git command
  that `gitRead` names — `rev-parse`, `show-ref`, `check-ref-format`, `merge-base`, `for-each-ref`, `symbolic-ref` with
  one name, `tag --points-at`/`--list`, `remote get-url`, `config --get`/`--get-all`/`--get-regexp`, `worktree list`
  (amendment of 2026-12-16) — has its answer
  remembered for the rest of the run, keyed by its arguments, directory and environment. A call with input, an inherited
  terminal or a time limit is never remembered.
- An answer is good only while the generation of the outside world (`next/ts/src/core/os/generation.ts`) has not moved
  since it was asked. It moves, at the start and at the end, for every other program this process starts: a git command
  that is neither a read nor a look (`gitLooks`: `status`, `diff`, `diff-tree`, `ls-files`, `check-ignore`, `cat-file`, `show`, `log`,
  `rev-list`, `merge-tree`, `commit-tree` (both only add objects; 2026-12-27), `ls-remote`, `ls-tree`, `check-attr`, `hash-object` without `-w`, `var`, `patch-id`; and `gitThrowaway`, a
  throwaway index's commands, amendment of 2026-12-16), a forge call that is not
  a read (adr-20261216-a-run-remembers-the-forges-answers-to-reads), curl, a
  gate hook, a profile's script or check tool, a project's command, another Jig, an installer; and for a directory this
  process removes or renames. A look does not move it: it changes no ref, no configuration and no file.
- A wait moves it too: `waitSeconds` (the verify busy wait, the forge's polls for a pull request's state and CI) and a
  line read from the terminal. While this process waits, another may write.
- `runFact` remembers a fact worked out from reads the same way. `sourceClean` uses it for a framework source outside the
  project, which the run never writes into; the project itself is asked every time, but for facts of refs and commits
  alone (amendment of 2026-12-16).
- The section's hash is worked out in the process (`sectionHash`): git's object id of `blob <length>\0<bytes>` in the
  repository's object format (`rev-parse --show-object-format`, remembered), which is what `hash-object --stdin` answers,
  stdin taking no filters; a format other than SHA-1 or SHA-256 still asks git.

## Alternatives

- **Memoise at each call site** (the forge's origin URL, the source's version, the upgrade's branch). Rejected: the
  repeats are spread over dozens of sites, and each would need its own argument for when the answer changes; one rule in
  the executor is checked once.
- **Remember tree reads too** (`status`, `check-ignore`). Rejected: Jig writes the working tree itself, without git, and
  nothing would tell the cache.
- **Invalidate per repository** rather than process-wide. Rejected for now: which repository a command touches is not in
  its arguments when a hook or another program runs, and forgetting more than needed only costs a process.

## Consequences

- An upgrade test starts about 40% fewer git processes; the whole TypeScript suite still passes unchanged on Linux, macOS
  and Windows, which with the tests below is the evidence that no command reads a stale answer.
- A new read-only subcommand is remembered only once `gitRead` names it; a new way of starting a program must move the
  generation (in `core/os/process.ts`, or around the call in `core/exec.ts`), or a read after it could be stale. A direct
  write into `.git` by Jig (it makes none today) would have to move it too.
- **Accepted risk: this process is taken for the only writer between two of its own steps.** Refs and configuration are
  shared by every worktree of a clone, and another Jig run or the person's own git can move a branch or change a setting
  while this run is between two reads with nothing started and no wait between them. Before, that window was the time
  between two processes; now it is the time between two generation moves — milliseconds of the run's own computing, since
  every program it starts and every wait moves it. A command that must see another process's write asks after a wait or
  a program, as it already had to.
- `test/exec-memo.test.ts` pins what counts as a read and a look, that a write, another program, a wait and a different
  environment each make an answer stale, that a failure to start is not remembered, and that the in-process blob hash is
  git's for SHA-1 and SHA-256.
- Two runs in one process (the tests) share the generation: one can only make the other forget more than it needs to.
- The forge's reads (`gh`, `glab`) are remembered too and move no generation since
  adr-20261216-a-run-remembers-the-forges-answers-to-reads; its other calls still move it.

## Amendment (2026-12-16): a throwaway index, the list of worktrees, and git processes side by side

Measured in two projects with 29 and 22 worktrees (task status-git-speed): `jig status --json` started 185 and 300 git
processes strictly one after another and took 6 to 7 and about 10 s; Jig UI reads a project under a 30 s limit with
several reads at once and gave up. Most repeats were answers this decision remembers, forgotten because of the run's own steps; the rest
was independent work done one piece after another.

- **A throwaway index moves nothing.** A git call whose caller says it writes only the index its `env` names in
  `GIT_INDEX_FILE` (`ExecOpts.throwawayIndex`, set only by `reviewTrees`) and that is `add`, `read-tree` without `-u` or
  `-m`, `rm --cached`, `update-index` or `write-tree` counts as a look (`gitThrowaway`): it adds objects and writes its own
  temporary file, never a ref, a configuration, a file of the tree or a checkout's index. Without the caller's word, or
  without the variable, the same commands move the generation as before. `var` and `patch-id` are looks too.
- **`worktree list` is a read.** The list — each worktree's path, HEAD, branch, `locked` and `prunable` — changes through a
  git command, which moves the generation, or through a directory this process removes, which moves it too
  (`core/os/files.ts`). Another process adding or removing a worktree, or committing in one, between two steps of a run is
  the accepted risk below, widened to the list.
- **What `hash-object --stdin` answers is worked out in the process** for any bytes (`stdinHash`, `core/git/hash.ts`), as
  the section's hash already was: the receipt's and the design's hashes start no process.
- **A run starts at most `gitParallelism()` git processes at once**: the cores, no more than 8, at least 1. `runExec`
  queues the rest in the order asked; a place is taken when a process is about to start and given back when it ends. A git
  call handed the terminal or given a time limit never waits (its limit would run while it queued), and no other program
  is held. An answer asked twice at once is one process. A call that may write moves the generation when it is asked,
  before it waits for its place, and again when it ends. Work that is independent per task or per document runs side by
  side through `inOrder`, which waits for every item and answers in the items' order, failing with the first item's error
  as a loop would have: the live tasks of `jig status`, its page and `--json`, the items of `status --json`, `jig task
  list` and `task list --json`, the upgrade branches of the forge cache, and the knowledge documents origin already decided
  (`landedPaths`). Within one task the questions keep their order: the receipt's throwaway index starts from a copy of the
  worktree's own index, which that worktree's `status` may refresh. The work handed to `inOrder` only reads — reads, looks,
  a throwaway index — and writes no file another item reads: a write in one item would race the others' reads.
- **`runFact` holds facts of the project too, when they come from refs and commits alone**: the staging walk
  (`stagingWalk`) and the commits a set of tips reaches past a base (`commitsOf`) are worked out once per run while the
  generation stands, the walk handed to each caller as a copy of its own. A fact that reads the working tree is still
  asked every time. `runFact` keeps the work from its start, so a fact asked twice at once is worked out once.

Consequences: measured back to back on the same machine, `jig status --json` in the two projects starts 133 instead of 186
and 283 instead of 376 git processes and takes 2.4 instead of 4.5 and 4.0 instead of 10.6 s; the plain report 2.0 instead
of 4.0 and 2.6 instead of 8.5 s (the task's verification, AC-01). The output is the same, byte for byte:
answers are put together in the order of the tasks, never of their finishing. `test/exec-memo.test.ts` pins the throwaway
index, the list of worktrees, the looks, the in-process hash, the limit and `inOrder`; `test/status-git-calls.test.ts` pins
that no read is asked twice in one `status`, that tasks keep their order and counts whichever finishes first, that side by
side and one at a time print the same bytes, that no throwaway index is left behind, and that the staging walk runs once.
