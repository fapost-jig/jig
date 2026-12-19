---
id: adr-20261219-the-time-budget-judges-what-a-change-writes
type: adr
status: accepted
date: 2026-12-19
domains: []
paths:
  - next/ts/tools/budget.ts
  - next/ts/tools/durations.ts
  - .github/workflows/ci.yml
summary: Why the per-file time budget judges only the test files a pull request adds or modifies, timed after the share as three copies side by side after a warm-up round, in two timed rounds (median of six), against 2 s restated from GitHub's runners, why the rest is only reported, and why CPU time, history as a second measurement, timing alone and a better normalisation lost; the measured run-to-run variance of 2026-12-19.
---
# The time budget judges the test files a change writes, timed as three copies side by side, against two seconds

## Context

adr-20261218-jig-tests-are-written-in-three-layers (decision 5) failed a `ts` share on Linux when any test file not on
`next/ts/test/ratchet.tsv` took over 2 s among the other files of its share, its time divided by the share's speed against
the last three green runs of `main`. Within a day the same code gave different verdicts. `test/land-gates.test.ts` took
2.4 s on `main` run 50461944111 (share speed 0.89, so the floor of 1 played no part: unfloored it was 2.7 s) and 1.9, 1.7 and
0.6 s in the runs around it. `test/test-layers.test.ts` took 2.1 s on `main` run 50465789565 and 1.4–2.0 s before. Neither push
touched the file that failed. Both went green on a rerun. New files of spec fast-tests sat at 1.8–1.9 s.

Measured on 2026-12-19:

- **Run to run, in the share** (the `ts-durations-ubuntu-latest-*` artifacts of 13 push runs of `main`, 2026-12-18 05:21 to
  2026-12-19 08:32; files with a mean of 0.5 s or more). Raw, a file's time varied with a median coefficient of variation of
  0.24 (p90 0.33) and a median max/min of 2.3. Divided by the run's speed it was 0.18 and 2.0. Divided by the share's speed,
  which is what `tools/budget.ts` did, it was 0.11 (p90 0.20) and 1.5 (p90 2.0). The share's speed itself ranged 0.57–1.62, and
  the two shares of one run differed by up to 2× (0.66 and 1.25 in 50465789565).
- **What the noise is.** In a Linux container (node 24, 4 CPUs) 30 files of the new kind took a median 0.41× their share time
  when run alone and 0.50× (p10 0.36, p90 0.75) as three copies at once, the same parallelism as a share. Three copies side by
  side gave nearly one number within a round and differed by at most 0.1–0.2 s between two rounds; alone, a file with git
  ranged 0.7–1.2 s. In CI, a lightly loaded share (50465789565, share 1/2, speed 0.66) gave the same files about 0.57× their
  mean. A file's time in a share is mostly the wait for its neighbours, who differ with every deal of the files.
- **CPU time instead of wall time** (`/proc/self/stat` of the file's process with its waited children, git included) was no
  steadier. In two quiet repeats the median max/min was 1.35 for CPU and 1.39 for wall time. Some code spends CPU in
  proportion to waiting: `land-gates` under load took 4.55 s of CPU, against 2.2 s quiet. It also counts module loading, which
  adds 0.6–1.5 s to each file.

The owner ruled out a higher number and retries of the step (2026-12-19): the measurement is fixed, not the slack.

## Decision

1. **What is judged.** On a pull request, the files it adds or modifies: `git diff --name-only --diff-filter=d HEAD^1 HEAD`
   (`tools/budget.ts --changed-since HEAD^1`; the first parent of a pull request's merge is its base, and the `ts` job checks
   out two commits) under `next/ts/test/`, named `*.test.ts`, in the share, and not on the list. A slow file is caught when it
   is written, which is the budget's purpose (convention-test-layers). A push, the nightly run and a dispatch run the step
   without `--changed-since` and only report, because a second measurement of the same file could disagree with its pull
   request's and turn `main` red. One second measurement is accepted: a task's file judged on its pull request into an
   epic branch is judged again on the epic's pull request into `main`, whose diff holds the whole epic. A disagreement there
   turns that pull request red, never `main`.
2. **How it is measured.** After the share, each judged file runs as three copies at once (`node tools/test.ts --durations`):
   one round to warm up, not counted, then two timed rounds. Its time is the median of the six timed values, counted as before as the sum of its top-level tests and suites
   (`tools/durations.ts`, which now writes two decimals). The measurement is taken for every judged file every time, never only
   after a first one looked red. The warm-up is there because a file's first run pays a cold start: timed three times in the container without it,
   the first round of `upgrade-whole-ignored` was up to 1.7× its second, and its medians were 1.42, 1.27 and 1.21 s; with it,
   1.06, 1.05 and 1.10 s, and `promote-whole` and `upgrade-landing-forge` kept one verdict each as well. `land-gates`, which
   sits on the line, still came out on either side: 1.07, 0.98 and 1.05 s without the warm-up, 0.91, 1.04 and 0.94 s with it.
   A copy that fails, in the warm-up as well, is exit 2: a file that cannot run next to itself cannot be timed. The share's
   speed is not applied, because the copies run after the share, without its crowding.
3. **The number is restated in that measurement from GitHub's runners: 2 s** (`TRIO_BUDGET`). In the container a file
   took 0.50× its share time as three copies, which first set the number at 1 s. On the runners the calibration line
   (decision 5) of PR #979 read a median trio/share ratio of 0.86 and 1.08 in its two Linux shares: three copies there take
   about as long as the share, so 1 s held a file about twice as strictly as the 2 s it replaced. Files of spec fast-tests
   measured 1.4–1.6 s as three copies (`land-gates`, `promote-whole`, `upgrade-whole`), and `test/test-layers.test.ts`
   failed PR #980 at 1.12 s. At 2 s the median file is held as strictly as before, and the regression adr-20261218 names
   (1→5 s in a share) measures about 5 s as three copies on the runners, well over the line. The owner accepted the
   restatement on 2026-12-19.
4. **Everything else is reported.** The share's other files not on the list are checked as before: share time ÷ the share's
   speed, against 2 s. They are printed, made GitHub warnings and written to the step's summary. They fail nothing.
5. **The calibration line.** Up to three files of the share that are neither judged nor listed, and within 2 s, are timed as
   three copies as well. The step prints each one's trio/share ratio and the median of them, and that line decides nothing; a
   reference that cannot be timed is named there and fails nothing. If the median moves away from about 1 on the runners, the
   number in decision 3 is corrected from it.
6. The exit status is 0 when no judged file is over, 1 when one is over, and 2 when the command line, a table, the diff or a
   measurement of a judged file cannot be had. An exit of 2 never counts as a pass.

## Alternatives

- **CPU time of the file's process.** Rejected. It was no steadier, it tracks waiting in some code, and it counts module loading,
  so the same "2 s" would have silently tightened the budget.
- **More than one measurement, the others from the history of `main`.** Rejected for the reason adr-20261218 gave against "mean
  of history plus this run": a 1→5 s regression passes its own pull request, and `main` turns red later on somebody else's
  change. A new file has no history at all.
- **A gate on changed files measured in the share.** Rejected as the whole answer. It removes reds on files the change did not
  touch (both of the reds above), but the author's own file is still judged on one noisy measurement.
- **A better normalisation** (the share's speed is already used; no floor; the first file paying a warm-up). Rejected.
  `land-gates` failed in a share faster than its history. No factor applied to the whole share removes the noise of one
  file's neighbours.
- **Timing the file alone.** Rejected in favour of three copies. Alone was further from the share (0.41×, p10–p90 0.31–0.73) and
  noisier for files with git.
- **Timing a judged file as a trio only when its share time is above a threshold.** Rejected. That measures again only when the
  first measurement looked red, which is the shape of a retry. Some files run about as long as a trio as in the share
  (`upgrade-whole-ignored`), and a filter would let exactly those through.

## Consequences

- The same code gets the same verdict on `main`: the budget never turns it red, since a push only reports. A pull request turns
  red only on a test file it writes; an epic's pull request into `main` judges its tasks' files a second time and may disagree
  with the first.
- A file made slow by a change elsewhere (`next/ts/src/`, `test/kit.ts`, a helper) fails no pull request. It is reported on every
  run and in the step's summary, and it is judged when someone next touches it. A file that reached `main` without a pull
  request whose `ts` ran is never judged.
- A file within a few percent of the line can still come out on either side: the six timed values of one measurement spread
  by about 0.05–0.2 s. Three copies side by side narrow the noise, they do not abolish it.
- Each judged file costs about three times its own time after the share: the warm-up and two timed rounds, each round as long
  as the file. A pull request that adds 27 files pays about a minute and a half,
  divided between the two Linux shares. The calibration line costs up to three files more.
- A file already over two trio seconds will be red the next time it is touched. In the container the slowest file of the new
  kind was `upgrade-whole-ignored` (1.8–2.0 s), near the line.
- The speed of the runner's hardware is not corrected in the trio time. The calibration line is where a slower runner would
  show.
- Amends adr-20261218-jig-tests-are-written-in-three-layers, decision 5 (what fails the share) and decision 6 (the budget
  sees git around the kit: now in a judged file's trio time). convention-test-layers and convention-ci-gating describe this
  decision.
