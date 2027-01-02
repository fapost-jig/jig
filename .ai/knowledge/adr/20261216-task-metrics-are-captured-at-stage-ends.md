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
  - next/ts/src/core/housekeeping/ci-runs.ts
  - next/ts/src/core/housekeeping/housekeeping.ts
summary: Why a task's time and tokens are captured at stage boundaries (an autopilot run's, or the stage marks context resolve writes for a task without one), kept in the clone's SQLite metrics store .ai/runtime/jig.db (amended from a JSON Lines journal, which is imported), and how jig metrics reads it.
reviewed_at: 2027-01-02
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
  (ADR-0024). Codex's session logs are read too (amendment of 2026-12-18 below).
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
- Added since, each in an amendment below: stage times and tokens of tasks run without autopilot
  (`metrics-attended-stages`), tokens of runs under Codex (`metrics-codex-tokens`), CI (`metrics-forge-ci`), verify runs
  (`metrics-verify-runs`) and who found a finding (`metrics-finding-finder`).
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
  - **The schema is numbered by `PRAGMA user_version`** (1 now), a contract for readers outside Jig
    (no longer: amendment of 2027-01-02, task `JIG-44-metrics-contract-and-docs`, below). Migrations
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
    nothing; a `jig context resolve` of a named task and stage writes what it gave and so creates it (amendment of
    task `JIG-30-context-size`). Either way they write `jig.db` and nothing else. `jig context --format paths` never opens it.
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
- **Amendment (2026-12-18, task `metrics-attended-stages`, spec `metrics-db`): stages without autopilot, and what a stretch's
  transcripts say.**
  - **The stage mark of a task without a run is the call the skills already make.** Every stage skill enters its stage with
    `jig context resolve --task <id> --stage <s>`; for a task that never had an autopilot run, or whose run a person took over
    (`handover`), that resolve appends `<UTC>\tstage\t<s>` to the workspace file `stages` (the autopilot journal's line format, so
    `segments`, `reviewRounds` and `stageInProgress` read it as they are; `core/metrics/marks.ts`). A run that is on or stopped is
    the source of its own stages, and after a run's own `end` a resolve is the coordinator closing the task, so neither marks. The
    stage already in progress is no new mark (a second review reader, a delegated implementer). A non-draft `jig task ship` writes
    `end` right after its commit. Each mark closes the stretch before it as a `stage` row (`source: "stage marks"`), exactly as an
    autopilot boundary does (`source: "autopilot journal"`). No new command is asked of the agent: the alternative of a
    `jig task stage` the skills would call stays rejected. Plan and design resolve no context, so their time counts in the stage
    before them; a ship's own wait for CI comes after `end` and is in no stretch.
  - **A task's own transcripts without a run** are the files in which a Bash call ran `context resolve` with `--task <id>` (as its
    own word) and `--stage`, and their subagents, as for a run; the autopilot needle is unchanged, so a coordinator reading a task's
    context never becomes its root.
  - **What a stretch's transcripts say is kept on its row, never read again**: `jig metrics` still opens no transcript. In the
    row's `extra` (schema 1, no migration in this phase wave; `autopilot decide` recorded it): `session` (the Claude Code session
    that closed it), `subagents`, `tool_calls` by tool, `tool_errors`, and the split of its time — `person_seconds` (idle time
    before a person's prompt in the main thread), `ci_seconds` (Bash calls of `task ship`, `run watch`, `pr checks`, from the call
    to its result; a call whose result is not written yet counts nowhere) and `agent_seconds` (the rest) — with `split_source`;
    `effort` is `CLAUDE_EFFORT` of the process that closed the stretch (a subagent's is not known), with `effort_source`. All of
    it is null when the transcripts are not known, and `tokens_source` says why. Runs get the same fields.
  - **A task's numbers from marks**: `stages`, `seconds.total` (first mark to the last `end`, whatever marks trail it: closing
    the task after it landed resolves `consolidate` again), `seconds.waiting_person` (the rows' person time) and `review_rounds`
    (entries into a review stage). A handed-over task keeps its run's stages, total and waiting, followed by the stages of the
    marks at or after the `handover` (jig-task resolves the first stage before `autopilot start`, and that mark is the run's
    time), and its rounds are the two added; a finding recorded without `--found-by` takes its finder and round
    from the marks as from a run. `seconds.waiting_ci` is now the sum of the rows' CI time, for both kinds.
  - **Jig's refusals by code.** A refused `jig task <verb> <id>` of a task with state (the verbs the loop record watches, and
    `autopilot`, `start`, `pause`, `resume`, `waive`; never a question) is an `event` row of kind `refusal` with `{verb, code}`,
    written in silence whether a run is on or not; `jig metrics` counts them by code. The `loops` record is unchanged.
  - **Costs.** A marking resolve and a ship's `end` append to the workspace, which raises the clone's revision; resolve's output
    and exit status are unchanged. A refused task command opens the store.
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
- **Amendment (2026-12-18, task `metrics-cost-after-pr`, spec `metrics-db`): the cost after the pull request.**
  - **A ship is a recorded fact.** Each `jig task ship` that got past its commit writes one line of kind `ship`: when it
    began and ended, its level, outcome and forge code, its number among the task's ships, and the cause of a repeated ship
    read from the one before (`ci` for a red, empty or pending CI, `conflict` for a landing that conflicted, `refused` for a
    forge refusal or stale release notes, `unknown` otherwise — a pull-request comment is `metrics-external-review`'s to see).
    Like the round above, it has no column yet: the `ship` table keeps its keys and the lines are `event` rows, schema 1.
  - **The split is made at capture.** The first ship's start is the task's pull-request boundary. `jig metrics` opens no
    transcript, so the capture of a stretch that ends after the boundary also reads the tokens from the boundary on and keeps
    them on the `stage` row (`tokens_after_pr`, with its source). A stretch an older Jig captured after a ship is unknown, never
    counted as before.
  - **What it measures.** The task's own agents, as everywhere here: a coordinator that ships and fixes after the pull request
    marks no stage, so its work is not in `after_pr`. The time until merge is known when `jig task ship` merged or landed the
    pull request; a merge outside Jig is `null` with its reason.
  - **A repeated ship needs a stretch (2026-12-23, task `finish-metrics-db`).** The stage marks' `end` at a ship's commit closes
    nothing when the last mark is the previous ship's `end`, so the work between two ships of a task without a run (CI red, a fix
    with no stage entered, a second ship) is in no stretch. A ship after the first that begins inside no captured stretch (its
    `from` between a stretch's `from` and `to`, a pickup's stretch not counted), when the last stretch that ended before it is
    one of the stage marks, makes `after_pr.tokens` and the costs read from it `null` with that reason, never a measured zero
    next to a repeated ship. After a run's own stretch the work is the coordinator's and stays out, as above. Capturing that
    work instead would need a stretch no stage skill entered, a change of the mark model, and was not taken; a stage entered just
    before the later ship still leaves the work before that mark in no stretch, the marks' known gap.
- **Amendment (2026-12-18, task `metrics-forge-ci`, spec `metrics-db`): CI runs on the pull request, and its times.**
  - **Where it is read.** In the same moment and the same way as the external reviews above: housekeeping, moving a closed
    task with a `pr_url` to the trash outside `--dry-run`, asks the forge once (`core/housekeeping/ci-runs.ts`), GET only,
    the clone's own account through `Forge`, sharing the reviews' guards (no pull request, no forge, another forge). GitHub:
    the pull request (already remembered by the run), its branch's workflow runs of event `pull_request`, and each run's jobs
    of every attempt, a page of 100 at a time up to 10 pages; only when that list holds no run of the pull request, the
    branch's `push` runs instead (never both: a project that runs on both would count every commit twice), matched by the
    pull request's commits (one more GET), since `jig task ship` pushes before it opens the pull request. GitLab: the merge
    request, its pipelines and each pipeline's jobs, retried ones included. `jig metrics` still never touches the network.
    The answer is kept in the workspace file `ci-runs` (the pull request's times and the CI apart, each the field or
    `{"unavailable": "<why>"}`); a purge tried again reads the forge again and replaces it.
  - **In the store.** `deriveTask` reads that file into the task's `ci` (runs, reruns, red runs and jobs by name, run time,
    runner wait, the wall time CI was queued or running) and `pull_request` (opened, merged, and the seconds to each from the
    task's first autopilot start (no longer: amendment of 2027-01-02, task `JIG-44-metrics-contract-and-docs`, below)) fields, which the `task` row keeps in its `extra`; the schema stays 1, no migration ran, and
    the `ci_run` table still holds keys only, for the migration the phase numbers together.
  - **The time split is not changed.** `seconds.waiting_ci` stays the agents' own waits for CI in the transcripts
    (`metrics-attended-stages`, above); the forge's CI time is `ci.wall_seconds`, which also covers CI after the run ended.
    One field never has two sources.
  - **What null says, never a low count.** `ci` is `null` with its reason when the forge was not read, a call failed, more
    than 30 runs, a full page of runs or commits, more than 1000 jobs in one GitHub run, or no run of either event on the
    branch (a project with no CI is not a measured zero). A job GitHub lists again under a later attempt with an earlier
    attempt's times (a rerun of the failed jobs only) is not an execution of that attempt. `workflow_run` runs are not
    counted: a workflow that reruns another shows as the original run's `run_attempt`.
- **Amendment (2026-12-18, task `metrics-verify-runs`, spec `metrics-db`): every `jig verify` run.**
  - **Where it is written.** `cli/run.ts`, once `runVerify` has returned and so once the run has given the clone back,
    calls `core/metrics/verify-runs.ts`, which writes one `event` row of kind `verify_run`: `task`, `result` (`pass` for exit
    0, `fail` for 1, `incomplete` for 3, else `other`), `code`, `seconds` (the run's wall time, the wait for the clone
    included), `seconds_waiting` (the wait, told by `cmdVerify` through its optional `onClone`; `null` for a run that
    started no checks: a carried green run, an inert pass, a refusal before the checks), `checked` and `scope`. Since the task
    `monitor` also `tests_passed` and `tests_failed`, told by `cmdVerify` through its optional `onTests`: the tests its test
    programs counted for Jig, `null` where none does. Since the task `monitor-steps-by-folder` also `first_failed` and
    `first_failed_at`: the name of the first of them that failed, and when. Since 2027-01-01 also `test_files_only` (a
    `--files` run that named only test files, told by `onNamed`) and `queue_skipped` (it did not wait for the clone's holder,
    told by `onClone`'s second argument): both on every new run, whatever the settings; an event without them is older, and of
    it neither is known (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
  - **Not the `verify_run` table.** That table holds keys only, and a migration from one worktree would move the clone's
    shared `jig.db` ahead of the builds the phase's other tasks run; the schema stays 1. `verifyOf` reads
    these events, and `jig monitor` through its own read-only query (adr-20261226-jig-monitor-reads-what-runs-now): a later
    migration that gives the table its columns moves both.
  - **Which runs.** A checkout with exactly one current task: a run with no task belongs to no row of `jig metrics`, and a
    clone with no task at all (CI, a fixture) gets no store. `--list`, `--explain` and refused arguments are not runs.
  - **Silent, unlike other writes.** A store that cannot be written changes nothing `jig verify` prints or returns, not even
    the one stderr line "A failed write says so" gives other commands: verify's output and exit status are what red-first,
    the loop record and agents read.
  - **In `jig metrics --json`.** Each task, live or closed, gains `verify` (`runs`, `red`, `incomplete`, `seconds`,
    `seconds_waiting`), `null` with `missing.verify` when none was recorded; `by_class`, `by_week` and `by_runner` gain
    `verify_runs`, `verify_red` and `verify_seconds` over the tasks that have runs. Red is exit 1 only: exit 3 asks for the
    run again.
- **Amendment (2026-12-18, task `metrics-unattributed-spend`, spec `metrics-db`): the project's whole spend, and the part no task carries.**
  - **Why.** A task's tokens are the transcripts that marked its stages; what the coordinator, research, reviews of a colleague's
    pull request and empty sessions spend is in no task. An external dashboard counted by the session's branch and put 98% on
    `main`, so neither the branch split nor the task sum alone says what the project cost.
  - **Read by housekeeping, once a day, never by `jig metrics`.** Outside `--dry-run`, housekeeping reads Claude Code's transcripts
    and keeps each UTC day's tokens by model and speed (`core/metrics/spend.ts`); `jig metrics` reads only the kept days and still
    opens no transcript. The days are kept because Claude Code deletes transcripts after about 30 days.
  - **This project's transcripts only — a read outside the repository, bounded by folder name and then by `cwd` (2026-12-23, task `metrics-spend-accuracy`).** Claude Code keeps
    a directory's transcripts in `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/<name>`, where the name is the path with every character
    outside `[A-Za-z0-9]` turned into `-` (the runtime's undocumented layout). The project's directories are the clone's main
    checkout, each path `git worktree list` gives, and `<worktree root>/<id>` for every task id Jig knows (a workspace, a `task` or
    `stage` row), the worktree root worked out against the clone and against each listed worktree, logical and physical spellings
    both. The folders read are, by **exact** name, those of these directories and of every directory git tracks at the HEAD of any
    listed worktree, taken below each of them (a session started in `<checkout>/next/ts` has a folder of its own). A prefix alone
    never matches: `-…-shop` is a prefix of `-…-shop2` and of a sibling project. Under `projects/` nothing else is opened; the other
    names are only listed, so a session started in a directory git does not track is not counted. The name loses information, so an
    exact match is not proof: `/P/shop-api`, `/P/shop.api` and the subdirectory `api` of `/P/shop` share one folder, and such a
    neighbour's folder is opened. A session in a matched folder (its main thread and its subagents) is therefore counted only when
    the first `cwd` of its main transcript is one of the project's directories or inside one; with no main transcript or no `cwd`
    in it, the folder's name is all there is and it counts. When the matched folders hold sessions and every one of them is rejected
    so, the capture records that as its reason. Tests never read a real transcript: the test runner drops `CLAUDE_CONFIG_DIR` and
    gives each run its own `HOME`.
  - **Counted** like a stage: main threads and subagents (`<session>/subagents/agent-*.jsonl`), each message once by `message.id`
    across all files (a resumed session copies the messages before it), on the UTC day of its line.
  - **Kept without a migration** (schema 1; `autopilot decide` recorded it): one `event` row of kind `spend_day` per runtime and day,
    source `spend_day:<runtime>:<day>`, data `{day, runtime, tokens, files, captured_at, final, partial}`, replaced by source in one
    transaction (`replaceEvents`). Its `at` is the day's start, so `housekeeping.extract_ttl` trims a day no later than its stage
    rows. A capture that cannot read (no configuration directory, no folder of this project) keeps its reason in a
    `spend_unavailable` row, which a later successful capture clears, and `jig metrics` names it in `spend.missing`.
  - **A day settles.** Each capture reads the files written since the start of the earliest day still open (all of them the first
    time), besides a main transcript opened for its first `cwd`, older ones too when every recent session is a neighbour's. A day is read again until an hour after its end; then it is `final` and never rewritten, and no capture makes a day
    smaller: a deleted transcript is no reason to forget what it held. Claude Code deletes a session by its last activity, so
    (2026-12-23, task `metrics-spend-accuracy`) on the very first capture the earliest day, and every day up to and including the UTC day of the oldest such time among the
    counted sessions (each session's latest mtime, main thread and subagents), is `partial`; a recorded day keeps its mark. The
    rules of which sessions count and of `partial` apply from the next capture: recorded days are not rewritten.
  - **In `jig metrics --json`**, a compatible top-level `spend`: the period's tokens and cost, `models` (by model), `by_day` (each day's models,
    the tasks closed that day, the tasks' cost, the cost outside tasks and its share) and the same for the period. A task's cost
    falls on the day its stage stretches ended (`to`), an approximation for a stretch across midnight; a stretch with no tokens is
    counted in `stages_unknown`, which makes "outside tasks" an upper bound; a negative "outside tasks" is shown, not clipped.
    `--since` keeps days; `--task` does not narrow it.
  - **Another runtime** is one more `SpendSource` (`runtime`, `read`, which gives `{days, oldestMs}`, the latter the oldest last
    activity of the sessions it read, or a reason string), whose days are added to the same days. The coordinator's work
    on a task (its `jig … <id>` commands) stays outside tasks in this slice. The tasks' part counts only the token rows of a runtime
    whose spend is read (a row with no `runtime` is Claude Code's): a Codex row of a stage is in no recorded day, so it is left out
    there as well (task `metrics-codex-tokens`).
- **Amendment (2026-12-18, task `metrics-codex-tokens`, spec `metrics-db`): Codex's session logs are read too.**
  - **Where.** `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-*.jsonl` (`core/metrics/codex.ts`), every day's
    directory, the files written since the stretch began: a resumed session appends to the file of the day it began.
  - **Whose.** As for Claude Code, by content and with no session id (whether Codex hands one to the commands it runs
    is not established): the roots are the logs in which a shell call ran `jig task autopilot <id> stage <name>` (`jig`,
    `jig.cmd` or `jig.ps1` where a command starts, a stage name after it), never a message, a call's output, the call that
    spawns an agent with its brief, or a brief as Jig writes one (the command in backticks, `<name>`) handed to a command; their descendants are the logs whose `session_meta` names an
    owned thread as its parent (`parent_thread_id`, or `source.subagent.thread_spawn.parent_thread_id`), to a fixpoint.
  - **What.** `token_count` events carry the session's running total, so a request is the difference of two totals: a
    repeated total counts nothing and a total that fell is a reset. The model and `effort` are the last `turn_context`'s
    (`unknown` before one). A forked thread's log (its `session_meta` names `forked_from_id`) begins with a copy of
    the history it was forked from, which Codex stamps with the time of the copy and follows with `thread_settings_applied`:
    what is before that event only sets the thread's starting total, never the task's spend (its parent may be a coordinator).
    In a thread that is no fork the same event only says its settings changed, and takes none of its spend. Without the event, a `token_count` whose payload
    is one of a log that is not the task's, or one already counted, is such a copy, whatever its time.
    Codex's input includes the cached part: `input` is the non-cached input, `cache_read` the
    cached, and its cache writes stay inside `input`. `speed` is `standard`.
  - **Stored without a migration.** A Codex row carries `runtime: "codex"` and, when known, `effort`, in the `usage`
    columns of the same names that schema 1 already had; a Claude row carries neither, and reads back as before. Rows are
    summed by model, speed, runtime and effort.
  - **Both runtimes in one window** are summed, the source naming both (`claude-code: …; codex: …`); when no log of either
    marked a stage the reason is still `NO_ROOT_SOURCE`, so the pickup rule above holds under Codex too.
  - **Cost.** Prices are Anthropic's: a task with a Codex row has `cost_usd: null` (`unknown model …`), never a guess.
- **Amendment (2026-12-23, task `metrics-model-by-stage`, spec `metrics-db`): models compared within a stage, not role against role.**
  - **Why.** `by_model` sums a model over whole tasks and `by_stage` sums a stage over all models, so a model that coordinates and
    reviews read against one that implements to a plan: a comparison of roles. The number of repeated edits does not see quality
    either (the 2026-12-14 measurement of a T3 gate), so the comparison of implement models is made on the first review round.
  - **Edits are read at capture, like the rest of a stretch's activity.** A stretch's row keeps `edits` in its `extra` (schema 1, no
    migration): by model, `{calls, repeated}`. An edit is a call of `Edit`, `MultiEdit`, `Write` or `NotebookEdit`, counted in the
    window once per call as `tool_calls` is (the two agree); its model is the `message.model` of its line (`unknown` when none). It is
    **repeated** when the previous edit of the same file in the same transcript used the same tool and its result was an error; the
    failed call may lie before the window, and the repeat counts where it was made. `null` when the transcripts are not known, as
    the other activity fields.
  - **The model of implement** is the model with the most edits in the task's `implement` stretches that began before its first
    review stretch (later edits repair what the review read). A tie, no edits, or a stretch captured before edits were counted gives
    `null`, never a partial sum, so every task captured before this amendment has none.
  - **Codex has tokens but no edits.** Edits are read from Claude Code's transcripts only. A model whose tokens on a stretch all came
    from Codex's session logs (a token row with `runtime`) adds nothing to the edit figures of `by_stage_model`, which are `null`
    with the reason in the group's `missing` when nothing else is left, never a measured `0`; an implement stretch with a Codex
    row gives no model of implement.
  - **The first review round** is the findings of finder `review`, round 1, P0 to P2, not dismissed (a dismissal says the finding
    was wrong). It is known only once a review stretch has been captured, for a task with review rounds, and when every finding
    that could count has its finder and round.
  - **In `jig metrics --json`** (compatible): `stages_tokens[].edits`; a task's `implement_model` and `first_review_findings`, each
    with its reason in `missing`; `summary.by_stage_model` (stage, then model: stretches, tokens, cost, edit calls, repeated edits and
    their share) and `summary.by_implement_model` (the median and the share of clean first rounds by the model of implement). New
    names rather than a nested `by_model`, because one name keeps one shape in an answer. The text report adds one line per model of
    implement and nothing else. `autopilot decide` recorded each of these choices.
- **Amendment (2026-12-23, task `metrics-forge-accuracy`): the forge's reviews and CI read on any forge, and whole.** It replaces
  the parts of the `metrics-external-review` and `metrics-forge-ci` amendments above named here; the rest of them stands.
  - **Which forge, host and project.** The guard the two readers share no longer refuses a pull request only because its address
    names no forge Jig knows (GitHub Enterprise, `*.ghe.com`, a GitLab on its own name). The address must not name another forge
    than the clone's, and its host must be origin's where the two can be compared: always for an https origin; an SSH origin may
    name a host of its own, so there a host that differs, after `ssh -G` (asked only then), is enough when the address names the
    clone's forge. Where the hosts differ the field is `null` with `the pull request is on <host>, not on origin's host <host>`;
    with no origin to compare, the address must name the clone's forge, else it is `the pull request is on none, not on this
    clone's forge <kind>`. `gh api` goes to github.com unless it is told another host, so
    every GitHub read of a pull request elsewhere carries `--hostname`. GitLab reads the project the address names (URL-encoded),
    as GitHub already read the repository its address names: a merge request of another project is no longer read as origin's
    merge request of the same number; an address whose path is origin's is still asked as glab's `:id`, so with an https origin
    a GitLab served under a path of its host is read as before (an SSH origin's path lacks that prefix: there it is `null`).
  - **Both lists of GitHub runs, never doubled.** "Never both" is replaced: the branch's runs of the `pull_request` event and of
    the `push` event are read and counted as one set, because a project may split its workflows by event (tests on push, a labeler
    on pull_request) and the push list was then never read. A push run is dropped when a counted `pull_request` run of the same
    workflow is on the same commit (one workflow on both events is one run). A push run counts when it was created between the
    opening and the close, or before the opening, or with no time, on one of the pull request's commits (the ship's own push); the commits are
    asked for only when such a run is left. A rebase and force-push no longer loses the runs of the replaced commits made while
    the pull request was open; a push made before the opening on a commit later replaced cannot be told from an earlier pull
    request's run of the branch and is not counted, a limit `schemas/json.md` names. A push list the forge did not give, or a full
    page of it, is `ci: null` with its reason even when the `pull_request` list was whole: it may hold runs.
  - **GitLab attempts by stretch.** A job retried in its pipeline stays in the pipeline, so a pipeline is split into attempts at the
    moments nothing of it was queued or running for 30 seconds or more; a job counts from when it was queued (`started_at` less `queued_duration`, else
    `created_at`). Idle hours before a retry are in no time, as GitHub's rerun of a run is a new attempt; `red_runs` counts the
    stretches with a red job. Without `queued_duration` a job of a later stage counts from its pipeline's creation and can hold two
    stretches together.
  - **Still not here.** The seconds of `pull_request` count from the first autopilot start (`metrics-forge-ci` F12 stays deferred
    (no longer: amendment of 2027-01-02, task `JIG-44-metrics-contract-and-docs`, below): it is
    how the report derives a figure, not what is collected). Schema 1, no migration: the fields keep their shape in the task row's
    `extra`; `autopilot decide` recorded each choice.
- **Amendment (2026-12-23, task `metrics-codex-executor-stage`): a stage another runtime's process did, and whose Codex logs.**
  - **A stage handed to another runtime is unknown, never the coordinator's part.** A stage the route's `executor:` line hands
    to another runtime runs in that runtime's own process (`codex exec … --ephemeral`, `claude -p`), which never runs the stage
    command and may keep no log; the coordinator marks the stages, so its own tokens were found and read as the whole stretch.
    Now a stretch's executors are the task's `executor.implement_runtime` in `implement`, `executor.review_runtime` in a review
    stage, and the implement one again after a `repair` of the run until its next `stage` line (the fix after a review is the
    implementer's; a stop and a resume do not end it). When one of them is a runtime whose own reading did not find the task in
    the stretch (Claude Code's transcripts, Codex's logs; a stage mark reads no Codex log), the stretch is `tokens: null` with a
    `tokens_source` that starts `unavailable: an executor's work was not read` (`core/metrics/executor.ts`, called by
    `capture.ts` and `marks.ts`). No runtime of the session is detected: an executor that is the coordinator's own runtime (the
    stage goes to a subagent) is found by its own logs and counted as before. A stretch already `null` keeps its reason, so the
    pickup rule holds. Counting such a stage instead (a non-ephemeral `codex exec` made a root) was not chosen: it needs a
    root rule on a log format not checked against a live run. The coordinator's tokens of such a stretch are in no task's row,
    so `spend` shows them in the part no task carries; its activity fields (`session`, `tool_calls`, `edits`) stay the
    coordinator's. Known gaps: stage marks record no repair, so a fix after a review in a task without a run is not seen; and a P2 fixed after a
    review spends no repair, so when the external implementer makes it in a review or verify stretch whose own executor is found,
    that stretch still reads as counted.
  - **A Codex root is this clone's.** Codex's logs are machine-wide: a log that ran the stage command is a root only when the
    directory its session started in (`session_meta`'s `cwd`, else the first `turn_context`'s) or the `workdir` the stage
    call itself names is inside the clone's main checkout or one of its linked worktrees (`cloneCheckouts`, read from git's own
    files, by both the named and the physical path); a `cd` inside the command is not followed, and a log that names no
    directory at all stays a possible root. Only roots are filtered: every log read still tells copies apart.
  - **A copy of the task's own earlier requests is no spend.** A forked thread with no `thread_settings_applied` restamps its
    parent's lines with the time of the copy; the payloads of the task's own requests made before the window are known copies,
    and a log a loaded one was forked or spawned from is read whatever its age (found by the thread id that ends its file name).
- **Amendment (2026-12-26, task `monitor`): one reader beside `core/metrics/store.ts`.** `jig monitor` asks how long a stage usually
  takes with a query of its own on a read-only handle (`core/monitor/route.ts`, `readUsual`), because a screen that only looks may
  not migrate the store or import the journal, as opening it through `store.ts` does. The rule of versions holds there too: a store
  of a newer schema is not read (adr-20261226-jig-monitor-reads-what-runs-now).
- **Amendment (2026-12-31, task `JIG-3-findings-sweep`): a finding's row is changed after the task is gone.**
  adr-20261231-housekeeping-files-the-findings-sweep makes the store the only record of whether a purged task's finding
  was resolved. `jig task finding set` changes `status`, `date`, `reason` and `at` of a `deferred` row in one `UPDATE`
  (`recordFindingOutcome`), every other field kept; unlike the capture writes of this record it is not best-effort: a
  write that changes no row fails the command. `jig housekeeping` also reads the `finding` and `task` rows to file the sweep. A later dismissal of a purged task's
  finding lowers the first-round count of that task.
- **Amendment (2027-01-01, task `JIG-54-task-route-json`): the marks have one more reader.** `jig task list --json` reads them,
  with the autopilot journal, to say where a task stands on its route (`core/task/routejson.ts`); it writes none, and what is
  marked is unchanged.
- **Amendment (2027-01-02, task `JIG-44-metrics-contract-and-docs`): the contract is `jig metrics --json`, not the database.**
  - **The store is internal.** Tables, columns and the JSON in `extra` and `event.data` may change in any release, and
    `PRAGMA user_version` speaks to Jig builds only. No `schemas/db.md` describes it. Data a reader misses is added to
    `jig metrics --json` as a field (`schemas/json.md`). No reader of the database outside Jig is known, and seven of its
    tables hold keys only, so a published layout would be a promise nobody asked for. Revisit when a named reader cannot be
    served by a compatible addition to `--json`.
  - **A task with no run counts its pull request's seconds from its first stage mark.** `pull_request.seconds_to_open` and
    `seconds_to_merge` count from the first start of the run, and without a run from the first mark.
  - **A known round comes from the findings ledger.** A finding row's `round_source` names the ledger that holds the round,
    not the journal the round would be read from now.
  - **A Codex stage has its own reason for the activity fields.** They are read from Claude Code's transcripts only, so the
    `tokens_source` of a stretch read from Codex's logs is not given as the reason they are missing.
- **Amendment (2027-01-02, task `JIG-30-context-size`): how much context was given, and what subagents start with.** Rules add
  up, and nobody could tell what they cost an agent to load. Two figures join `jig metrics --json`, compatibly, with no
  migration; the price table gains Opus 5.6 and Sonnet 5.6, without which current tasks had no cost.
  - **Given.** `jig context resolve --task <id> --stage <s>` writes an `event` row of kind `context_given` with the global and
    required documents it named and their sizes, whether or not the task has a run: a run's stage is entered by a resolve that
    marks nothing, so the mark could not carry it. The row's source is a hash of paths and sizes, so a repeated call adds
    nothing and another set of files adds its own; the report takes the union. It is written with the stretch's row when the
    same call closes one, else alone. Not after a run's own `end` (the coordinator closing the task), and not by the edit hook,
    which knows a session and no task. The `context_given` table stays empty, for the reason `verify_run` does.
  - **Subagents only.** A stretch's row keeps `agents` in `extra`: type, model, speed, the first request's size, calls, and the
    start read again (`min(start, cache_read)` of every request but the first). The main thread is left out: its first request
    after a task begins carries the person's whole session. A fork's transcript begins with a copy of what it was forked from,
    up to the call that started it (the meta file's `toolUseId`); the token sum, the activity fields and the agents leave the
    copy out, since the copies carry the fork's agent id and no order of files tells whose they are. Only sizes, types, models and counts
    are kept.
  - **Unknown is unknown.** A task's `start_reread` is null when any stretch's agents are not known, a Codex stretch and a row
    older than the field included, though its token sum may be known.
  - **Not built: a list of rules that catch nothing.** Findings name a knowledge document in a minority of cases, and a rule
    that works leaves none, so silence is no evidence against a document. Nor a split of an agent's start into Jig's part and
    the rest: the transcript's attachments are bytes of an undocumented format, not tokens.

- **Amendment (2027-01-02, task `JIG-27-missed-findings-review`): no proposal is marked on a line, and no remark is captured from the forge.**
  adr-20270102-a-miss-is-read-from-the-finding-texts. Keeping a line an undecided proposal still names, said above to arrive
  with `missed-findings-review`, and the mark of a proposal itself, belong to `jig-improve`; until then a line is trimmed by
  its age alone. Comments on a pull request are still not captured from the forge: a colleague's remark is in the ledger only
  when someone records it with `--found-by pull-request`.
