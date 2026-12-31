# What a review finds — ask it first

Reviews keep finding the same few kinds of problem. Ask each question below of the change while
you analyse and plan it: a risk named in the plan costs a test, one found in review costs a round.

These are questions, not a form. Where the answer is "this can break", write it down with the
test that will show it (below); a question with no bearing on the change gets no line, and a kind
the list does not name is still yours to find.

1. **Words out of step with the code.** Which docs, comments, help and error messages, file
   headers and knowledge documents describe what you change? Each changes in the same change.
   Text for people promises too — UI text (banners, hints, letters), the pull request description,
   release notes. For each sentence that promises behaviour, name the code that does it, and look for
   the case where it does not (a snapshot told as live, "nothing is sent" where one path sends).
   No such code, or such a case: reword the text or fix the code; in a review it is a finding.
2. **Another machine.** Windows, macOS, an older version of a tool it calls, another locale,
   another person's git configuration: paths and separators, quoting, line endings, case, the
   flags of `date` or `stat`.
   A test that compares a path the code prints normalised (`C:/…`) with the OS's raw path (`C:\…`)
   passes locally and goes red only on Windows CI: normalise both with the code's own helper.
3. **The project's decisions.** Which accepted ADR, invariant or boundary binds the files you
   touch, and does the change keep it? One you mean to change is changed by name, never silently.
4. **Every path to a guarantee.** For each promise the change makes or relies on — a refusal, an
   order of steps, an access limit, a new state — which other command, caller or entry point reaches
   the same state, and does the promise hold there? For a new state, the
   [transition table](#a-new-state-the-transition-table) below holds the answer.
5. **Empty, malformed and failing input.** None, one, many, a duplicate, a missing file, a value
   that does not parse, a step that fails halfway, a directory it cannot write.
6. **Two at once.** Another run, session, CI job or process doing the same thing: a write without
   its claim, a shared cache or lock, a window between a read and the write that relies on it.
7. **What it must match.** A port, a mirror or a replacement differs somewhere: is each
   difference intended, and recorded where the project records such differences, no wider than
   the difference?
8. **Who reads it.** Other commands, a UI, an installed project, a cache key: what reads its
   output, format or arguments, and is each still right?
   The project's tests read it too: a new JSON field, config key, action id or template line breaks
   the tests that pin the old shape, a parity test's list of known keys included. Grep for a
   neighbouring key and update those tests in the same change.
9. **Does a test reach it.** Do the tests the project runs for these files run when they change?
   Does every new refusal and failure path have a test that goes red when the fix is reverted?
   Where a fake, mock or stub stands in for the other side — a forge, an API, a database, the file
   system — does it refuse what the real side refuses? A case shown only on a fake also needs the
   real adapter or a recorded answer of the real side, or a fake that refuses the same way: a fake
   forge that merges what the real adapter refuses keeps the test green.

## In the plan: what can break, and which test shows it

| What can break | Test that shows it |
|---|---|
| A task id with `../` builds a path outside the workspace | a new test of the id check that fails without it |

One row per real risk, each naming an existing test or one the task adds; a risk no test can show
says how it is checked instead. When the task comes with steps to reproduce (a bug report, a ticket
with a scenario), at least one row, here or in the acceptance map, names a test that walks those
steps to the reported result through the entry point the user's action reaches (a route, an endpoint,
a command, a job), not by calling an internal method. Where no test can go through it, the row says
why and how the steps are checked instead. The header stays `What can break` in any language, and the
test cell names the test's path in backticks. The table goes beside the acceptance map, wherever
[requirements and planning](requirements-and-planning.md) puts the map (on T1, which has none,
in the analysis in `task.md`), and the review reads it: a row whose test does not exist, or passes
without the change, is an evidence gap. The reviewer runs `jig task red <id>` and reads the log of each
red run: red for the risk, not for an import or a typo; a skip's reason; a test `changed since its proof`
is a P2 evidence gap.

## A new state: the transition table

Build it when the change adds a state, a new way into or out of one that exists, or a second meaning
for a field others already read — an order that now stays open until its goods come back, a test
mode, a "waiting" flag, a "current account" field reused to mean the mode. Before any code, beside
the *what can break* table, wherever that table is, list:

- **The fields** that hold the state.
- **Every writer and every reader** of those fields, found by searching the code, not from memory —
  code the change does not touch included.
- **What each path does to the state**: each writer, and each command, job or screen that acts on a
  record in that state — keeps it, moves it on, breaks it, or cannot meet it.
- **What happens midway**: the state left after a failure midway, a retry, a cancel, a second run,
  and a setting changed while it runs.

| Path | What it does to the state |
|---|---|
| cancel the whole run | clears the run but leaves the order waiting for goods no run will return: breaks |
| failure midway: the label is voided, the status write fails | the order is open with no label and no stop recorded: breaks |

A row that breaks the state, or whose answer nobody knows, is a risk: it gets a row in the *what can
break* table with the test that shows it. Only that table names tests; Jig reads no other.

The paths are an option's price ([jig-analyze](../../jig-analyze/SKILL.md) §2). Before choosing, list
for each option that adds a state the paths it makes you handle: their count is its price. Only the
chosen option gets the full table. Name the option that adds no state when there is one.

The fresh reader of the plan or design ([plan check](plan-check.md)), the review
([jig-review](../../jig-review/SKILL.md) §2) and the architecture review read the table, check each
row against the code and look for the rows it misses.
