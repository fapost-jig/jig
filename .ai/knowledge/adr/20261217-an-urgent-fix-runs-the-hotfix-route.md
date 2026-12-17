---
id: adr-20261217-an-urgent-fix-runs-the-hotfix-route
type: adr
status: accepted
date: 2026-12-17
domains:
  - task
  - skills
  - verify
paths:
  - next/ts/src/core/task/route.ts
  - next/ts/src/core/task/signoff.ts
  - next/ts/src/core/task/redfirst.ts
  - next/ts/src/core/queue/next.ts
  - skills/jig-task/SKILL.md
  - skills/jig-autopilot/SKILL.md
  - next/ts/src/core/task/epic-audit.ts
summary: "Why an urgent fix (a user's bug, a red main) runs a per-task hotfix route depth on T0-T2 only, filed as one and never switched to: no plan and no review, a named bug test seen passing instead of the red-first proof, jig verify as the project set it, CI before a merge unchanged, and a live hotfix holding the autopilot slots unless it stopped; and which earlier rules it amends."
reviewed_at: 2026-12-17
---
# An urgent fix runs the hotfix route: T0 to T2 only, a named bug test instead of a red-first proof, and CI as the full proof

## Context

The fix of issue #903 (Jig's bundle broke a project's eslint) took about five hours: a full T2 route with a plan, a plan
check, two reviewers, a red-first proof through `jig verify --files` (each such run is the whole TypeScript set in this
repository, about nine minutes), a broad local run, and four agents building at once on one machine. For an urgent fix — a
user's bug, a red `main` — most of that buys nothing: the cause is known or quickly found, the fix is narrow, and CI proves the
full set on the pull request anyway. The owner asked for a narrow route: the cause, the fix, one test that reproduces the bug,
CI — while the risk class is never silently lowered.

## Decision

1. **A third depth, per task only.** `jig task new <id> --hotfix` records `route_depth: hotfix`; `jig task set <id>
   route_depth full|lean|hotfix` changes it — but a task that has started (it has a branch) is never switched to `hotfix`:
   that would shed its review and red-first proof midway with nobody deciding it at filing, which a class lowering may do
   only with a reason (adr-20261004). Leaving the hotfix route (`route_depth full`) is always allowed. The personal
   `route.depth` stays `full|lean`: a setting of `hotfix` is invalid and reads as `full`, so no task becomes a hotfix by a
   setting. `--hotfix` with `--lean` is refused.
2. **The class is the floor.** A hotfix is T0, T1 or T2. `--hotfix` with `--class T3|T4`, `route_depth hotfix` on a T3/T4
   task and `class T3|T4` on a hotfix task are refused; leaving the hotfix route (`route_depth full`) is its own explicit
   step before the class is raised. A `route_depth: hotfix` on a T3/T4 task (a hand-edited state) reads as `full`.
3. **The route.** `routeStages(T2, "hotfix")` is `analyze, implement, verify, consolidate` — no plan, no plan check, no
   review. T0 and T1 keep their routes. `jig task route` prints a `hotfix:` line and adds the bug's test to `never trimmed`;
   `jig task artifacts` follows the same route.
4. **The gates read the hotfix route, and only it.** `routeEvidenceMissing` reads the hotfix route for a hotfix task, so a T2
   hotfix needs no review receipt at `status ready`, at `task ship` or before the merge. The epic audit reads the same
   route (`epic-audit.ts`, adr-20261216-an-epic-is-finished-only-over-reviewed-work): a T2 hotfix has no code review in its
   route, so it covers an epic's gaps, or finishes an epic with gaps, only with a review receipt. Every other depth still
   reads the class's `full` route. Blocking findings, a stale receipt when a review did run, the knowledge decision, the project's hooks
   and CI before a merge are unchanged.
5. **A bug test instead of red first.** For a hotfix task `status ready` asks no red-to-green proof
   (adr-20261216-a-risk-test-is-seen-red-before-it-passes). It asks instead for a "What can break" table naming in backticks
   at least one file that exists in the task's checkout — in the change (a new test for a user's bug) or already there (a red
   `main`: the test that failed in CI) — and that Jig saw passing, as it is now, under a `jig verify --files <file>` that
   named it alone (the task's `red-first` record keeps a `green` row marked `alone`, a hotfix's existing bug test included).
   What this proves is that a check ran on that one file and passed: a path no check reads, such as a README, never passes.
   Whether a file some check reads (a source file the project's map sends to its tests) is a test of the bug, Jig cannot tell
   without knowing the stack (adr-20261216-a-risk-test-is-seen-red-before-it-passes, decision 1); that is for the person
   reading the pull request, where the **Hotfix route** block names each bug test. It refuses without one, at every class of
   the hotfix route and whenever the task was filed.
6. **Verify as the project set it.** `jig verify` is unchanged: under `verify.full_run: ci` it already narrows to the change
   and the full set is CI's; under `local` the project said it has no CI that runs everything (ADR-0041), so a hotfix runs the
   full set locally like any task. What the hotfix route removes is the extra runs: the red-first runs of each risk test and
   a broad run beyond the project's own setting.
7. **CI is the full proof, as before.** At `agent.git: merge` `task ship` merges only on green CI (red, "CI checked nothing"
   and a timeout do not merge); at `pr` and below a person merges after CI. The hotfix route changes none of it.
8. **A live hotfix runs alone.** While a hotfix task is started, active or ready, not paused, its run not stopped for a
   person, and its knowledge not yet consolidated, `jig queue next` reports no free slot and a `hotfix: <id> runs alone` line (JSON: `hotfix`), and `jig task autopilot
   <id> start` warns — naming the runs still in flight when the hotfix starts, or the live hotfix when another run starts. It
   never refuses: a coordinator reads `slots:`, a person may start another task deliberately. A hotfix waiting for a person
   holds no slot (adr-20261114-a-waiting-run-holds-no-slot): the set goes on, and once answered it resumes first.
9. **It is visible.** `jig status` marks the task `depth=hotfix`, the status page badges it, and the autopilot report's
   **Hotfix route** block (the class, what was not run, each bug test and whether it is in the change) goes into the pull
   request body.

## Alternatives

- **A separate `hotfix: true` key.** Cleaner in meaning — urgency, not a preference for depth — but the route would then
  depend on two keys, and status, the report, metrics and `jig task artifacts`, which already read the depth, would each
  learn a second one. The price of using the depth is the amendment below to "nothing that gates reads the depth".
- **A hotfix as a lower class.** A class answers what a mistake costs; urgency does not change the answer, and every floor
  keyed by class would move with it.
- **One review round kept at T2.** Safer, but the review round is a large part of what an urgent fix lost; the bug test, CI
  and the PR's **Hotfix route** block stand in for it. Rejected at the design's gate (approved unattended).
- **A bug test only in the change.** On a red `main` the reproduction already exists; making the agent touch it to pass a
  gate proves nothing. The report says which it is.
- **A separate `bug_test` record.** A new key and command, when the "What can break" table already names tests and is read
  by review and the report.
- **Refusing other autopilot starts.** A person may mean it; the coordinator already reads `slots:`.
- **Narrowing `jig verify` under `local` for a hotfix.** Built and taken out at the architecture review: `local` is the
  project's word that no CI runs the full set (ADR-0041), so the full set would have run nowhere while the header said it ran
  in CI. A project that wants the hotfix cheap sets `verify.full_run: ci`, as this repository does.
- **Any existing file as the bug test.** A README in the table would have passed the gate with no test at all; asking for
  a check seen passing on that file alone needs no knowledge of the stack. A source file a check reads still passes: telling
  it from a test would need the stack, which Jig does not classify.
- **Switching a started task to `hotfix`.** It would drop a review the task was already refused for, with no reason recorded.

## Consequences

- An urgent fix costs the cause, the fix, one test and CI; the risk class stays recorded and visible, and a T3/T4 fix cannot
  take this route.
- A T2 hotfix ships without a second reader. What would have caught a mistake there is the bug test, the project's checks, CI
  and the human reading the pull request's **Hotfix route** block.
- A revert leaves tasks with `route_depth: hotfix` reading as `full` (an invalid depth reads as `full`): their routes grow
  back, the safe side.
- It amends adr-20261002-route-depth-is-a-personal-choice (a gate now reads one depth, `hotfix`),
  adr-20261004-a-route-stage-is-proven-by-its-record (the gates read the hotfix route for a hotfix task),
  adr-20261216-a-risk-test-is-seen-red-before-it-passes (a hotfix names a bug test instead of proving red first) and
  adr-20261216-an-epic-is-finished-only-over-reviewed-work (a hotfix has no code review in its route); each carries an
  amendment of 2026-12-17.
