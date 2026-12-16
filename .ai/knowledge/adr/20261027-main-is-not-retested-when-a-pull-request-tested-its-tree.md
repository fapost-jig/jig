---
id: adr-20261027-main-is-not-retested-when-a-pull-request-tested-its-tree
type: adr
status: accepted
date: 2026-10-27
domains: []
paths:
  - .github/workflows/ci.yml
  - .github/scripts/ci-reuse.sh
  - .github/scripts/ci-ok.sh
  - .github/scripts/ci-nightly-tested.sh
  - .github/scripts/ci-outputs.sh
summary: Why a push to main skips the suite when a green pull-request run already tested its tree with everything the push needs (the whole suite, or a selected plan holding every filter of the push), how that tree is proved without the merge ref, and the risk left.
reviewed_at: 2026-12-16
---
# A push to main is not tested again when a full pull-request run already tested its tree

## Context

A release used to cost four runs of the whole suite, about 25 minutes each: the last task's pull
request, its merge into `main`, a separate release pull request, and that one's merge. Two of the
four tested a tree that had just been tested. The release tag waits for `main`'s run (ADR-0034),
so the person releasing waited for all four.

Since `release-pr-runs-full-ci`, a pull request that changes `JIG_VERSION` always runs every
platform, Windows Git Bash shares included, and is refused while `main` is red. Its run is
therefore already the full test of the release — of the merge GitHub would make, not of the
branch alone, since a pull request's run checks out `refs/pull/N/merge`.

Two facts about GitHub decide how that tree can be known afterwards. A pull-request run's
`head_sha` (and `head_commit.tree_id`) is the head of the branch, not the merge it tested. And
`refs/pull/N/merge` is gone once the pull request merges. Neither the API nor the repository says,
after the fact, which tree a pull-request run tested.

## Decision

- **A push to `main` whose scope is full skips the suite when a pull request's run already tested
  its tree on every platform.** The `scope` job publishes `reuse`; `test`, `test-windows` and
  `smoke-windows` skip when it is true, and `release` runs as before — a skipped job is neither a
  failure nor a cancellation — and tags. The rules are `.github/scripts/ci-reuse.sh`, which has
  tests (`tests/ci-reuse.t.sh`, with a stub `gh`).
- **The tree is proved by ancestry, not read from the merge ref.** The run of a pull request with
  head `P` tested GitHub's merge of `P` into `main`'s tip at the time, `B`. `main` only moves
  forward (its branch rule refuses a non-fast-forward push) and the run came before the push, so
  `B` is the push's `before` commit or an ancestor of it. When `before` is an ancestor of `P`, so
  is `B`, the merge GitHub tested has `P`'s own tree, and when that is the tree of the pushed
  `HEAD`, the run tested exactly what `main` now holds. In plain words: the pull request was up to
  date with `main` when it merged.
- **"Full" is read from the run's jobs**: `knowledge` skipped (the scope was full), every other
  job but `release` and `epic-pr` succeeded, and at least one `windows-latest (Git Bash)` share
  passed. A narrow run, or one that skipped Windows, tested less than `main` releases.
  The run is one of the pull request GitHub records as having made the push — base `main`,
  merge commit equal to the pushed `HEAD` (`commits/<HEAD>/pulls`) — found by that pull request's
  head commit; the first successful one that qualifies wins. A direct push never reuses.
- **"Full" counts every job a pull request into `main` runs.** The jobs it always skips — `release`,
  `epic-pr`, `red-main` — are listed in `ci-reuse.sh` (`CR_PR_SKIPS`), and `tests/ci-reuse.t.sh`
  requires every job of `ci.yml` to be in that list or in the list of jobs a full pull-request run
  runs: an unlisted job would make every run look partial and switch reuse off silently, which is
  what `red-main` did to the first version of this script.
- **Anything else tests everything**: a push no pull request made, `main` moved on after the
  branch last merged it, no run
  qualifies, `before` is missing or unknown, or GitHub does not answer. The nightly run, a manual
  run and a push to an epic branch never reuse.
- **`ci-ok` keeps its second copy.** `ci-ok.sh` reads `reuse` and expects the three suite jobs to
  skip when it is true, and refuses a `reuse` on anything but a full push: a `true` there would
  skip a suite nobody tested.
- **The version is raised in the pull request of a release's last task.** A separate release pull
  request is the exception (a release with nothing left to change but the version). That pull
  request is full by rule, and when its branch is up to date with `main`, the release costs one run
  of the suite.

## Alternatives

- **GitHub's merge queue.** It tests the exact commit that lands, so `main` would need no run of
  its own at all, and it also keeps two merges from testing stale trees. Rejected for now: it
  changes how every pull request merges, `jig task ship` merges with `gh pr merge` and would have to
  enqueue instead and wait for a second, queue-side run, and the queue needs a `merge_group`
  trigger and a branch-rule change outside the repository's review. It adds a run per merge to
  save one; here the pull request's run is already the merge's test whenever the branch is current.
- **Test everything on `main`, as before.** Safe and simple, and it is what a stale branch still
  gets. Rejected as the default because it doubles the wait for every release whose tree has just
  been tested, and the wait is the reason releases were batched and delayed.
- **Record the tested tree in the pull request's run** — a job name built from a `scope` output,
  or an artifact — and compare it on `main`. It would also cover a pull request that was not up to
  date but merged cleanly. Rejected: it couples the decision to job naming or artifact retention,
  and nothing in the repository can test that GitHub renders such a name; the ancestry argument
  needs only git and the runs list.
- **Require branches to be up to date before merging** (strict status checks). It would make every
  merge reusable, and costs every other pull request a re-run after each merge into `main`. Not
  chosen; a stale branch simply gets the full run on `main`.

## Consequences

- A release merged from an up-to-date pull request is tagged minutes after the merge instead of
  about 25 minutes later. The `jig-release` finish merges the default branch into the epic before
  its final pull request; a task's branch is current when nothing merged into `main` since it was
  cut or since it last merged `main` in. `jig task ship` does not update a branch, so a release
  pull request whose base moved gets the full run on `main` unless its author merges `main` in
  (and lets that run finish) before merging.
- **Residual risk.** `main`'s tag rests on the pull request's run, not on a run of `main` itself:
  - a fault that only shows on the push event — a step that runs only on `main`, a secret or token
    scope a pull request does not have — is not exercised before the tag. Today no test step
    differs between the two events; a change that adds one must reckon with this ADR;
  - a flaky test that passed in the pull request is not given a second chance to fail before the
    tag; the nightly run still tests the whole suite on `main` every day;
  - the runner images may have changed between the two runs; the nightly run catches that too;
  - a run does not say which pull request it served once that pull request merged
    (`pull_requests` is empty), so runs are matched by the head commit. A green full run of the
    same commit for a second pull request into an epic — one branch proposed into `main` and into
    an epic at once — would count although it tested a merge onto the epic. Nothing in Jig's
    workflow opens such a pair;
  - the argument assumes `main` never moves backwards. A force push to `main` (refused by the
    branch rule today) would break it; so would a GitHub test merge that differs from the merge
    button's result, which for the same inputs it does not.
- `red-main.sh` treats a reusing run as full: it closes the `red-main` issue when green, since the
  tree it names passed every platform.
- `ci-scope.sh` measures the next push from the last successful run on `main`; a reusing run is
  one, and its tree was fully tested, so nothing falls between two runs.
- The name prefix of the Windows shares is copied into `ci-reuse.sh`; `tests/ci-reuse.t.sh` holds
  it to `ci.yml`. A rename that slipped past would only make `main` test everything.

> **Amendment (2026-11-10).** A pull request's run counts only when it ran the whole suite: test shares are named `… (all)` or `… (selected)`, and `ci-reuse.sh` refuses a run with any share not ending in `(all)` (adr-20261110-a-pull-request-runs-the-tests-its-change-reaches).

> **Amendment (2026-11-18): a tree is tested once per test set.** Two rules, one idea: a suite that already ran green on this tree does not run on it again.
>
> - *A run of selected tests is reused too.* A push to `main` whose scope is `selected` is skipped when the merged pull request's run tested the same tree (same checks as above) and either ran the whole suite on every share, or ran selected tests on every share and its `plan` artifact holds every filter of the push. `ci-reuse.sh <before> [<suite> <filters-file>]` takes the push's suite and filters from `scope`. A run's shares are of one kind, `(all)` or `(selected)`, never a mix. The push's selection is measured from the last green run on `main`, not from the pull request, so it can be wider; hence the filters are compared, not assumed. A missing or unreadable artifact (kept seven days), a missing filter and an empty filter list each mean the run does not count: unmeasurable is never a reason to skip. A push whose scope is `all` still reuses only a run of the whole suite. Such a push never releases (`release` asks for `suite == all`) and never closes `red-main` (a selected run is not green for the whole suite).
> - *The nightly run is light on a tree already tested.* `ci-nightly-tested.sh` prints `tested` when the newest finished run of `ci` on `main` (a push or the nightly one; cancelled and skipped runs are looked past, a manual dispatch is not counted) succeeded and the newest successful `schedule` run's head commit has the tree of `HEAD`. `scope` then makes the nightly `light` (the knowledge check only); any other answer, an API that does not answer included, keeps it `full`. A manual dispatch stays full. A light nightly is green with no `report-*` artifacts, so the plan step takes durations from the newest of the last ten successful nightly runs that has reports, and `release` (whole suite only) and `red-main` (a light green leaves the issue open) stay as they were. The chain holds because a light nightly exists only on a tree an earlier nightly tested whole.
>
> Residual risk: the nightly no longer repeats a suite on an unchanged tree, so a flaky test or a changed runner image is found on the next tree that moves, not the next night; the whole suite still runs on every tree that reaches `main` through a push that needs it, and before every release. Reverting is one line in each script (ci-reuse: refuse `(selected)`; scope: drop the nightly question).

> **Amendment (2026-11-19): the nightly is light only while no `red-main` issue is open.** A green push run may have run only selected tests, or been light, so it says nothing about what broke `main`, and the `red-main` issue is closed only by a green run of the whole suite. Without this rule a revert to a tree an earlier nightly tested, followed by a green selected push, passed both conditions: the nightly went light every night and the issue stayed open until `main` moved. Now the nightly asks for open `red-main` issues and runs everything while one is open; an unreadable query keeps it full, as every unmeasurable answer does.

> **Amendment (2026-11-18): a pull request that was behind `main` narrows instead of retesting everything.** When no run tested the pushed tree exactly, `ci-reuse.sh` may answer `narrow <commit>`: a whole-suite pull-request run recorded the merge it tested (`tested` in its `plan` artifact), the record is reproduced by `git merge-tree`, and `main` then tests only what differs from that tree. `scope` outputs `whole` and `release` reads it in place of `suite == all` (adr-20261118-main-tests-what-changed-since-a-full-pull-request-run).

> **Amendment (2026-11-25): inert while no pull request runs Windows.** Since the 2026-11-25
> amendments of adr-20260924-windows-runs-on-a-pull-request-that-touches-platform-behaviour and
> adr-20261110-a-pull-request-runs-the-tests-its-change-reaches, a pull request runs no Windows
> shards and a full-scope one runs Linux alone. `ci-reuse.sh` counts a run only when it passed a
> Linux, a macOS and a Windows share, so it always answers `test`: every push to `main` tests what
> its own scope says, on every platform, and the tag waits for that run. The mechanism is kept, not
> removed, for the day a pull request runs every platform again.

> **Amendment (2026-12-16): live again for a release.** The 2026-11-25 amendment made this rule inert because no
> pull request ran Windows. A pull request that changes `JIG_VERSION` now runs the bash suite on Linux, macOS and
> Windows, so the push to `main` that merges a release reuses or narrows from its run; every other pull request
> still gives `main` nothing to reuse. See adr-20261216-a-release-pull-request-runs-every-platform.

> **Amendment (2026-12-16): the run must hold the TypeScript suite on every platform.** A pull request that is not a
> release runs `ts` on Linux alone (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, amendment "a pull
> request runs `ts` on Linux alone"), and a reused run skips `ts` on `main`. So `ci-reuse.sh` counts a pull request's
> run only when, besides the bash shares above, it passed a `ts` share on Linux, macOS and Windows (`CR_TS_PREFIX`,
> `tests/ci-reuse.t.sh`); only a release pull request has them.
