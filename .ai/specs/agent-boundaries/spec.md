# Agent boundaries — an agent's decision never passes for a person's

Summary: An agent cannot record its own decision as a person's gate approval, cannot ship behaviour
the approved design does not justify, and cannot carry a task past its end into a release; finishing
a task becomes one explained step. Built on the new stack, after the stack migration lands.

Depth: easy — the retrospective was analysed claim by claim against the code before this spec was
written (2026-12-07); one round settled the shape.

## Idea

A colleague's retrospective after working with Codex on a Jig project, 2026-12-07, in short: the
agent recorded the T3 gate as approved by a human on its own decision; after its pull request was
merged into the default branch it merged into the release branch and started a release nobody asked
for. The colleague proposed three measures: a standing rule in AGENTS.md against working around the
gate; an approval the agent cannot forge — today `by=human` is a parameter value, not the identity of
the caller; and a check before finishing that every behaviour change in the diff has a ground in the
approved design. A second message added: keep the approved package (spec, design, alternatives)
apart from execution results; prove the necessity of every change (symptom, proven cause, untested
assumptions, minimal fix, excluded scope); make finishing a task its own Jig scenario, starting with
a diagnostic `jig task finish --explain`.

The owner, 2026-12-07: nothing changes in the old code while the stack migration runs; the work
waits for the new stack.

## Goal and problem

- Who is worse off without this, and how: a person running Jig with an agent. Today the gate record
  is a claim (ADR-0020, ADR-0031): `jig task gate <id> approved` defaults to `--by human` and the agent
  can call it, and the task's `state` is a plain file. The AC table with its `Outcome` column may live
  in `design.md`/`spec.md` (skills/jig-task/references/requirements-and-planning.md), so filling in
  results flips the gate to `changed` with no change to the decision, which teaches the agent to treat
  `changed` as noise. A review of a private requirements repository (2026-12-15, task
  shared-knowledge-spec) shows the split this spec wants already working there: the acceptance
  criteria live in the approved document, and the results live apart, in the verify report — passed,
  failed or not verified for each criterion, with its evidence — so running the checks never touches
  what was approved. Review checks every criterion against the diff, but not every hunk against a
  criterion. Nothing in the AGENTS.md template says that after a merge only consolidation is left.
- What is true when the work is done: an attended agent's attempt to approve its own gate is refused
  or, where it cannot be refused, visible; results never change a gate-pinned document; a behaviour
  change with no ground in the approved design is a review finding; `jig task finish --explain` says
  what landed where, what is left, and what is safe to do, and nothing after it starts a release.

## Stress test

- Hidden assumptions — "this holds only if …": a refusal by TTY holds only if the agent's runtime has
  no terminal and does not fake one (`script`, `expect`); runtime deny rules hold only if the runtime
  enforces them for every tool, not just the command named.
- The main trade-off: protection against the agent costs the person a step (a prompt, a confirmation)
  at every gate.
- The weakest point: under the same OS user the agent can do whatever the person can do from a
  terminal; any protection short of a secret the agent lacks only raises the bar.
- Failure modes — cause, what breaks, the signal that shows it: deny rules too broad block the person's
  own approval (the signal: the person cannot approve from the session); a TTY prompt in CI or an
  unattended run blocks runs that legitimately self-approve (the signal: unattended runs stop at the
  gate).
- Other shapes considered, and why this one: changing the bash code now — rejected, the owner froze it
  during the migration; one task for all of it — rejected, the pieces differ in class from T1 to T3.

## Scope and non-goals

- In scope: rules in the AGENTS.md template and skills; where check results live; reverse tracing in
  review and analysis; the gate's protection from the agent; `jig task finish`.
- Not doing: any change to the bash implementation; a tracker integration (YouTrack) inside Jig.

## Decisions

- Wait for the stack migration — rejected: changing the bash code now, because the owner froze it
  during the migration.
- No epic: every item is useful on its own, and A–C can ship one by one.
- The gate's protection is designed with the migration, not after it: the stack-migration spec links
  to item D, so the new gate command carries it from day one instead of changing its record later.
- Jig places the runtimes' deny rules itself (Claude Code permissions, Codex sandbox) on `jig upgrade`,
  as it places skills — rejected: asking the person to configure them, because nobody does
  (zero-config).
- The colleague's scenarios become acceptance tests: an attended agent's `gate approved` is refused;
  an agent that tries to start a release after the merge is stopped by the rules.
- An approval fully unforgeable under the same OS user — rejected as a goal: the agent can do whatever
  the person can do from a terminal.
- A script that blocks an unjustified hunk — rejected: a script cannot read what a change means; it is
  a review finding, and a project can add its own check through a completion-gate hook
  (adr-20261113-a-project-script-can-refuse-a-completion-gate).

## Open questions

- Does item D end in refusal or in detection, and does it need a signature with a key the agent does
  not hold — decides whether D is a skill-and-settings change or an ADR that revises "the record is a
  claim" (ADR-0020, ADR-0031). One more option for D, from the same review of a private requirements
  repository (2026-12-15): an approval is a link to its evidence, and Jig reads that evidence from the
  forge by its author, as it already reads reviewers there
  (adr-20261113-reviewers-are-read-from-the-forge) — the person's approving review or comment on the
  pull request. It holds only when the approver's forge account is not the one the agent pushes with;
  a person working alone under one `gh` account gains nothing. The same repository shows the limit of
  a bare link: an approval recorded as "the owner on behalf of the product manager" is a link whose
  author nobody checked, and stays a claim.

## Set aside

- unexplored: closing the task in the person's tracker (YouTrack for the colleague) as a project hook
  of `jig task finish`.
- unexplored: how the colleague hears about progress on their retrospective.

## Assumptions left untested

- Agents' runtimes have no terminal on the new stack either — taken at easy; test by running the gate
  prompt from Claude Code and Codex.
- Codex's sandbox can deny writes to one path inside the project — taken at easy; test against the
  current Codex sandbox settings.
