---
id: adr-20261210-ports-are-held-by-their-own-tests-not-by-replays
type: adr
status: accepted
date: 2026-12-10
domains: []
paths:
  - "next/ts/test/**"
  - tests/next-ts.t.sh
summary: Why a TypeScript port is proven by its own tests in next/ts/test and the hooks' shell scenes, no longer by replaying bash recordings, since the parity check was retired.
supersedes: adr-20261127-ports-are-checked-by-replaying-recordings-in-place
---
# A port is held by its own tests in next/ts/test, no longer by replaying the bash recordings on it

## Context

`adr-20261127-ports-are-checked-by-replaying-recordings-in-place` held each TypeScript port to the bash Jig by replaying
every recorded call of the bash tests on it, with a committed list of intended differences. The parity check is retired
after its last full run (`adr-20261210-parity-is-retired-after-its-last-run`, which says why and what it leaves).

## Decision

A change to the port is proven by `next/ts/test` (run by `tests/next-ts.t.sh`) and by the shell scenes of the hooks
that start it (`tests/notify-hook-ts.t.sh`, `tests/session-hooks-ts.t.sh`). There is no replay and no
intended-differences list; the differences a user can meet between the port and the bash fallback are listed in
`adr-20261210-parity-is-retired-after-its-last-run`. A behaviour the replay alone held gets a TypeScript test when it is next changed, or in the task that moves the
bash tests (spec stack-migration, `bash-tests-to-ts`).

## Alternatives

Keeping the replay against committed recordings: rejected in `adr-20261210-parity-is-retired-after-its-last-run`.

## Consequences

A port's regression in a scene only the replay covered is no longer caught until that scene has a TypeScript test.
