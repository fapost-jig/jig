---
id: adr-20261216-jig-notices-a-run-going-in-circles
type: adr
status: accepted
date: 2026-12-16
domains:
  - task
  - skills
paths:
  - next/ts/src/core/task/stuck.ts
  - "skills/jig-autopilot/**"
summary: Why Jig keeps its own record of an autopilot run's repeated steps (the loops file), advises a changed approach on a repeated edit, failing check or review place, stops the run on the third identical refusal, and shows a run with no sign of work for an hour as an attention item; and the hypothesis this is judged by.
reviewed_at: 2027-01-01
---
# Jig notices an autopilot run going in circles: advice on a repeated step, a stop on the third identical refusal, and an attention item for a run that shows no sign of work

## Context

An autopilot run has one mechanical brake, the repair limit (2 per run, adr-20260921-autopilot-runs-a-task-to-its-stops). It counts
attempts and never compares them: two identical repairs cost the same as two different ones. Two real runs showed what that
misses:

- An agent waited three hours on a command that read standard input from an empty variable. Nothing was written to the journal and
  no file changed. Jig does not run while the agent is stuck, so nothing in Jig could notice; only someone looking from outside
  could, and nothing told them.
- Another agent spent both repairs on two stale test expectations outside its own files: `jig verify` went red on the same check
  after each repair. A line saying "a test outside your change asserts what your change altered on purpose: update that
  expectation" at the second repair would very likely have saved the run.

Jig also never kept its refusals: a command that refused three times the same way left no trace, only the agent's patience.

## Decision

Jig keeps its own record, judges by it and by git, and never by what the agent says of itself.

1. **One new record**, `.ai/workspace/tasks/<id>/loops` (schemas/state.md): TSV `<UTC ISO>\t<kind>\t<signature>\t<change>\t<text>`, kinds
   `refusal` (a refused `jig task ship|set|gate|receipt|finding|land|artifact`; a `receipt --check`, `receipt --since-review` or `artifact read` is a question, and never counts),
   `red` (a failed `jig verify`, for the task whose branch is checked out), `repair` (a `jig task autopilot <id> repair`, with the
   highest `F<n>` of the findings ledger and the hash of the task's own change, the receipt's `diffHash`). Appended like the
   autopilot journal, and **only while the task's `autopilot` is `on`**: work without autopilot records nothing and hears nothing.
   The current run's window is the lines since the journal's last `start` or `resume`.
2. **Signals on `repair`, advice only.** From the second repair of a run `repair` prints `stuck: <words>` after `repair n/2` and
   journals each as a `stuck` event, when: the change hash equals the previous repair's (or an earlier one's); the last `red` before
   this repair has the signature of the last `red` before the previous one and came after it; a P0/P1 of this review round lies in
   a file that had a P0/P1 in an earlier round (rounds are cut by the `F<n>` mark each repair row carries). The exit code is
   unchanged. At the limit (third call) the stop reason gains `; going in circles: <first signal's words>`.
3. **A repeated refusal is advice, then a stop.** The signature is `task <verb>: <code>: <first line of the message>`, digit runs
   as `#`, white space collapsed, at most 200 characters. The second identical signature in the window prints `jig: stuck: …` on
   stderr and journals `stuck`; the third sets `autopilot` to `stopped`, journals `stop` ("going in circles: jig task <verb>
   refused three times the same way: <text>"), notifies like any stop, and says so on stderr. The command's own exit code is
   unchanged. Codes that mean waiting, not failing, never count: `write-busy`, `stale-revision`, `verify-running`, `ship-running`,
   `ci-pending`, `forge-unavailable`, `mergeable-unknown`, `checkout-in-use`, `autopilot-running`, `autopilot-stopped`. A red
   `jig verify` is not a refusal: it has `repair` and its limit.
4. **No sign of work, seen from outside.** `jig status` (page and `--json`) gains the attention item `autopilot-stalled`: the run is
   `on`, not paused, not waiting for CI in a `jig task ship`, and the latest of the journal's last line, the modification times of
   the files in the task's workspace and those of the changed files in its worktree is more than 60 minutes old. Git is asked only
   for runs whose journal is already that old, so `jig status` stays fast. A hung agent sees nothing itself; the person (page, board)
   or the coordinator at its next `jig status` acts. The plain and terminal reports do not list it.
5. **Words for the agent and the person**: `jig-autopilot` §2 says a `stuck:` line is Jig's advice and the agent changes its approach,
   never repeats the step; a stop for going in circles is treated like the repair limit (§3 attended: ask how to proceed; §5
   unattended: a draft). The report gains **Going in circles, noticed by Jig**. Thresholds are fixed in code, like the repair limit.

The record is read only by `core/task/stuck.ts`. It touches no task-metrics place and not the findings ledger's format.

## Alternatives

- **Stop at the second identical refusal.** Rejected: running a command again after CI restarted or a file was fixed is legitimate,
  and a stop in an unattended run means a draft instead of a merge. Advice at the second, stop at the third.
- **Configuration keys for the thresholds.** Rejected for now (zero-config): the numbers are fixed as the repair limit is; a key
  appears if the measured runs show the number wrong.
- **A Telegram message for a stall.** Rejected in this slice: a message needs something that runs periodically, and a hung session
  runs nothing of Jig's. A message is its own task once there is something to wake it.
- **Infer circles from the agent's `--reason` text.** Rejected: the agent's account of itself is the thing being checked, and
  text comparison is fragile; the change hash, the verify signature and the ledger are facts.
- **A record in task-metrics' extract journal.** Rejected: a signal needs the current run, not a summary made when the run closes.
  Task-metrics should later read `loops` for refusals by code and for verify runs rather than keep a second record.

## Consequences

- A run that repeats a step is told so in words and with another way; a run that repeats a refusal three times stops before it burns
  its whole session. A run that does nothing for an hour is on the status page.
- One more file per task workspace that has a run, written only during a run; one more journal event, `stuck`, which every reader
  of the journal already skips.
- Each refused `jig task` command of a running task costs a few git calls for the change hash; recording never fails the command.
- The text and terminal reports do not show `autopilot-stalled`; a reader of `jig status --json` or the page sees it.
- A false alarm is cheap (advice a run may ignore); a false stop is the cost of the third-refusal rule, hence the waiting codes.
- Maintained: the list of waiting codes next to the code list in `core/errors.ts`; the `stuck` wording in the skill.

## Expected effect (hypothesis)

- **H1.** A run in a loop of refusals stops at the third identical refusal instead of running to the end of the session.
- **H2.** A run with no movement shows on the status page within 60 minutes, not hours (the standard-input case).
- **H3.** The share of autopilot runs that reach the repair limit falls: the advice at the second repair lets the agent change
  approach (baseline: the journals of runs before this task).
- **H4.** False alarms are rare: at most 1 in 10 `stuck` signals falls on a run where the next attempt of the same approach would
  have passed.

Judged after 20 autopilot runs by the `stuck`, `stop` and `repair` events of their journals (`improvement-hypotheses` is to make
that mechanical). Refusals by code and verify runs come from `loops`. Later, task-metrics can add the seconds per stage (a median per
stage as the "no movement" threshold instead of one hour) and a stage's tokens without journal lines as a second sign of spinning.

## Amendment (2027-01-01): a reviewer's refusals never stop the run

On 2026-12-17 a re-review subagent called `jig task finding add` with wrong arguments three times, and the third refusal
stopped an unattended T3 run whose code was ready. A reviewer is a subagent in the worker's own checkout with nothing
that names it, so it is told apart by the command and the stage together.

- **The reviewer's refusal** is a refused `jig task finding …`, or `jig task receipt … --stage` (without `--fixes` or
  `--evidence`), while the journal's last `stage` mark of the run is `review`, `architecture-review` or
  `independent-review`. It is recorded in `loops` as `review-refusal` and counted apart, so it never adds to the
  worker's identical refusals after the stage changes.
- **It never stops the run.** From the second identical one Jig prints the command's form, taken from its usage, on
  stderr; the journal gets one `stuck` line, at the second.
- **Everything else stops the run as before**: `set`, `gate`, `ship` and `receipt --fixes` during a review, and every
  command outside one. Decision 3 above holds for those.
- **Accepted:** the worker's own `finding` and `receipt --stage` calls made while the last mark is still a review stage
  (after a `repair` with no new mark, or when a coordinator enters an external reviewer's findings) do not stop the run
  either. The advice still reaches it.
- **Rejected:** excepting the command alone (a worker looping on `finding set` while repairing would never stop), and
  excepting the stage alone (so would a coordinator's `set`, `gate` or `ship`).

The reader agent files (`adapters/*/agents/`) give the form of `finding add` once.
