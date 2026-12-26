---
id: adr-20261226-jig-monitor-reads-what-runs-now
type: adr
status: accepted
date: 2026-12-26
domains:
  - measure
  - verify
paths:
  - "next/ts/src/core/monitor/**"
  - next/ts/src/cli/monitor.ts
  - next/ts/src/core/verify/counts.ts
  - next/ts/tools/counts.ts
summary: "Why jig monitor is a foreground screen that only reads: whose transcript is the agent's, why notices are no state, how test programs count for the running jig verify, what stays off the screen and what it cannot know; measured 0.7 % of one core."
reviewed_at: 2026-12-26
---
# `jig monitor` reads what runs now from the records that are already there, and keeps none of its own

## Context

While an agent works, a person sees a finished stage on the status page and nothing between two stages. The task
`monitor` asked for one live screen that says what Jig, or the agent it started, is doing right now, for any task, with
autopilot or without. Trials on this clone showed which sources mislead:

- A list of stages held in the screen put the cursor on the wrong stage of a task of another class.
- Notices about an agent ("stopped", "completed") lie in the transcript of whoever started it, are stored again later, and
  survive the agent being started once more. Read as its state, they made a working agent look finished.
- A reviewer marks its stage as the agent does, and the session that started the agent may have marked the task before the
  run. Both were taken for the agent.
- A command sent to the background returns at once while its process runs on.
- How far `jig verify` is, is written nowhere: this repository's TypeScript suite runs inside one test of the shell runner,
  whose output goes to a file until it ends.

adr-20260924-the-status-page-keeps-the-readers-place rules out a server and a background process for the status page, and that rule is
taken over here; adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language says what Jig may depend on, and
adr-20261216-task-metrics-are-captured-at-stage-ends already reads Claude Code's transcripts at the end of a stage.

## Decision

- **One command in the foreground, `jig monitor [<task-id>]`,** drawn anew every 5 seconds while it is open. It starts no
  `jig` and nothing that outlives it. Where standard output is no terminal it prints one picture and ends.
- **It writes nothing.** No checkout record, no store, no journal; the metrics store is opened read-only, without a migration
  and without importing the extract journal, which its other readers do on opening. So its two queries stand
  beside `core/metrics/store.ts`, not in it, and keep that file's rule of versions: a store of a schema this Jig does not know says
  nothing. (SQLite may leave its own `-shm` and `-wal` files beside a store in WAL mode.) Git is asked with commands that do not rewrite the index: `git diff` against a
  working tree would, under a lock the agent's own git may want.
- **What an agent does is read from its own transcript, by the order of events.** It has finished when the last thing in that file
  ends its turn, and works as soon as anything comes after. A notice ends only the background process it names: a session's, or an agent's that ended its turn to wait for it, until that agent
  hands its report over or its starter is told that it is over. An agent that died in the middle says so nowhere in its own transcript: a
  notice of its end that first came after the last thing it did counts, a later copy of one does not. How a process ended is read from the runtime's own sentence
  (`completed (exit code 0)`, `failed with exit code 1`, `was stopped`), and the tests hold those sentences as real transcripts have them. Between
  two steps the screen says `thinking after: <step>`; after five silent minutes, that there are no new records.
- **Whose transcript it is.** With an autopilot run: the one that marked a stage of the task's runs last (`jig task autopilot <id>
  stage`), after the run's end too: the session that started it and marked the task before does not become the agent by that.
  Without a run, or once a person took it over: the one that entered a stage last (`jig context resolve --task --stage`), unless another that did so
  started it. Who the agent started is a reviewer or a helper. Where nobody marked the task, nobody is guessed. A session goes from
  one task to the next, so each step belongs to the task its agent had marked last before it, and an agent still at the task goes
  before one that has left it.
- **Who works is asked of the runtime, not of the tasks.** Beside the tasks on the screen, every session that was started in a
  checkout of the clone and wrote something within the hour is followed, with its agents (`core/monitor/sessions.ts`): the runtime's folder
  name picks the candidates, the directory the transcript names decides. "Nothing is running" is said when none of them works, not
  when no task is in progress. A task whose autopilot run ended, or that `jig task ship` committed, leaves the screen, for the next step is a
  person's, and is back while a run of its checks or a `jig task ship` goes on. A screen asked for one task speaks of that task's sessions, and says so.
- **What came of `jig verify` is read from its own record,** the `verify_run` event, which now holds the tests it counted
  (`tests_passed`, `tests_failed`). An agent sends its output to a file or to the background, where nobody reads it. Another
  test command is told by its summary, in what it printed or in the file its background output went to, and by a failed test named there. Its
  exit status is asked only of a command that is one run of tests and nothing else; whose status a pipe, a list, a substitution or an
  inner shell ends with is not reasoned about. The statuses of a command that was cut off (124, 130, 137, 143, 144) say `not finished` of any.
- **The mark says what is known, the words what was printed.** A tick stands only for the record of `jig verify` or for the exit status of a
  command that is one run of tests. Numbers read from any other command keep the mark `?`: a summary may be cut, or name in other words
  what failed, and to know the words of every runner is no end. A green record says nothing of other tests the same command ran. A failure that was seen is marked as one.
- **A task taken up again keeps its earlier runs:** its stages are read from all runs in the journal; the time between two is no stage's.
  Its runs of tests are those of every transcript that marked the task and of whoever that one started, reviewers left out, not of the
  present agent alone: a failure is not forgotten because another session goes on. "Not run yet" is said only when all of those
  transcripts are there to say it. A recorded `jig verify` belongs to the step it began and ended in, so two at once keep their own numbers,
  and one that ran no checks (`checked: false`) is no run.
- **A transcript is followed, not reread:** each look reads the bytes added since the last one.
- **No conversation, no output, no arguments.** A step is told by the description the agent gave it, or by `runs <program>`
  for a program on a fixed list and `runs a command` for all else, and for any command whose shape is not surely understood (a quoted substitution with a
  here-document, a `case` or a comment; a list assigned): a word is shown because it is on the list, never because it stands where a program would; of an output only the counts of the test summaries are kept, added up, in memory alone.
- **Test programs count for Jig; Jig does not read their output.** `jig verify` hands its checks the path of a file
  (`JIG_VERIFY_COUNTS`, `.ai/runtime/verify/counts`). `tests/run.sh` and `next/ts/tools/test.ts` add a line to it per
  test. The run that holds the clone's record adds the lines up every 5 seconds and appends `tests: N passed, M failed, of K
  files` to the record while the record is its own. A record's readers take fields by name, so an older Jig passes the line over. Any other test program writes nothing, and then the
  screen shows the time alone.
- **A source that fails takes only its own part away,** and that part says `unknown` or `not available`. Never a guess that
  work stopped.
- **Drawing is a function of the snapshot, the view and the size** (`core/monitor/screen.ts`); three views — panels, a track, columns — place the same
  words. Colours are the terminal theme's own.

## Alternatives

- **An event log the skills or hooks write.** Rejected: it needs the agent's cooperation at each step or a hook in the
  runtime's configuration, and says nothing of a session that began before it.
- **The status page, refreshed more often.** Rejected: it is redrawn by commands that change a task, and between two stages no
  such command runs.
- **A process that watches and keeps state.** Rejected for the reason adr-20260924-the-status-page-keeps-the-readers-place
  gives for the page: nothing of Jig's outlives its command.
- **Parsing the test output of a running check.** Rejected: the output of the nested suite is in a file of the runner until the end, and every
  runner prints its own form.
- **A forecast of the time left.** Rejected: the length of a stage varies several times over; the screen puts the time beside the usual one.

## Consequences

- The transcript is a format of the runtime, not a promise to Jig. A kind of line this does not know says nothing; a changed
  one shows as `unknown`, and the tests under `next/ts/test/monitor-*.test.ts` hold the forms known now.
- "Nothing is running" speaks of what is recorded. A `jig verify` waiting its turn, or running with `verify.busy_ttl: 0` or
  `CI` set, leaves no record; with the ttl at 0 the screen says so.
- Codex's session logs are not followed: the stages and checks of such a task are shown, its steps are `not available`.
- The runtime writes a step down when the model has finished composing it, so writing a long file shows as thinking.
- The count is of tests, the total is of files: no runner knows the number of its tests before it has run them.
- Cost on this clone, transcripts of 18 MB, 8 cores: a steady 0.7 % of one core with a 5 s refresh (0.42 s of processor time a
  minute, its git children included), about 0.9 s more once at the start, and 200–220 MB of memory.

> Amended 2026-12-26 (task helpers-show-their-task): work that no started task stands for has its place on the screen. Two cases of the
> day the command shipped: an analysis handed to two helpers of a task that was filed and not started showed as nameless helpers, then under the
> task its session had been at before; and a session that worked without a task was one line of `NOW`.
>
> - **A task is shown from its first stage, not from its branch,** and while an agent whose brief names it works. Left alone past
>   `checkout.busy_ttl` it leaves the screen without a word: it is filed for later, not in progress.
> - **A session no task on the screen stands for is drawn by itself,** with its name and its last steps, those of its helpers among
>   them; what it did for a task that has left the screen is not told, up to the last thing recorded of that task. A session that leads a task on the
>   screen, itself or by the agent of a run that is on, is not drawn. Three have a place; who has one keeps it while it works.
> - **An agent that marked nothing is at the one task its brief names, else at the task of who started it.** A brief may name several,
>   so the ways it names them are ranked: the folder of a task, the worktree of one under `git.worktree_root` (it may be only where to read), an id in the text. Only
>   tasks that are not over count, an id that is a plain word counts only in a path, and two of the same rank name none. This narrows "where nobody
>   marked the task, nobody is guessed": the brief is what the agent was told to do, not a guess.
> - **A task named by a variable in a command that marks a stage is known where the same command gave the variable a plain value.**
> - "No conversation, no output, no arguments" has two new limits: the name of a session is shown, as the runtime's own list shows it;
>   and the first text an agent was given is searched for the ids of tasks and not kept.
