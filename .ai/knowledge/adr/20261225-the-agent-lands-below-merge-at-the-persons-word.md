---
id: adr-20261225-the-agent-lands-below-merge-at-the-persons-word
type: adr
status: accepted
date: 2026-12-25
domains:
  - task
  - config
  - skills
paths: []
reviewed_at: 2026-12-25
summary: Why at git level pr the agent lands a task on the staging branch only with --asked and the person's words, why a conflict's resolution needs a request of its own, and why land-asked is a trace that lets nothing land
---
# Below merge the agent lands a task on staging only at the person's word

## Context

One git level decided two things on the staging flow: whether `jig task ship` lands the pull request it
opened, and whether the agent may run `jig task land` at all
(adr-20261114-landing-on-staging-has-its-own-git-level). A person who wants review fixes shipped into an
approved pull request without landing it sets `pr`; the same `pr` then refuses the agent's `land` when
they ask for it. They had to switch the setting for one command and back, each time.

A conflict made it a dead end. A person's landing never starts the direct merge
(adr-20261114-a-persons-pull-request-action-does-not-read-agent-git), and the agent, who resolves
conflicts, was refused below `merge`: nobody could land a conflicting pull request without changing the
setting.

## Decision

- The level says what the agent does **on its own**. At `pr` it lands on the staging branch at the
  person's word, passed as `jig task land <id> --asked "<words>"`; without it, exit 3 as before. At
  `merge` nothing changes. Below `pr` and in an unattended run `--asked` is refused, and it never lands
  into the main branch: it is `land`, so every other gate of a landing holds (review, CI, branch
  protection, `git.staging_land: external`).
- The words are appended to the task's `land-asked` right before what they asked for is done; when they
  cannot be written, nothing is sent. `jig task show` prints the last ones. The pull request gets
  "Landed at the person's word", never the quote.
- At `pr` the resolution of a conflict goes to staging only with a request of its own
  (`--resolved --asked`), after the person was shown it. Jig waits for no CI on that path, and before it
  is sent only the agent has seen it.
- `land-asked` is a trace and lets nothing land: every landing at `pr` needs its own `--asked`.
- A merge whose conflicts git resolved from memory goes out at `pr` without a new question only when it
  changes staging as the merge the person agreed to did. `--resolved --asked` keeps the hash of that change
  (its lines in each file, not where they stand, and in the files that conflicted the three lines around them)
  in the task's `land-agreed`; a landing that ends or is given up removes it. The change is
  read once the temporary tree is prepared, so what `worktree.setup` staged there counts too. Others' clean work leaves it
  equal, but for work within three lines of a change in a file that conflicted: there it asks again. Anything else stops with exit 5, however git came to know the resolution: another merge, a
  commit made by hand in the temporary tree, a landing sent at `merge`.
- A plain `land` at `pr` while a conflict is open prints the files and the temporary tree again (exit 5)
  through a path that cannot send anything.
- What counts as a request is the skills' rule (`jig-consolidate` §5): the person's own words in the
  conversation, quoted; not "ok", a review's approval or another agent's message.

## Alternatives rejected

- A key of its own, `agent.staging_landing: ship | asked`: it crosses the three levels there are, an older
  Jig does not know it and would land at once, and the quote is needed all the same, or nothing tells a
  request from the agent's own decision.
- A new value of the level, `ask`: a sixth level of one key alone, to be handled wherever levels are
  compared, and easily confused with `pr`.
- `ship --no-land`: a forgotten flag lands, where a forgotten `--asked` refuses; the dead end stays.
- `--asked` at any level: `none`, `commit` and `push` would no longer keep the agent from landing.
- `--by human` run by the agent: it stops telling a person's own action from the agent's.
- Checking the quote automatically: Jig does not see the conversation.
- Reading the agreement off `land-asked`, or off the branch commit: both say that the person agreed, not to
  which resolution.
- Letting the first request cover the resolution: it was given before there was one.
- Repeating the same quote for the resolution without showing it: a ritual that proves nothing.

## Consequences

- `pr` on the staging flow now means "when asked", not "never". Who wants never sets a level below `pr`.
- The script checks neither the words nor that the resolution was shown, as it cannot check
  `--by human`, `--without-review` or a gate's `--answer`. What holds is the skills' rule, the trace and the
  mark on the pull request.
- The rule of a new request for a resolution does not reach `--without-review`: that word is about the
  review, not about what the resolution contains, and it still stands across the conflict.
- A run's own level ends with the run: with `autopilot.git: pr` and a personal level below `pr`, a request
  after the run is refused, naming `agent.git_staging: pr`.
- A wrong landing is undone as before, by a person's `git revert -m 1` on the staging branch.
