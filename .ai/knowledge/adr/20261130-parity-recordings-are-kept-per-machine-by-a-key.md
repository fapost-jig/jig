---
id: adr-20261130-parity-recordings-are-kept-per-machine-by-a-key
type: adr
status: accepted
date: 2026-11-30
domains: []
paths:
  - tests/lib/parity-cache.sh
  - tests/parity-context-ts.t.sh
  - .github/workflows/ci.yml
summary: "Why parity recordings are kept in the checkout's gitignored tests/parity/recordings by a key over the bash sources, OS, temp root and test list, carried by CI's cache, and not committed: they hold machine paths."
reviewed_at: 2026-12-07
---
# Parity recordings are kept on each machine, keyed by a hash of the bash sources they ran, and CI carries them between runs in its cache

## Context

A parity test (`tests/parity-context-ts.t.sh`, the library `tests/lib/parity.sh`) recorded the bash
tests of a command anew on every run, then replayed the recorded calls on the port. Bash does not
change on the epic, so the recording was the same each time and cost the most: about 150 s and 12 MB
(2,100 files) per share of `context` on macOS, and on the Windows shards a run spent over 40 minutes
and was cancelled (run 46193529184), after which the Windows shards skipped the recording shares
(PR #691). The owner decided on 2026-11-29 (spec `stack-migration`, Decisions) that recordings are
kept, keyed by a hash of the bash sources they ran and of the recorder, and recorded anew only when
the key changes. `adr-20261126-bash-tests-are-recorded-for-parity` and
`adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language` left open where the
recordings live and how large they are.

A recording belongs to the machine that made it. Its environment and trees hold absolute paths of
that machine — `HOME` and every tree under the run's temporary directory — and a replay rebuilds the
world on those very paths under `env -i` plus the recorded environment
(`adr-20261127-ports-are-checked-by-replaying-recordings-in-place`). A recording made on macOS cannot
be replayed on Linux or Windows, nor in general on another person's machine.

## Decision

- **Recordings live in the checkout, in the gitignored `tests/parity/recordings/`**, one entry per
  share: `<name>/<key>/`, a `jig-recording 2` directory plus a file `key` written last. A directory
  without its `key` is not a recording; a new key of a share removes the old one, so a share holds
  one entry. The release copy of the framework a test run builds leaves ignored files out, so the
  cache never reaches a release or a test's world. The helpers are `tests/lib/parity-cache.sh`.
- **The key** is a hash of: the cache's schema; every file of the release copy except `next/`,
  `docs/`, `.ai/` and `.github/`, and of `tests/` only `run.sh`, `lib/assert.sh`, `lib/recorder.sh`
  and the test files the share records (so the bash `jig`, its templates, profiles, schemas and
  skills, the runner and the recorder all count); the operating system; the machine's temporary
  directory the recorded paths hang off; the environment a replay reuses (`PATH` and the versions
  of `git`, `bash` and, for a port that needs it, `node`); the locale of the recording; and the
  share's list of tests.
  A source left out of the key would let a port be compared with a stale recording without a word, so
  the list leaves out only what bash never runs.
- **A recording is kept only when it is whole and clean**: the nested run finished with no failed
  and no unfinished test. Anything else is used for that run and thrown away.
- **Each recording owns the topmost directory its replay rebuilds**: the nested run that records a
  share has a temporary directory of its own straight under the machine's (`jig-parity.<name>.*`).
  Shares recorded side by side in one test run would otherwise hang off that run's results
  directory, and their warm replays, run side by side, would make and remove it under each other.
- **A run claims a share's entries while it uses them** (a lock file per name holding its pid; a
  lock whose process is gone is stale). A run that finds the claim held does not wait: it records
  into its own directory for that run, so two runs in one checkout never replay one entry on the
  same paths. A kept entry whose replay finds its recorded paths taken — what a killed replay
  leaves — is recorded once more; any other replay error is judged as it is.
- **CI carries the directory between runs** with `actions/cache/restore` before the tests and
  `actions/cache/save` after them, per operating system only: a share's place in the matrix moves
  with the number of shares, and the entries check themselves. The saved key ends in a hash of the
  entries' `key` files, so a run that recorded nothing saves nothing; parallel shards each save
  what they hold, and the next run restores the newest. The
  cache is safe to restore: every entry is checked against a key computed from that run's own
  sources, and an entry of other sources is recorded over.
- **Size**: about 12 MB and 2,100 files per share of `context` on macOS; measured 82–84 MB and
  12,700 files for the six shares of `context` — per machine and per operating system, never in git.

## Alternatives

- **Committed under `tests/parity/recordings/`** — rejected: a recording replays only on the machine
  that made it (above), so one committed set would serve one machine; three operating systems would
  need three sets of over 80 MB for `context` alone, growing with every ported command, and every
  task branch would carry them. Committing becomes possible only once the recorder writes recordings
  free of machine paths, which is a new format.
- **A cache directory outside the checkout** (`~/.cache/…`, or the git common directory shared by
  worktrees) — rejected for now: a test's `HOME` is its own, the location would differ between a
  developer's machine and CI, and the checkout is where `next/ts/node_modules`, the other per-machine
  state of the parity tests, already lives. A fresh worktree records once.
- **Recording on every run** (as before) — rejected by the owner's decision: hours on Windows.

## Consequences

- A warm run records no bash: it replays the kept recordings. The first run on a machine, on a fresh
  worktree, or after a change of any keyed source records once.
- In CI one cache per operating system is saved by every shard that recorded, and the next run
  restores only the newest of them. When the parity shares run in one job — a dispatch with filters,
  `1/1 (selected)` — that run warms them all; when they are dealt to several shards, each run keeps
  what the shard that saved last recorded, so the cache warms over as many runs as there are shards
  holding a parity share, each of them recording only the shares still cold. Merging the shards'
  entries into one cache after the tests (a job that saves the union) is left for later.
- GitHub's cache is visible only to the branch that saved it, to `main`, and to a pull request's
  base branch: the first run of a task branch records once, and the epic's own runs keep the epic's entries. Sharing the epic's recordings
  with its task branches (an artifact of the epic's last run) is left for later.
- A new parity test of another command keeps its recordings the same way, through
  `tests/lib/parity-cache.sh`.
- On Windows the replay cannot rebuild a symbolic link (Git Bash's `ln -s` copies), so the calls of
  the two `context` tests that need one are left out of the shares there, for task `replay-gaps`.

> **Amendment (2026-11-30, task replay-gaps).** A recording is now `jig-recording 3` (a directory
> record carries whether it can be written), and on Windows the replay makes a directory link the
> way jig does (`jig_link_dir`: a junction there). That failed on windows-latest in its first run, so
> the two `context` tests that need a link are still left out of the shares there.

> **Amendment (2026-12-07, task windows-link-replay).** The failure was the order of the restore:
> `tree.before` is in path order, so a link can come before its target (`<T>/repo.worktrees/…` before
> `<T>/repo/…`), and Git Bash's `ln -s`, which copies, refused or left a copy where the junction was
> to go. The replay now makes every link last, once the world's files and directories are in it, and
> the two `context` tests are in the shares on Windows too.
