# UI states when UI behavior changes

A terminal screen is UI too: a full-screen or redrawn view, a report, a board, a table somebody reads to learn how things
stand. An ordinary line or two a command prints as its answer is not, and needs no table.

Reuse existing components. In `design.md`, or in `plan.md` when the route has no design, map each affected
screen/component to applicable states: default, loading, empty, error, permission and success. A compact table is enough:

| Screen/component | State | Expected behavior / criterion | Reused component | UI evidence |
|---|---|---|---|---|
| Results | empty | Explain no matches; AC-02 | Existing empty state | Pending |
| Live status screen | work finished | Its result and time, no row still growing; AC-04 | Stage row | Pending |

A screen that shows work as it goes on has more of them: nothing is running, one thing runs, several run at once, the work
is finished, it failed, it was sent back to be redone, it was set aside or waits for a person.

Derive applicability from real flows. Explain ambiguous omissions; do not create irrelevant
states. A larger separate manifest must earn its cost. Verify UI criteria through the UI,
including important failure states; a happy-path screenshot cannot prove error behavior.
Backend-only work — no screen shows its result — needs no UI artifact and no permission to omit one. A back-end change
whose result a screen shows is not backend-only: open that screen (a web page in a browser) and walk the path to the
result. Where it cannot be opened, the evidence says the check was not run, and why.

**A reviewer opens the screen**, in every state they can bring about, and compares it with what the data says at that
moment; the states they cannot reach are checked on recorded data. "Unknown", "not recorded" or "nothing is
running" on the screen while the answer is known is a finding, whatever the change's own notes say of it.
