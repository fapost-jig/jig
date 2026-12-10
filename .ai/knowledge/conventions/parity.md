---
id: convention-parity
type: convention
status: active
domains: []
paths:
  - tests/lib/parity.sh
  - tests/parity.t.sh
  - "tests/parity/**"
  - tests/parity-ports.t.sh
  - tests/lib/parity-cache.sh
  - tests/parity-context-ts.t.sh
  - tests/parity-config-ts.t.sh
  - tests/parity-queue-ts.t.sh
  - tests/parity-knowledge-ts.t.sh
  - tests/parity-spec-ts.t.sh
  - tests/parity-verify-ts.t.sh
  - tests/parity-gh-ts.t.sh
  - tests/parity-notify-ts.t.sh
  - tests/parity-writes-ts.t.sh
  - tests/parity-pr-ts.t.sh
  - tests/parity-init-ts.t.sh
  - tests/parity-upgrade-ts.t.sh
  - tests/parity-status-ts.t.sh
  - tests/parity-doctor-measure-ts.t.sh
  - tests/lib/parity-profile.sh
  - "tests/parity-profile-*-ts.t.sh"
  - tests/parity-land-ts.t.sh
  - tests/parity-task-read-ts.t.sh
  - tests/parity-housekeeping-ts.t.sh
  - tests/parity-task-lifecycle-ts.t.sh
  - tests/parity-task-records-ts.t.sh
  - tests/parity-task-receipt-ts.t.sh
  - tests/parity-task-autopilot-ts.t.sh
  - tests/parity-task-pause-resume-ts.t.sh
  - tests/parity-task-gate-ts.t.sh
  - tests/parity-task-start-merge-ts.t.sh
  - tests/parity-task-signoff-ts.t.sh
  - tests/parity-task-bootstrap-ts.t.sh
  - tests/notify-hook-ts.t.sh
  - tests/parity-task-list-json-ts.t.sh
  - tests/parity-task-ship-ts.t.sh
  - tests/parity-task-land-ts.t.sh
  - tests/parity-task-prdo-ts.t.sh
summary: "How to check a port against the recordings with tests/lib/parity.sh: recording first, the <JIG_HOME>/ port form, what is compared, the report, exit codes, and the intended-differences list."
reviewed_at: 2026-12-10
---
# Checking a port against the recordings: `tests/lib/parity.sh check`

How a port of a command (TypeScript or any program) is proven against what the bash Jig did. The
decisions behind it are in `adr-20261127-ports-are-checked-by-replaying-recordings-in-place`; what it
reads is `conventions/recordings.md`.

## Practice

**Record, then check, on one machine, with the same checkout.** A recording does not name the revision
it was taken from, and its world's `JIG_HOME` is rebuilt from `--home` (default: this checkout).
Recordings stay out of git, so take them again before a check:

```
JIG_TEST_JOBS=3 JIG_RECORD=<dir> tests/run.sh <file>::<test> ...
tests/lib/parity.sh check --recordings <dir> --port '<JIG_HOME>/scripts/jig-next-ts' --name ts \
  --command <word> [--report <out>]
```

- `--port` is the program run with the recorded arguments. A path beginning with the literal
  `<JIG_HOME>/` is taken inside each call's world `JIG_HOME`, the release copy the bash call ran from;
  that is the form to use for anything that names its own checkout (`--version`), or that counts what `jig upgrade`
  would install from the framework it runs from (`jig status` and every write that recounts the status page: only the
  release copy is at its release tag, as the installed copy's recorded source was for bash), and
  `--port '<JIG_HOME>/scripts/jig-bash'` is the self-check of the harness: it must give no difference.
- A program that needs something the recording lacks gets it with `--port-env NAME=VALUE` (a compiled
  port needs to be told where its framework copy is). A value that begins with the literal `<JIG_HOME>`
  is taken inside each call's world `JIG_HOME` like `--port`: `--port-env 'ROOT=<JIG_HOME>'` for such a
  port, whose version is that of the release copy the recording ran from, not of the working checkout. Build a compiled port before the check, never inside a replay: the
  replay's `HOME` is the test's directory, and a build cache there would be a change of the call.
- Select with `--command <word>` (the call's first argument), `--argv <ERE>` (the call's arguments joined by
  single spaces; for a port of part of a command, as tests/parity-knowledge-ts.t.sh replays only the ported
  `jig knowledge` subcommands) and `<file>::<test>` / `<file>::` filters.
- Calls replay one at a time, at the paths they were recorded on; a path that exists is an `ERROR`, never
  overwritten. The recorded `BASH_ENV` goes to the port, not to the recorder that runs it (`JIG_RECORD_BASH_ENV`,
  `conventions/recordings.md`). A directory recorded unwritable is unwritable in the replay, and is made writable
  again before the world is removed. The links of a world are made last, once its files and directories are in it:
  `tree.before` is in path order, and a link can come before its target. On Windows, where jig links a directory
  with a junction and Git Bash's `ln -s` copies, a link to a directory is made the way jig makes it (`jig_link_dir`)
  and removed without being followed; `JIG_PARITY_LINK_DIRS_AS_JIG=1` takes that path elsewhere, for the harness's
  own test of it. Do not run a check while the test run that recorded it is still going, nor two checks of
  one recording at once: nothing refuses the second, and the first removes the `JIG_HOME` it built under it.
- A `JIG_HOME` that already exists as a framework copy is used as it is, not built from `--home`; the
  report's `note` line names it. An existing fixture cache (`<CACHE>`) is used as it is too.
- `--report` takes an absent or empty directory and refuses any other.

**A parity test keeps its recordings instead of recording on every run**
(`adr-20261130-parity-recordings-are-kept-per-machine-by-a-key`). `tests/lib/parity-cache.sh` gives
each share of a test an entry in the checkout's gitignored `tests/parity/recordings/<name>/<key>/`;
`pcache_key` hashes the bash sources of the release copy (all but `next/`, `docs/`, `.ai/`,
`.github/` and the test files outside the share), the operating system, the machine's temporary
directory, the locale and the share's list, and `pcache_take` replays the entry under that key or
records it once. A recording is machine-local — it holds the machine's paths — so it is never
committed, and CI carries the directory between runs in its cache, per operating system. A run
claims a share's entry (`<name>.lock`) while it replays it; a run that finds it claimed records into
its own directory instead, so two runs in one checkout never replay one entry at once. Each
recording's nested run has a temporary directory of its own under the machine's, so that the
replays of shares kept from one run never share the topmost directory they rebuild and remove.
Runs in different worktrees share only the machine's temporary directory, and every name they make
there is a `mktemp` one, so they never meet on a path. What failed under several runs at once was a
copy pipeline whose reading side died (`tar: Write error`; in a replay every later call then says
`JIG_HOME is not available`), cause not seen — a reader killed or never forked is the likely one. So
both copies — a recorder's of its release copy
(`pcache_copy_tree`) and the replay's build of `JIG_HOME` — are taken again when that happens,
three tries in all, and the last try's error is kept.
A command whose bash tests left the checkout with its port (`jig config`) records them from their
copy at the baseline tag v0.51.2, put back into a private copy of the release copy before the nested
run, and that file's blob is a line of the key (`tests/parity-config-ts.t.sh`); the tag must be
fetched, as for the oracle. Differences only Windows makes — an argument Git Bash turns into a Windows path before the port sees
it, a directory link the port can make as a symbolic link where bash under Git Bash could only make a junction — are
listed in `tests/parity/intended-windows.tsv`, which the test adds on Windows only. CI runs no parity test on Windows
(`.github/scripts/ci-run-tests.sh` skips each `tests/parity-*-ts.t.sh` there, and `ci-matrix.sh` leaves them out of
the Windows estimate): Linux and macOS hold the parity proof, the port's own tests its Windows behaviour (owner's
decision, 2026-12-10); the list still serves a parity run on a Windows machine. Differences only GNU Awk makes bash print
(a warning on stderr) are listed in `tests/parity/intended-gawk.tsv`, which tests/parity-knowledge-ts.t.sh adds
where `awk` is GNU Awk (Linux, Git Bash). A command ported in part records the tests of the subcommands it ports from the
baseline's file the same way and replays only their calls with `--argv` (`tests/parity-spec-ts.t.sh`).
`jig verify` (`tests/parity-verify-ts.t.sh`) records the baseline's tests that call it and replays only those calls, through
a wrapper that names Node by its full path: a test cuts the call's PATH down to a few tools (`run_no_tools`), which cannot
start the launcher run as a program (it looks for `node` on PATH). Its nested recording run starts with SIGPIPE at its default (`env --default-signal=PIPE`, where
GNU env has it): the GitHub Linux runner hands its jobs SIGPIPE ignored, bash cannot take back a signal ignored at its start,
and the bash jig's process substitutions then print `write error: Broken pipe` into the recorded output at random — noise
no user's machine prints and no port can match. Its shares are dealt out before the tests a replay cannot hold are left out of the replay, so
that naming one more of them moves no other share's key. Those tests are proved on the port by its own tests, which run the
same scene (next/ts/test/verify-installed.test.ts: no toolchain on PATH, a stub beside the project, an installed copy with
no source; verify-processes.test.ts: a live holder, a TERM, a reader of the live output; verify-cli.test.ts: the upgrade
gate), and left tests/verify-bash.t.sh; only the bash library's reading of a record through a GNU-shaped `stat`, which
tests/run.sh still uses, stays there. `jig init` (`tests/parity-init-ts.t.sh`) records the whole of the baseline's tests/init.t.sh the same
way and replays its `init` calls; the tests whose call a port run from the checkout cannot stand in for — a stub `ln` on
PATH, an installed copy's or a framework copy's own dispatcher run without `--from` — stay in tests/init.t.sh. `jig upgrade` (`tests/parity-upgrade-ts.t.sh`) does the same for the baseline's tests/upgrade.t.sh; besides the unreplayable tests
(a plain upgrade run by a project's installed copy, a self-check answered by another dispatcher or by a patched
source's bash, a hand-off — of the run to the source, of `--land` to a newer global jig — that bash gives to that jig's
patched bash dispatcher and the port to its port launcher, a busy record of a pid that is gone) nothing is left in
`_PUT_NOT_PORTED`; the port's hand-off is held by next/ts/test/upgrade-handoff.test.ts. A recording that prints a pid or a temporary file's random name
differs from every replay by it: the intended list names those lines. A command whose bash tests also live in another command's file, among tests that stay in bash (`jig pr reviewers` in tests/task.t.sh), records those tests from the live file and replays only its own calls (tests/parity-pr-ts.t.sh). A command ported before the dispatcher it lives under (`jig task pr-status`, tests/parity-land-ts.t.sh) is run by a TypeScript `task` that knows only its ported subcommands, and the replay selects their calls with `--argv`; a test that also holds bash to something the port leaves there (`jig status` reading what `jig staging ack` wrote) is replayed and kept in its file. The reads of `jig task` (tests/parity-task-read-ts.t.sh) replay the baseline tests/task.t.sh's calls of `list` (its `--json` left out by a closed `--argv`: each task's object carries the table of what a person may do next, which asks every write command's guard), `show`, `current`, `route`, `changes`, `artifacts` and `findings`; every replayed test stays in tests/task.t.sh, since each builds its task with the write commands, still bash's, and the tests leave the file only with the whole command. The records a person or a reviewer writes into a task's workspace (tests/parity-task-records-ts.t.sh) — `artifact write|append|read`, `finding add|set`, `waive` — are replayed the same way, from the baseline tests/task.t.sh and tests/json.t.sh, with an `--argv` that names `artifact` and `finding` exactly, so the reads `artifacts` and `findings` stay task-read's. The review receipt (tests/parity-task-receipt-ts.t.sh) — `receipt --stage`, `--check`, `--since-review` — replays the baseline tests/task.t.sh's and tests/status.t.sh's calls of `task receipt` the same way; the knowledge the receipt pins is resolved in the port's own process, where bash starts `jig context` again in the task's checkout. `jig task autopilot` (tests/parity-task-autopilot-ts.t.sh) does the same for the baseline tests that call it, replaying only its calls — those of tests/status.t.sh and tests/json.t.sh in shares of their own, since the status page every `jig task` write redraws is drawn by the port; the Telegram message a run sends is detached and outlives its call, so no replay holds it and the port's own tests do. The human gate (tests/parity-task-gate-ts.t.sh) replays the baseline tests/task.t.sh's, tests/status.t.sh's and tests/json.t.sh's calls of `task gate` the same way, its `--json` left out by a closed `--argv` (it prints the task as `task list --json` lists it). **A replay never reaches the network.** `jig doctor` asks the global jig's origin for its newest The lifecycle writes of `jig task` (tests/parity-task-lifecycle-ts.t.sh) select the baseline's tests by name (`test_task_(new|set|abandon|archive|unarchive)_`, those about `--json`, the close and the sign-offs left out) and replay only the ported forms through a closed `--argv` — no `--json`, `set` without `--revision`, `status ready|consolidated` or `knowledge_consolidated true`; their tests stay in tests/task.t.sh for the same reason. `jig task pause` and `jig task resume` (tests/parity-task-pause-resume-ts.t.sh) select the baseline's `test_task_(pause|resume)_` tests but those about `--json`, and replay every call of them. `jig task start` and `jig task merge` (tests/parity-task-start-merge-ts.t.sh) select the baseline tests/task.t.sh's `test_task_(start|merge)_` tests but those about `merge-pr` and `--json`, and the tests/bootstrap.t.sh tests that call `task start ... --no-bootstrap`, and replay every call of them. The carry of a new worktree (tests/parity-task-bootstrap-ts.t.sh) selects every baseline test of tests/bootstrap.t.sh and the tests/task.t.sh tests with a line that calls `task start ... --worktree` without `--no-bootstrap` or `task bootstrap`, and replays every call in them; the tests of tests/bootstrap.t.sh that call the bash library's functions themselves record no call of jig for those. `worktree.setup` runs bounded in the port's own process group, and a process tree outliving its limit leaves no trace a replay compares, so the port's own test (next/ts/test/os/process.test.ts) holds the stop. The sign-offs and the close of `jig task set` (tests/parity-task-signoff-ts.t.sh) select the baseline tests/task.t.sh's tests with a line that calls `task set <id> status ready`, `status consolidated` or `knowledge_consolidated true`, and replay only those forms without `--json` (`--revision` of the close included): the gates (findings, receipt, route evidence, the project's `hooks.*` with their timeout and waivers), the forge the close asks, adopt and the staging flow; each test stays in tests/task.t.sh, since it sets its scene with `task ship` and other commands still bash's. A gate hook runs in the port as the project's own script, by its path or through `bash` when it lost its executable bit (os/process.ts `runHook`, the second place the port starts bash), in a process group of its own that the limit stops whole. `jig task ship` on the direct flow (tests/parity-task-ship-ts.t.sh) selects the baseline tests/task.t.sh's tests with a line that calls `task ship` and none that names the staging flow or a landing, and replays every call in them: the level and its key, the gates and `hooks.ship`, the flow the base has, the message's issue and trailers, staging and committing, the push, the pull request with its reviewers, the release, the triage task 0.51.2 files and the merge with the branch let go after it. With `jig task` ported whole, these four replays — ship, start and merge, pause and resume, the carry — compare every call of their tests (`--argv '.*'`), their scenes' calls of `task new`, `set`, `queue`, `init`, `spec epic`, ... included, and those tests left tests/task.t.sh and tests/bootstrap.t.sh (task task-tests-replay-delete); each suite names what stays in its UNREPLAYABLE and KEPT lists: the tests of tests/bootstrap.t.sh that call the bash library's functions themselves, and the tests another command's replay records from the live file (`jig context`, `jig knowledge`, `jig pr reviewers`, `jig spec`). Their wrappers run the world's release copy with the checkout's next/ts/node_modules linked into it, since `jig status` counts against the release copy and a state write needs its schema's dependency. The other task replays still compare only their own command's calls; a test of theirs may leave the file once a replay holds all its calls, and only their unreplayable ones must stay. A ship into the staging branch and `jig task land` (tests/parity-task-land-ts.t.sh) select the baseline tests/task.t.sh's tests with a line that calls `task ship` or `task land` and a line that names the staging flow or a landing, and replay every call of both in them: the clean-branch rule, the pull request into the staging branch, the approval by `git.staging_review`, the merge on the forge, the direct merge in a temporary tree with its conflict stop, `--resolved`, `--abort` and the retried push, and a person's landing with `--by human`, `--revision` and `--json`; those tests stay in tests/task.t.sh too, since each sets its scene with commands still bash's. The port files no triage task and refuses a ship while a P2 or P3 is open (adr-20261207-review-findings-are-decided-in-the-task): the baseline tests that ship with open findings differ by design, narrow entries in the intended list. `jig task list --json` and the `--json` of the lifecycle writes `new`, `set` (the close), `abandon`, `archive`, `unarchive`, `pause`, `resume` and `gate` (tests/parity-task-list-json-ts.t.sh) select the baseline tests/task.t.sh's and tests/json.t.sh's tests with a line that calls one of those forms, or that call a function of the file which does, at any depth, and replay only those calls. Each task's object carries the table of what a person may do next, whose rows ask the guard of every write command: the guards of the commands still bash's (`ship`, `land`, `request-review`, `merge-pr`, `promote`) are ported for the table in core/task/actions.ts, and the close's cached mode in core/task/close.ts; the tests stay in their files, since they set their scene with those commands. A nested jig that bash starts for a ported write (`queue prune --json` after an abandon or archive, `spec drop` after a linked abandon, `task new` for `spec item file --new`, `task abandon` for `spec remove --abandon-unstarted`) is a call in the port's own process; the spec tests of those two flags replay in shares of their own (`_PSP_*_TASK`). `jig status --json` (tests/parity-status-ts.t.sh) replays with the rest of `jig status`: its pull request items carry the `merge` and `pr-status` rows of that same table (core/status/json.ts asks core/task/actions.ts), and its tests leave tests/status.t.sh but those whose calls the replays of the human gate, the receipt and the writes keep there (`_PST_KEPT_FOR_OTHERS`). The terminal form (core/status/terminal.ts, port-status-terminal) is the plain report read back into sections, as bash reads it, with the blocks of core/output.ts that `jig doctor` and `jig upgrade` draw with too; its tests replay with the rest, since a recorded call carries its `JIG_TERMINAL`, locale and colour settings. The staging flow of `jig status` (core/status/staging.ts, port-status-staging) reads its drift report, the walk of the task branches and the parked tasks from core/staging, which `jig staging ack` and `jig task list --json` read too; its tests replay with the rest. **A replay never reaches the network.** `jig doctor` asks the global jig's origin for its newest
release (`git ls-remote`): its recordings (tests/parity-doctor-measure-ts.t.sh) run on a PATH that holds no `jig`, so a
maintainer's own global copy is never asked of GitHub (CI has none), and the replay runs under `GIT_ALLOW_PROTOCOL=file`
(`--port-env`: a variable set before the nested run is the runner's own and is not recorded). Its link-kind tests, a
stub `ln` or a fake `cmd`/`cygpath` on PATH, stay in bash as `jig init`'s do: the port probes links through the file
system. `jig housekeeping` (tests/parity-housekeeping-ts.t.sh) is recorded the same way, from the baseline's tests/housekeeping.t.sh, and replays only its `housekeeping` calls; a test whose world reaches outside the trees a recording keeps (a worktree made beside the test's directory) or whose lock holder is the test shell's pid cannot be replayed; a GitLab forge and the staging flow replay with the rest (port-housekeeping-rest), and the two of their tests that also hold bash's `jig status` to what the run wrote stay in the file. A stock profile ported to a module (`tests/parity-profile-<name>-ts.t.sh`, through `tests/lib/parity-profile.sh`) has bash tests that run `bash profiles/<name>/verify.sh` directly, which the hook in `scripts/jig-bash` never records: the baseline's tests/profile-<name>.t.sh is put back with each such call — `bash "$JIG_HOME/profiles/<name>/verify.sh"`, or the installed copy through `bash "$_<NAME>_VERIFY"` — started through the recorder (`bash "$JIG_RECORDER" record <verify.sh>`), and the replay runs `next/ts/tools/run-profile.ts <name>`, which builds the module's input from the same `JIG_VERIFY_*` variables. The `jig` calls such a file also makes (`jig init` for the fixture, `jig verify --profile <name>`) are recorded by the hook too; a profile call has no arguments and a `jig` call has some, so the replay selects `--argv '^$'`, and a test whose only calls are `jig` calls counts as kept (its `jig verify` calls are tests/parity-verify-ts.t.sh's). A list a test writes beside its directory (`_run_out .files`, tests/profile-go.t.sh) is written inside it in the recorded copy, since only the test's directory is kept and replayed. The python, ruby, rust and swift profiles need nothing beyond that: every profile call of their baseline tests replays as recorded, with no intended difference, and what stays in their live files is detection, which makes no profile call, and, for rust and swift, nothing more: the one test whose only call was `jig verify --changed` against a stub directory beside the test's own, which tests/parity-verify-ts.t.sh names unreplayable, left its file for the port's own test of the same run (next/ts/test/verify-installed.test.ts). Every baseline test is either replayed (and gone from the live file) or named as kept. The generic profile has no test file of its own at the baseline, so it has no such test: its module is held by its unit test and by `tests/parity-verify-ts.t.sh`, whose recorded `jig verify` calls in a project with no stack run it. The shell profile's tests are in the baseline's tests/verify.t.sh, beside tests of `jig verify` that stay in tests/verify-bash.t.sh: `parity_profile_check` takes that file's stem, the live file and the tests that call the profile, and records only those. A call that hands work to a detached process (a Telegram send of `spec stop`) races the recorder's
snapshot of the tree after it, on both sides: its tests are unreplayable, kept in bash, and the port's own tests cover
the send (`tests/parity-notify-ts.t.sh`). A waiting session's hook, `scripts/jig-notify-hook`, is no `jig` call at all
and its send is detached too: the hook only starts the port (`__notify-hook`, through `scripts/jig`), the bash sender is
gone, and tests/notify-hook-ts.t.sh runs the scenes of its former bash tests on the checkout's own hook, with a stub
`node` that shows the port ran it.

**Format.** The check reads `jig-recording 3` and refuses any other `FORMAT` (exit 2). A view of a
changed file is named by its `norm/files/` name, `files/_T_/repo/a` for `<T>/repo/a`, in the report,
the `--report` file names and the `view` field of the intended list.

**What is compared**: the exit code, `norm/stdout`, `norm/stderr`, `norm/changes`, `norm/git.after` and
`norm/files/**` both ways, byte for byte, after the replay's `tree.before` and `norm/git.before` matched
the recording's. A stream the recorded call sent to a file inside its world (found as the one changed
file whose new content is its old content plus the stream) is sent to the same file again.

**The report** is one line per call — `ok`, `DIFF <views>`, `intended <view: entry line — reason>`,
`skip <reason>`, `ERROR <reason>` — then `stale` lines and the summary
`parity: N calls selected: a equal, b intended, c differ, d skipped, e errors; s stale entries`. With
`--report <out>` each call with a difference or error keeps `<out>/<file>/<test>/<NNNN>/` with one
`<view>.diff` per view and the replay's call directory.

**Exit**: `0` everything compared is equal or intended, with at least one call compared; `1` a
difference, a replay error, a stale entry, or nothing compared (skips alone prove nothing); `2` usage,
including a list entry without a reason.

**Skipped, never passed**: `concurrent=yes`, `recorder_error`, `stdin=tty`, `clock=real`, a fifo or
socket in the tree.

**Intended differences** live in `tests/parity/intended.tsv`, one list for every port (on Windows the
parity tests add `tests/parity/intended-windows.tsv`, the differences only Windows makes): five TAB-separated
fields `port calls view lines reason` (format in the file's header). An entry is as narrow as the
difference: a port name rather than `*`, a call glob rather than `*/*/*`, a `lines` pattern every
changed line must match rather than `-`. Its reason says why the new behaviour is the right one, not
that it differs. An entry that covers nothing in a run that compared its calls is stale and fails the
run: remove it with the change that made it unnecessary. The one exception is a difference that may
not occur in a run — a value read off the real clock, such as the idle time of a taken record against
its file's mtime: its calls glob starts with `?`, and such an entry is never stale; it still has to
fit what it covers, and it stays as narrow as any other. The count of intended differences in the
summary is the measure the spec uses to judge whether normalised recordings still prove parity.

A framework file only the port installs is not an intended difference but a different world: the reader agents the
TypeScript `init` and `upgrade` place (`adapters/*/agents/`, adr-20261208-a-reviewer-starts-as-jigs-reader-agent) are
left out of the release copy — `tests/run.sh` when it records and `tests/lib/parity.sh` when it replays — with the
checkout's links to them, so both sides install the same files and no entry hides what an install does; the port's
placing of them is held by its own tests.

## Example

```
$ tests/lib/parity.sh check --recordings /tmp/rec --port '<JIG_HOME>/scripts/jig-next-ts' --name ts
ok       dispatcher/test_version_prints_semver/0001
ok       dispatcher/test_version_rejects_an_unknown_option/0001

parity: 2 calls selected: 2 equal, 0 intended, 0 differ, 0 skipped, 0 errors; 0 stale entries
```

## Rationale

Replaying at the recorded paths keeps every input byte as it was, the paths inside the world's files
included, so nothing is rewritten and nothing has to be trusted besides the recorder. Running the port
under the recorder gives both sides the same views from the same code. A difference is either the
port's or the list's, with its reason, and a list that cannot go stale keeps that count honest.

**Known limits.** The world's `JIG_HOME` is built by a copy of `tests/run.sh`'s `_run_release_home`:
a change to one is made in the other, or the self-check differs. Restoring a world is one
`git update-index` and one `git checkout-index` per call, but the recorder's two
snapshots still cost about 2–3 s per call on a world of a few hundred files: check a slice, not the
whole suite.
