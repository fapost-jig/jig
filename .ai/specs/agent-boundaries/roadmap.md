# Roadmap — Agent boundaries

Destination: an agent cannot pass its own decision off as a person's approval, cannot ship behaviour
the approved design does not justify, and a task ends in one explained step that starts no release.

Every item waits for the stack migration (`.ai/specs/stack-migration/`): the owner froze the bash code
while it runs.

## Phase 1 — Rules and records

Goal: what the agent may not do is said where every session reads it, and the gate stops flipping on
results. Done when: the AGENTS.md template forbids self-approval and hand-written state; filling in
check results leaves the gate `approved`; review raises a behaviour change with no ground in the
design.

- [ ] Rules against self-approval — the AGENTS.md template and skills: an attended agent never runs `jig task gate <id> approved` itself, never writes task `state` by hand, and after a merge does nothing but consolidation — no release, no merge into a release branch
- [ ] Results outside the gate — check outcomes live in `plan.md` or `verification.md`, never in a document the gate pins; the AC table with its `Outcome` column leaves `design.md` and `spec.md`
- [ ] Every hunk has a ground — review traces each behaviour change back to a requirement and raises one with no ground; analysis records the symptom, the proven cause, untested assumptions, the minimal fix and the excluded scope

## Phase 2 — Gate protection and finishing

Goal: the gate is out of the agent's easy reach, and finishing a task is one command. Done when: the
colleague's scenarios fail as acceptance tests; `jig task finish --explain` reports what landed and
what is left.

- [ ] fog: gate out of the agent's reach — a terminal prompt, runtime deny rules placed by `jig upgrade`, maybe a signature; whether it refuses or only detects is the open question
- [ ] Task finish — `jig task finish --explain` names the merged pull requests and where they went, whether the task can close, what the release process expects, whether review and checks are current, whether the branch can be deleted; then it does the allowed steps (close, update a clean checkout, delete the merged branch), skipping those already done (after: Rules against self-approval — finishing must not invite a release the rules forbid)

## Waves

1. Rules against self-approval; Results outside the gate; Every hunk has a ground
2. gate out of the agent's reach; Task finish
