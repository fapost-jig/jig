---
id: adr-20261208-verify-carries-a-green-run-over-docs-and-comments
type: adr
status: accepted
date: 2026-12-08
domains: []
paths:
  - "next/ts/src/core/verify/**"
summary: Why jig verify (TypeScript port) carries its last green run, recorded per checkout as a working-state tree and a key, when only markdown no test reads or whole comment lines in .ts/.sh changed; --rerun forces the checks.
---
# `jig verify` carries its last green run over a change of markdown and comment lines

## Context

A task's verify runs the project's checks again after every edit, and the last edits of a task are
often prose: a knowledge document, a docs page, a comment above a function after a review. In this
repository a narrowed run still takes minutes to hours (shell.map pulls broad parity suites in through
shared files), so a typo fixed in a comment cost a full rerun that could not change its verdict. The
owner decided on 2026-12-07 that a change which cannot break code needs no rerun, conservative at first:
markdown, and whole comment lines in `.ts` and `.sh`; message strings in code still run the checks.
Until now `jig verify` recorded nothing about a run that passed — the only record was the busy record of
a run in progress (`.ai/runtime/verify/busy/run`) — so there was nothing to carry.

## Decision

- **A green run is recorded per checkout**, in `.ai/runtime/verify/green` (TypeScript port only,
  `core/verify/carry.ts`): the git tree of the working state the run checked — tracked and untracked
  files that are not ignored, taken in a copy of the index before any check starts, `.ai/runtime` left
  out — the time, and a key. Only a real pass writes it: exit 0 with at least one pass, no fail and
  nothing incomplete. A plan (`--explain`), a run of named files (`--files`) and a run under `CI` neither
  write nor read it. Any other finished run that did not pass removes it, so a red run is never skipped
  over by an older green one.
- **The key is what the verdict depended on outside the tree**: the arguments, the resolved profiles,
  the base of a narrowed run, where the checks ran, the jig version, `.ai/config.local.yaml`, and the
  content of each installed profile's files (a link-mode profile is a link out of the tree). A record
  whose key differs is not carried.
- **A run carries the record** when every path that differs between the recorded tree and the current
  one cannot break code:
  - markdown (`.md`, `.mdx`) added, changed, deleted, or renamed markdown to markdown — unless a project
    map (`.ai/verify/*.map`, ADR-0041) names a test or `ALL` for it, or it lies where markdown is data:
    `.ai/knowledge/`, `.ai/verify/`, `.ai/templates/`, `.ai/profiles/`, or under a directory named
    `tests`, `test`, `fixtures`, `schemas`, `templates`, `skills` or `profiles`;
  - a `.ts` or `.sh` file, its mode kept, whose lines outside comments are the same before and after:
    blank lines and whole comment lines are left out, by a scan that knows strings, here documents,
    template literals and regular expressions. A shebang, a `# shellcheck` directive, a TypeScript
    directive (`@ts-`, `/// <`, lint and coverage pragmas, `__PURE__`, legal comments) and a comment at
    the end of a code line are code. A file the scan cannot close is code.
  Everything else runs the checks: added, deleted or renamed source files, a mode change, any other
  extension, configuration, tests' code, `intended.tsv`, the maps themselves.
- **A carried run says so in one line** naming the paths and exits 0:
  `verify: carried the green run of <time>: since then only docs and comment lines changed: <paths>
  (jig verify --rerun runs the checks)` — or `nothing changed since` when the tree is the same (a commit
  of what was verified). `jig verify --rerun` runs the checks whatever the record says.
- **The project map is the authority on markdown a test reads.** Where a test reads a page, its map line
  names the test; this repository's shell.map gained `.ai/knowledge/**` (repo-knowledge) and
  `docs/configuration.mdx` (config-readers), which it had missed for narrowed runs too.
- **Bash is not changed.** The bash jig of 0.51.2 never carries; the parity replays rebuild each call
  from a bash recording, so they never meet a record, and the record a green TypeScript run leaves is
  an intended difference in tests/parity/intended.tsv.

## Alternatives

- **Carry by file extension alone** (every `.md` skips). Rejected: in this repository skills, templates,
  knowledge and two docs pages are read by tests; the map already holds those claims.
- **Diff the commit of the last run** (record `HEAD`). Rejected: a verify runs over uncommitted work,
  and a commit after it would then look like a change. A tree of the working state compares contents.
- **Keep the record in the git directory** (per worktree, outside the work tree). Equal on safety; Jig's
  runtime state lives under `.ai/runtime`, where the busy record already is.
- **A full parser for TypeScript and shell.** Rejected as too much for the gain: the scan bails to
  "code" wherever it is unsure, which costs a rerun, never a wrong carry it can see.

## Consequences

- A docs or comment fix after a green verify costs a second, not a rerun; the line says what was carried.
- A comment is not always inert: a test may read a source as text (tests/writes.t.sh greps
  scripts/lib/writes.sh, comments included). That residual risk is accepted; CI runs the checks on every
  pull request regardless of the carry, and the epic's full run is the backstop.
- Files git ignores are outside the tree and outside the key, apart from `.ai/config.local.yaml`: an
  edited `.env`, a changed `node_modules/` or `vendor/` under an unchanged lockfile, is not seen, and the
  run is carried. Keying them would end the carry for most stacks, whose test runs rewrite ignored caches
  (`.phpunit.result.cache`, coverage) on every run. Accepted: after changing such a file, run
  `jig verify --rerun`; CI, which starts from a clean checkout, never carries.
- The record is a file no bash release reads. It lives in `.ai/runtime/`, which git ignores and nothing
  migrates: a rollback to bash leaves it unread and harmless, so the rule that 1.0 writes only what every
  bash release reads (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language) is
  read as covering state and configuration, not runtime caches.
- Only TypeScript runs write, read and remove the record: a red run of the bash jig in the same checkout
  leaves a TypeScript green record in place, so "a red run is never skipped over" holds among
  TypeScript runs.
- A new place where a test reads markdown must be named in the project map, or the carry (and a narrowed
  run) will not see it.
- Each run writes the blobs of untracked and modified files into the object store (as `git stash
  create` would); they are unreachable and git's gc prunes them. A record whose tree was pruned is not
  carried.

> **Amendment (2026-12-13): knowledge is not data.** `.ai/knowledge/` leaves the list of places where
> markdown is data: a knowledge document runs the checks only where a project map names a test for it,
> as this repository's `shell.map` does (`repo-knowledge::`). A change no check reads now also passes
> without a green record, in one line, when the profiles' plans prove it
> (adr-20261213-verify-passes-a-change-no-check-reads).
