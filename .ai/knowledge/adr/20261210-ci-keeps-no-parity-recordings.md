---
id: adr-20261210-ci-keeps-no-parity-recordings
type: adr
status: accepted
date: 2026-12-10
domains: []
paths:
  - .github/workflows/ci.yml
summary: "Why the CI test jobs restore and save no parity recordings cache any more: the parity check that read them was retired."
supersedes: adr-20261130-parity-recordings-are-kept-per-machine-by-a-key
---
# CI keeps no parity recordings: the cache of the test jobs is removed with the parity check

## Context

`adr-20261130-parity-recordings-are-kept-per-machine-by-a-key` kept the recordings in the checkout's gitignored
`tests/parity/recordings`, under a key over the bash sources, OS, temporary root and test list, and had the Linux,
macOS and Windows test jobs restore and save them through `actions/cache`. The parity check is retired after its last
full run (`adr-20261210-parity-is-retired-after-its-last-run`).

## Decision

The test jobs of `.github/workflows/ci.yml` restore and save no cache of recordings, `tests/lib/parity-cache.sh` is
gone. Nothing writes `tests/parity/recordings` any more; it stays gitignored until `delete-bash` for the copies
left in existing clones (adr-20261210-parity-is-retired-after-its-last-run).

## Alternatives

None: with no replay there is nothing to keep.

## Consequences

A test job depends on nothing a previous run left; the caches already saved expire on GitHub's own schedule.
