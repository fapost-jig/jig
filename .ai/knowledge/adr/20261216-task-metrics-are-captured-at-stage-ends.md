---
id: adr-20261216-task-metrics-are-captured-at-stage-ends
type: adr
status: accepted
date: 2026-12-16
domains: []
paths:
  - "next/ts/src/core/metrics/**"
  - next/ts/src/cli/metrics.ts
  - "next/ts/src/core/measure/**"
summary: Why a task's time and tokens are captured at autopilot stage boundaries into a local append-only extract journal, and how jig metrics reads it.
reviewed_at: 2026-12-16
---
# A task's metrics are captured at the end of each stage into a local extract journal

## Context

ADR-0027 decided that measurement is derived on demand and nothing is stored, and named stage timing,
session count and token cost as recorded nowhere. Spec `self-improvement` needs exactly those numbers:
whether a change to a skill or a rule helped can only be judged against what tasks cost before and after.
Two facts make "derive on demand" impossible for them. A task workspace goes to the trash when it closes
and is deleted after `housekeeping.trash_ttl` (7 days), so a weekly review over a four-week window finds
nothing. And Claude Code deletes its session transcripts, the only record of tokens, after about 30 days.
What is not read while it exists is gone. The owner recommended keeping an extract, not the tasks
(task `task-metrics`, 2026-12-15).

## Decision

- **One extract journal per clone**: `<clone root>/.ai/runtime/extract.jsonl`, gitignored, on this machine
  only; nothing is sent anywhere. JSON Lines, every line opening with `"v"` (the line format, raised only by an
  incompatible change), `"kind"` and `"at"`. Kinds now: `stage`, `task`, `finding`. Lines are only appended,
  one write each; a reader skips a line it cannot parse or whose `v` it does not know, and the last `task`
  line of a task wins. Writing to it never fails or delays the command that writes.
- **Stage lines are captured at the boundaries the autopilot journal already records**: `jig task autopilot
  <id> stage|stop|end|handover` closes the stretch since the previous boundary and appends its time and, for
  Claude Code, its tokens per model and speed. Nothing new is asked of the agent: time comes from the journal
  the autopilot already writes, tokens from the runtime's own transcript.
- **Tokens are attributed to a task by transcript, not by session.** Subagents share their parent's session id,
  and one coordinator session runs many tasks, so the task's own transcripts are the ones that marked its
  stages (`jig task autopilot <id> stage`), plus the subagents they started (their `meta.json` `toolUseId`), to a
  fixpoint — never one that only ran `start`: a coordinator that starts a wave's runs marks none of their stages,
  so its tokens and the other tasks' agents stay out. They are found again at every boundary among the files
  written since the stretch began, so a resume in a new session needs no cache. Messages count by their
  timestamp inside the stretch, once per `message.id`. The transcripts are found
  from `CLAUDE_CODE_SESSION_ID` under `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/`; no runtime hook is added
  (ADR-0024). Codex transcripts are not read yet.
- **Tokens are stored, money is computed when read**, from a price table in Jig dated by `prices_as_of` and
  updated by releases. It is an estimate at Anthropic API list prices: under a subscription nothing is billed
  that way, and `jig metrics --json` says so (`cost_basis`). An unknown model or a non-standard speed has no
  cost, never a guessed one.
- **The task and its findings are written when housekeeping moves the workspace to the trash**, the last
  moment the workspace is whole; a workspace that still exists is derived on the fly by the same function. The
  change size is also recorded by `jig task ship` before it lets a merged branch go, and by `autopilot end`
  when ship did not.
- **Missing is null, never zero**, and names its source or the reason it is missing.
- **Housekeeping trims lines older than `housekeeping.extract_ttl`** (default `180d`), renaming the journal aside first so a line appended meanwhile
  is never lost; the last `task` line and the last line of each finding win, by `at`. Keeping a line an
  undecided proposal still names arrives with the proposals (`missed-findings-review`).
- **`jig metrics [--task <id>] [--since <date>] [--json]`** reads the journal and the live workspaces, writes
  nothing and never touches the network; its `--json` shape is pinned in `schemas/json.md`.

## Alternatives

- **Keep deriving on demand (ADR-0027).** Rejected for these metrics only: their sources are deleted (the
  trash after 7 days, transcripts after about 30) before any weekly or monthly reading. `jig measure` keeps
  deriving what it derives.
- **Instrument the stages with a `jig task event` the skills call** (rejected in ADR-0027). Still rejected:
  no new claim is introduced; the boundaries are the autopilot journal's existing records.
- **`.ai/runtime/metrics/`, a store per tool** (rejected in ADR-0027 as storage cost for nothing). What changed
  is that the data now dies before it is read; one journal serves every item of spec `self-improvement`
  instead of one store per tool.
- **A journal shared through git.** Rejected for now: merge conflicts on every branch and noise; reopen when a
  team needs another member's history.
- **Store the cost.** Rejected: a corrected price would leave every past line wrong.
- **Read `transcript_path` from a runtime hook.** Rejected: it needs a hook in the runtime's configuration,
  which Jig never edits (ADR-0024), and the session id already names the transcript.

## Consequences

- `.ai/runtime/` now holds a journal whose line format is an interface: `jig metrics` and the later items of
  spec `self-improvement` read it, and Jig UI reads `jig metrics --json`. A field is added compatibly; an
  incompatible change raises `v`.
- Tasks run without autopilot, and runs under Codex, get no stage times or tokens yet (filed: 
  `metrics-attended-stages`, `metrics-codex-tokens`); CI, verify runs and who found a finding are filed too
  (`metrics-forge-ci`, `metrics-verify-runs`, `metrics-finding-finder`).
- The price table must be kept current by releases; an outdated one makes old and new costs equally wrong,
  never inconsistent, because cost is computed on read.
- Reading Claude Code transcripts depends on their undocumented layout. When it changes, capture writes
  `tokens: null` with the reason, and times still record.
- **Amendment (2026-12-16, task `autopilot-runner-setting`).** Two compatible additions, `v` unchanged:
  the `stage` line that closes a run's `start` stretch carries `context_start` (the context of the first
  request of the task's root transcript at or after the run's start) and `context_start_source`; and the
  autopilot journal gains two events that are no points of a run, `runner` (written by `start --runner`)
  and `pickup` (the coordinator finishing a run its agent left), read as `autopilot.runner` and
  `autopilot.pickups`. The rule that a coordinator marks no stage of a task holds after a pickup too:
  a stretch it closes then has `tokens: null` with an `unavailable: after a pickup` source, which the
  task's sum skips.
