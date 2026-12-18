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
  - "next/ts/src/core/*/sqlite.ts"
  - next/ts/src/core/housekeeping/external-review.ts
summary: Why a task's time and tokens are captured at autopilot stage boundaries, kept in the clone's SQLite metrics store .ai/runtime/jig.db (amended from a JSON Lines journal, which is imported), and how jig metrics reads it.
reviewed_at: 2026-12-18
---
# A task's metrics are captured at the end of each stage into a local store (a journal, now the SQLite metrics store)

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
- **Amendment (2026-12-17, task `metrics-store`, spec `metrics-db`): the journal becomes a SQLite database.**
  The facts are the same; where they are kept changes. Every reader parsed the whole journal and rebuilt "the
  last line wins" itself, and Jig UI or an analytics product would have had to do the same.
  - **Where.** `<clone root>/.ai/runtime/jig.db`, gitignored, one per clone, opened through `node:sqlite`
    (Node 24.15 is the floor, adr-20261217-jig-needs-node-24-15) only in `core/os/sqlite.ts`, reached through `core/storage/sqlite.ts`; the schema,
    the import and the reads and writes are `core/metrics/store.ts`. WAL and a busy timeout; the database is
    opened for one operation and closed after it (4 processes × 300 writes measured at about 1 ms a write).
  - **Entities now, columns later.** A table per kind of fact: `clone`, `task`, `stage`, `usage` (tokens per
    stage, model and speed; a row with no stage is a closed task's sum), `finding`, `event` (a fact with no
    table: kind, task, time, JSON), and `review_round`, `ship`, `ci_run`, `verify_run`, `tool_failure`,
    `context_given`, `defect_link` with keys only, for the metric tasks of spec `metrics-db` to add columns.
    `task`, `stage` and `finding` keep a field with no column in `extra` (JSON), so nothing a writer passes is
    dropped. Every row has `at`; `housekeeping.extract_ttl` deletes rows by it.
  - **The schema is numbered by `PRAGMA user_version`** (1 now), a contract for readers outside Jig. Migrations
    run forward on opening, never down; a database of a version this Jig does not know is not touched: a write
    is skipped with one line on stderr, `jig metrics` refuses, `jig context` names no past findings.
  - **Keys replace "the last line wins"**: a task by id, a stage by (task, stage, from, to), a finding by (task,
    finding id), each replaced only by a row whose `at` is not older. A retried purge no longer repeats findings.
  - **The JSON Lines journal is imported, repeatedly and without renaming it**: every opening reads
    `extract.jsonl` from the offset the last import reached (from the start when its first bytes changed, after an
    older Jig trimmed it). `stage`, `task` and `finding` lines go to their tables, a line of another kind to
    `event`, and a line that cannot be read or is of another `v` to `event` as `unplaced` with the raw line as its
    unique source: counted and named on stderr and in `jig metrics` (`unplaced_lines`), never dropped without a
    word. The spec named a rename to `extract.jsonl.imported`; it was not done because older builds in the same
    clone (worktrees on older branches, `main` during the epic) go on reading and writing the journal, and a rename
    would take their past findings away. This Jig no longer writes or trims the journal.
  - **Opening may create.** `jig metrics` creates the database (and imports the journal) on its first opening;
    `jig context` and the other readers create it only when there is a journal to import, and otherwise read
    nothing. Either way they write `jig.db` and nothing else. `jig context --format paths` never opens it.
  - **A failed write says so** in one line on stderr when the command has an output, and still never fails or
    delays the command.
  - **A stable project id**: the clone's oldest root commit (`git rev-list --max-parents=0 HEAD`), kept in `clone`
    once and given by `jig metrics --json` as `project_id`; `project` stays the directory's name.
  - `jig metrics --json` keeps its keys: `journal` names `.ai/runtime/jig.db` and `journal_version` the schema
    version.
- **Amendment (2026-12-18, task `metrics-finding-finder`, spec `metrics-db`): who found a finding, and in which review round.**
  - **In the ledger.** A findings ledger line gains two trailing fields, the finder and the round; older lines of seven fields
    still read, as "recorded before Jig kept them". `jig task finding add --found-by review|verify|ci|pull-request|after-merge`
    names the finder; without it, the stage the task's autopilot run is in gives it (a review stage: `review`, `verify`:
    `verify`), and anything else leaves it empty, never a guess. The round is how many review stages the run had entered
    when the finding was recorded (`review_rounds`' own count, 0 before the first review), empty without a run.
  - **In the store.** The `finding` row's `finder` and `finder_source` columns take the finder and where it came from, or why
    it is missing. The round and its source have no column yet: they live in the row's `extra` and read back with it, and the
    schema stays 1. A migration from one worktree would have moved the clone's shared `jig.db` ahead of the builds the phase's
    other tasks run; the `round` column comes when the phase's migrations are numbered together.
  - **In `jig metrics --json`.** A task's `findings` gains `by_finder` (the five finders and `unknown`) and `items` (each
    finding's severity, status, finder, round and what is missing of them), from the live ledger or the stored rows; the
    task row is unchanged.
  - Findings from pull requests and after a merge are recorded by hand with `--found-by`; capturing them from the forge is
    `metrics-external-review`'s and `missed-findings-review`'s.
- **Amendment (2026-12-18, task `metrics-external-review`, spec `metrics-db`): external reviews on the pull request.**
  - **Where it is read.** Housekeeping, in the moment it moves a closed task with a `pr_url` to the trash and only outside
    `--dry-run`, asks the forge once for the reviews of that pull request (`core/housekeeping/external-review.ts`): GET only, the
    clone's own account through `Forge`, four REST calls on GitHub and two `glab api` calls on GitLab, never a field, an input or
    a method (they would count as writes and forget the run's remembered forge reads). `jig metrics` still never touches the
    network. The answer is kept in the workspace file `external-review` (the field itself, or `{"unavailable": "<why>"}`),
    the way `change` is kept for the day the branch is gone; a purge tried again reads the forge again and replaces it.
  - **In the store.** `deriveTask` reads that file into the task's `external_review` field, which the `task` row keeps in
    its `extra` and reads back with it; the schema stays 1 and no migration ran. A line written before the field has none, and
    `jig metrics` says `recorded before Jig read external reviews`.
  - **What null says.** The whole field is `null` with its reason in `missing.external_review`: no pull request recorded; a
    live task (the forge is read at the purge, never by `jig metrics`); no forge, or the forge's list of pull requests did not
    answer; the pull request is on another forge than the clone's; a call failed; or a full page of 100 reviews, review
    comments or events, which would undercount or miss the `ready_for_review` the wait counts from. `first_review_seconds` is `null` on its own when nobody but the author reviewed it.
  - **Forge counts and ledger findings are never summed.** `external_review.comments` is what the forge holds;
    `findings.by_finder.pull-request` is what someone entered in the ledger; the internal `review_rounds` and
    `external_review.rounds` are separate counts.
- **Amendment (2026-12-18, task `metrics-verify-runs`, spec `metrics-db`): every `jig verify` run.**
  - **Where it is written.** `cli/run.ts`, once `runVerify` has returned and so once the run has given the clone back,
    calls `core/metrics/verify-runs.ts`, which writes one `event` row of kind `verify_run`: `task`, `result` (`pass` for exit
    0, `fail` for 1, `incomplete` for 3, else `other`), `code`, `seconds` (the run's wall time, the wait for the clone
    included), `seconds_waiting` (the wait, told by `cmdVerify` through its optional `onClone`; `null` for a run that never
    took the clone: a carried green run, an inert pass, a refusal before the checks), `checked` and `scope`.
  - **Not the `verify_run` table.** That table holds keys only, and a migration from one worktree would move the clone's
    shared `jig.db` ahead of the builds the phase's other tasks run; the schema stays 1. `verifyOf` is the only reader of
    these events, so a later migration that gives the table its columns moves them in one place.
  - **Which runs.** A checkout with exactly one current task: a run with no task belongs to no row of `jig metrics`, and a
    clone with no task at all (CI, a fixture) gets no store. `--list`, `--explain` and refused arguments are not runs.
  - **Silent, unlike other writes.** A store that cannot be written changes nothing `jig verify` prints or returns, not even
    the one stderr line "A failed write says so" gives other commands: verify's output and exit status are what red-first,
    the loop record and agents read.
  - **In `jig metrics --json`.** Each task, live or closed, gains `verify` (`runs`, `red`, `incomplete`, `seconds`,
    `seconds_waiting`), `null` with `missing.verify` when none was recorded; `by_class`, `by_week` and `by_runner` gain
    `verify_runs`, `verify_red` and `verify_seconds` over the tasks that have runs. Red is exit 1 only: exit 3 asks for the
    run again.
