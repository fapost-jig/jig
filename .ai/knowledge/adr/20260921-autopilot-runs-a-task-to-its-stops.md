---
id: adr-20260921-autopilot-runs-a-task-to-its-stops
type: adr
status: accepted
date: 2026-09-21
domains:
  - task
  - skills
paths:
  - schemas/state.md
  - "skills/jig-autopilot/**"
summary: Why autopilot is its own skill run without a setting, why its two-repair limit is enforced by a script while the gate, re-classification, unmade decisions and destructive steps are the skill's stops.
reviewed_at: 2026-11-08
---
# An autopilot run takes one task through its route without pausing between stages, and stops only where a human is needed

## Context

Every stage transition went through the human: an agent finished a stage, reported and waited for
"go on". The autopilot specification (Phase 3) wants a task handed over and handed back finished —
an open pull request or a stop naming what only a human can decide — and it names the failure to
avoid: a run that loops on a failing repair and never stops. Phases 1 and 2 already give the
mechanical stops a run leans on: `task ship` goes as far as `agent.git` and no further, and the
findings and receipt gates refuse to finish a task that is not reviewed as it stands.

## Decision

- **A skill of its own, `jig-autopilot`.** It classifies and starts the task through `jig-task`, then
  runs the class's route without waiting between stages, has a subagent in a fresh context review,
  and ends in `jig-consolidate` and `task ship`. `jig-task` stays a short router (ADR-0009).
- **No setting grants it.** Asking for autopilot is consent for that one task; how far it goes with
  git is `agent.git` (adr-20260921-agent-git-rights-are-a-local-setting). At `none` a run ends with the
  change ready for the human's commit.
- **`jig task autopilot <id> start|stage|repair|stop|resume|end|report`** keeps a journal in the task's
  workspace and a state of `on`, `stopped` or `done`, which `jig status` shows as `autopilot=on` or
  `autopilot=stopped`.
- **The repair limit is a script's**: two repairs per run — a repair being one loop of fixing and
  reviewing or verifying again after a blocking finding or a red verification. The third `repair`
  is refused with exit 3, and the run is `stopped`. `resume`, after a human answers a stop, resets
  the count, since the human gave the run a new direction. Fixed at two, approved at the gate.
- **Which stops are mechanical.** The repair limit and the Phase 2 gates are enforced by scripts. The
  human gate of T3/T4 (ADR-0009), a re-classification into T3/T4, a decision nobody made, and a
  destructive operation are the skill's rules: the scripts cannot see an agent's commands or
  reasoning, and the documentation says so. A re-classification within T0–T2 continues and is noted.

## Alternatives

- **A mode of `jig-task`**: the router would carry the whole orchestration and load it for every task.
- **A local key allowing autopilot, or a class ceiling**: a per-task request is enough consent, git is
  bounded by `agent.git`, and the gate bounds the class. Worth revisiting when runs are started by
  something other than a person — a phase run.
- **The repair limit as a rule of the skill**: the loop the specification names is exactly what a
  rule of the skill does not stop.
- **Scripts intercepting destructive commands**: impossible without wrapping the runtime's shell;
  scripts never drive the agent (ADR-0001). The runtime's permissions are the real barrier.

## Consequences

- A task can go from a request to an open pull request with no human between stages, and a run
  cannot repair forever.
- Three stops still rest on the agent following its skill. The unattended mode — the next item of
  the specification — replaces the stops with recorded safe defaults for users who cannot answer
  them; without it, every stop asks the human.
- A new skill exists only after `jig upgrade` places it for each runtime.

> **Amendment (2026-09-22).** The unattended mode exists: with `autopilot.unattended: true` `start`
> records the run as unattended, and each stop of the skill becomes a recorded default — the gate
> self-approved, an unmade decision taken the most reversible way, a destructive step never taken
> (`approve` and `decide` events, refused in an attended run), exhausted repairs ending in a draft pull
> request. The repair limit is unchanged. See
> adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci.

> **Amendment (2026-09-22).** A run may be one task of a **phase run**: `jig task autopilot <id>
> start --phase <spec-id>/<n>` records `autopilot_phase`, and then the agent does not ship its own
> task and does not touch the spec — the coordinator that started it owns `.ai/specs/`, runs
> `jig task ship` and checks the roadmap item after the merge (`jig spec done` refuses in the task's
> own branch). The route, the stages, the repair limit and the stops are unchanged; a stop is
> answered in the coordinator's session, and it holds the next wave rather than the one in flight
> (adr-20260922-a-phase-run-is-coordinated).

> **Amendment (2026-10-04).** `resume` lifted the repair limit on nothing but `stopped`, and `stop`
> needs no human, so a run could reset its own limit. `resume` now requires `--answer <text>`, the
> human's answer, journaled and printed by `report` under "Resumed on an answer" for the pull
> request; in an unattended run it is refused, since nobody answers there and its repair-limit stop
> ends the run in a draft (adr-20261004-a-route-stage-is-proven-by-its-record).

> **Amendment (2026-10-30).** A run over a **set** of tasks the person named asks `jig queue next`
> before each next start (`jig-autopilot` §7, and phase-run.md step 3 for a phase run): on
> 2026-10-30 a run over four prioritised tasks started each next one of its own set while the queue
> named a P0 task filed after the run began, and the person saw it only on the board. The set is the
> person's choice of work, not their ranking against everything filed later, so a higher-priority
> task outside it is §3's "a decision nobody made" — asked attended; unattended, recorded with
> `decide` and answered cautiously: the tasks in flight finish, nothing new starts. Taking someone
> else's T3/T4 task and approving its gate as the agent is never the cautious option. A task the
> queue names as taken by another session (adr-20261030-a-task-another-session-works-on-is-not-advised)
> is not started, in the set or out of it. The rule is the queue's answer, read; the skill keeps no
> ordering of its own (adr-20261022-the-next-task-is-advised-from-the-queue).

> **Amendment (2026-11-08).** A `stopped` run may also end in `jig task autopilot <id> handover --by human --answer <text>`: a person takes the task over, the run is `done`, `autopilot_handover` is recorded and `start` is refused from then on. The repair limit is unchanged (adr-20261108-a-person-takes-over-a-stopped-run).

> **Amendment (2026-11-14).** A stop no longer holds a run over a set: a `stopped` run holds no slot
> of `autopilot.parallel`, the next task starts, and the person's answer may be recorded from any
> session with `jig task autopilot <id> answer`; the run resumes on the next free slot, before any new
> task, with `resume` (adr-20261114-a-waiting-run-holds-no-slot).

> **Amendment (2026-12-16).** Jig now compares a run's repeated steps instead of only counting repairs: from the second repair it
> prints `stuck:` advice (the same edit, the same failing check, the same place in review), the third identical refusal of a
> `jig task` command stops the run, the repair-limit stop names the circle, and a run with no sign of work for an hour is an
> attention item (adr-20261216-jig-notices-a-run-going-in-circles).
