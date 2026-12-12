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
summary: Why one run of Jig remembers git's answers to ref, layout and config reads until something may have changed a repository, what moves that generation, and why tree reads are never remembered.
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
  one name, `tag --points-at`/`--list`, `remote get-url`, `config --get`/`--get-all`/`--get-regexp` — has its answer
  remembered for the rest of the run, keyed by its arguments, directory and environment. A call with input, an inherited
  terminal or a time limit is never remembered.
- An answer is good only while the generation of the outside world (`next/ts/src/core/os/generation.ts`) has not moved
  since it was asked. It moves, at the start and at the end, for every other program this process starts: a git command
  that is neither a read nor a look (`gitLooks`: `status`, `diff`, `ls-files`, `check-ignore`, `cat-file`, `show`, `log`,
  `rev-list`, `ls-remote`, `ls-tree`, `check-attr`, `hash-object` without `-w`, `worktree list`), the forge's CLI, curl, a
  gate hook, a profile's script or check tool, a project's command, another Jig, an installer; and for a directory this
  process removes or renames. A look does not move it: it changes no ref, no configuration and no file.
- `runFact` remembers a fact worked out from reads the same way. `sourceClean` uses it for a framework source outside the
  project, which the run never writes into; the project itself is asked every time.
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
  and Windows, which is the evidence that no command read a stale answer.
- A new read-only subcommand is remembered only once `gitRead` names it; a new way of starting a program must move the
  generation (in `core/os/process.ts`, or around the call in `core/exec.ts`), or a read after it could be stale. A direct
  write into `.git` by Jig (it makes none today) would have to move it too.
- Two runs in one process (the tests) share the generation: one can only make the other forget more than it needs to.
