# Roadmap — Stack migration

Destination: Jig 1.0 runs with no bash except the installer and the compatibility path for a user's
own `verify.sh`, its full test suite takes 10 minutes or less on Windows, and a project on 0.51.2
reaches it through `jig upgrade` with no manual steps, open tasks included.

Epic: epic/stack-migration

A phase names an area of the work, not a strict order: an item starts once the items it is after have landed, so a later phase's item may land while an earlier phase still has open items that wait for it (the rest of `jig status`, `port-land-rest` and `verify-bash-rest` wait for Phase 5's `jig task`).

## Phase 0 — Ready

Goal: the decision is on record and the epic can take ported code. Done when: the ADR is accepted, a
pull request into the epic runs no tests while a person can run the suite on Windows by hand, and
the bash tests can control time.

- [x] `stack-adr` — ADR superseding ADR-0002: the language is chosen by the pilot, and the decisions of this spec that do not depend on it are accepted
- [x] `epic-ci-skip` — CI skips pull requests into the epic, and a person can run the suite on Windows on any branch through `workflow_dispatch`
- [x] `bash-clock-seam` — `JIG_NOW` in bash: every reading of the clock goes through one place a test can set, so recordings do not depend on the day they were taken

## Phase 1 — Scaffold

Goal: anything can be ported and proven against bash. Done when: a trivial command written in the
new code passes against its recordings, locally and on the manual Windows run.

- [x] `stack-recorder` — Recorder — running the bash tests in record mode keeps, for every `jig` call, arguments, environment, file trees before and after, output, exit code and stub logs, normalised (after: `bash-clock-seam` — time must be controlled before anything is recorded)
- [x] `parity-check` — Parity check — a ported command is run against its recordings and the differences are reported, with a list of intended differences (after: Recorder — it reads what the recorder wrote)
- [x] `ts-skeleton` — TypeScript skeleton — runtime choice, `jig-next`, core and CLI split, the process executor, the storage module reading today's files, zod schemas, the invariant test, the bundle into `jig.mjs` with the dependency rules checked
- [x] `go-skeleton` — Go skeleton — the same pieces in Go, enough to port the pilot
- [x] `recorder-windows` — Recorder on Windows — path-safe placeholders, no inherited secrets in snapshots, no lost recorder errors (findings of `stack-recorder`)
- [x] `ts-skeleton-revision` — TypeScript skeleton level with Go — storage raises the clone revision, test install under a lock, real revision in --json errors, stricter boundary scan (findings of `ts-skeleton`)
- [x] `oracle-at-baseline` — Invariant oracle at 0.51.2 — both skeletons check against the bash libraries of the pinned baseline, not the epic checkout (findings of `go-skeleton`)
- [x] `pilot-ci-runtimes` — Pinned runtimes in CI — Node and Go versions fixed for the next/ tests before the manual Windows run (finding of `ts-skeleton`)
- [x] `trivial-port` — A trivial command on both skeletons — `jig --version` in `jig-next-ts` and `jig-next-go` passes its recordings through `tests/lib/parity.sh`, checked by a test in `jig verify`, not only a demonstration (after: `parity-check`, both skeletons)
- [x] `windows-phase1-run` — The manual Windows run — workflow_dispatch on the epic: the bash suite recorded, `trivial-port` checked against those recordings, and the next/ts and next/go tests, all on Windows Git Bash; the run is linked in the roadmap (after: `trivial-port`, `pilot-ci-runtimes`) — green: [run 46038910347](https://github.com/fapost-jig/jig/actions/runs/46038910347) (the epic's suites, recorded on Windows, Linux and macOS, at 51e8bf64)

## Phase 2 — Pilot and the language

Goal: the language is chosen on numbers. Done when: the comparison is written and the owner has
chosen, or the work is stopped by the gate.

- [x] `runner-parse-errors` — The test runner fails on a file it cannot parse — `tests/run.sh` turns a parse error into 0 tests and a green run (so `tests/parity.t.sh` never ran on macOS bash 3.2); a file that does not load fails the run and names the file (found by `windows-phase1-run`)
- [x] `pilot-context-ts` — `jig context` in TypeScript — passes its recordings and its own in-process tests (after: Parity check — it is proven against the recordings; TypeScript skeleton — it runs on it)
- [x] `pilot-context-go` — `jig context` in Go — the same, in Go (after: Parity check — the same proof; Go skeleton — it runs on it)
- [x] `pilot-comparison` — The comparison and the choice — Windows test time with `git` counted, hook start time, code size and review rounds, what lies in the project; the gate of 3× decides whether to go on (after: both pilots — it compares them)

## Phase 3 — The leaves

Goal: the commands nothing else calls are ported whole. Done when: each passes its recordings and
its bash tests are deleted. The redraw of the status page that bash writers do through `jig status`
is not ported with them: it is an intended difference until `status` is ported (owner, 2026-11-30).

- [x] `remove-go-pilot` — The Go skeleton and its pilot leave the epic — `next/go`, its launcher, CI job, parity test and `go` rows of `tests/parity/intended.tsv`; the knowledge that names Go is rewritten for TypeScript (owner chose TypeScript, 2026-11-30)
- [x] `cached-recordings` — Keep each command's recordings keyed by a hash of the bash sources they ran and of the recorder; CI replays them and records anew only when the key changes, and the Windows shards get the parity checks back (run 46193529184 spent hours recording bash on Windows; owner, 2026-11-29)
- [x] `replay-gaps` — Replay what the recorder cannot yet — calls that touch paths outside the recorded trees (a linked repository beside the test), directory modes (an unwritable runtime/), and the two process-count tests whose replay fails on tree.before; bash must match its own recordings for every recorded call before Phase 3 ports rely on them (found by `pilot-context-go`)
- [x] `os-adapters` (PR #697) — One layer of adapters between the TypeScript port and the operating system: paths normalised on entry to one form (repository-relative, `/`, no `./`, case-folded comparison on Windows), files (write through a temporary file and rename, held-open files, symlinks), processes and `git` (line endings, `git.exe`, `PATH`); a lint rule lets only the adapter modules import `node:path`, `node:fs` and `node:child_process`; the adapters' own tests run on every OS on every pull request. Lands before the leaf ports, so no port joins paths by hand (`ledger.ts` built `${dir}/` over a Windows path; owner, 2026-11-30)
- [x] `port-config` — `jig config` in TypeScript, all four subcommands; `tests/config.t.sh` deleted (a true leaf: it sources only `json.sh` and never redraws the status page)
- [x] `port-queue-read` — `jig queue` in TypeScript, every subcommand, reads and writes; `tests/queue.t.sh` deleted (the task id predates the owner's choice to port whole commands)
- [x] `port-knowledge-read` — the first part of `jig knowledge` in TypeScript: `check`, `paths` (report), `stale`, `proposed` (text), `summary` (PR #703; the rest did not fit one task)
- [x] `port-knowledge` — the remaining reads of `jig knowledge` in TypeScript: `stages`, `inventory`, `changed`, `sources`, `read --json`, `proposed --json`, `adr-convention` (PR #707)
- [x] `port-knowledge-writes` — the writes of `jig knowledge` in TypeScript: `new`, `accept`, `reject`, `reviewed`, `supersede`, `decide`, `paths add|remove`; `tests/knowledge.t.sh` deleted (after: `port-knowledge` — same modules)
- [x] `parity-host-leak` — A bash recording cannot see the host clone: on a developer's machine a recording took the revision of the clone running the suite instead of the test world's `0`, so a port failed local verify with no fault of its own (found by `port-queue-read` and `port-knowledge-read`, 2026-12-01)
- [x] `port-spec` — `jig spec new`, `resume`, `list`, `read`, `draft` and the dispatcher in TypeScript; their bash tests deleted (PR #708; replaces `port-spec-read`)
- [x] `port-spec-rest` — `jig spec plan`, `stop`, `done`, `link`, `close` in TypeScript; their bash tests deleted (PR #712; `drop`, `item`, `remove` write through owntree and moved to Phase 4)

## Phase 4 — Verify, profiles and the middle

Goal: the commands in the middle of the graph are ported, and `jig verify` runs no bash for the
stock profiles. Done when: each passes its recordings, and a user's `verify.sh` still runs.

- [x] `port-small-commands` — `jig notify` and `jig gh` in TypeScript, and the Telegram message `spec stop` sends (PR #715; `jig self-update` stays bash — see Phase 6; the autopilot and waiting-session sends of `notify.sh` go with `jig task` in Phase 5)
- [x] `port-owntree` — writes in Jig's own tree (`owntree.sh`: lock, fetch, commit, push, pull request) as a TypeScript module, with `jig writes` and `jig refresh` on it (PR #714; the writer path and GitLab branches are proven by `port-owntree-users` and `port-pr`)
- [x] `port-owntree-users` — the subcommands that write through owntree: `knowledge decide`, `knowledge accept|reject|reviewed` with `--json` or `--revision`, `spec drop`, `item`, `remove`; `tests/knowledge.t.sh` deleted (PR #719; the repository's own knowledge check moved to `tests/repo-knowledge.t.sh`, still to be seen green in the epic's CI; `spec item file --new` and `spec remove --abandon-unstarted` go with `jig task` in Phase 5, and the `all` depth of the spec-drop refusal with the action table)
- [x] `port-verify` — `jig verify` with the profile machinery and the compatibility path for a user's `verify.sh` (PR #716; stock profiles still run their `verify.sh` through `runProfileScript`, the one bash call `test/architecture.test.ts` allows)
- [x] `port-verify-rest` — the clone's busy record and run tokens, running checks in an environment (`run.exec`, the detectors with Devilbox, the sweep), hostruntime warnings in `--explain`, live output of a narrowed run, and the `upgrade_pending` gate through `upgradePending`; tests/verify.t.sh deleted, its bash-only rest kept in `tests/verify-bash.t.sh`, and the `jig verify` calls of runenv, profile-environment, hostruntime and the stock profiles' files replayed
- [ ] `verify-bash-rest` — the rest of `tests/verify-bash.t.sh` once nothing bash starts it: the run_no_tools calls (a PATH cut down to wrappers in the runner's cache), the two stub-bin calls of profile-rust and profile-swift, the upgrade-gate calls (a replay runs an unreleased checkout; the port's gate is held by next/ts/test/verify-cli.test.ts), and the calls that need a process beside them (a live record holder, a TERM, a reader of the live output; the port's waiting and live output are held by its TS tests) (after: the `port-profile-<name>` tasks)
- [x] The 13 stock profiles as modules — `port-profile-<name>` for dart, dotnet, generic, go, jvm, laravel, node, php, python, ruby, rust, shell, swift, one task each, in parallel; the last one removes `runProfileScript` for stock profiles (after: `port-verify` — it calls them); done: dart (`port-profile-dart`: the shared `core/verify/profile-lib.ts`, the registry `core/verify/profiles/index.ts`, the replay `tests/lib/parity-profile.sh`), generic (`port-profile-generic`: proven by `tests/parity-verify-ts.t.sh`, no profile tests at the baseline), php (`port-profile-php`: `ProfileRun.files`, the replay of a test file's installed-copy calls beside its `jig` calls, and a live module's lines written as it goes), shell (`port-profile-shell`: its 7 tests of the baseline's tests/verify.t.sh replayed and deleted from tests/verify-bash.t.sh), python (`port-profile-python`: 65 of its 71 tests replayed and deleted, detection stays), laravel (`port-profile-laravel`: a pure layer over php, no module of its own; php's module runs it with laravel's table row, held by next/ts/test/profile-laravel.test.ts and tests/parity-verify-ts.t.sh), node (`port-profile-node`: 42 tests replayed; jest's --listTests through `ask`), ruby, rust and swift (PR #738: detection and the `real_verify` tests of rust and swift stay in bash), jvm and dotnet (PR #741), go (PR #739: `go list` directories compared by the directory they name); what they left is `port-profiles-tail`
- [x] `port-profiles-tail` — what the profile ports left: remove `runProfileScript` for stock profiles, the stale list of ported profiles in the comment of `core/verify/profile-run.ts`, lines for the `parity-profile-*` suites in `.ai/verify/shell.map`, and the python, ruby, rust and swift entries in `.ai/knowledge/conventions/parity.md` (after: the 13 stock profiles) — done (PR #755): `runProfileScript` stays only for a project's own `verify.sh`; stock modules also run inside an environment (`run.exec`)
- [ ] `port-pr` — `jig pr` with `prgitlab` and `reviewers` (PR #721; `prdo.sh`, which backs `jig task request-review|merge-pr|pr-status`, needs the task dispatcher and moves to `port-land` or Phase 5)
- [x] `port-land` — `jig staging ack` and `jig task pr-status` in TypeScript, behind a `task` command that knows only its ported subcommands; their bash tests deleted where they test nothing else (`land.sh`, `request-review` and `merge-pr` stay bash — see the next item)
- [x] `port-land-rest` — split into `port-task-ship-staging` (land) and `port-task-prdo` (request-review, merge-pr) in Phase 5
- [x] `port-init` — `jig init` with `manifest` and `section` in TypeScript (core/install: the two adapters rewritten, no bash run); its bash tests deleted but the three a replay cannot hold; the bash `manifest.sh` and `section.sh` stay for upgrade, status and doctor
- [x] `port-upgrade` — `jig upgrade` in TypeScript: both modes, dry and real, the checks before a real run, the branch in the checkout, commit at `agent.git` none or commit, `--json`, and `upgradePending`; 95 bash tests deleted (a run in Jig's own tree with its push, pull request and merge, `--land`, the terminal form and running the source's own code on a hand-off went to the item below; `manifest.sh`, `section.sh` and the bash upgrade stay for status, doctor and verify)
- [ ] The rest of `jig upgrade` — what `port-upgrade` left: the run in Jig's own tree (owntree) with its push, pull request, merge, repeat and fall-backs; the forge's answer about an unmerged upgrade branch; `jig upgrade --land`; the terminal form of the report; the hand-off running the source's own port; their tests in tests/upgrade.t.sh replayed and deleted (after: `port-upgrade`)
- [x] `port-status` — `jig status` in TypeScript: the plain report and the page (`--html`, `--refresh`, the status counts), and the redraw the ported writers ask for (queue, spec, knowledge, refresh, a failed command); every "status page redraw waits for the status port" row of `tests/parity/intended.tsv` removed; 131 bash tests replayed, 120 of them deleted (11 stay for the other ports' parity tests; what the port does not draw it refuses by name; the rest is the item below)
- [x] The rest of `jig status`, first part (`port-status-rest`, PR #761) — autopilot worlds, review receipts, the design at its gate, the git-step card, gate hook lines, the redraw after every ported `jig task` write; 31 tests of tests/status.t.sh replayed and 30 deleted, the `task autopilot` calls of status.t.sh and json.t.sh replayed
- [x] `port-status-rest-2` (PR #765) — the housekeeping log and its flags, the forge cache cards (pull request and upgrade), the shipping record, `--open`; 24 tests of tests/status.t.sh replayed and deleted
- [ ] `port-status-staging` — the staging flow in `jig status`: the `flow:` and `parked:` lines and the parked table, `staging=` on a task, the `staging:` lines and the drift cards (`promotion-conflicting`, `staging-unpromoted`, `staging-unowned`), the pull request cards of a parked task; `jig_staging_drift` and `_jig_staging_walk` (about 400 lines of bash); its 12 tests of tests/status.t.sh replayed and deleted (left by `port-status-rest-2`)
- [ ] `port-status-terminal` — the terminal form of `jig status` (`output.sh`, `_status_terminal*`, about 700 lines of bash); its 25 tests of tests/status.t.sh replayed and deleted (left by `port-status-rest-2`)
- [ ] `port-status-json` — `jig status --json`: its pull request items carry the actions table `_task_actions_v`, with `taskJsonOne` (core/task/json.ts) and the housekeeping flags (core/housekeeping/flagged.ts) already ported (after: `port-task-list-json`)
- [x] `port-housekeeping` — `jig housekeeping` in TypeScript (core/housekeeping): the run and its grouped report, the lock, the log and its trim, the fetch and the latest-release check, the GitHub forge tier and the forge cache it writes, ancestry with own work, wrong base and released epics, never-started tasks, worktree retirement with the nested-repository check, purge, archive through the task's state, the merged-branch and superseded-upgrade sweep (GitHub and origin included), trash expiry and exit 3; 197 bash tests replayed and deleted from tests/housekeeping.t.sh (the policy table, lock and leftover tests call bash functions and stay; the bash housekeeping.sh, forgecache.sh and hklog.sh stay for the bash dispatcher, the session hook, `jig status`, `jig task` and `jig upgrade`)
- [ ] `port-housekeeping-rest` — what `port-housekeeping` refuses by name: a GitLab forge (the merge request list through `jig_glab_fields`, the reviews of staging merge requests and their reuse, closing a superseded upgrade's merge request) and the staging flow (each task's staging state, the drift report, a pull request into staging); their 14 tests in tests/housekeeping.t.sh replayed and deleted (after: `port-housekeeping`)
- [x] `port-doctor-measure` — `jig doctor` and `jig measure` in TypeScript, the terminal form of doctor included; the doctor and measure calls of 87 tests replayed (tests/doctor.t.sh, measure.t.sh, and those of hostruntime, notify and housekeeping), 83 bash tests deleted; 11 stay in bash (a stub `ln`/`cmd`/`cygpath` the port's link probe does not meet, and runs of a project's installed copy as itself, whose upgrade check measures against another source); the bash doctor.sh and measure.sh stay for the bash dispatcher until the cut-over
- [ ] One `jig_git_batch_ssh` — core/forge/forge.ts keeps a private copy of it beside core/git/ssh.ts, which doctor and `jig pr` share; fold the forge's into it (after: `port-doctor-measure`)
- [x] fog: `jig spec epic` and `jig spec ship` — now `port-spec-epic-ship` in Phase 5
- [ ] fog: Windows replay of directory links — `_PCT_UNREPLAYABLE_ON_WINDOWS` and the skipped link test go once links replay on Git Bash; and the two ADRs still naming recording format 2 (leftovers of `replay-gaps`, PR #699)
- [x] `verify-tmpdir-isolation` — parallel `jig verify` runs in different worktrees of one clone collide in the shared TMPDIR: shares fail with `tar: Write error` or `JIG_HOME is not available`, and one run's log showed a suite of another worktree (`parity-pr-ts` in port-init's run, 2026-12-02); each run gets its own scratch root (found by `port-init`, PR #718). Found: no path is shared — every name a run makes under TMPDIR is a `mktemp` one and the recorded roots of all worktrees differ; `tar: Write error` is a copy whose reader died (cause not seen; most likely load), so the recorders' and the replay's copies now retry (tests/runner.t.sh proves two runs at once under one TMPDIR do not see each other); the foreign suite was most likely agents of one session writing their verify output to one fixed file in their shared scratch directory (seen in this task's own log)
- [x] `verify-parity-linux` — the epic push run after PR #722 is red: on Linux every share of `parity-verify-ts` differs (stdout of `verify --files` and of the layer warnings, e.g. `test_verify_files_base_is_the_merge_base_with_the_default_branch`), on macOS `test_verify_profile_killed_by_signal_is_incomplete/0002` differs; local macOS runs were green. Make the verify port match on Linux, or record narrow intended rows
- [ ] fog: a `jig verify` run longer than `verify.busy_ttl` (30m) loses the clone's busy record, so runs in other worktrees stop waiting and go in parallel (seen by `verify-tmpdir-isolation`: a run of over two hours under load)

## Phase 5 — Task

Goal: `jig task`, the largest command, is ported. Done when: it passes its recordings, and the owner
has shipped tasks on this repository with `jig-next`.

- [x] `port-task-read` — the shared task code at the head of `scripts/lib/task.sh` (state, helpers) in TypeScript, and the read commands on it: `task list` (with `--json` and `_task_json_one`), `show`, `current`, `route`, `changes`, `artifacts`, `findings`; it widens the `task` command `port-land` started (the rest of Phase 5 builds on it) — done (PR #742): all but `task list --json`, which is `port-task-list-json`; the tests of tests/task.t.sh stay until the commands they call are ported
- [x] `port-task-lifecycle` — `task new`, `set`, `start` (`--worktree`, `--out-of-order`), `bootstrap`, `abandon`, `archive`/`unarchive`, `pause`/`resume`, `merge`; with them `spec item file --new` and `spec remove --abandon-unstarted` and their 16 bash tests (left by `port-owntree-users`, PR #719) (after: `port-task-read`) — done (PR #744): `new`, `set` without sign-offs and closing, `abandon`, `archive`/`unarchive`, the two spec commands in the text form; the rest is `port-task-lifecycle-rest`
- [x] `port-task-records` — `task artifact`, `finding`, `receipt`, `gate`, `waive` (after: `port-task-read`) — done (PR #743): `artifact`, `finding`, `waive`; `receipt` and `gate` are their own items
- [x] `port-task-receipt` — `task receipt` with `--stage`, `--check`, `--since-review`: the diff, context, design and findings hashes, the review tree, knowledge resolved in process through the TS context core; about 84 tests (after: `port-task-records`) — done (PR #748); `receiptGateMessage` is wired into `task set`'s sign-off by `port-task-signoff` and into `task ship`'s recheck by `port-task-ship`
- [x] `port-task-gate` — `task gate` and its `--revision`: the text form reads the autopilot run (mode, repair limit, stop stage, answers); about 50 tests (after: `port-task-autopilot`; its `--json` after `port-task-list-json`) — done (PR #751): 75 calls replayed; `gateCheck` is exported for the actions table of `task list --json`
- [x] `port-task-lifecycle-rest` — `task start` (`--worktree`, `--out-of-order`), `bootstrap`, `merge`, `pause`/`resume`, and `task set`'s sign-offs and closing (`status ready`, `status consolidated` with `--revision`, `knowledge_consolidated`) with all their refusals (after: `port-task-lifecycle`) — done (PR #749): `pause` and `resume` in the text form; the rest is the two items below, and their `--json` goes with `port-task-list-json`
- [x] `port-task-start-merge` — `task start` (`--worktree`: links, `worktree.setup`, the state carried over, the rollback; `--out-of-order`; a fresh base and epics), `task bootstrap`, and `task merge` (it reaches the forge); the pause and resume tests of tests/task.t.sh go once `task start` is in TS (after: `port-task-lifecycle-rest`) — done (PR #752): `task start` in this checkout, `--worktree --no-bootstrap` and `task merge` (it does not reach the forge; `merge-pr` does, in `port-task-ship`); the rest is `port-task-bootstrap`
- [x] `port-task-bootstrap` — carrying state into a new worktree (`scripts/lib/bootstrap.sh`): profile `carry`, `worktree.carry`, `worktree.share` and `--share`, top-up, `worktree.setup` with a timeout that kills the process tree; with it `task start --worktree` without `--no-bootstrap`, moving a started task into a worktree and `task bootstrap`; tests/bootstrap.t.sh (58) and about 25 worktree tests of tests/task.t.sh; then the start/merge and pause/resume tests of tests/task.t.sh are replayed and deleted (after: `port-task-start-merge`) — done (PR #756): about 130 calls replayed; the start/merge, pause/resume and bootstrap tests stay until closing, sign-offs, `--json` and ship are in TS (the item below)
- [ ] `task-tests-replay-delete` — replay and delete the ship tests replayed by `parity-task-ship-ts`, the start/merge, pause/resume and bootstrap tests of tests/task.t.sh and tests/bootstrap.t.sh, and turn the coverage checks of the five task parity files (records, gate, start-merge, pause-resume, bootstrap) that require those tests to stay (after: `port-task-signoff`, `port-task-list-json`, `port-task-ship`)
- [x] `port-task-signoff` — `task set status ready` and `knowledge_consolidated true` with their gates (findings, the review receipt through `receiptGateMessage`, route evidence, `hooks.*` run with a timeout that kills the process tree, waivers), and `status consolidated` with `--revision`: the forge, the staging-flow refusal, adopt, closing a bare triage task (after: `port-task-lifecycle-rest`)
- [x] `port-task-list-json` — `task list --json` and `_task_json_one`: each task's `actions` table (the checks of about 20 write commands, with the cache mode of the close refusal that `port-task-signoff` left), gate state and questions, autopilot facts, pause requests, housekeeping flags, `shipping_since`, waivers, the spec link, the staging review and waiting fields from the forge cache; with it the `--json` forms of `new`, `set`, `abandon`, `archive`, `unarchive`, `pause`, `resume` and `gate` (after: `port-task-start-merge`, `port-task-signoff`, `port-task-gate`; PR #763: the guards of ship, land, request-review, merge-pr and promote are ported for the actions table, the commands are not)
- [x] `port-task-autopilot` — `task autopilot` with all its subcommands, and the autopilot and waiting-session sends of `notify.sh` (left by `port-small-commands`, PR #715) (after: `port-task-read`) — done (PR #745); the page redraw and the status tests are in the rest of `jig status`, the hook send is the item below
- [x] `port-notify-hook` — `jig-notify-hook` runs the TypeScript send to a waiting session instead of bash `notify.sh` (after: `port-task-autopilot`; PR #758: the hook stays a bash shim, since runtimes call it through `bash`, and falls back to bash when the port cannot start)
- [x] `port-task-ship` (PR #767) — `task ship` on the direct flow: the git level, the sign-off gates and `hooks.ship`, the commit message, push, the pull request with `--draft` and `--reviewer`, a version raise as a release, the triage task, the shipping record and the merge; 177 calls of tests/task.t.sh replayed; the staging flow refused by name
- [ ] `port-task-ship-staging` — `task ship` into a staging branch and `task land` (`land.sh`, `_task_land_*`; the `port-land-rest` item); the staging tests of tests/task.t.sh replayed, the 7 that `parity-task-ship-ts` marks unreplayable among them (left by `port-task-ship`)
- [ ] `port-task-promote` — `task promote` (`promote.sh`, tests/promote.t.sh) (left by `port-task-ship`)
- [ ] `port-task-prdo` — `task request-review` and `merge-pr` (`prdo.sh`, tests/prdo.t.sh); then `land.sh` and `prdo.sh` go, once nothing sources them (left by `port-task-ship`; after: `port-task-ship-staging`)
- [ ] `port-spec-epic-ship` — `jig spec epic` and `jig spec ship` with the rest of tests/spec.t.sh (left by `port-task-ship`)
- [ ] `review-without-loops` — Review that converges — P0–P2 fixed inside the task before ship and never a stop for a P2; P3 dismissed, not fixed; "matters when X" findings become conditions on roadmap item X, not ledger entries; a re-review reads the ledger of resolved findings and never records one that undoes a resolution unless it is P0/P1 with the reason; a task filed from findings files no findings task of its own; the autopilot decides leftovers itself and reports, never waits (owner, 2026-11-27; an intended difference from 0.51.2)
- [ ] Light reviewer start — every review stage runs in a reader agent Jig places for the runtime, with read-only tools and `jig`, so a reviewer starts at about 12k tokens instead of the ~64k of a general-purpose subagent; the review model and the two readers stay as they are (measured 2026-12-01: review and re-review went from ~0.3 to ~1.0 units per merged pull request after the two-reader review of 2026-10-30, and a first review's start from ~12k to ~64k; needs an ADR revisiting the agent-definition alternative of adr-20261005-jig-names-the-roles-not-the-models; an intended difference from 0.51.2)
- [ ] P3 out of the ledger — a reviewer names a P3 in one line of its report and never records it, so nobody triages it; P0–P2 are recorded as now (after: `review-without-loops` — the same ledger rules; measured 2026-12-01: 491 P3 recorded from 2026-10-30 to 2026-11-30, 184 of them by Standards, all dismissed by policy, while Standards found 34 of the 74 P0/P1 of the two readers — the second reader stays; an intended difference from 0.51.2)

## Phase 6 — Cut-over

Goal: the new code is Jig. Done when: no bash is left outside the installer and the compatibility
path, the suite runs on Windows in 10 minutes or less, and the owner has upgraded two projects.

- [ ] The launcher and the files in a project are the new code, and the bash code and its tests are gone (after: Phase 5 — every command must be ported first)
- [ ] `jig-notify-hook` without its bash fall-back — once the installer places `jig.mjs` in projects: the hook only starts the port, and `jig_notify_session`, `_notify_session_send`, `_notify_session_message` leave `notify.sh` with the `test_notify_hook_*` tests of tests/notify.t.sh; the hook stays a few lines of bash, as runtimes call it through `bash` (left by `port-notify-hook`, PR #758; after: the installer item below)
- [ ] The installer places the runtime, the machine-wide install is in versioned directories switched atomically, and rollback to 0.51.2 is documented
- [ ] `port-self-update` — `jig self-update` in TypeScript: it hands off to the global jig and installs the global skill from the release it fetched, so it needs the ported global launcher and skill install first; a replay never matches the global jig, so it is proven by its own tests (left by `port-small-commands`, PR #715; after: the installer item above)
- [ ] `jig upgrade` to 1.0 lists the branches left on 0.51.2, and `jig upgrade --branches` brings the open ones over
- [ ] A pull request to Jig UI's spec says what 1.0 changes for it, with the shape of the hosted service from `research.md`
- [ ] The owner's trial on two projects, one on the staging flow with open tasks (after: the three items above — it tries the finished cut-over)
- [ ] `pr-fetch-github-merge-base` — `jig pr fetch` on GitHub takes the merge base from the forge, not from `git merge-base`: when the head and the pull request's base commit share several merge bases (a branch that merged the default branch, into a staging base), git picks one and GitHub's compare API another, so `jig pr comments check` refuses every time and a fetch again cannot help (seen 2026-12-04 on a colleague's pull request: three merge bases, 0.51.2 took the first, GitHub the second). Ask `compare/<pr_base>...<head>` for `merge_base_commit.sha` and check it lies below the head, as the GitLab branch does with its `base_sha`; the same for `followup`'s old merge base (next/ts/src/core/pr/fetch.ts, followup.ts); a test with a criss-cross history; an intended difference from 0.51.2

## Waves

1. `stack-adr`; `epic-ci-skip`; `bash-clock-seam`
2. Recorder; TypeScript skeleton; Go skeleton
3. Parity check
4. `jig context` in TypeScript; `jig context` in Go
5. The comparison and the choice
6. `jig verify` with the compatibility path for a user's `verify.sh`
7. The 13 stock profiles as modules

<!--
Rules (jig-idea §8):
- An item is a finished slice that makes the product noticeably better, never a layer.
- A dependency without a one-line reason is not a dependency.
- A `task-id` appears when the item's task is filed; `[x]` is set when that task is closed.
- `fog:` items are not split or sized; they become real items once the fog lifts.
- No dates, no point estimates: order is the priority.
- `jig spec list` counts checkbox lines only: `[x]` done, a leading backticked task id
  followed by a dash (`—` or `-`) filed, a leading `fog:` fog. Keep waves as a numbered list.
- A wave entry names an item by its title (the text before its first ` — `) or its task id,
  entries separated by `;` — `jig spec plan` reports an entry that names no item or several.
-->
