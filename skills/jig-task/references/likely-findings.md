# What a review finds — ask it first

Reviews keep finding the same few kinds of problem. Ask each question below of the change while
you analyse and plan it: a risk named in the plan costs a test, one found in review costs a round.

These are questions, not a form. Where the answer is "this can break", write it down with the
test that will show it (below); a question with no bearing on the change gets no line, and a kind
the list does not name is still yours to find.

1. **Words out of step with the code.** Which docs, comments, help and error messages, file
   headers and knowledge documents describe what you change? Each changes in the same change.
2. **Another machine.** Windows, macOS, an older version of a tool it calls, another locale,
   another person's git configuration: paths and separators, quoting, line endings, case, the
   flags of `date` or `stat`.
   A test that compares a path the code prints normalised (`C:/…`) with the OS's raw path (`C:\…`)
   passes locally and goes red only on Windows CI: normalise both with the code's own helper.
3. **The project's decisions.** Which accepted ADR, invariant or boundary binds the files you
   touch, and does the change keep it? One you mean to change is changed by name, never silently.
4. **Every path to a guarantee.** For each promise the change makes or relies on — a refusal, an
   order of steps, an access limit — which other command, caller or entry point reaches the same
   state, and does the promise hold there?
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

## In the plan: what can break, and which test shows it

| What can break | Test that shows it |
|---|---|
| A task id with `../` builds a path outside the workspace | a new test of the id check that fails without it |

One row per real risk, each naming an existing test or one the task adds; a risk no test can show
says how it is checked instead. The header stays `What can break` in any language, and the test cell
names the test's path in backticks. The table goes beside the acceptance map, wherever
[requirements and planning](requirements-and-planning.md) puts the map (on T1, which has none,
in the analysis in `task.md`), and the review reads it: a row whose test does not exist, or passes
without the change, is an evidence gap. The reviewer runs `jig task red <id>` and reads the log of each
red run: red for the risk, not for an import or a typo; a skip's reason; a test `changed since its proof`
is a P2 evidence gap.
