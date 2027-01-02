# Self-improvement — Jig learns from its own tasks

Summary: Jig measures what each task costs and why review finds what implementation missed, turns
repeated misses into rules and checks that act before review, and shows the numbers a person judges
an improvement by — so code is right the first time, and the numbers show it.

Depth: normal — most of the shape was settled in the conversation that filed the tasks; the spec
gathers them into one plan and tests the assumptions they share. The independent failure hunt was
skipped: every item gets its own design and gate.

## Idea

The owner, 2026-12-15:

> После того как я отдал задачу на ревью и получил ответы, я хочу запустить анализ, почему
> ревьювер нашел то, что мы пропустили. И результат либо создать задачу в джиг либо задачу в
> проекте с изменениями правил, конвенций и тд.

(After a task's review comes back, run an analysis of why the reviewer found what we missed, and
turn the result into a task in Jig or a task in the project that changes its rules and
conventions.)

> Как мы можем сделать улучшения, чтобы реализация писала код максимально правильно с первого
> раза, чтобы исключить шаги ревью. […] может мы можем быть проактивными.

(How do we make implementation write code right the first time, so review rounds go away — and be
proactive about it, not only learn after the fact.)

> Пишем в задачу все показатели. Потом сделаем на юай графики.

(Record every metric; charts in Jig UI come later.)

## Goal and problem

- Who is worse off without this, and how: the owner and every project on Jig. A review round costs
  a full pass of an agent and the person's wait; the same kinds of finding come back task after
  task; a colleague's comment or a bug after merge costs more than either. Whether a change to a
  skill or a rule helped is known by feel, weeks later. Costs were measured once by hand
  (2026-12) and that alone changed which model runs which stage.
- What is true when the work is done: in most T2 tasks the first review finds no P0–P2. It is
  measured by two numbers — the share of T2 tasks with no P0–P2 at the first review, and the median
  number of review rounds — and an improvement says in its pull request what effect it is expected to
  have; a person keeps or drops it.

## Stress test

- Hidden assumptions — "this holds only if …": the runtime's transcripts still exist when costs are
  read (Claude Code deletes them after about 30 days), so costs are read at the end of each stage;
  a bug after merge can be traced to the task that made it — the agent takes a candidate commit from
  `git blame`, confirms it by reading, and finds that commit's task.
- The main trade-off: every new step — a plan check, a check on every edit — costs tokens and time.
  A person judges by the numbers whether it saves more than it costs; Jig gives no verdict.
- The weakest point: the agent that reviews is part of the same harness. A reviewer that records
  fewer findings improves the number without improving the code. The headline numbers are built on
  what the agent does not control — a colleague's comments, bugs after merge, red CI — and the
  agent's own findings are secondary. Hardening against gaming comes last, after it works.
- Failure modes — cause, what breaks, the signal that shows it: rules pile up and the context grows
  until it hurts the work (the context size per stage grows while first-review findings do not
  fall); a lesson from a client project carries the client's code
  into a public repository (prevented: nothing is sent on its own).
- Other shapes considered, and why this one: an analysis run on one task only — rejected, one case
  is noise and patterns need several tasks; keeping whole closed tasks for analysis — rejected,
  closed tasks go to trash after `housekeeping.trash_ttl` (7 days), and a small extract is enough.

## Scope and non-goals

- In scope: for every project on Jig, measured first on this repository and one client project.
  The extract journal; per-task metrics; past findings in context; checks on every edit; the
  missed-findings analysis; tests that fail first; a plan check in a fresh context; exemplars in
  knowledge; a lesson's way from a client project into Jig; tracing a bug after merge to its task;
  rule-to-check; a context budget; stuck detection; `jig-improve`, one skill that runs all of it.
- Not doing: dropping review automatically when the numbers are good — a decision of its own, once
  the numbers exist. Charts in Jig UI — a Jig UI task, when the owner asks for it.

## Decisions

- **The goal is first-review findings, not cost.** Share of T2 tasks with no P0–P2 at the first
  review, and median review rounds — rejected: cost per task, because it moves with the size of
  the task more than with its quality.
- **Weight by who found it.** A finding counts more the later and the more expensive its finder:
  the reviewing agent < a colleague on the pull request < a bug after merge. The analysis reads the
  expensive ones first.
- **Keep an extract, not the tasks.** At closing, before the trash, Jig appends to a project
  journal in `.ai/runtime/` (local, outside git): one line per finding (date, task, class,
  severity, path, summary) and one per task (its metrics). Why a finding was missed and which
  proposal it led to are not kept (Set aside; adr-20270102-a-miss-is-read-from-the-finding-texts).
  Housekeeping cuts lines older than a default age (about 180 days); keeping a line an undecided
  proposal names is `jig-improve`'s. One journal for every item of this spec — rejected: a
  store per tool, and a journal shared through git (merge conflicts and noise; see Set aside).
- **Costs are read at the end of each stage**, by a hook, into the journal. Missing data is empty,
  never zero, and each value names its source.
- **A bug after merge is traced, not tagged.** Analysing a fix, the agent finds the commit that
  brought the mistake in — `git blame` gives a candidate, the agent confirms it — and that commit's
  task, and records them as a finding of the fixing task; when it cannot show the commit, "source
  unknown". Nobody marks anything by hand. Jig computes no link itself: blame alone named the right
  task in 11 of 31 past fixes and the wrong one in 16 (adr-20270101-a-bug-after-merge-is-traced-by-the-agent).
- **Analysis on request, from the texts.** No reason is written on a task: when a person asks why
  review found what the work missed, the agent reads the serious findings of a window with
  `jig task findings --since` and judges it from them (`jig-review`, "missed findings"). No rule is
  proposed from one task: a repeat is one mistake in two tasks or more. `jig-improve` runs the same
  analysis.
- **Exclude conclusions, not tasks.** Tasks stay in the window; a finding that already led to a
  proposal does not lead to the same proposal again. A mistake that repeats after its rule was
  accepted means the rule does not work: the proposal is to rewrite it or turn it into a check, never
  a second rule. What the person declined is not proposed again until new findings of the same
  mistake arrive.
- **An improvement says what it should change.** A rule, a check or a new step names, in its pull
  request, the effect it is expected to have. Jig gives no verdict on it (Set aside).
- **Proposals reach their owner without bypassing them.** A rule or convention for the project is a
  proposed knowledge document, accepted by the person through `jig-accept`. A gap in Jig itself is a
  Jig task; from a client project its text is written without code, paths or names — the class of
  mistake and what to change in Jig — and the person reads it verbatim and sends it. Nothing is sent
  on its own.
- **No epic.** Every item is useful on its own and merges into the default branch as it is done.

## Open questions

- Where Jig sends a lesson from a client project: an issue in Jig's repository, or a file the
  person sends — what the way of a lesson into Jig depends on.

## Set aside

- A reason for each miss recorded on the finding — set aside 2027-01-02 (`JIG-27-missed-findings-review`):
  grouping by reason did not show the repeats the texts showed, and nothing can check the record. Reopen when an
  analysis of ten or more comments of colleagues, in a project with external review, could not tell from the
  texts why each was missed (adr-20270102-a-miss-is-read-from-the-finding-texts).
- A journal shared with colleagues through git — set aside for merge conflicts and noise; reopen
  when a team needs another member's history.
- Dropping review automatically for a class when its numbers are good — set aside until the numbers
  exist.
- Evaluating Jig on a standing set of reference tasks, run whole before and after a change — set aside
  2027-01-01 (`JIG-26-harness-evals-idea`). The number to compare by, P0–P2 findings at the first review, is known
  for 11 closed T2 tasks (mean 2.5, spread 2.1) and for no T1, whose route has no review. If runs of one task
  differ as much as chance alone would make them, which nobody has measured, showing that a change halves the
  findings takes about 26 runs on each side: about $1,000 and 90 hours of runs at the T2 median ($19, 1.7 hours).
  A quarter fewer takes about 100 on each side. About two merges a day change the skills, so a result is soon about
  an older text, and past tasks leak their answers through git history and knowledge. Instead, a changed instruction can be tried on a few past cases
  (convention-blind-trial). Reopen when a change to the model of a stage that writes or reviews code is
  proposed for good, or when a text that passed such a trial is taken back for harm the trial could not show.
- A compaction counter with a threshold — set aside 2027-01-01: over 201 sessions of this repository harm
  after compactions could be neither shown nor ruled out, and at two or more compactions 10 of 175
  `task start` calls came from a session that led tasks itself; reopen when a second project shows a
  decision lost in a compacted session although the advice was in place.
- A meter of the times an agent went round the CLI (failed calls and reads of Jig's own files, from
  transcripts) — set aside: mostly ordinary work (domain-measure, "Considered and
  not built"); reopen when `lesson-into-jig` gives such a lesson a path into Jig, or a recount again finds
  many commands Jig did not understand.
- Hypotheses with verdicts (`improvement-hypotheses`) — set aside 2027-01-01 by the owner: with 20 tasks
  on each side only an improvement of about two times shows, and in half of the cases; the numbers also
  drift on their own, as skills and models change many times within one window. Reopen when improvements are
  judged as a batch, a release at a time, or when a number steadier than findings at the first review exists.
- A list of rules that caught nothing (`context-budget`) — set aside 2027-01-01: a rule that works leaves
  no finding, and the list would name 221 of 236 documents. Reopen when a finding records the rule it broke.
- unexplored: charts in Jig UI over `jig metrics --json`.
- unexplored: how this spec meets `agent-boundaries` (what an agent may do without asking).

## Assumptions left untested

- Reading costs from the runtime's transcripts is possible for Claude Code and Codex, subagents
  included — taken at normal; `task-metrics`' analysis tests it.
- `git blame` finds the task behind most fixed lines — tested on 31 fixes of this repository and
  false: 11 right, 16 wrong, 4 unknown. Not tested in a client project.
- A check on every edit runs in seconds for the stacks Jig's projects use — taken at normal;
  `check-on-edit`'s analysis measures it.
