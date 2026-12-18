---
id: adr-20261210-parity-is-retired-after-its-last-run
type: adr
status: accepted
date: 2026-12-10
domains: []
paths:
  - tests/run.sh
  - .github/scripts/ci-run-tests.sh
  - .github/scripts/ci-matrix.sh
  - .github/scripts/ci-epic-tests.sh
summary: "Why the parity check was retired after its last full run (Linux run 48510712683): recorder, replays, recordings and their CI cache removed, the port held by its own tests, and the intended differences between the port and the bash fallback that remain."
supersedes: adr-20261126-bash-tests-are-recorded-for-parity
reviewed_at: 2026-12-18
---
# The parity check is retired after its last run: the recorder, the replays, the recordings and their cache go, and the port is held by its own tests

## Context

Every `jig` command was ported to TypeScript under `next/ts` and proven equal to the bash Jig by replaying the bash
tests' recordings on the port (`adr-20261126-bash-tests-are-recorded-for-parity`,
`adr-20261127-ports-are-checked-by-replaying-recordings-in-place`,
`adr-20261130-parity-recordings-are-kept-per-machine-by-a-key`). The port is now Jig and bash its fallback
(`adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback`), whose ordered parts put this retirement after a last
full run on every operating system. It ran in full on Linux alone: run 48510712683 replayed every share, 316 of 317
tests green and the 317th a broken-pipe race of bash's own, since an intended entry. Windows replays were switched off
in CI by the owner on 2026-12-10 (task windows-port-parity), in the owner's words «давай виндовс отключаем. прогоним тесты виндовс уже на тс» ("let us switch Windows off; we will run the Windows tests on the TypeScript port"),
which amends Decision 5 for Windows: under Git Bash a share took about half an hour. macOS
never finished one: its shares were cancelled for want of a runner (runs 48400361362 and 48510712683). The
amendment "the last parity run" of adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback records that the check
was retired on the Linux run, so a divergence of the port that only macOS or Windows shows is caught by
`next/ts/test` (its OS adapters' tests run on all three) or not at all.

The machinery costs more than it proves from here on. A change to any shared file pulled tens of replay suites into a
narrowed run (10–20 hours on a developer machine), CI carried a per-OS cache of machine-local recordings, and the bash
it compares against no longer changes on the epic.

## Decision

- **Removed:** the stack recorder (`tests/lib/recorder.sh`) and its hook in `scripts/jig-bash`, which only
  `tests/run.sh` under `JIG_RECORD` ever set; `JIG_RECORD` in `tests/run.sh`; the check (`tests/lib/parity.sh`) and its
  intended-differences lists (`tests/parity/`); the recordings' cache (`tests/lib/parity-cache.sh`,
  the restore and save steps of the CI test jobs); every replay suite
  (`tests/parity-*-ts.t.sh`, `tests/parity-ports.t.sh`, `tests/lib/parity-profile.sh`, `next/ts/tools/run-profile.ts`);
  the Windows skip of those suites in `.github/scripts/ci-run-tests.sh` and their separate estimate in
  `.github/scripts/ci-matrix.sh`; `conventions/parity.md` and `conventions/recordings.md`.
  `tests/parity/recordings` stays gitignored until `delete-bash`: the clones and worktrees that ran the check still
  hold recordings there, and untracked they would make each dirty and send `jig verify` to the whole suite; delete
  the directory by hand to reclaim the space.
- **Kept, because they serve any test:** a `<file>::` entry in `JIG_TEST_SKIP` skips a whole file, a skipped test
  weighs nothing when shares are dealt by durations, a test inherits no secret-looking variable and no outer Jig's
  `JIG_PROJECT`, and the release copy leaves out the reader agents only the port places.
- **The port is held by its own tests** (`next/ts/test`, run by `tests/next-ts.t.sh`) and by the shell scenes of the
  hooks that start it. The stock profile modules that had no test of their own besides the replay (dotnet, go, jvm,
  node, php) get one (`next/ts/test/profile-<name>.test.ts`).
- **The bash fallback is held by the bash tests that stayed** until `delete-bash`; a bash command whose tests left
  with its port is not run by any test any more. Bash does not change on the epic, and those tests passed on 0.51.2.

### Where the two engines differ on purpose

The intended-differences lists were the only catalogue of where the port and the bash fallback answer differently.
Grouped, a user can meet these:

- A failing or refused command leaves no temporary file behind in the port; bash leaked its rows, id maps and
  `mktemp` files when it died.
- A refusal is said once, in Jig's words; bash first printed its shell's diagnostics (failed redirections, `cp`, `mv`,
  a GNU Awk warning). A refused write names the file as Node reports it.
- The checkout and work records name the command that was run; bash recorded the nested `jig` processes it started
  (`task abandon`, `queue cancel`/`request`, `task pause`, `knowledge changed`) and their own records.
- A refused `task archive` raises no revision; bash's dying archive raised one. The run record's empty directory is
  removed even where `rmdir` is not on `PATH`.
- Behaviour added in 1.0 that 0.51.2 lacks: `task ship` refuses while a P2 or P3 is open and files no triage task
  (`adr-20261207-review-findings-are-decided-in-the-task`), a resolved P2 is not reopened, `--fixes` and
  `--evidence` on the receipt, the verify green record in `.ai/runtime/verify/green` and its carry, the branches key of
  `upgrade --json` (`adr-20261209-upgrade-branches-merges-the-base-into-open-branches`), and a GitHub pull request's
  merge base taken from GitHub's compare API.
- On Windows the port makes real symbolic links where Windows allows them (bash under Git Bash made junctions), and
  names a path as Node gives it.

Amended 2026-12-14 (task bash-bugs-small): the small faults kept for parity are fixed, so the engines now differ here too:

- A knowledge document whose frontmatter YAML refuses is read line by line as before, but `jig context`,
  `jig knowledge stale` and `jig knowledge paths` warn about it on stderr and `jig knowledge check` fails it; bash
  read it without a word and lost the paths of an unclosed list.
- When the `jig status` report cannot be finished, every form refuses and shows none of it, and the page stays as it
  was; bash printed the lines before the fault and drew `--html` from them.
- `jig config` knows a key only as a whole: bash took two neighbours of a key list joined by a blank for one key.
- The leading blanks of a state value are not written, and a `--reason` of blanks only is refused as empty where an
  empty one is.
- The newest-release record never overwrites or deletes a temporary file it did not make.
- A linked source whose directory link spells its target in another case is read where the file system ignores case;
  bash compared the spellings and refused it.

Amended 2026-12-11 (task bash-tests-to-ts-5): an entry said the status page was not redrawn after a ported `spec`
write; since `status` was ported the port redraws it where it exists, and a draft's write, rename and drop mark it for
the redraw as bash did, so the entry is gone.

Every other entry was noise of a replay: pids, mktemp names, mtimes and clocks, commit shas, the order of a stub's
log, a BASH_ENV probe that cannot see a Node process.

## Alternatives

- **Commit the recordings as fixtures and keep replaying them against the port alone.** Rejected: a recording holds
  the paths of the machine and temporary root it was taken on
  (`adr-20261130-parity-recordings-are-kept-per-machine-by-a-key`), and the whole replay machinery would stay.
- **Keep parity until the bash tests are moved to TypeScript.** Rejected: it would keep the hours of narrowed runs and
  the CI cache for a comparison against code that no longer changes; Windows was already off.
- **Run the 0.51.2 bash tests on bash without recording, as a fallback suite.** Rejected: a second copy of the suite
  for unchanged code; those tests passed on the 0.51.2 release.

## Consequences

- About 3000 tests of 0.51.2 (the tests in `v0.51.2:tests/*.t.sh` that are not in the live files) were proof of the
  port only through the replay. From this decision on a regression in what they covered is caught only by
  `next/ts/test`. The `task` subcommands `gate`, `signoff`, `bootstrap`, `promote`, `waive`, `request-review` and
  `merge-pr` have no TypeScript test of their own; moving those scenes to TypeScript tests, or writing each off with
  its reason, belongs to the task that moves the bash tests (spec stack-migration, `bash-tests-to-ts`).
- A narrowed run of a change to the port runs `next-ts::` and the hooks' scenes, not tens of replay suites, and CI
  keeps no recordings cache.
- `.ai/verify/shell.map` maps no path to a replay suite; a bash library whose tests all left with its port has no line
  and is decided by the shell profile's built-in rule.

## Amendment (2026-12-17): an open P2 or P3 no longer refuses a ship

Under adr-20261217-only-p0-and-p1-block-a-ship the difference listed above for findings is now this: `task ship` does
not refuse an open P2 or P3; it defers each one and names every deferred finding in the commit and the pull request.
