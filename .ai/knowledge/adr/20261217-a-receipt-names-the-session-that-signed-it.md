---
id: adr-20261217-a-receipt-names-the-session-that-signed-it
type: adr
status: accepted
date: 2026-12-17
domains:
  - task
  - skills
paths:
  - next/ts/src/core/task/receipt.ts
  - next/ts/src/core/task/reviewer.ts
  - skills/jig-review/SKILL.md
  - skills/jig-task/references/delegation.md
  - schemas/state.md
  - next/ts/src/core/metrics/transcripts.ts
summary: Why the review receipt records the signing Claude Code session and time, how the gates find the signing and the writing transcripts, why only positive evidence refuses, and what passes as not known.
reviewed_at: 2026-12-17
---
# A review receipt names the session that signed it, and the gates refuse one signed where the change was written

## Context

adr-20261015-every-review-is-a-fresh-reader made every review a reader who has not seen the
implementation, and said plainly that nothing checks it: "an agent that reviews its own change
leaves a receipt that looks the same. Hardening that is later work." On 2026-12-16, in a project
using Jig, an agent implemented a T2 task, reread its own diff and signed the review receipt itself;
an independent review later found a P0 and a P1 the author had not seen (task
`review-receipt-not-by-author`). The receipt pinned what was read, never where it was signed.

The session id does not tell an author from a reader: a Claude Code subagent runs with its parent's
`CLAUDE_CODE_SESSION_ID` (adr-20261216-task-metrics-are-captured-at-stage-ends), and there is no
variable naming the subagent. What does tell them apart is the transcript file: the main thread
writes `projects/*/<session>.jsonl`, each subagent `projects/*/<session>/subagents/agent-<id>.jsonl`
with a `.meta.json` naming the tool call that started it.

## Decision

- **The receipt names where it was signed.** `jig task receipt <id> --stage …` writes
  `review_session: claude-code <id>` (`-` when the runtime gives no session id) and `signed_at:`
  (UTC). Neither is compared by the staleness check. The author's re-sign over a P2/P3 fix
  (`--fixes`, `--evidence`, adr-20261207-review-findings-are-decided-in-the-task) carries both over:
  it reads nothing new and names the review, not itself.
- **Attribution is read lazily, at the gates**, from the transcripts of the session the receipt
  names (never the checker's), by `core/task/reviewer.ts` over `core/metrics/transcripts.ts`.
  The signer is the transcript whose tool result printed that `signed_at` line for a Bash call of
  `task receipt <id> … --stage`; failing that, the latest such call within two minutes before
  `signed_at`. The authors are the transcripts that edited a file of the task's change with the
  editing tools (Edit, Write, MultiEdit, NotebookEdit) or marked `autopilot <id> stage implement`,
  and the ancestors of each such subagent: a coordinator that started the implementer read its
  report.
- **Only positive evidence refuses.** A signer among the authors makes `status ready`,
  `knowledge_consolidated true` and `task ship` refuse (`review is the author's: …`) and
  `receipt --check` print `receipt: author's review (…)` with status 1. Everything that cannot be
  known passes and `--check` says `reviewer: not known (<why>)`: no session id (Codex, a person's
  terminal), transcripts deleted or on another machine, a signature that is no tool call (a person's
  `!`), a broken subagent chain, a receipt from before this. A task whose `executor_review_runtime`
  is another runtime than Claude Code passes too: its review runs in that runtime's process and the
  coordinator enters it (adr-20261012-cross-runtime-stage-executors). The status page's cheap check
  reads no transcript.
- **The same at every depth.** Lean trims review rounds, never the fresh reader.
- **In Claude Code the session never signs its own review.** A subagent can always start there, so
  the fallback "where no subagent can start, review here" (adr-20261015) stays for runtimes without
  subagents, which give no session id; a T4 reader reverts a fix through the shell, never with an
  editing tool.

## Alternatives

- **Compare session ids.** Rejected: subagents share their parent's id, so every correct review by a
  `jig-reviewer` subagent would read as the author's.
- **A runtime hook with `agent_id`.** The edit hook sees who edited, but the receipt is signed
  through the shell, which it does not see; a new hook on every shell call is configuration Jig never
  writes (ADR-0024) and a Node start per command, and projects without it would stay unchecked.
- **A flag the signer sets (`--by`, `--external`).** Rejected: a field the actor writes about itself
  is self-certification (adr-20261004-a-route-stage-is-proven-by-its-record). An external review is
  read from the person's own setting instead.
- **Decide when the receipt is written.** Rejected: the running call may not be in the transcript
  yet; at the gates it is.
- **Only warn.** Rejected: the case happened unattended, where a warning is read after the merge.

## Consequences

- Claude Code users get the norm checked; other runtimes and a person's own review pass as before.
- Known holes, named: code written only through the shell is not seen as written; a signer whose
  output and command both escaped the transcript is not known; `review_session` is read from the signing process's
  environment, so a signature made with `CLAUDE_CODE_SESSION_ID` cleared reads as not known and passes; reading a long coordinator session's
  transcripts costs time at each gate (files older than the task's creation are skipped).
- This qualifies "No actor field" (adr-20261004), "No actor record" (adr-20261005), "Scripts never
  … write an actor into a receipt or change completion gates" (adr-20261013-task-scoped-stage-executors),
  "The receipt pins content, not the reviewer's identity" (adr-20261012-cross-runtime-stage-executors)
  and "No script, gate or setting changes" (adr-20261015): Jig derives the signer from the runtime's
  own record, not from a field the signer fills in, and no model is recorded.
- Undoing it: revert the code; the two receipt lines are then ignored, and this ADR is superseded.
