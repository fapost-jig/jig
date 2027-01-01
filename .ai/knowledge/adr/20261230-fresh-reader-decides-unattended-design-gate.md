---
id: adr-20261230-fresh-reader-decides-unattended-design-gate
type: adr
status: accepted
date: 2026-12-30
domains: []
paths:
  - skills/jig-task/references/plan-check.md
  - skills/jig-autopilot/SKILL.md
  - skills/jig-autopilot/references/phase-run.md
  - docs/autopilot.mdx
  - docs/concepts.mdx
  - next/ts/src/core/task/gate.ts
summary: A fresh reader decides the unattended T3/T4 design gate; the author records its verdict and stops on return or missing evidence.
reviewed_at: 2027-01-01
---
# A fresh reader decides the design gate in an unattended run

## Context

An unattended T3/T4 run previously let the design's author approve its own design after one advisory fresh read. In the blind baseline described by JIG-1, readers found some serious defects but the author approved designs despite their findings. The existing design check had no gate authority. The original ten design fixtures and full scoring material are unavailable in this checkout, so that historical result has not been reproduced here.

This decision narrows `adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci` and the 2026-12-23 amendment to `adr-20261216-a-t2-plan-is-read-fresh-before-code`. It also clarifies the gate wording in `adr-20261013-human-answer-resumes-stopped-unattended-run` and ADR-0009: in an unattended run the reader makes the semantic decision, while Jig still records `gate_by: agent`.

## Decision

- For T3/T4 in a run recorded as unattended, the existing fresh design reader on the configured review model decides `approve` or `return` before implementation. The author records and acts on the verdict; it may not turn a return, missing verdict, unmentioned accepted-ADR conflict, or P0/P1 into approval. The reader must give evidence on accepted ADR conflicts and destructive or removal operations against `RULES.md`, in addition to the existing design questions.
- Preserve every reader report verbatim. Record a return before revising the design, and use a new fresh reader for the revised version. The reader's verdict covers only the version read; the coordinator compares a recorded version of the design body (and T4 spec and alternatives) before gate approval and after a pause or resume. A changed version gets a new reader.
- Two returns in one uninterrupted reader cycle stop the unattended run, as does an unavailable reader or lost reply. Reader returns do not spend the CLI repair budget. A valid human answer that resumes a stopped run starts a new reader cycle but preserves the CLI repair count and unattended mode. A person taking the task over first stops an active run, then uses `handover`; the gate is theirs thereafter.
- After a reader's approval, the author uses the existing `jig task gate ... approved --by agent` and autopilot approval, naming the reader verdict in the reason. Attended runs keep the read as advice and the gate as a human decision. A later design change invalidates the approval.
- When the design gate stops before any task commit exists, the run stays stopped and reports why, with no pull request and no empty commit. An existing task commit permits the normal draft path. The coordinator checks for that commit before calling `task ship --draft`, because ship may otherwise commit uncommitted work.
- No new CLI state or proof of reader identity is introduced. The scripts still accept `--by agent` without verifying a reader report. This is a procedural rule with visible records, not a script-enforced identity guarantee.

## Alternatives

- Keep the read advisory: rejected because a found P0 could still be approved by its author.
- Add a mandatory reader receipt verified from runtime transcripts: deferred; it would add state and recovery paths without a portable identity guarantee across runtimes.
- Send every unattended gate to a person: rejected because it turns an unattended run into a human stop.

## Consequences

The reader can stop work before implementation, and repeated reads add time. Track reader time, return rounds, blocking P0 catches and false returns to decide whether the added cost is worthwhile. The full historical 7-defect/3-control blind evaluation remains unverified until its fixtures, base commits and scoring key are recovered. A process failure can still let an author invoke `--by agent` without a reader; a later identity or receipt design must address that boundary explicitly.
