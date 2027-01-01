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
  - next/ts/src/core/runsteps.ts
  - next/ts/src/core/os/machine.ts
summary: "Why jig monitor is a foreground screen that only reads: whose transcript is the agent's, why notices are no state, how test programs count for the running jig verify, what stays off the screen and what it cannot know; measured 0.7 % of one core."
reviewed_at: 2027-01-01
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
  two steps the screen says `thinking after: <step>`; after ten silent minutes (five until the amendment on whose a step is), that there are no new records.
- **Whose transcript it is.** With an autopilot run: the one that marked a stage of the task's runs last (`jig task autopilot <id>
  stage`), after the run's end too: the session that started it and marked the task before does not become the agent by that.
  Without a run, or once a person took it over: the one that entered a stage last (`jig context resolve --task --stage`), unless another that did so
  started it. Who the agent started is a reviewer or a helper. Where nobody marked the task, nobody is guessed. A session goes from
  one task to the next, so each step belongs to the task its agent had marked last before it (since amended: by its folder first), and an agent still at the task goes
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
- **The mark says what is known, the words what was printed** (what a tick asks for was since amended). A tick stands only for the record of `jig verify` or for the exit status of a
  command that is one run of tests. Numbers read from any other command keep the mark `?`: a summary may be cut, or name in other words
  what failed, and to know the words of every runner is no end. A green record says nothing of other tests the same command ran. A failure that was seen is marked as one.
- **A task taken up again keeps its earlier runs:** its stages are read from all runs in the journal; the time between two is no stage's.
  Its runs of tests are those of every transcript that marked the task and of whoever that one started, reviewers left out, not of the
  present agent alone: a failure is not forgotten because another session goes on. "Not run yet" is said only when all of those
  transcripts are there to say it. A recorded `jig verify` belongs to the step it began in, also when that step was cut off before the check ended, so two at once keep their own numbers,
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
- "Nothing is running" speaks of what is recorded. A running `jig verify` or `jig task ship` keeps a record of the step it is at in
  `<clone root>/.ai/runtime/steps/<pid>`, also while it waits its turn and with `verify.busy_ttl: 0`; under `CI`, with `--explain` and
  inside another `jig verify` it leaves none. The record is believed while its process lives and it was touched within a minute; one
  whose process is gone says `stopped before it finished` for ten minutes, and counts as a run of tests from its `checks:` line on, the
  moment it came to its first part, so that a monitor opened later tells the same as one that was open. An error in writing it never reaches the command, and a
  command of an older Jig is known by the clone's record alone.
- An agent's own plan is named only as its calls tell it, and not after a word of the person until the next call: an agent does not close
  a plan it left. Without such a step a session that leads a task goes by the task. Its own title, which it keeps from the work it began with, stands
  beside that as `session: …`, where there is room, and never in its place.
- Codex's session logs are not followed: the stages and checks of such a task are shown, its steps are `not available`.
- The runtime writes a step down when the model has finished composing it, so writing a long file shows as thinking.
- The count is of tests, the total is of files: no runner knows the number of its tests before it has run them.
- Cost on this clone, transcripts of 18 MB, 8 cores: a steady 0.7 % of one core with a 5 s refresh (0.42 s of processor time a
  minute, its git children included), about 0.9 s more once at the start, and 200–220 MB of memory. With the steps and plans read too: 0.8–1.0 % of one core.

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

> Amended 2026-12-26 (task monitor-steps-by-folder): what the screen is for, whose a step is, and what counts as work. An audit over a day
> of recorded work found the screen telling a false state in ways the tests did not know of: the tests of one task on the row of another
> for two hours, a task set aside shown at work, a stage of two minutes told as fifteen hours, a check that ran shown as not recorded.
>
> - **The screen is for work as it goes on:** what agents do, and what goes on inside Jig's own commands. How tasks stand (pull requests,
>   what was merged, set aside or waits for a person) is for `jig status`, the Status Page and Jig UI. It does not go to the network, and
>   of CI it knows only what a command here says.
> - **A step belongs to the task whose folder its command runs in.** The first that answers: the folder of the command (every `cd` in it, and
>   `git -C`, a variable where the same command gave it a plain value) or of the file it edits; the directory the record names; the last
>   mark; the brief; the task of who started it. This replaces "each step belongs to the task its agent had marked last": a coordinator
>   works for two tasks in one session. The main checkout names no task. A folder outside the clone, such as a scratch copy, is nobody's: a run
>   of tests there is on no task's row. Who is the agent, a reviewer or a helper is still told by the marks.
> - **A stage lasts as long as somebody works on it:** the stretches of work of everybody at the task put together. A stretch ends after ten minutes with
>   no record while nothing runs, in the background either; a model that writes one long file is silent for five. A pause, a closed laptop and a task set
>   aside fall out of it by that one rule. Where the transcripts are not known the journal's clock stands, and "nobody at work" is not said. The
>   metrics store keeps the journal's lengths: the usual one is a middle value, which a rare long record does not move.
> - **Everybody at work has two lines in `NOW`,** which is not limited and shrinks last: who, for how long in all, the name of the assignment or the
>   session; under it the last operation alone, with its own time. There is no bar in any view: once a stage is over its usual length a full bar says nothing.
> - **A command an agent left behind is shown while it lives.** The runtime ends the output file of a finished background command with a line of its own;
>   where that line is missing, a process that still writes to the file is asked for: `lsof`, in Linux `/proc`, at most once a minute and only
>   while there is such a file. The runtime's record alone named one running that was gone. Where the machine cannot be asked (Windows, no
>   `lsof`), the screen says `may still run` for an hour after the last output. The monitor ends no process.
> - **More words may be shown, and no more than these:** the assignment a helper was given (the `description` of the call that started it); the name of the first
>   test that failed, from the test programs that count for Jig (`failed <time> <name>` in the count's file, `first_failed:` in the record,
>   `first_failed` and `first_failed_at` in `verify_run`); the name of a connected tool; the present step of the agent's own plan; and, for a command without a description, what it does and to
>   what: a word of it is shown only when it is the path of something that exists in the clone, its worktrees or the
>   scratch folder: a file by its name, a folder by its last two parts. A token, a pattern or an address is none.
> - **"Passed" has a tick.** The question mark beside `133 passed` read as something wrong. A summary that was seen, says that tests passed and names no
>   failure gives `✓`, whatever its command ended with, and with files changed since, which the words say. `?` is left for no result: nothing printed,
>   not finished, or a runner that names its failures on a line of their own that was not shown. The price: of two runs in one command, one of
>   them sent to a file, the one that was seen decides.
> - **`▶` stands only for what goes on.** `review` runs while a reviewer of the task works or what it found is repaired, not from its mark alone;
>   `jig verify --files` is a run of tests and says nothing of the `verify` stage. Among the stages the counts stand once, on the row of tests; the row of `jig verify` in `NOW` has its own.
> - **The row of tests has the whole time of the tests of the task.** How long the tests take in all is one of the reasons for the screen. It is the
>   union of all runs, so that two at once count once, over every stage: those of the agents, of the reviewers and of `jig verify`, without the wait for the
>   clone: of a `jig verify` only what its record, the check that runs or its output shows to have been checking. Of a reviewer's runs the time alone counts, not the result or the number: a reviewer breaks code to see a test fail. The present
>   run is named beside it with its own time.
>   Its runs are counted in two numbers, those of `jig verify` over the whole task and all the others: one number, 135 at the end of a long
>   task, read as if the whole set had run so often, when it had run eight times.
> - **The sleep of the machine is no work and no test.** A gap of more than two minutes between two looks in which nobody wrote anything is taken for sleep. A
>   screen opened after the sleep cannot know of it, and an open step then counts through.
> - **One moment for one look.** Every time on the screen comes from the one reading of the clock at its start. A moment less than 24 hours old is its time
>   alone, midnight or not; an older one is `2026-12-23 22:00`.
> - **Words are tried on somebody who has not seen the screen.** Two reviews checked that the screen is true and found none of the places where true words are misread:
>   `run 33` beside `162 passed`, `before it` after a time. A reader with the pictures alone found twenty.
> - The runtime writes the summary of a compacted conversation with an old time; it is no step and begins no turn.

## Amendment 2027-01-01: the step record has a second reader

A `jig verify` that went beside the clone's holder (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass, amendment
of this day) marks its step record `skips: clone`. Other commands read that mark, and believe it for `verify.busy_ttl`, not for a
minute. Two things above no longer hold for such a run: an error in writing its mark changes what the command does, which then
waits; and a later step that cannot be written leaves the marked file in place. A check that was seen to run and then stopped is
matched with a recorded run of its own task only, since a run of another task may now have gone beside it.
