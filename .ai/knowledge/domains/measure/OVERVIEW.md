---
id: domain-measure
type: domain
status: active
summary: What jig measure derives, why it stores nothing, and the rules that keep its numbers honest.
domains:
  - measure
topics: []
load: domain
paths:
  - "next/ts/src/core/metrics/**"
  - next/ts/src/core/housekeeping/external-review.ts
  - next/ts/src/core/housekeeping/ci-runs.ts
  - "next/ts/src/core/monitor/**"
  - next/ts/src/cli/monitor.ts
reviewed_at: 2027-01-02
---
# Measure

Counting what the framework did, without ever asking an LLM and without collecting
anything. The domain is one command, and almost all of its difficulty is in one property:
it prints numbers that a reader will treat as facts, from sources that were never built
to be measurements.

## Responsibility

- Deriving the Phase 6 report on demand: knowledge quality, the distribution of task
  classes and their outcomes, and the size of the change each class produced (ADR-0027).
- Saying, in the report's own output, what it cannot see. The `blind spots:` line exists so a
  reader who never opens the documentation is still told; it points at `jig metrics` for
  stage timing, sessions and token cost, which exist in Claude Code only (tokens, unpriced, also
  for autopilot runs in Codex), and says that
  outside an autopilot run plan and design have no stage mark of their own.
- `jig metrics`: what a task cost (stage time, waiting for a person, tokens and their price
  estimate, review rounds, findings, change size, `jig verify` runs, the knowledge given by stage and the start its subagents read again), from the **metrics store** `.ai/runtime/jig.db` and from live
  workspaces. This is the one place the domain keeps anything, because a task's own record
  lives only as long as its workspace.
- Reading the purge lines of `.ai/runtime/housekeeping.log` as the history of tasks whose
  workspace no longer exists.
- Writing the metrics store, `.ai/runtime/jig.db` in the clone's main checkout, a SQLite database
  (`core/metrics/store.ts`; `node:sqlite` is opened only in `core/os/sqlite.ts`, through `core/storage/sqlite.ts`): a `stage` row (with its `usage`
  rows, tokens per model and speed, and for Codex also per `runtime` and `effort`, from Claude Code's transcripts
  (`core/metrics/transcripts.ts`) and, for an autopilot stage, Codex's session logs (`core/metrics/codex.ts`)) at the end of each autopilot stage, stop, end or handover (`core/metrics/capture.ts`,
  called from `core/task/autopilot.ts`, and from `core/task/stuck.ts` when Jig stops a run going in circles) and, for a task
  without a run of its own, at each stage mark (`core/metrics/marks.ts`: `jig context resolve --task <id> --stage <s>` writes
  the mark to the workspace file `stages`, a non-draft `jig task ship` writes `end` after its commit); each row also keeps what
  the stretch's transcripts say (`core/metrics/activity.ts`: session, subagents, tool calls and errors, file edits by model and the repeated
  ones, the agent / person / CI split, effort) in its `extra`; an `event` row of kind `refusal` for each refusal of a `jig task` verb in `REFUSAL_COUNTED`, questions left out, of a task with state (`recordRefusal` of `core/task/stuck.ts`, which `cli/run.ts` calls); and a
  `task` row plus a `finding` row per ledger row when housekeeping moves a closed task's workspace to the trash
  (`core/metrics/derive.ts`; the `finding` row carries the ledger's finder and review round, the round in `extra` until
  it has a column; the `task` row carries `external_review` in `extra`, the reviews of the task's pull request that
  housekeeping read from the forge, GET only, just before the purge and kept in the workspace file `external-review`,
  `core/housekeeping/external-review.ts` and `core/metrics/external-review.ts`, and `ci` and `pull_request`, the CI runs of
  that pull request and when it was opened and merged, read the same way and kept in the workspace file `ci-runs`,
  `core/housekeeping/ci-runs.ts` and `core/metrics/ci-runs.ts`); `jig task ship` and `autopilot end` keep the
  change size in the workspace for the day the branch is gone. The `stage` row of the `start` stretch also carries `context_start` and `context_start_source`
  (`startContext`, `core/metrics/transcripts.ts`). Rows are keyed (task; task, stage, from, to; task, finding id), so a
  retried purge replaces instead of repeating. Tables for the metrics still to come (`review_round`, `ship`, `ci_run`,
  `verify_run`, `tool_failure`, `context_given`) hold keys only (what a resolve gave is an `event` of kind `context_given`); their tasks add columns by a migration
  numbered by `PRAGMA user_version`; `defect_link` stays empty (adr-20270101-a-bug-after-merge-is-traced-by-the-agent), and `event` keeps a fact with no table. Every `jig verify` run of a checkout with one
  current task is such an event, of kind `verify_run` (`core/metrics/verify-runs.ts`, called by `cli/run.ts` once the run has
  given the clone back), read by `verifyOf` and by `jig monitor` until a migration gives the `verify_run` table its columns.
- Recording what context was given and carried: `jig context resolve` of a named task and stage writes the documents it
  named and their sizes (`core/metrics/context-given.ts`, an `event` of kind `context_given`), with a run or without; a
  capture keeps each subagent's type, first request size, calls and start read again in the stage row's `agents`
  (`core/metrics/agents.ts`). `core/metrics/report-context.ts` sums both; an unknown stretch makes the task's sum null.
- Recording the project's whole spend by UTC day and model (`core/metrics/spend.ts`, called by housekeeping outside
  `--dry-run`): Claude Code's transcripts of this project's folders only (its checkouts, worktrees, task worktrees and the
  directories git tracks below them, by exact name), a session counted when its first `cwd` is inside the project or it has none,
  kept as `event` rows of kind
  `spend_day` (a day final an hour after its end, never smaller) and `spend_unavailable` (why a capture read nothing);
  `jig metrics` shows them as `spend` against the tasks' stage rows, the part no task carries included. A runtime is a
  `SpendSource`; the tasks' part counts only the token rows of a runtime whose spend is read, so a Codex row is left out of it.
- `jig monitor` (`core/monitor/**`, `cli/monitor.ts`): what runs now, live, from the same transcripts and records, for tasks and for sessions that have none. It stores nothing and
  opens the metrics store read-only, for two things: how long a stage usually takes, the median of the `stage` rows less their
  `person_seconds`, from three rows on; and what came of each `jig verify` of a task, from its `verify_run` events (adr-20261226-jig-monitor-reads-what-runs-now).
- Recording each `jig task ship` that got past its commit as an `event` of kind `ship` (`core/metrics/ships.ts`, called
  from `core/task/ship.ts` and never its failure): when it began (`from`) and ended, its level, outcome
  (`committed`, `pushed`, `opened`, `merged`, `not-merged`, `landed`, `not-landed`, `failed`) and forge code, its
  number among the task's ships and, from the one before, the cause of a repeated ship (`ci`, `conflict`, `refused`,
  `unknown`). The `ship` table keeps its keys only until a migration gives it columns: metrics tasks that run in
  parallel worktrees on one shared `jig.db` add no migration, since a store of a newer schema stops every older build
  writing. The first ship's `from` is the task's pull-request boundary: the capture (of a run's stage or a stage mark) of the stretch it falls in, or of
  any later one, adds `tokens_after_pr` (`windowTokens` from the boundary) to the `stage` row's `extra`, because
  `jig metrics` reads no transcript; `jig metrics` gives `ships` and `after_pr` from them. A ship after the first that began
  outside every captured stretch, after a stretch of the stage marks (the marks' `end` of a second ship closes nothing after
  the first one's), makes `after_pr.tokens` unknown, never a measured zero.
- Importing the extract journal `.ai/runtime/extract.jsonl`, which older Jig builds in the clone still write: every
  opening of the store reads it from the offset the last import reached, never renaming or changing it; a line it
  cannot place goes to `event` as `unplaced` and is counted (`unplaced_lines`).

## What governs it

- **Derived, never stored** (ADR-0027), `jig measure` still: no metrics file, no series, no
  collection step. A number that has to be kept correct forever is a number that will be wrong.
  The one exception is the metrics store below, accepted in
  adr-20261216-task-metrics-are-captured-at-stage-ends because what a task cost cannot be
  derived once its workspace and the runtime's transcripts are gone.
- **An absent fact is never a zero.** A task with no class is `unclassified`, and a purge
  line written before the field existed is `unclassified` too — never `T0`. The cheapest
  class must not be inflated by work nobody classified.
- **A number must not depend on the machine that printed it.** Git reads pin
  `--no-renames` rather than inheriting `diff.renames`; day counts floor towards minus
  infinity so a stale fork point cannot read as "finished the same day". This is
  convention-shell's "do not inherit the environment", applied to arithmetic.
- **The report consumes other commands, it does not reimplement them** (ARCHITECTURE.md,
  reporting commands). `knowledge` owns "how many documents are stale"; a second
  implementation here is how the two come to disagree invisibly.
- **The store keeps tokens, never money.** Cost is worked out when `jig metrics` reads,
  from the price table in `core/metrics/prices.ts` (`PRICES_AS_OF`), so correcting a price
  corrects the past. It is an estimate at Anthropic's API list prices, and the output says so.
- **Capture is best-effort.** A capture never throws or changes the command's exit status; a write the
  store refuses prints one line on stderr when the command has an output (except the record of a `jig verify` run, which
  prints nothing: verify's output is what red-first and agents read), and nothing else is printed; the time is read from the autopilot journal (what Jig already
  records), the tokens from Claude Code's transcripts and Codex's session logs on this machine. A stretch's tokens that
  cannot be read are `null` with a `tokens_source`, not `0`; an empty window is `[]`, a
  measured zero. Another task's agents are never counted: a task's own transcripts are the
  files that ran `autopilot <id> stage` (the agent that marks the stages does the work; the file
  that only ran `start` may be a coordinator's), or, for a task without a run, `context resolve`
  with `--task <id>` and `--stage`, found again at every boundary, and their subagents are found
  by `toolUseId`. In Codex's logs the root is a log in which a shell call ran the
  command itself (a coordinator's spawn call, or a command that hands on a brief as Jig writes one, is not), and the
  subagents are the threads whose `session_meta` names an owned thread as parent; a Codex root is this clone's only (its session's
  directory, or the stage call's `workdir`, is inside the main checkout or a linked worktree). A stage the route's `executor:` line
  handed to another runtime's process, whose own logs did not show the task, is `null` with its reason, never the coordinator's
  part (`core/metrics/executor.ts`). Everything read from a transcript is read when the stretch is captured and kept
  on its row: `jig metrics` opens none.
- **A run says where it ran and what the coordinator finished.** `autopilot.runner` (`subagent`,
  `session`, or null for a run that named none) and `autopilot.pickups` come from the `runner` and
  `pickup` lines of the run's journal, which are no points of the run, so stage times are unchanged;
  `summary.by_runner` groups the tasks that have a run by it. Tokens a coordinator spends after a
  pickup are not attributed to the task (making it a root would pull in the subagents of its other
  tasks), so it marks no stage after one; a stretch the coordinator closed after a pickup, which no transcript of
  the task marked, is a stage line with null tokens and an `unavailable: after a pickup, closed by the
  coordinator` source, which the task's sum skips; the cost of finishing a run is read from the
  number of pickups. `seconds.total` runs from the run's start to its `end`: what the coordinator
  does after its agent already ended the run is not in it.
- **A reader never fails on the store.** A store that is missing, locked, corrupt or of a schema version this Jig
  does not know reads as empty (`jig metrics` alone refuses an unknown version, so a number is never read under the
  wrong schema). Who counts findings to act on does not take that empty: `jig task findings` and `jig task finding set`
  refuse with the reason, and Housekeeping warns that it filed no findings sweep. A row is replaced only by one whose
  `at` is not older; `housekeeping.extract_ttl` deletes rows by their `at`. Opening the store may create it and import the journal, so `jig metrics` writes `jig.db` and nothing
  else, and opens no transcript.
- **Measurement begins at ADR-0026.** Sizing a change needs the recorded `base_commit` and
  a surviving branch, so tasks created before branch-per-task are permanently unmeasurable.
  The report states for how many tasks it could answer instead of averaging what it has.

## Boundaries

Outside: what any number *means* for the project. This domain computes; deciding that a
class distribution with no `T0` indicates a rubric running high is the reader's judgement,
and belongs in a conversation or an ADR, never in a threshold inside `core/measure/measure.ts`.

Outside: the housekeeping log's own lifecycle. This domain reads it; `housekeeping` writes
it and owns its shape — including the purge line's task fields, which exist for this
consumer but are produced there.

Outside: `jig status`. It answers "what is going on right now" and is cheap enough for a
session hook to run; `measure` walks git history for every task and is deliberately not on
that path (ADR-0027).

## Entry points

- `next/ts/src/core/measure/measure.ts` — `measure`, then one function per section:
  `knowledgeLines`, `collectTasks`, `processLines`, `changeLines`.
  The two helpers worth knowing before editing are `measureNum` (pulls counts out of
  another command's summary line) and `floorDays`.
- `next/ts/src/core/metrics/` — `store.ts` (schema and migrations, journal import, keyed writes, reads, age trim;
  `core/os/sqlite.ts` opens the database, through `core/storage/sqlite.ts`),
  `transcripts.ts` (the task's own transcripts and the tokens of a window; its finding and parsing of a session's
  transcripts is also what a completion gate reads to tell who signed a review receipt, `core/task/reviewer.ts`,
  adr-20261217-a-receipt-names-the-session-that-signed-it), `codex.ts` (the same for Codex's session logs; `transcripts.ts`
  combines both runtimes), `executor.ts` (whether a stage handed to another runtime's process was read), `prices.ts`,
  `autopilot-journal.ts` (stretches and waits from the run's journal), `capture.ts`, `marks.ts` (stage marks of a task
  without a run, and the record of a task's stages that `jig monitor` and `jig task list` read), `stages.ts` (the names of
  the stages and the states the screen draws), `activity.ts` (what a stretch's transcripts say besides tokens), `ships.ts` (the line of a
  ship, and the cost after the pull request read back from the stage rows),
  `spend.ts` (the project's whole spend by day from its own transcript folders, recorded by housekeeping, and `spend`
  of `jig metrics`),
  `derive.ts` (one task's numbers from its workspace, and the line written at the trash),
  `external-review.ts` (the forge's reviews of a pull request as the `external_review` field, and its workspace file),
  `ci-runs.ts` (the forge's CI runs of a pull request and its times as the `ci` and `pull_request` fields, and their
  workspace file),
  `report.ts` (summaries, text and JSON); `next/ts/src/cli/metrics.ts` is the command line,
  and `schemas/json.md` pins `jig metrics --json`. Tests: `next/ts/test/metrics-*.test.ts`,
  on synthetic transcripts and session logs only.
- `next/ts/test/measure-report.test.ts` — every number is asserted exactly, because the whole report is a
  pure function of the repository. That is what lets a measurement command exist without
  an LLM (ADR-0001).

## Considered and not built

A meter of bypasses (2027-01-01): where an agent got no answer from the CLI and went for it by hand, counted
from the transcripts. A probe over three weeks of this repository's Claude Code transcripts (45,115 tool calls):

- failed calls, as the runtime marks them: 678, mostly ordinary (a `grep` without a match, a denied
  permission, exit 1 as an answer), and followed by a good call after one model call at the median and at
  the 90th percentile, so the number tells nothing apart;
- reads of Jig's internal files: 532; of 36 read by eye, a command was missing in 8 and existed unused in 10;
- answers saying Jig did not understand (an unknown argument, a usage refusal): 602, of which the runtime
  marked only 41 as failed, the rest hidden by a pipe or `;`. 18 of 20 read by eye were real gaps.

The last is the signal worth having, and fixing what it showed was cheaper than counting it (`--help`,
spaced `--files`, task commands missing from `jig help`, `never red` without a reason). To count again,
search the output of the calls for `jig: error:` lines naming an unknown argument or a usage, never the
runtime's mark of a failed call. A count would keep only the command's name, a flag's name from Jig's own
words, a number and a day: a transcript holds a customer's code and secrets.

## Known gap

Nothing rotates `.ai/runtime/housekeeping.log`, and this domain is the reason it now has
to be kept. A retention rule for it is an open question ADR-0027 created and did not
answer.
