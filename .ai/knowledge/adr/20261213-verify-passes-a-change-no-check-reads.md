---
id: adr-20261213-verify-passes-a-change-no-check-reads
type: adr
status: accepted
date: 2026-12-13
domains:
  - verify
  - profiles
paths:
  - "next/ts/src/core/verify/**"
  - "skills/jig-verify/**"
summary: Why a flag-less jig verify, under local and ci, passes in one line when two explain plans show every check skipped only by the change's scope, and why knowledge markdown stops being data for the carry.
---
# A flag-less `jig verify` passes a change no check reads in one line, without a full run

## Context

In a PHP project that keeps `verify.full_run: local`, a T0 task whose only change was a knowledge
document ran the whole PHP suite: under `local` a plain `jig verify` never narrows, and the
`jig-verify` skill accepts neither `--files` nor `--changed` as evidence. The carry of
adr-20261208-verify-carries-a-green-run-over-docs-and-comments does not help there: it needs a green
run recorded in the same checkout, which a new task in a fresh worktree does not have, and it treated
`.ai/knowledge/**` as data in every project, though only this repository has a test that reads it.

The facts that shaped the answer:

- Every stock profile already decides per path, for narrowed runs (ADR-0013, ADR-0041), and every one
  but the fallback declares `scope: [changed, map, explain]`. Their rules and the project maps already
  say "no check" for documentation and `.ai/`.
- The `--explain` plan (adr-20260925-verify-explain-plans) says, check by check, what a run would do,
  without starting a tool.
- A plan's skip reasons are not marked: `no changed .php files` (the scope) and `not found in
  vendor/bin` (no tool) read alike, and a project's own `verify.sh` writes reasons of its own.
- Under `ci` a narrowed plan turns a change that needs the full set into `skip (scope: …, full set
  left to CI)`: read as "skipped by the scope", a change to shared code would look inert.

## Decision

- **A flag-less `jig verify`** — no `--full`, `--files`, `--changed`, `--base`, `--profile`,
  `--explain` or `--list`, and `CI` empty — under `local` and under `ci` alike, first asks whether any
  check reads the change. `--rerun` does not change that; it concerns the carry's record. The question
  is asked after the carry and before the run takes the clone, so an inert change waits for no run.
- **The change** is what differs from the base of the task in this checkout (`git.base_branch`
  without one), measured as a narrowed run measures it (ADR-0041 and its amendment of 2026-11-11):
  committed on the branch, staged, unstaged, untracked. A rename is both its paths (`git diff
  --no-renames`), for narrowed runs too: the path a file left may need checks the path it reached
  does not, and with git's rename detection only the new one was listed. No merge base, or no changed path, is a full
  run as before: the working tree alone would miss what was committed, and a plan of an empty change
  skips everything.
- **What can never be inert**: `.ai/config.yaml`, anything under `.ai/profiles/` and the project maps
  under `.ai/verify/`. No check reads them, but they decide what a run checks.
- **Who can prove it**: every profile the run would start must declare `changed` and `explain`, else
  the run is a full one. A pure layer runs in its bases; a fallback (`verifies: nothing`) takes no part.
- **The proof is two plans** of the same profiles, kept in memory and never printed: one narrowed to
  the change, with the same project maps a narrowed run hands over, and one not narrowed. Both are
  planned with the full set run locally, whatever `verify.full_run` says, so a full set is a `full`
  line and never a skip left to CI. The change is inert when the narrowed plan's exit is 0 and so is
  the full plan's, no narrowed line is `full`, `filtered` or `conditional`, no skip says `full set
  left to`, every narrowed check is in the full plan, and at least one check the full plan would start
  is skipped by the narrowed one. A check skipped in both (no tool, covered by another profile,
  dropped by a layer) is neutral: a full run would not start it either. When every check is skipped in
  both, the run is a full one and says itself that nothing was checked.
- **An inert change passes in one line**, exit 0, with no mode header:
  `verify: no check reads what changed since <ref>@<sha> (base of task <id>): <paths> (jig verify --full runs the checks)`.
  It writes no record of a green run and removes none: no check ran, and nothing was red.
- **Knowledge stops being data for the carry.** `.ai/knowledge/` leaves the carry's list of places
  where markdown is data; like any other markdown, it runs the checks only where a project map names a
  test for it. This repository's `shell.map` names `repo-knowledge::` for `.ai/knowledge/**`, so here
  nothing changes. The other places stay data.
- **Evidence** (`jig-verify`): the one-line pass is the task's verification, as the narrowed report
  is under `ci`; CI on the pull request still runs what the project runs there.

This refines adr-20260925-verify-explain-plans: a plan is still never a check's verdict, but a pair
of plans may now decide that no check needs to run, and that decision is the run's result. It refines
ADR-0041 — a flag-less run under `local` is no longer always the full set, and under
`ci` an inert change is one line instead of a narrowed run whose every check skips — and
adr-20261208-verify-carries-a-green-run-over-docs-and-comments, whose list of data places loses
`.ai/knowledge/`. Bash is deleted (adr-20261211-the-bash-jig-is-deleted); there is nothing to keep in
step with 0.51.2, which never passes a run without its checks.

## Alternatives

- **Read the skip's reason** (normalise every plan's scope skips to `skip (scope: …)`). Rejected: it
  changes the `--explain` text of every profile and seventeen test files, and a project's own
  `verify.sh` would have to learn the convention before it could prove anything; comparing two plans
  needs only the explain protocol.
- **Skip by extension** (a change of `.md` files only passes). Rejected for the reason the carry gave:
  tests read skills, templates and pages, and the profiles and maps already hold those claims.
- **Accept `--changed` or `--files` as the evidence under `local`.** Rejected: an agent would choose
  the narrowing itself, and a change to code would be verified by whatever it named.
- **Plan under the project's `verify.full_run`.** Rejected: under `ci` a change to shared code plans
  as a skip left to CI, which would read as inert.

## Consequences

- A docs or knowledge task in a project whose profiles all narrow and explain costs two plans instead
  of the full suite; the line names what it passed.
- Every other flag-less run pays for the two plans first. A module's plan runs in process and asks
  `command -v` and `git ls-files`; a project's `verify.sh` is started twice in explain mode.
- The verdict is only as good as each profile's plan: a plan that says less than its run (a project
  profile whose explain skips a check its run starts) can pass a change it should have checked, as it
  already misleads `--explain`. CI on the pull request is the backstop.
- A test that reads a file its profile calls documentation, and that no map names, is missed here as
  in a narrowed run and in the carry: the map is where such a claim belongs.
- In this repository nothing changes for knowledge (the map names its test); `docs/**` mapped to `-`
  now passes in one line where it used to start the narrowed run's skips.
