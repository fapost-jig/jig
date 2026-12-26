---
id: adr-20260921-agent-git-rights-are-a-local-setting
type: adr
status: accepted
date: 2026-09-21
domains:
  - config
  - task
  - skills
paths:
  - skills/jig-consolidate/SKILL.md
summary: Why agent.git (none|commit|push|pr|merge) and autopilot.git, its level for autopilot runs, are read only from the clone's local config, and why jig task ship does the git work up to that level.
reviewed_at: 2026-12-25
---
# Whether an agent commits, pushes or opens a pull request is a per-clone setting, and a script ships the change

## Context

"Agents do not commit" was never a rule a script checked. ADR-0029 wrote it down for this
repository — the human reads the diff and commits it, and agent-made commits reviewed as pull
requests were rejected by the human for this project — and `jig status`, `task list` and
housekeeping's comments came to treat uncommitted files as the human's review queue. The
documentation site already said the opposite in general: whether the agent may commit is the
project's rule, not Jig's. The only grant that existed was prose in a personal `CLAUDE.local.md`,
which no script and no Codex session can read.

The autopilot specification (2026-09-18) needs the other answer: a user who trusts the process
wants a finished task back as an open pull request, not as chores. Its stress test named the
failure to avoid: commit rights granted in one clone must not leak into the project, or every
contributor's agent starts committing.

## Decision

- **`agent.git: none | commit | push | pr`**, cumulative: `commit` commits to the task's branch,
  `push` also pushes it, `pr` also opens a pull request into the task's base. The default `none`
  is the behaviour before this decision. No level merges, and none will: merging, and closing the
  task after it lands (ADR-0030), stay with the human.
- **The key is local-only.** It is read from `.ai/config.local.yaml` (ADR-0038) and never from
  `.ai/config.yaml`: `JIG_CFG_LOCAL_ONLY_KEYS` names keys `cfg` answers from the local layer and
  the default alone. A value in the project file is ignored, and `jig status` and `jig doctor` say
  so. By ADR-0023's test the answer differs between contributors, and a committed one would be
  the leak the specification names.
- **A script ships, not the skill.** `jig task ship <id> --message-file <file>` commits what the
  agent staged, pushes the task's branch and opens the pull request into its recorded base, each
  step only as far as the level allows, and prints where it stopped. It refuses, changing nothing,
  when the knowledge decision is not recorded (ADR-0030 becomes a check), on a branch other than
  the task's or on its base, and when anything under `.ai/workspace/` or `.ai/runtime/` is staged.
  It never stages, never forces a push, never skips hooks; an existing pull request is reported,
  not duplicated; with no usable forge the pull request is the human's. At `none` it exits 3, which
  the skill reads as "hand the change to the human".
- **The agent chooses what is staged.** Which hunks belong to the task is a judgement
  (ADR-0022), so `ship` commits the index as it is and never runs `git add`.
- **`jig-consolidate` ships** after the knowledge decision is recorded. The human gates of T3 and
  T4 are unchanged; git rights do not waive them.
- **`jig status` names the review queue** the level implies: uncommitted files at `none`, unpushed
  commits at `commit`, pushed branches at `push`, open pull requests at `pr`. The per-worktree
  `uncommitted=<n>` stays; it is a fact at every level.

## Alternatives

- **Skills call git themselves, reading the level through a config command.** Fewer lines of
  script, but the level, the base and the ADR-0030 order would be a request to a model in every
  skill that ships. The autopilot specification requires stops that a script enforces.
- **The key in both layers, like the housekeeping keys.** Rejected: a committed value grants rights
  to every contributor.
- **A project ceiling (`config.yaml` limiting what a local value may grant).** Deferred, not
  rejected: nobody has asked for it yet, and the autopilot specification keeps the same question
  open for waiving the human gate; the two are decided together.
- **`ship` stages everything (`git add -A`).** Rejected: it would sweep in another task's work.
- **Prose in `CLAUDE.local.md`.** Rejected: scripts and Codex cannot read it, and `jig status` would
  keep calling uncommitted files the queue.

## Consequences

- A clone without the key sees no change. With `agent.git: pr` a finished task ends in an open pull
  request into its own base, an epic's task included.
- A worktree holding committed-and-pushed work is still kept by housekeeping only for uncommitted
  changes or a lock; nothing about retention changed.
- Pushing an epic and opening a specification's final pull request are not covered: `jig spec epic`
  and `jig-idea` still name those steps as the human's (task `agent-git-epics`).
- ADR-0029's "Agents here do not commit" is now the `none` level of this setting, not a rule.

> **Amendment (2026-09-22).** The consequence left open above is decided: spec work ships by the same
> level through `jig spec ship`, and the git steps both commands take live in `common.sh`
> (adr-20260922-spec-work-ships-by-the-agent-git-level).

> **Amendment (2026-09-22).** "No level merges, and none will" is superseded: `agent.git: merge` merges
> the pull request `task ship` opened, only on green CI with at least one check, at the shipped commit,
> never with `--admin` or `--auto` and never past branch protection; closing the task after it stays the
> human's except in an unattended autopilot run
> (adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci). The key stays local-only, and so are
> `agent.ci_timeout` and `autopilot.unattended`.

> **Amendment (2026-09-22).** One more local-only key: `autopilot.parallel` (1–16, default 2), how
> many tasks of a roadmap phase a phase run has agents building at once. It is personal for the same
> reason `agent.git` is — how many agents may work unwatched on one machine is not the project's
> call — and `agent.git` below `pr` refuses a phase run outright
> (adr-20260922-a-phase-run-is-coordinated).

> **Amendment (2026-10-02).** One more local-only key: `route.depth` (`full` or `lean`, default
> `full`), how much of a class's route a person's tasks run. It is personal for the same reason —
> trading review depth for one's own time is not the project's call — and it can never lower a class
> or a gate (adr-20261002-route-depth-is-a-personal-choice).

> **Amendment (2026-10-05).** Two more local-only keys: `claude.implement_model` and
> `claude.review_model`, the model a stage is handed to when the agent delegates it to a subagent.
> They are personal for the same reason — which model is worth its cost is one person's budget, not
> the project's call — and unlike every key before them their value is never checked: it is the
> runtime's word, carried as written (adr-20261005-jig-names-the-roles-not-the-models).

> **Amendment (2026-10-08).** One more local-only key: `autopilot.git`, the same five levels for
> what an autopilot run ships, so a person can trust a run further — or less far — than the work
> they follow step by step (`agent.git: pr` with `autopilot.git: merge` is the case that asked for
> it). Not set, it is `agent.git`: nothing has to be filled in, and a clone without it ships exactly
> as before. It decides `jig task ship` for a task whose run is going (`autopilot: on`, or
> `stopped` in an unattended run, which ships its draft from there; an attended run that stopped
> waits for its person, whose own ship goes by `agent.git`), a phase run's tasks included, and
> `jig spec ship` in a clone with `autopilot.unattended: true`, the one case in which an epic's
> finish merges, so `autopilot.git: pr` is never merged past by an `agent.git: merge` meant for
> other work. `jig upgrade`, housekeeping's remote sweep and every ship outside a run keep
> `agent.git`. It is read when the ship runs, not recorded at `start`, so lowering it halfway is
> obeyed at once; a set but invalid value refuses rather than falling back to `agent.git`.
> `release.merge: human` still keeps an epic's final merge the person's, and since 2026-10-26 the
> merge of a task that raises the version too (adr-20261026-a-task-that-raises-the-version-is-a-release). `task ship`, `spec ship`,
> `jig task route`, `jig task autopilot start` and `jig status` name the level and the key it came
> from. Rejected: a `--level` flag on `ship` (the agent would choose its own rights) and recording
> the level in the task's state at `start` (a person could not take a right back from a run in
> flight).

> **Amendment (2026-11-11, the staging flow).** In a project on `git.flow: staging`, a task cut from
> the base branch opens its pull request into `git.staging_branch`, not into its recorded base, and
> `merge` does not merge it until landing on staging is built; `git.staging_land: external` stops
> after the push. The levels themselves are unchanged
> (adr-20261111-in-the-staging-flow-a-task-ships-into-the-staging-branch).

> **Amendment (2026-11-14).** The level limits the agent, never a person: `jig task land`, `promote`, `request-review` and `merge-pr` with `--by human` do not read `agent.git` or `autopilot.git`, and the forge's protection still holds (adr-20261114-a-persons-pull-request-action-does-not-read-agent-git).

> **Amendment (2026-11-17).** One more local-only key: `upgrade.merge` (`agent` | `human`, default
> `agent`). Unlike every key before it, `agent` grants beyond `agent.git`: a copy-mode upgrade ships at
> the effective level `merge` — commit, push, pull request, merge on green CI — at every `agent.git`,
> `none` and unset included, because it is Jig's release made in Jig's own tree, not the agent's work
> in a person's checkout. `human` keeps the upgrade at `agent.git` and never merges it, even at `merge`.
> An invalid value reads as `human` (adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself).

> **Amendment (2026-12-16).** One more local-only key: `autopilot.runner` (`subagent` | `session`,
> default `subagent`), where the coordinator of an autopilot set runs each task. It is personal for the
> same reason `autopilot.parallel` is: what one person's machine and runtime may open unwatched is not
> the project's call. `jig queue next` prints the effective value; a value that is not a runner reads as
> `subagent`.

> **Amendment (2026-12-25).** `pr` limits what the agent does on its own, not what the person asks for: on the
> staging flow it lands a task there at their word, `jig task land <id> --asked "<words>"`. This is no
> `--level` by another name: it raises no level, holds for one landing, and never reaches the main branch
> (adr-20261225-the-agent-lands-below-merge-at-the-persons-word).
