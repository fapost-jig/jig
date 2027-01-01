---
id: adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass
type: adr
status: accepted
date: 2026-09-25
domains:
  - verify
paths:
  - scripts/lib/profile.sh
  - "profiles/**"
  - tests/run.sh
  - next/ts/src/core/verify/busy.ts
  - next/ts/src/core/verify/test-files.ts
  - next/ts/src/core/checkout/verifying.ts
summary: Why jig verify holds a record the whole clone can see and waits for another run, which runs of test files alone may go beside it (a pilot, off by default), and why a run with no verdict exits 3 rather than passing.
reviewed_at: 2027-01-01
---
# ADR: One test run per clone, and a run that produced no verdict is not a pass

## Context

On the night of 2026-09-24/25 eight full test sets ran at once on one machine, started by
eight different agents at 23:41, 23:42, 23:43, 23:46, 23:47, 00:07, 00:16 and 00:18 — 126
test processes, load average 364. A set that takes 5-6 minutes alone took forty. Two reviews
stalled at 40 and 50 minutes, and a third task queued behind them for the same CPU.

**Nobody broke the rule.** `conventions/shell.md` already said "avoid simultaneous duplicate
full runs", and every agent obeyed it: each had exactly one run, and none was a duplicate.
The rule is written for one actor and says nothing about a population, so eight law-abiding
agents produce eight sets. This is the class `conventions/required-records.md` names — an
instruction that has to be remembered, and that fails precisely when each reader keeps it.
A fact the machine can see is the only fix; more prose is not.

The same night produced a second, quieter cost. Four times a run was killed by the sandbox
rather than failing — `Killed: 9`, `Terminated: 15` — and four times that was read as a
defect in the code. The author of `worktree-bootstrap` spent three attempts and two hours on
it; the reviewer of #95 chased 24 "failures" in `verify::` that were an artefact of a
parallel run. Not once was the cause in the repository. The sentence that closes it was
written in the body of PR #111:

> A run that dies without a failure is not a pass, so it is not claimed as one.

It is the sister of a rule this domain already holds — "a narrowing that selects nothing is
not a pass". Same shape: the absence of red is not green. Today `jig verify` has one non-zero
exit code, so "the tests failed" and "the run never finished" arrive as the same answer, and
a human has to tell them apart by reading a log. Three times in one night the human told them
apart wrongly.

## Decision

### A run takes a record the whole clone can see, and waits while another holds it

`jig verify` claims a record before it runs any profile and gives it back on exit. While
another run holds it, this one **waits**.

**Waiting, not refusing or warning.** Run serially, the eight sets finish at 6, 12, 18 … 48
minutes. Seven of the eight answers arrive sooner than they do under contention, the average
at 27 minutes against forty; only the last is later, by about the length of one set. That
trade alone would be arguable — what settles it is everything *else* on the machine. At load
average 364 the CPU is mostly not running tests, and the two reviews that stalled at 40 and 50
minutes were not running a suite at all; they were queued behind eight of them. Serialising
gives that time back to work that was never competing.

A refusal would break CI and honest parallel work and would need the same expiry anyway; a
warning is the same prose that already failed.

**The record lives in the clone's main checkout**, at `<clone root>/.ai/runtime/verify/`,
found with `jig_config_clone_root` — which already answers from git's own files, with no
`git` process, and gives one answer from every worktree. ADR-0038 made *reading* there a
named exception to ADR-0008's "no cross-worktree lookup"; this extends that exception to
*writing*, for a reason ADR-0024 does not cover: what is being protected belongs to no
checkout. The CPU is one per clone, and the eight runs were in eight different worktrees.
The checkout record was rightly kept per checkout because it is *about* a checkout; this one
is about the machine.

**This is not the first write there, and that matters.** The live status page has been
written to the main checkout's `.ai/runtime/` since 2026-09-22, found the same way
(adr-20260922-the-status-page-stays-current-without-a-server: "One page per clone, in the
main checkout"). What this decision adds is the second user and the rule that admits both,
now recorded as ADR-0008's third amendment: state that belongs to the **clone** — because
the reader and the CPU are one for all its worktrees — lives there; state about a
**checkout** does not.

That line is what keeps this from contradicting
adr-20260924-a-checkout-records-what-is-happening-in-it, which considered a shared per-clone
directory for *its* record and rejected it. That record answers "what is happening in this
checkout", so a shared home would have made it answer the wrong question. Its rejection is
about the record's subject, not about the location, and it stands untouched.

The git common directory (`git rev-parse --git-common-dir`) gives the same visibility and
was rejected on two counts: it needs a new `git` call where an existing helper already
answers, and it puts the path outside `.ai/`, where RULES.md's deletion invariant can no
longer hold.

**The claim is a `mkdir`.** Under ADR-0002 it is the one atomic primitive available on POSIX
and in Git Bash alike, and atomicity is the whole point: with a plain flag file the eight
waiters wake together the moment the holder leaves and produce the eight simultaneous sets
again. The kernel arbitrates, so two runs reclaiming an expired record at once is safe too.
The body — `checkout:` and `pid:` — is written straight into the claimed directory: only the
claimant can write there, a reader that catches a partial file falls back to the expiry, and
a leftover temporary would make `rmdir` refuse for good.

> **Amendment (2026-10-23).** The claim is no longer a `mkdir`: uutils' `mkdir` (Ubuntu 25.10 and
> later) lets two makers both succeed. `busy/run` is created exclusively by bash instead
> (adr-20261023-a-claim-is-an-exclusive-create).


**A record is live only when two independent tests both pass**, and they answer different
failures:

1. `kill -0 <pid>` succeeds. A shell builtin, not `ps`, which ADR-0002 rules out and which
   behaves differently under Git Bash — the same argument that rejected option (e) in
   `checkout-is-occupied`. This is the normal path, and it is the one this task needs: a run
   killed by the sandbox gives the clone back at the very next poll.
2. The record's mtime is within `verify.busy_ttl`. The backstop for when (1) is wrong —
   another user's process reads as dead (EPERM), a recycled pid reads as alive. Both errors
   are bounded: "wrongly dead" is today's behaviour, and "wrongly alive" waits no longer
   than the expiry. A record with no readable `pid:` falls back to (2) alone.

The record is **not refreshed** while the run goes on. A heartbeat would need a background
process, and one orphaned by a `kill -9` on its parent would hold the clone for ever — worse
than the stale record it prevents. So a run longer than the expiry stops holding the clone;
the pid check is what makes that rare rather than normal.

> **Amendment (2026-12-07).** The record is refreshed now: a holder sets its mtime to now three
> times within its ttl, at least once a minute, while the record's `pid:` is still its own. Runs of
> ten to twenty hours made "rare" normal: past thirty minutes every waiter took the clone and the
> sets ran side by side again. The orphan this section feared cannot hold the clone: the TypeScript
> `jig verify` refreshes from a timer in its own process, which dies with it, and `tests/run.sh`
> from a disowned background loop that checks `kill -0` on the runner each round and stops within
> one interval of its death. Both bounded errors stay: a recycled pid does not refresh, so its
> record still lapses after the ttl. Readers are unchanged; the claim adds a `since:` line, the
> run's start, which readers that know it use for the age they print — the mtime now says only
> when the holder was last alive.

**One key, `verify.busy_ttl`, default `30m`**, in the duration grammar the framework already
has, with a mistyped value leaving the default standing rather than taking the command down.
It belongs to the local layer (ADR-0038) as well as the project one: how long a machine's own
suite takes is a fact about the machine. `0` is a duration the grammar already spells and
switches the whole mechanism off — the escape for someone who genuinely wants parallel local
runs, with no new flag to learn. There is no key anyone must fill.

**`CI` switches it off entirely.** In CI parallelism is deliberate and each job has a machine
of its own; a record there is useless at best and queues jobs meant to run at once at worst.
`CI` is the signal `cmd_verify` already trusts for `verify.full_run` (ADR-0041), so this adds
no new way of telling CI apart.

**Waiting is said out loud, in two places.** The waiting itself goes to stderr — the first
line names the checkout and how long it has been running, and says how never to wait; a
progress line follows once a minute, so a run is visibly waiting rather than hung. When a
wait actually happened, one line goes to **stdout**, into the report: the evidence that this
run queued belongs where the run's other evidence is.

**Giving the record back is two bounded deletions**, the shape ADR-0035 allows `jig spec new`:
`rm -f` of one named file, then `rmdir`, which refuses a directory that is not empty. There is
no `rm -rf` on a computed path, and the path is checked to be the one this code builds before
anything is deleted. Taking over an expired record uses the same two.

**This repository's own runner takes the record too, and that is a local decision, not part
of the contract.** Jig promises the record to every project through `jig verify` and promises
nothing about anybody's test runner — those are written by users, and the framework does not
know what they do. But the gap that leaves here is not hypothetical, and it is one of our own
rules that opens it: the review skills ask for targeted runs **by test name**, and a targeted
run cannot be expressed through `jig verify`, which narrows by changed file. So everyone who
follows that rule reaches for `tests/run.sh`, and that run was invisible to the record and
blind to it. Measured on 2026-09-25 while this decision was being implemented: a `status::`
run — hundreds of tests — collided with a full `jig verify` from another worktree at load
average 199, and neither saw the other. In this repository the raw runner is not "a named
filter during an edit"; it is the ordinary way to run a targeted set. So `tests/run.sh` takes
and honours the same record, reaching jig's own functions through a subshell so that nothing
it sources reaches the tests — an inherited `JIG_PROJECT` is exactly how an earlier change
made the suite write its records into the repository being verified. A tree that is not a jig
project gets no record, which is every fixture runner; and a run that inherits
`JIG_VERIFY_BUSY_HELD` from the `jig verify` above it does not queue behind its own parent.

**Nothing here may fail `jig verify`.** Every path that cannot answer gives up and lets the run
go ahead: a record that cannot be taken is a missed serialisation, which is today's behaviour,
while a refusal would be a new way to break.

### A run that died is a third outcome, and exit code 3 carries it

`Killed: 9` and `Terminated: 15` reach a waiting process as 128+N. That is visible in exactly
three places, and all three now report it:

- **`tests/run.sh`** already records each test's exit code. A code at or above 128 is a death
  by signal; a missing result file is a worker killed before it could write one — the case an
  overloaded machine produces most often. Both are counted apart from failures, the summary
  gained a fourth field (`N passed, M failed, K skipped, L not completed`), and the runner
  exits **3**.
- **`jp_run` in `scripts/lib/profile.sh`** — the one place every stack profile runs a check
  through, so one change answers for go, jvm, ruby, swift, php, laravel, rust and python at
  once. A check killed by a signal is printed as `incomplete`, and `jp_end` exits **3**.
  `jp_incomplete` is the new function for a profile that reads a runner's own answer instead.
  `profiles/shell/verify.sh`, which predates that library, does the same by hand.

  This edits a `jp_*` function, which adr-20260918 forbids — "never renamed, never given a
  new meaning" — because a user-modified profile meets whatever library the upgrade
  installed. The exception is argued and recorded as that ADR's amendment, and it rests on
  one property rather than on goodwill: **this adds a third state to a channel that already
  carried the answer, and every consumer that does not know the state reads it as the more
  cautious of the old two.** A profile that only asks whether the code is zero sees a
  non-zero and reads it as it read a failure; none becomes less careful than it was. A
  profile written without the library — the `if cmd; then pass; else fail; exit 1` shape —
  is untouched entirely, and a test proves that rather than asserting it.
- **`cmd_verify`** — a profile that exits 3, or that was itself killed (128+N, which no
  profile has to be taught), is `RESULT <p>: incomplete`. The tally gained an `incomplete`
  field and `jig verify` exits **3** with one sentence: the run did not finish, so it neither
  passed nor failed — run it again.

**A run that never happened is the same answer as a run that died** — but only when there was
something to run. `cmd_verify` ended in `[ "$failn" -eq 0 ]`, so a set of pure skips answered
0: on a project with no shellcheck and no test runner, `jig verify` reported success having
examined not one line of it, and `jig task ship` and the autopilot read that code. The domain
already said a skip is not a pass, and that a narrowing which selects nothing is not a pass;
the exit code was the one place still contradicting both.

**"Nothing was checked" is two states, and the cut between them is whether there was anything
to check.** Collapsing them either way is a defect:

- **A profile covering this stack took part and every check skipped.** The stack was
  recognised and its tools are missing — something could have been checked and was not, for a
  reason somebody can fix. Refused: exit 3, sharing the code with the killed run because both
  mean **no verdict was produced**, and a caller has one thing to do about either.
- **Only fallback profiles took part**, so no profile covers this project at all. There is
  nothing to install and nothing to wait for; refusing would stop work over a state the person
  cannot resolve. **Not refused — and not called `ok` either.** The run says plainly that
  nothing here checks this project, and `jig task ship` says it again at the moment of
  shipping, where it has consequences, rather than only in a run ten minutes earlier.

**Which of the two it is, the profile declares** — `verifies: nothing` in its `profile.yaml`,
read in one place, `profiles_is_fallback`. Not its name, and **not `detect`**: `detect`
answers when a profile applies, and an earlier draft of this decision read `always` as "claims
nothing" because the two coincide in `generic`. They coincide there by accident. A secret
scanner or a licence-header check is exactly the profile that should apply everywhere *and*
assert something about the code; read off `detect`, it would land in the wrong bucket, and the
day its tool went missing it would announce that nothing checks the project and let the change
ship unverified — the same inversion this cut exists to prevent, arriving through the back
door. Absence of the field means the profile verifies something, so a profile written before
it existed keeps refusing rather than quietly becoming unverifiable.

**It has to be declared, because nothing in a run can answer it.** A profile with no checks
and a profile whose checks could not run produce the same run data: skips, exit 2. What
differs is the reason, and a reason is prose, which this domain forbids `cmd_verify` to decide
anything from. `jig task ship` settles the question anyway: it must say that nothing verifies
this project **without running anything**, so the answer must be data a file carries. Anyone
who later finds the field redundant and reaches for `detect` again should read this paragraph
first.

**The `generic` profile no longer passes, and that is the root rather than the arithmetic.**
It answered `pass` on the strength of one test — "is this a git repository" — which cannot be
false anywhere jig runs at all, because `jig_require_repo` has already refused by then. **A
check that cannot come out false where the tool runs is not a check; it is an entry in a
tally.** That entry is what kept `pass > 0`, and `pass > 0` is what painted green every run
in which each real check had skipped. Fixing only the run-level arithmetic would have left
the hole open, because the count was never wrong — the thing being counted was. It is a
guard, not evidence, so it can fail and it can no longer pass: the profile now reports `skip`
and exits 2. This applies an existing rule rather than adding one — `jp_end` has always
exited 2 for a profile that ran no applicable check, and `generic` predates the library that
says so.

**Incomplete outranks fail** at every level. A run something was killed in is not evidence, so
the failures beside it cannot be trusted either — which is precisely what happened to the
reviewer of #95. Nothing is lost by this precedence: a real failure comes back on the next
run, while an artefact of an overloaded machine does not.

**Exit 3 was free.** Profiles exit only 0, 1 and 2 today; `jig verify`'s code is read by
nobody outside the tests — not `jig task ship`, not the skills, and CI cares only whether it
is zero. Jig already uses 3 for a distinct outcome in `jig task autopilot repair`, so the
vocabulary is not new either.

**A negative result measured on a loaded machine is re-checked against the clock, because
overload disguises itself in both directions.** It made a killed run look like a failing test
four times in one night — the reason the third outcome above exists. And while this decision
was being proved on a live collision, it did the opposite: a six-second probe window said the
lock had not engaged, when in truth six seconds at load 228 is shorter than `jig verify`'s own
startup. Given a wall-clock deadline instead, the same probe reached the wait in 30 seconds
and the lock had worked all along. An absent symptom measured under load is not evidence of an
absent defect, any more than a red one is evidence of a present one; both need time before
they mean anything.

**The honest limit.** What is detected is death **by a signal**. A test that was starved
rather than killed, and failed in the ordinary way, still reads as a failure and cannot be
told apart from a real one. The first half of this decision removes the condition that
produces such artefacts; the second makes legible the part the machine can actually see.

## Alternatives

- **Do it in `tests/run.sh` rather than `jig verify`.** Rejected for the record: `tests/run.sh`
  is this repository's runner, while `jig verify` is installed into every project, and any
  project with more than one agent has this problem. The runner still learns the *killed test*
  half, because that is where a dead test is visible at all.
- **`git rev-parse --git-common-dir` as the record's home.** Rejected: a new `git` call where
  `jig_config_clone_root` already answers, and a path outside `.ai/` where the deletion
  invariant cannot hold.
- **A flag file instead of `mkdir`.** Rejected: not atomic, so the waiters would wake together
  and reproduce the incident this decision exists to prevent.
- **A heartbeat that refreshes the record.** Rejected: it needs a background process, and one
  orphaned by a `kill -9` on its parent holds the clone for ever.
- **Refusing, or warning, when another run is live.** Rejected on the arithmetic above: a
  refusal breaks CI and honest parallel work, and a warning is the prose that already failed.
- **Two keys, an expiry and a separate wait cap.** Rejected once the pid check was in: with a
  dead holder released at the next poll, the expiry is a backstop rather than the normal path,
  and one number does both jobs.
- **Detecting starvation as well as signals** (timeouts, wall-clock outliers). Rejected as a
  guess a green run cannot confirm. The limit is stated instead of hidden.
- **Teaching every shipped profile the third outcome by hand.** Unnecessary: `jp_run` is the
  shared choke point, and `cmd_verify` catches 128+N from any profile whatever it does.

## Consequences

- Two runs on one clone now take twice the wall time and finish sooner than two runs that
  fight. A run may sit waiting for minutes, visibly and with the reason named; `verify.busy_ttl: 0`
  opts out.
- A run longer than `verify.busy_ttl` stops holding the clone and can be run over. Projects
  whose suite is longer than half an hour raise the key.
- **The default and the incident's own worst case are uncomfortably close, and the reason
  they are not in conflict has to be said.** The incident measured a 5-6 minute set taking
  forty; the default expiry is thirty. Read naively, a run like that would lose its record
  to a waiter under exactly the load this feature exists for, and pile up again at smaller
  scale. What makes that reading wrong is that **forty minutes is a measurement of the world
  this decision abolishes**: it is the time of a set sharing a machine with seven others,
  and once the record holds, a set runs at roughly its solo time. The number the expiry must
  cover is a suite's *own* length, not its contended one, and thirty minutes is five times
  this repository's. A project whose suite genuinely takes longer alone raises the key —
  which is why it is a key and not a constant. The residual case is a run that is alive but
  stuck: the pid check keeps saying "alive", and only the expiry ends the wait. Thirty
  minutes bounds that; a much larger default would not.
- `jig verify` and `tests/run.sh` now have three answers, not two. Anything that reads their
  exit code must treat 3 as "run it again", not as a failure — today nothing outside the
  tests does.
- The profile contract gains an exit code and a verdict word. A profile a user edited and
  `upgrade` kept will simply never produce them, which reads as it does today.
- **A project no profile covers is told so, twice, and stopped never.** `jig verify` returns 0
  and says nothing here checks it; `jig task ship` repeats it as the change leaves the machine.
  An earlier draft of this decision refused that case too, which would have reached projects
  with no connection to the problem and stopped them over a state they could not resolve. What
  it costs instead is that the sentence has to be *read*: the exit code no longer carries it,
  so the wording is load-bearing and must never soften into `ok`.
- **A project whose stack is covered but whose tools are missing now gets a non-zero
  `jig verify`,** where it used to get 0. That is the blind pass this decision exists to stop,
  and `jig task ship` and the autopilot refuse on it: there was no evidence to ship on, and
  there is something the person can install.
- `.ai/runtime/verify/` is one more thing in the clone root's runtime directory. Nothing
  deletes an expired record in the background; the next run takes it over.
- **There is no queue and no order.** When a holder leaves, every waiter races on the same
  `mkdir` and one wins; the others go back to waiting. That is enough for the problem — what
  had to stop was eight sets running at once, not unfairness between eight waiters — and a
  real queue would need state that survives a killed waiter, which is the mechanism this
  decision was careful to avoid.
- The mechanism is scoped to one clone. Two clones of the same repository on one machine
  still compete; that is the boundary `jig_config_clone_root` can see, and naming it is
  better than pretending the record covers the machine.

> **Amendment (2026-11-25): one record per shared container too.** "The mechanism is scoped to one
> clone" left two projects whose checks run in one container (ShipRelay's Warehouse and Console in
> one Devilbox `php` container) running their suites at once in it, fighting for memory and the
> database; their agents answered with `ps` rituals inside the container. When the checks run
> through a `docker exec … <container>` prefix (`runenv_shared_key`: the last word of a
> `docker exec` or `docker container exec` prefix, from Devilbox or `run.exec`), `jig verify` also
> claims `<cache>/jig/verify-env/<key>/busy/run`, `<cache>` being `XDG_CACHE_HOME` or `~/.cache`,
> by the same exclusive create, holder, ttl and give-up as the clone record. The clone record is
> always taken first, then the container's, so two plain runs cannot deadlock;
> `JIG_VERIFY_ENV_HELD` keeps a nested run from waiting for its own. Compose, Sail, DDEV and the host
> get no key: a compose service name (`laravel.test`) repeats across projects without being one
> container. The record lives outside `.ai/` because no clone can hold it for another, which is the
> home this ADR once rejected: the deletion is therefore named as an exception in `RULES.md` —
> one named file and an `rmdir`, only at the exact path `_verify_env_dir` builds, on release and on
> taking over a dead or expired record. Without a cache directory there is no record and the run
> goes on. Known limit: a record's expiry is judged by the waiting run's `verify.busy_ttl`, so a
> holder whose suite outlives the waiter's ttl can be run over.

> **Amendment (2026-11-25, later): a record says how long it lives, and a run releases only its own.**
> The "Known limit" above is closed. `busy/run` carries `ttl: <seconds>`, the holder's own
> `verify.busy_ttl`, and `jig_verify_busy_holder` judges expiry by it; a record without the line
> (an older version) is judged by the waiter's ttl. A run's release removes a record only when its
> `pid:` is the run's own, so a run that outlived its waiter's ttl can no longer delete the record of
> the run that took over; taking over a dead or expired record is unchanged. The container key is the
> container's name, not the prefix's last word: options of `docker exec` (`-i`, `-it`, `-u <user>`,
> `--workdir=<dir>`, …) are skipped and one pair of quotes stripped, so `docker exec -i php env A=b`
> and `docker exec 'php'` both key `php`.

## Amendment 2026-12-17: a test over the runner's time limit is a failure

This repository's runner (`tests/run.sh`) now stops a test that runs longer than `JIG_TEST_TIMEOUT`
seconds (default 1800; 0 turns it off): on 16 December 2026 a Windows share sat 85 minutes in one test
the log never named, because a line is printed only when a test ends. One watchdog per run prints
`TIMEOUT <file::test>` at once, writes the test's process tree into its log and stops the test and what
it started. Such a test is a **failure** (`FAIL`, exit 1), never the third outcome: a hang can be code,
and "run it again" (exit 3) would hide it. The rejected alternative above, detecting starvation by
timeouts, is about telling a starved test from a failing one, which a limit still cannot do; this limit
does not try, and decides only that a test past it has failed. It is the runner's, not the profile
contract's: `jig verify` and other projects' runners are unchanged.

## Amendment 2026-12-18: the TypeScript suite still fills the machine alone

The forty-minute sets of the Context were the bash suite, and the bash Jig is gone
(adr-20261211-the-bash-jig-is-deleted), so the question was asked again: does the TypeScript port still need one run
per clone? One data point says it does. On a free machine (10 cores, 16 GB) one full TypeScript suite
(`node tools/test.ts`, node's default of nine files at once) took 538 s of wall time and 1310 s user plus 1627 s system
CPU — more in the kernel than in the tests, the price of the git and Jig processes the tests start — with a peak
resident size of 226 MB, almost no paging, and a load average climbing from 9 to 257. One run already holds every
core; a second beside it cannot finish sooner than after it. Two copies at once were stopped at minute five (load
about 190) and three were not measured, so this is not a curve, only the reason the record stays as it is.

Letting a narrowed run pass the record was considered and left out. The waits that prompted the question were
behind narrowed runs that ran the whole TypeScript suite anyway, which adr-20261212's amendment of the same day
narrows to the files a change reaches; and in an installed project a narrowed run still meets the project's shared
resources (a Laravel test database), so "narrowed" is no sign that two runs may share them.

## Amendment 2026-12-26: a local run takes a quarter of the cores, and still runs alone

A run outside CI now takes a quarter of the cores by default
(adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, amendment of the same day), so "one run already holds every core"
above no longer describes it. One run per clone stays: the room that is left is the person's, two runs would take half of
the machine's cores and keep more than that busy, and the shared resources named above are as shared as before. This
repository's `JIG_TEST_TIMEOUT` is 3600 seconds by default outside CI (1800 in CI): the whole TypeScript suite is one test there.

## Amendment 2027-01-01: a pilot lets a run that names only test files go beside a run of another checkout

**What is skipped.** With `verify.test_files_skip_wait: true` in a person's own `.ai/config.local.yaml` (off by default, never
read from `.ai/config.yaml`), a `jig verify --files` that names only test files does not wait while a run of **another** checkout
holds the clone's record. A free record is taken as before, and a holder in the same checkout, or one that names no checkout, is
waited for: two runs in one folder share its build and its locks. A test file is an existing file whose name ends in
`.test.<ext>` or `.spec.<ext>` with a JavaScript or TypeScript extension (stricter than the node profile's own rule), or that the
php, python, ruby, dart or shell profile takes for a test, whichever profiles are active (`core/verify/test-files.ts`). One that
the project's map sends to `ALL` or to more than one filter waits. So does a list with any other path, and every run without
`--files`. The record of a shared container is not skipped.

**How such a run is seen.** It first writes `skips: clone` into its step record (`.ai/runtime/steps/<pid>`) and then looks at
the holder again; if the mark cannot be written, it waits. A mark is believed as the clone's record is: while its process lives
and its file is no older than `verify.busy_ttl`. Commands that change a checkout's files ask for the record's holder and for
marks. A `jig verify` that has taken the record waits until no marked run is left in its own checkout: each side writes its own
claim before it reads the other's, so they cannot miss each other. The run hands `JIG_VERIFY_BUSY_HELD` to what it starts, which
now means "the run above answers for the clone's record". It keeps no `counts` file, so its tests are not counted.

**Why now, against 18 and 26 December.** Those amendments left a narrowed run in the queue for three reasons. Narrowed runs ran
the whole TypeScript suite: fixed the same day, and a `--files` run never starts a full set. Tests may share a database: still
true, so the key is each person's own, and off. The free cores are the person's: still true, and the person who owns this machine
agreed to lend them for a pilot. Measured on ten T2 tasks: 176 runs close to this kind (found in the `red-first` records, for the
named files were not recorded) worked for 33 s and waited for 59 s on average, and 218 of 930 minutes before the first ship were
spent waiting.

**The pilot.** At least five T2 tasks and 100 `--files` runs at `autopilot.parallel: 3`. Every `verify_run` event says whether
the run named only test files (`test_files_only`) and whether it skipped the queue (`queue_skipped`); an event without them is
older and unknown. The pilot starts at the first event that skipped. It succeeds when from then on the mean `seconds` of runs
that named only test files, skipped or not, is 60 or less, against 92 before: the runs that skipped are only those that would
have waited, so their own mean has no base to compare with.

**What stops it at once:** a test that turned green with no edit to it or to the code; exit code 3 twice; a median over 294 s for
the long runs (196 before); a red CI on a test that passed locally in a run that skipped; a P0, a P1 or a defect after a merge
that such a run missed by a wrong answer.

**How to turn it off:** `jig config unset verify.test_files_skip_wait --local`. A run that has started is not changed.

**Known limits.** "Only test files" says nothing of length: 10 of the 176 runs took over two minutes, and a map that sends a test
file to one broad filter is not seen. `tests/run.sh` started by hand does not read marks, so it can start beside a marked run in
the same checkout. Compose, Sail and DDEV have no container record, so a test database shared there is not protected: do not set
the key in such a project. A checkout on an older Jig ignores the key and does not see marks.
