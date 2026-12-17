# Metrics DB — every metric of a task in one database, released at once

Summary: Jig keeps its task metrics in a SQLite database of each clone instead of a JSON Lines
journal, with tables for every kind of fact the metric tasks collect, and ships the database and the
collection of all those metrics together in one epic, carrying the history recorded so far.

Depth: easy — the shape was settled in the conversation with the owner on 2026-12-17 that filed
`node-24-minimum` and `metrics-store`; one circle closed it.

## Idea

The owner, 2026-12-17, in the order the idea took shape:

> можем сразу заложиться, чтобы данные сохранять в бд типа скулайт?

(Can we plan from the start to keep the data in a database such as SQLite?)

> журнал сейчас никто не читает, т.е. мы можем уже спокойно перевести его на бд.

(Nobody reads the journal yet, so we can move it to a database now.)

> нужно сразу предусмотреть максимальное кол-во полей для метрик.

(Plan for as many metric fields as possible from the start.)

> я бы хотел бд и метрики собирать сразу, для этого нужен эпик, чтобы выпустить сбор всех метрик в
> бд. Тогда возникает вопрос и импорта текущих данных из файла, потому что эпик завершится через
> несколько дней

(I want the database and the metrics collected at once; that needs an epic, to release the
collection of every metric into the database. Then the current data in the file has to be imported,
because the epic will finish in a few days.)

> задачи эпика и сам эпик должен стоять выше всех остальных задач, кроме явных багов

(The epic and its tasks come before every other task except plain bugs.)

## Goal and problem

- Who is worse off without this, and how: the owner and every reader of Jig's numbers. Nine filed
  tasks each add their fields to the `task` line of `.ai/runtime/extract.jsonl`
  (adr-20261216-task-metrics-are-captured-at-stage-ends); every reader parses the whole file and
  rebuilds "the last line wins" itself, and Jig UI or an analytics product would have to do the same.
  Shipped one by one, the metrics reach users piecemeal, and a store chosen later means porting each.
- What is true when the work is done: a clone's `.ai/runtime/jig.db` holds its tasks, stages, token
  usage, review rounds (internal and external), findings, ships, CI runs, verify runs and the facts
  that have no table yet; `jig metrics` and `jig context` read it; the history recorded in the JSON
  Lines journal before the release is in it; the epic merges all of this in one pull request.

## Stress test

- Hidden assumptions — "this holds only if …": `node:sqlite` loads on Node 24 without a warning on
  macOS, Linux and Windows (Git Bash); writes from several worktrees of one clone, with WAL and a busy
  timeout, never delay a command noticeably; nobody changes the journal's format on `main` while the
  epic runs, so the import reads one known version.
- The main trade-off: Jig's local state stops being only text — an agent cannot `grep` the metrics,
  and a shell hook cannot read them without `sqlite3`. Accepted for metrics, whose readers are
  programs; task documents, `state`, the queue and knowledge stay files.
- The weakest point: the import. It runs once per clone, on data written by several Jig versions
  (1.1 and later), and what it drops silently is gone. A line it cannot place is counted and named,
  never skipped without a word.
- Failure modes — cause, what breaks, the signal that shows it:
  - A missing, locked or corrupt database — `jig context`, called on the first edit of every file
    (`context-on-first-edit`), would fail — so a read that cannot open the database answers "no past
    findings" and a write that cannot write says so on stderr; the command itself goes on.
  - A schema change in a later release — a reader of an older or newer version misreads the tables
    — `PRAGMA user_version` names the schema, and a reader refuses a version it does not know.
  - The six tasks left in `self-improvement` start before the epic lands — they write to the old
    journal on `main` — see Open questions.
- Other shapes considered, and why this one: see Decisions.

## Scope and non-goals

- In scope: the database, its schema and migrations; import of the JSON Lines journal; `jig metrics`,
  `jig context` and housekeeping on the database; a stable project id; the nine metric tasks writing
  into it; the Node 24 minimum as the step before the epic.
- Not doing: analysis, charts and proposals — a layer over the data (Jig UI, an analytics product);
  moving task `state`, the queue or the context ledger into the database; knowledge or frontmatter
  in a database.

## Decisions

- **One SQLite database per clone, `.ai/runtime/jig.db`, gitignored, through `node:sqlite`.** —
  rejected: the JSON Lines journal, because every reader parses all of it and rebuilds upserts by hand;
  one database per machine beside the installed Jig, because Jig runs as a child process of the agent
  and Codex's `workspace-write` sandbox allows writes only inside the project; knowledge and
  frontmatter in a database, because knowledge travels through git, is accepted in a reviewed pull
  request and is pinned to a revision (spec `shared-knowledge`).
- **The clone's database is the source; readers keep a reflection.** Jig UI and an analytics product
  read it and keep their own copies; anything they change goes through `jig` commands, never into the
  tables. The same pattern Jig UI's team server took (its store is "a reflection, never the truth").
- **Entities now, columns later.** The schema starts with a table per kind of fact — clone, task,
  stage, usage, review round, finding, ship, CI run, verify run, tool failure, context given, defect
  link — and an `event` table (kind, task, time, JSON) for facts that have no table yet. A metric
  task adds its columns by a migration; `PRAGMA user_version` numbers the schema. — rejected: every
  column decided up front, because half of the metrics are still in analysis.
- **The JSON Lines journal is imported once.** On first opening, the database takes the
  `stage`, `task` and `finding` lines of `extract.jsonl` (`v: 1`), and the file is renamed
  `extract.jsonl.imported`. — rejected: starting empty, because the epic runs for days while `main`
  and projects on 1.1–1.2 go on writing the journal.
- **The journal's format is frozen on `main` while the epic runs**: every task that writes metrics is
  in the epic or waits for it.
- **Node 24 becomes Jig's minimum on `main` before the epic is cut** (`node-24-minimum`). — rejected:
  inside the epic, because a distribution change and a storage change would share one review and one
  failure.
- **An epic.** One release for the database and every metric it collects: the store alone collects
  nothing new, and metrics shipped into the journal first would each be ported again.
- **Priority: the epic and `node-24-minimum` come before every other task except plain bugs**
  (the owner, 2026-12-17).
- **Missing data stays empty, never zero, and names its source** — unchanged from
  adr-20261216-task-metrics-are-captured-at-stage-ends.
- **A project has a stable id**, not the name of its directory, so a reader over several clones does
  not merge two projects with the same folder name.
- **Left in spec `self-improvement`, after the epic:** `compaction-signal`, `context-budget`,
  `jig-bypass-signals`, `trace-bug-to-task`, `missed-findings-review`, `improvement-hypotheses` —
  their collection comes with analysis and proposals, the layer over the data.

## Open questions

- How the six tasks left in `self-improvement` wait for the epic to reach `main`, not only for
  `metrics-store` to merge into the epic: the queue waits for tasks, not for branches. Decides
  whether they need a guard or only an order.
- Whether `jig metrics --json` keeps its shape or is revised with the schema — decides whether
  `schemas/json.md` changes in this epic.

## Set aside

- unexplored: task `state`, the queue and the context ledger in the database.
- unexplored: the database's schema as a public contract for Jig UI and an analytics product
  (`schemas/db.md`).
- unexplored: a spec of its own for the evaluation engine — controlled runs with and without Jig,
  and local against cloud models, from the owner's notes on harness engineering.
- unexplored: recording in `self-improvement` the boundary "Jig collects; analysis is a layer over
  it".

## Assumptions left untested

- `node:sqlite` on Node 24 loads without a warning on all three platforms — taken at easy;
  `node-24-minimum` checks it.
- Concurrent writes from worktrees of one clone do not slow commands — taken at easy; measured in
  `metrics-store`'s analysis.
