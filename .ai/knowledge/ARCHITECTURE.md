# Architecture

Layers, top to bottom (dependencies point downward only):

1. **Runtime** (Claude Code, Codex) — reads `AGENTS.md`, invokes skills.
2. **Skills** — `skills/jig-*`; semantic procedures executed by the agent.
   Installed per runtime by an adapter; vendor-neutral content.
3. **Scripts** — `scripts/` → installed as `.ai/scripts/jig <command>`;
   deterministic, no LLM. Housekeeping additionally runs from a scheduler/hook.
4. **Project state** — `.ai/knowledge` (durable, tracked), `.ai/specs` (plans, tracked,
   never resolved as knowledge — ADR-0035), `.ai/workspace` and `.ai/runtime` (transient,
   ignored).

Cross-cutting:

- **Adapters** (`adapters/<runtime>/`) touch only layers 1↔2: copy, transform, hooks.
- **Profiles** (`profiles/<stack>/`) plug into scripts (`verify`) and knowledge (rules).

Invariant: no layer calls upward. Skills call scripts; scripts never call skills or the
runtime.

## Scripts layout

Jig is the TypeScript program under `next/ts` (next section); the bash Jig is deleted
(adr-20261211-the-bash-jig-is-deleted). Its library layout — `scripts/jig-bash` sourcing `lib/<command>.sh` — is in
tag v0.51.2, where the comments of the port that name a bash function lead.

`scripts/jig` is the launcher: a sh/JavaScript polyglot whose shell part picks the Node — the `runtime/` of the
machine-wide install (the root this file is a version directory of, else the root of the `jig` on PATH, else the
default root), else `node` from PATH — and runs the port from `jig.mjs` beside it or, in a framework checkout, from
`next/ts/src` once `next/ts/node_modules` holds `zod` and `yaml`. Where it cannot, it fails with `jig: error: …` and
exit 1, naming the fix: the installer, or `npm ci --ignore-scripts` in a checkout; with no Node at all it first heals
the machine's root (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment). `jig version`
alone answers from `scripts/VERSION` without Node, as 0.51.2's `self-update` probes it. `scripts/jig.cmd` does the
same on Windows; its lines up to the one that ends the port's run stay as they are, since cmd.exe re-reads it by
offset. A release carries `jig.mjs` on a commit of its own on top of `main`, and the launcher switches on Node's
compile cache before it imports it and tells `jig doctor` which it ran, the bundle or the sources
(adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).

The runtime hooks (`scripts/jig-session-hook`, `jig-session-end-hook`, `jig-notify-hook`) only start the port through
the launcher beside them with a hidden word; where it cannot start, they do nothing and exit 0 (adr-20261221-jig-connects-its-hooks-into-the-runtime-config keeps their
names and their call through `bash`; adr-20261221-jig-connects-its-hooks-into-the-runtime-config: `jig init` and `jig upgrade` connect check-on-edit (in a file git hides only a first `init` and `jig init --hooks` do), `init --session-hook` the two session hooks, and the notify hook never, it stays in `settings.local.json` through `jig-setup`). A fourth, `scripts/jig-check-hook`, is the one hook that answers: it waits for the
port (hidden word `__check-hook`, `next/ts/src/core/editcheck/`), runs the project's own fast checks of the edited
file, on this machine or in a running container (adr-20261231-the-edit-hook-checks-in-a-running-container), and passes status 2 and the findings on stderr to the runtime, and, at the first edit of a file in a session, hands
the agent the rows `jig context --no-task --files` gives for it, once per document per session: as the runtime's
`additionalContext` JSON on stdout at status 0, or after the findings on stderr at status 2, independently of where the checks
run (`editcheck/context.ts`, its memory `.ai/runtime/context-on-edit`; the wrapper keeps the port's streams apart and passes
each only for its own status). It is silent in every other case
(adr-20261216-a-check-on-every-edit-reports-to-the-agent, adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session).

`scripts/lib` keeps three files, each read from outside this repository and each self-contained (it sources
nothing): `version.sh`, the one-line mirror of `scripts/VERSION` that Jig 0.51.2 reads a newer source's version from
before it hands an upgrade over; `globalskill.sh`, which 0.51.2's `self-update` sources from the release it moved
to; and `profile.sh` (`jp_*`), the library a project's own `verify.sh` sources (Profile contract). The installers
(`install.sh`, `install.ps1`) and the CI scripts under `.github/scripts` source none of them, and none is sourced by
the port.

The test runner, `tests/run.sh`, runs the port as `jig` (`JIG_BIN`) and takes its run record from its own copy,
`tests/lib/run-record.sh`, in the format the port's `jig verify` reads (`core/verify/busy.ts`).

## The new implementation (epic stack-migration)

Jig 1.0 is written beside the bash code on `epic/stack-migration`, in TypeScript, chosen by the
Phase 2 pilot on 2026-11-30 (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language).
The Go skeleton and its port of `jig context` were removed (task remove-go-pilot). Until cut-over it
is a separate implementation: no bash command calls it, and it calls only itself — or, in `jig upgrade` and
`jig self-update`, another jig's port: a real run older than its source hands the whole run to the source's own
launcher, `--land` goes to a newer global jig's, as bash's `_upgrade_handoff` and `_upgrade_land_handoff` do, and
`self-update` goes to a newer global jig's (core/install/handoff.ts; the launcher's name lives in `portLauncher` alone).
It is started by the Node running this one, with this process's streams (`handToJig` in `core/exec.ts`,
`runJigLauncher` in `core/os/process.ts`), and a newer jig with no port launcher is never given the run, since the port
hands no run to bash. The one other program of the framework the port starts is a release's installer: `jig
self-update` runs `install.sh` (through bash) or, on Windows, `install.ps1` (through PowerShell) of the newer of the
current and the target release, instead of copying what the installer does (`runInstaller` in `core/os/process.ts`;
amendment to adr-20261208-the-machine-wide-install-keeps-one-directory-per-version). On 0.51.2's layout, which it moves
in place, it also asks the release's own launcher `jig version` as 0.51.2 does (`jigVersionOf`, the same file: `bash
<root>/scripts/jig version`, or `jig.cmd` on Windows).

- **Where it lives.** TypeScript under `next/ts/` (package.json, lockfile, tsconfig, `src/`,
  `test/`, `rollback/` (the proof that 0.51.2 reads what the port wrote), `tools/`, generated `schemas/`). Its launcher is `scripts/jig` (with `scripts/jig.cmd` on
  Windows; Scripts layout above), which takes `<root>/runtime`'s Node, placed by the installers when the system's is
  older than 24.15 (25.7 on the 25 line), before the first `node` on PATH that is new enough (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version;
  adr-20261211-the-bash-jig-is-deleted, amendment; adr-20261217-jig-needs-node-24-15 for the floor).
- **Layers.** `src/cli` parses arguments and prints; `src/core` is plain functions
  taking a context (`root`, `exec`, `clock`, `env`); `src/core/os/` is the only code that reaches
  the operating system — `paths.ts` (one path form: `/`, `C:/x` on Windows, case-folded comparison
  on Windows only, the identity on POSIX), `files.ts` (temporary file and rename, a bounded retry
  on Windows), `process.ts` (a call past its time limit is ended with what it started; `PATH`/`PATHEXT`, `.cmd` shims through `cmd.exe` with unsafe
  arguments refused, extensionless `#!` scripts by their MSYS interpreter as Git Bash runs them), `lines.ts` (CRLF), `sqlite.ts` (the one
  open of a SQLite database, `node:sqlite`, reached only through `core/storage/sqlite.ts`: the metrics store, and a task's
  write lock; `core/storage/taskchange.ts` is the one place a task's `state`, `findings` and documents are changed,
  adr-20270101-a-task-file-is-changed-under-an-operating-system-lock), `terminal.ts` (a line read from the terminal, and a screen of its own on it) and
  `machine.ts` (how busy the machine's cores are) — and nothing else imports `node:path`, `node:fs`,
  `node:os`, `node:sqlite` or `node:child_process` or reads `process.platform`
  (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os); `src/core/exec.ts` is the
  one executor (`git`, `gh`, `glab`: no shell, hidden window, `git -c core.fsmonitor=false -C
  <dir>`; tests inject a table-driven fake; besides that allow-list, `runCheckTool` starts the
  project's own check tools for a profile module, and `runBoundedTool` the edit hook's, stopped with their whole process tree at a limit: `core/editcheck`) and the only importer of `core/os/process.ts`; one run's executor
  (`runExec`) remembers git's and the forge's answers to reads until `core/os/generation.ts` says something may have changed
  a repository (adr-20261212-a-run-remembers-gits-answers-to-reads, adr-20261216-a-run-remembers-the-forges-answers-to-reads),
  and starts at most `gitParallelism()` git processes at once, so that read-only work per task runs side by side through
  `inOrder`, answering in the items' order (the same ADR, amendment of 2026-12-16);
  `src/core/storage/` is the only importer of `core/os/files.ts` and of the YAML parser; `src/schemas` holds the zod schemas whose JSON Schemas are
  committed under `next/ts/schemas/`; `src/core/text.ts` makes other people's text safe to print
  (`printable`, `oneLine`, `cut`). Core never imports cli. `test/architecture.test.ts` enforces
  these boundaries over the imports, with no exemption: a file not yet moved onto `core/os` could
  only be named in its `WAITING` list with the reason, and the test fails once the file no longer
  needs it; the list is empty since `core/context/ledger.ts` moved (task replay-gaps). Path
  comparisons go through `paths` (`same`, `inside`, `relTo`, `relative`), never a `${dir}/` prefix built by
  hand. `tools/check-deps.ts` holds the dependency rules (exact pins,
  lockfile, licences, no native module in what is bundled into `dist/jig.mjs`).
- **A port is proven by its own tests** (`next/ts/test`, run by `tools/test.ts` — in CI by the `ts` job on Linux, macOS
  and Windows (on Linux alone for a pull request that is not a release), locally by `npm test` or `tests/next-ts.t.sh`, on a quarter of the cores — and the shell scenes of the hooks that start it;
  adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own). Each port was held to the bash Jig by replaying the recordings of the bash tests on it until
  the check was retired after its last full run (adr-20261210-parity-is-retired-after-its-last-run, which lists the differences a user
  can meet between the port and the bash Jig). A port reads a file 0.51.2 reads exactly as 0.51.2 does, never
  refusing it on read (adr-20261126, Schemas, amendment of 2026-11-27).
- **Reading today's files.** `state`, `config.yaml`, `config.local.yaml` and `profile.yaml` are read
  line by line exactly as bash reads them; only knowledge frontmatter goes through the YAML parser,
  its differences from `fm_get`/`fm_list` listed in `next/ts/test/fixtures/frontmatter-differences.md`.
  A write produces the bytes 0.51.2's `jig task set` would, and the storage tests read it back with
  0.51.2's own readers (the oracle below).
- **The bash oracle is the rollback baseline.** The storage tests that source bash
  libraries (`test/helpers.ts` `bashLib`) source
  `scripts/lib` as at tag `v0.51.2`, extracted once per test run with `git cat-file`, never the epic
  checkout: an epic edit to a bash reader or writer must not move the oracle together with the new
  code. The one piece not taken from the tag is the clock seam: the clock section (`JIG_NOW`) of the
  last bash `common.sh`, kept as `test/fixtures/clock.sh`, is sourced after the baseline, and a `date` shell function
  lays it over the baseline's own `date` reads. A missing tag fails the tests (CI's test jobs fetch it).
- **Under `jig verify`.** The node profile leaves an unnarrowable run to CI. While the epic was open CI ran only the
  OS adapters' tests (`npm run test:os`, the `os-adapters` job) on
  pull requests into it; since it reached `main` a pull request that runs the suite runs `ts` on Linux, and `os-adapters` on
  Linux, and on macOS and Windows when it changes the OS layer, and the test files it adds or changes run on macOS and Windows in `ts-other-os` (adr-20261221-a-pull-request-runs-its-own-test-files-on-macos-and-windows) (a release pull request and the daily run of `main` run the whole suite on every platform, a push to `main` that releases nothing on Linux and Windows; while macOS is paused, "macOS" here holds only for a release pull request, adr-20261226-ordinary-runs-ask-for-no-macos-runner). Locally the TypeScript checks run as a bash test (CI's bash shares skip it, the `ts`
  job having run the suite): `tests/next-ts.t.sh`,
  which `.ai/verify/shell.map` maps `next/ts/**` and `scripts/jig` to — except a test file
  `next/ts/test/*.test.ts`, which runs only itself and the type check (`test_next_ts_named_test_files_pass`). It installs
  `node_modules` with `npm ci` when the lockfile is newer and runs `npm run check` — under a narrowed `jig verify`, the
  checks with only the test files the change reaches by import or that read a changed file by its path, never the whole
  suite: the log names by path what is left to CI (`next/ts/tools/affected-tests.ts`; adr-20261212, amendment 2026-12-26). Node 24.15 or
  later is required on the epic: without it the test fails rather than skips.
- **The pilot command in TypeScript (`jig context`, task pilot-context-ts).** `src/cli/context.ts`
  parses the five forms; the core is `src/core/context/` (stateless, selectors, required rows and
  cache, resolve, linked documents, ledger, past findings in `findings.ts`, read from the metrics store and `core/metrics/ledger.ts`), with `core/knowledge`, `core/task` (current task by
  branch, workspace guard), `core/staging` (parked tasks, read from the local forge cache only, which it also writes one line of after a command's own forge action, `forgeCacheNote`; which epic a branch carries or finishes, `epics.ts`, which promotion, ship and landing also have fetch and ask the forge; squashes told by content, `content.ts`; what staging already changed in the files of a call, the `staging:` lines of `resolve`, `files.ts` (adr-20261231-staging-divergence-is-named-in-context); what a promotion's squash brought to the base is asked of the
  forge instead, `core/task/promote-merged.ts`),
  `core/queue`, `core/git` and `core/checkout/record.ts` (the dispatcher prelude every working
  command runs), and `core/metrics/marks.ts`: a resolve with `--task` and `--stage` that entered the stage marks it for the
  task's metrics when the task never had an autopilot run or a person took its run over (the workspace file `stages` and a `stage` row of the metrics
  store; adr-20261216-task-metrics-are-captured-at-stage-ends), best-effort, its output and exit status unchanged. What such a resolve named to be read is recorded the same way, run or no run (`core/metrics/context-given.ts`). A pause requested of a task is honoured in-process, without the nested
  `task pause` / `queue cancel` processes bash starts; the queue write takes the revision claim as
  `_queue_commit` does. A knowledge document the YAML reader refuses is read with a port of bash's
  `fm_get`/`fm_list` line reader (`storage/frontmatter-bash.ts`), so the port never refuses a file
  0.51.2 reads; `jig context` and `jig knowledge` say which document that was and why (`documentFaults`, `warnMalformed`: a warning on stderr, or a `check` failure), because a field the line reader loses must not be lost in silence. The status-page redraw of `jig_record_changed` is drawn by `core/status/status.ts` when the command ends. The bundle loads `yaml`
  and `zod` lazily and is built unminified (`tools/bundle.ts`), so a reader of `jig.mjs` finds the
  code by its `// src/core/context/<file>.ts` markers and function names. Several of bash's sorts in
  `context.sh` follow the caller's locale; the port sorts by bytes in every locale (the spec's "sorting is byte
  order").
- **`jig config` in TypeScript (task port-config).** `src/cli/config.ts` reads the words in bash's
  order (arguments are checked before a repository is required; `keys` and `get`, which bash never had, require an initialised
  project) and decides its own `--json`: only `set`, `unset` and `keys` answer with an envelope, and
  the refusal's `jig: error:` line and any warning still go to stderr beside it, as `json_run` does.
  The core is `src/core/config/` (`registry.ts` the key rows and the local key lists, compared with 0.51.2's by the
  rollback proof through `config keys --json`, without the keys added after 0.51.2 (`test/baseline-keys.ts`); `validate.ts`
  `jig_config_value_problem`, whose answers `test/config-registry.test.ts` holds written out; `text.ts` the awk line edits; `command.ts` the five subcommands, whose `get` and `keys` take the value in force and its layer from the one `inForce`, which never hands on a secret) and
  `src/core/json.ts` (`json_quote`: control bytes as `\u00xx`, never `\b`/`\f`). Its bash tests left
  the checkout with the port; the bash readers other commands still use (`jig_agent_git`,
  `jig_ci_timeout`, the git flow, the registry against bash's call sites) keep their tests in
  `tests/config-readers.t.sh` until delete-bash, and the registry against the port's call sites,
  schema, template, docs and jig-setup is `test/config-keys-registry.test.ts`.
- **`jig queue` in TypeScript (task port-queue-read).** `src/cli/queue.ts` parses every subcommand
  in bash's order (argument refusals before `jig_require_init`); the core is `src/core/queue/`:
  `apply.ts` is the one port of `_queue_apply` (canonical order, placement, every write op and its
  refusals), `list.ts` and `next.ts` the two reads (the advice gathered from task state, taken
  records, the last housekeeping run and spec Epic: lines), `change.ts`, `refs.ts` and `prune.ts`
  the writes, landed through `write.ts` with the revision claim of `_queue_commit`. A `--json` run
  is `json_run`'s envelope, with the refusal's `jig: error:` line still on stderr. A landed write asks
  for the status page's redraw, which `core/status/status.ts` draws when the command ends.
- **`jig spec` in TypeScript (tasks port-spec, port-spec-rest, port-owntree-users, port-spec-epic-ship).**
  `src/cli/spec.ts` dispatches as `cmd_spec` does and ports every subcommand: `new`, `resume`, `list`, `read`,
  `draft`, `plan`, `stop`, `done`, `link`, `close`, `item`, `drop`, `remove`, `epic` and `ship`; `list` and
  `read` answer `--json` among their own words, and `item` and `drop` too. `item` and the own-tree form of
  `drop` (`map.ts`, `item.ts`, `drop.ts`) are writers of `core/owntree`. `spec item file --new` and
  `spec remove --abandon-unstarted` run the port's own `task new` and `task abandon` in the same process. `spec stop` sends the
  reason to the person's Telegram (`core/notify`'s `notifyPhase`); `awk.ts` holds the C-locale rules the ported awk relied on
  (ASCII `[[:space:]]` and lowercase, awk's numeric coercion). The core is `src/core/spec/`:
  `roadmap.ts` reads a roadmap and spec.md as bytes in the C locale (`[[:space:]]` is ASCII, `—` its
  three bytes, the item handles a digest of bytes), pinned to `spec_phase_items` and friends at
  v0.51.2 by `test/spec-roadmap.test.ts`; `project.ts` the merged tasks (closed workspaces and the
  housekeeping log) and the epic's roadmap ref, the edit waiting in Jig's own tree being
  `core/owntree`'s `writeWaiting`;
  `start.ts` the branch a spec is cut on or taken up again on. Output that comes from a file a person
  wrote is written as bytes (`Io.outBytes`), and `draft write` reads standard input as bytes. A write
  asks for the status page's redraw (a draft's write, rename and drop included), and
  `core/status/status.ts` draws it where it exists when the command ends. The
  scenarios of `spec` and `knowledge` are held by `next/ts/test/spec-*.test.ts` and `knowledge-*.test.ts`
  (task bash-tests-to-ts-4); `tests/spec.t.sh` keeps only a test of the bash `spec_phase_counts`.
- **`jig knowledge` in TypeScript (tasks port-knowledge-read, port-knowledge, port-knowledge-writes,
  port-owntree-users).** `src/cli/knowledge.ts` ports every read (`--json` forms included) and
  every write to the working tree: `new` (plain, `--source`, `--copy`), `paths add|remove`,
  `exemplars add|remove` (`exemplars.ts`), `summary`, `stages`, `supersede`, and `accept`, `reject` and `reviewed` in their text form. The decisions that
  commit in Jig's own tree (`decide`, and `accept|reject|reviewed` with `--json` or `--revision`:
  `_km_decide_main`) are `src/core/knowledge/decide.ts`, a writer of `core/owntree` that runs the
  working-tree writes with the tree as the project for the span bash points `JIG_PROJECT` at it. A write
  reads and writes the document as a binary string, one character per byte (`storage/knowledge.ts`), so
  bytes that are not UTF-8 survive as they do through bash's awk, and raises the revision once per
  frontmatter write, as `_fm_replace` does. A write asks for the status page's redraw, drawn by
  `core/status/status.ts` when the command ends. `tests/knowledge.t.sh` left the checkout with the port;
  the self-check of the framework's own knowledge is `tests/repo-knowledge.t.sh`.
- **Help and `--files` lists (task jig-bypass-signals).** `core/usage.ts` holds the usage texts; `core/help.ts` answers `--help` from
  them before any command runs; `core/filewords.ts` joins a spaced `--files a b` list and refuses what would check nothing, and
  `core/filelist.ts`, called once by `cli/run.ts`, asks the checkout and git what it needs to know about the words; `core/context/files.ts`
  reads the paths of `jig context` as `jig verify` reads its own, but keeps a trailing `/` unless a file is there.
- **A run going in circles (task stuck-detection).** `core/task/stuck.ts` keeps the `loops` record of an autopilot run (refusals, red verifies, repairs; written only while the run is `on`), gives the `stuck:` advice, stops the run on a third identical refusal (never on a reviewer's `finding` or `receipt --stage` during a review stage), and tells `core/status/attention.ts` which runs show no sign of work (`autopilot-stalled`); its `recordRefusal` also counts in the metrics store the refusals of the verbs in `REFUSAL_COUNTED`, questions left out, for a task with state, whatever it is doing; `cli/run.ts` feeds it, `core/task/autopilot.ts` calls it from `repair` and `report` (adr-20261216-jig-notices-a-run-going-in-circles).
- **Who signed a review receipt (task review-receipt-not-by-author).** `core/task/receipt.ts` writes `review_session` and `signed_at` into the receipt; `core/task/reviewer.ts` reads, only at the gates and `receipt --check` (never on the status page's cheap check), the transcripts of that session through `core/metrics/transcripts.ts` and tells whether the signing transcript is one that wrote the task's change; `receiptGateMessage` refuses it on that evidence alone (adr-20261217-a-receipt-names-the-session-that-signed-it).
- **A risk test seen red first (task tests-red-first).** `core/task/redfirst.ts` reads a task's "What can break" table, keeps the `red-first` record of its risk tests (written by `noteVerify`, which `cli/run.ts` calls after every `jig verify`, never changing its result; `cli/run.ts` then keeps the run in the metrics store, `core/metrics/verify-runs.ts`, silently), decides which are proven, answers `jig task red`, and gives `core/task/signoff.ts` the `status ready` check (`redFirstGate`) and `core/task/autopilot.ts` the report's skip block (adr-20261216-a-risk-test-is-seen-red-before-it-passes).
- **What runs now (task monitor).** `cli/monitor.ts` runs the loop of `jig monitor` over a screen of `core/os/terminal.ts`; `core/monitor/collect.ts` puts one snapshot (`snapshot.ts`) together from the task's journal or marks (`route.ts`, the stage states by `core/metrics/stages.ts`, the record read by `stageRecord` of `core/metrics/marks.ts`; `jig task list --json` reads the same record, with the marks made before a run, through `core/task/routejson.ts` under state rules of its own), the runtime's transcripts followed as they grow (`follower.ts`, `follow.ts`, whose words are `words.ts` and `tests.ts`, whose owner `owner.ts`, by the folder a step worked in (`places.ts`), the marks and the task an agent's brief names; what one agent does now and when it worked: `doing.ts`; the plan it keeps of its own work, which names it until the person says something: `plan.ts`; the files being changed: `files.ts`; the runs of tests: `runs.ts`; the commands an agent left behind, and whether they live: `behind.ts` and `left.ts`, which asks the machine by `lsof` or `core/os/machine.ts`; the sessions at work in the clone, whatever their task: `sessions.ts`; `collect.ts` gives those no task on the screen stands for a place of their own), the record of a running `jig verify` with the tests it has seen (`core/verify/counts.ts`) and the step a running `jig verify` or `jig task ship` says it is at (`core/runsteps.ts`, which both write; the monitor reads the steps, and `jig verify` and `core/checkout/verifying.ts` the marks of runs that skipped the queue); `screen.ts` draws it, reading nothing. It writes nothing, and `cli/run.ts` keeps no checkout record of it (adr-20261226-jig-monitor-reads-what-runs-now).
- **The hotfix route (task hotfix-route).** A task's own `route_depth: hotfix` (T0–T2 only, read by `routeDepth` in `core/task/read.ts`) is the one depth the gates read: `routeStages` gives it its route, `routeEvidenceMissing` (`core/task/signoff.ts`) and the epic audit's `hasReview` (`core/task/epic-audit.ts`) check that route, `redFirstGate` asks for a bug test seen passing (`hotfixBugTests`) instead of a red-first proof, and `hotfixLive` (`core/queue/next.ts`) takes every autopilot slot while it runs (adr-20261217-an-urgent-fix-runs-the-hotfix-route).
- **The knowledge the change binds, at `status ready` (task implement-context-covers-the-diff).** `core/context/diff.ts` (`diffAcknowledgements`) gives what `jig context guard --task <id> --stage <stage>` tracks for a task's own change, each document with its acknowledgement and the stage it was made at, through the one definition of "acknowledged" the guard uses (`acknowledgements`, `core/context/ledger.ts`); `core/task/contextgate.ts` (`contextGate`) runs it in the checkout that holds the task's branch (`reviewDir`) and is the `status ready` policy `signoffGates` calls after red first: refuse a T1–T4 task filed with `context_guard: required`, warn the rest. `core/context/rules.ts` lists the rule documents of the same change that no reviewer has acknowledged, for the guard at a review stage and as the receipt's warning (adr-20261218-status-ready-waits-for-the-knowledge-the-change-binds).
- **An epic finished over reviewed work (task epic-items-reviewed-before-merge).** `core/task/ship.ts` records `shipped_head`; `core/task/epic-audit.ts` (`epicReviewGaps`, `epicFinishRefusal`) tells the commits of an epic no item's route covers, from git and this clone's workspace. `jig spec epic --finish` and `jig spec ship` get it as an argument from `cli/spec.ts` (`EpicFinishCheck`, `core/spec/finish.ts`), `jig task ship` of a finishing task calls it; it runs on the first pass, never on `finish/<spec>`; `jig task start --finish-epic` records `finishes_epic` on either flow (adr-20261216-an-epic-is-finished-only-over-reviewed-work).
- **`jig verify` in TypeScript, the core (task port-verify).** `src/cli/verify.ts` and `src/core/verify/`
  port `cmd_verify` with the profile machinery it reads: arguments and refusals, `--list`, `--explain`,
  the scope (`verify.full_run`, CI, the task's merge base, `--files`), the stack over `extends`, the
  layer lint and check table, covers, the project map (ADR-0041), the summary and exit codes. A
  profile plugs in through `profileModule(name)` (`core/verify/profile-run.ts`, the registry
  `core/verify/profiles/index.ts`): a ported stock profile is a module on `core/verify/profile-lib.ts`
  (the counterpart of `scripts/lib/profile.sh`). The source ships no stock `verify.sh`; a stock profile runs its
  module unless an installed `verify.sh` differs from its manifest line or has none, which makes it the project's
  script (adr-20261211-the-bash-jig-is-deleted). Every stock profile but laravel is a module (laravel, a pure layer,
  runs on php's), on the host and in an
  environment alike (`run.exec`: `ProfileHost.exec` hands the module the prefix and the run's token,
  and `profile-lib.ts` starts every tool behind them and asks `have` there, as `jp_exec`/`jp_have`
  do; task port-profiles-tail). Only a project's own `verify.sh` — a profile of its own, or its copy
  of a stock profile it edited — runs through the compatibility path, which it keeps in 1.0. Each
  module has its own tests (`next/ts/test/profile-<name>.test.ts`).
  The compatibility path is an exception to
  "no bash from the port": `runProfileScript` in `core/os/process.ts` starts `bash` for it,
  handed out by `core/exec.ts` as `runProfile` while its allow-list never names bash, and
  `test/architecture.test.ts` names it. The others, in the same file: `runHook`, for a gate hook
  without its executable bit, `runInstaller`, for the installer `jig self-update` runs, and `jigVersionOf`, for the
  `jig version` it asks a release it moved in place. Task port-verify-rest added where the checks run
  (`runenv.ts`: `run.exec`, the detectors with Devilbox, the probe, the run token and the sweep of
  what a run leaves in a container), the clone's and the shared environment's run records
  (`busy.ts`, the record bash writes and reads, so both queue on each other; given back in a
  `finally` and on INT/TERM/HUP through `onStop`), host-runtime warnings (`hostruntime.ts`) and
  the live output of a narrowed run (`onOutput`, read from the one file both streams go to). The
  programs this needs are named on `core/exec.ts`'s allow-list (`docker`, `devcontainer`, and
  `php`/`node`/`python3`/`python` asked their version); the environment's own prefix is started
  by `runInEnvironment`, and by `runBoundedTool` for the edit hook's checks behind a `docker … exec`
  (`core/editcheck/container.ts`). The staleness gate reads `upgradePending` (`core/install/upgrade.ts`,
  the dry run of `jig upgrade`) before any profile starts. tests/verify.t.sh is gone; the port's own
  tests are next/ts/test/verify-*.test.ts (verify-installed, verify-processes and verify-cli among them, for
  a PATH with no toolchain, the upgrade gate, a live holder of a run record, a TERM, a reader of the live output),
  the stock modules' scenarios are next/ts/test/profile-*-scenarios.test.ts and where a run goes runenv-*.test.ts,
  and `tests/verify-bash.t.sh` keeps only bash a test calls directly (the stock profiles' scripts, jp_exec and the
  sweep helper until delete-bash, the run record tests/run.sh takes, read through a GNU-shaped `stat` too); the
  tests of bash libraries in tests/profiles.t.sh, profile-lib.t.sh and runenv.t.sh stay until delete-bash too.
- **Writes in Jig's own tree in TypeScript, with `jig writes` and `jig refresh` (task port-owntree).**
  `src/core/owntree/` is the port of `lib/owntree.sh`: `owntree.ts` holds one write as an object —
  `begin`, `fetch`, `open`, `claim`, `commitPaths`, `takeInBase`, `ship`, then `answerJson` or
  `answerText`, and `close()` in a `finally` for what bash's exit handler did (the tree, the lock, the
  temporary files) — beside the reads every caller shares (`judge`, `waiting`, `recordRead`,
  `recordWrite`, `recordOver`, `targets`) and the refusal sentences the actions table asks too
  (`msg*`); `lock.ts` the clone's lock and `jig_verify_busy_holder`; `record.ts` the record. What
  leaves the machine is `src/core/forge/`: `net.ts` is `jig_net` (a deadline under the lock, one
  call capped by `JIG_NET_CALL`, cut off with what it started: SIGTERM, then SIGKILL; stderr before stdout), and `forge.ts` one
  object per command holding the GitHub account it resolved (`jig_gh_resolve`), origin through git
  as that account with no prompt, `jig_forge_kind`, and the ship steps (`require_commits`,
  `account`, `push`, `pr`, `merge` with its CI wait, `pr_state`). A step dies by throwing; the write
  turns that into its note through `capture`, which keeps what the step printed, as `_ot_capture`
  did. `src/core/git/refs.ts` holds the ref questions `jig spec` asked first and
  `src/core/git/fastforward.ts` `jig_base_fast_forward`. `ot_spec_drop_refusal` is ported at depth
  `state` only (`core/spec/drop.ts`), what `spec drop` itself asks; the depth the actions table asks
  waits for that table's port. A write asks for the status page's redraw (`core/status/status.ts`). The module and
  its commands are held by next/ts/test/owntree.test.ts and the tests of its writers.

## Adapter contract

`adapters/<name>/adapter.sh` is sourced by `init`, `upgrade` and `status`, and defines:

- `adapter_<name>_skills_dir` — project-relative directory for skills.
- `adapter_<name>_install_skill <src-skill-dir> <project-root>` — copies and transforms
  a skill, printing every written path so the caller can record it in the manifest.
- `adapter_<name>_install_instructions <project-root> <templates-dir>` — runtime
  instruction files (`CLAUDE.md` for Claude; nothing for Codex, which reads `AGENTS.md`).
- `adapter_<name>_session_hook_hint <project-root>` — advisory only, writes nothing:
  prints how to enable the housekeeping trigger, prints nothing when it is already
  enabled, and **exits 2 when the runtime has no session hook at all** (ADR-0024, adr-20261221-jig-connects-its-hooks-into-the-runtime-config).
- `adapter_<name>_instructions_hint <project-root>` — advisory only, writes nothing:
  prints what is missing when the instruction file the runtime reads does not carry Jig's
  workflow (the marker is a mention of `jig-task`; Claude also accepts `@AGENTS.md` when
  `AGENTS.md` carries it), prints nothing when it does. `init` repeats it as a warning,
  `status` and `doctor` report it. A script never *adds* the section to a project's own
  `AGENTS.md`/`CLAUDE.md` (ADR-0003): the `jig-init` skill merges it with the human's
  consent. Paired with `adapter_<name>_instructions_file`, which names that file for the
  reports. The hint answers only "does this runtime see Jig at all"; whether the section
  is marked, and therefore whether upgrades reach it, is vendor-neutral — it is one
  question about `AGENTS.md`, and `status` and `doctor` ask it of
  `jig_section_report_state`, not of an adapter.
- Connecting a hook is no adapter function any more: `jig init` and `jig upgrade` insert Jig's own group into the
  runtime's config file (`core/install/hooks.ts`, the table of groups in `core/install/hook-entries.ts`, the editor in
  `core/install/runtime-config.ts`) and record it in the manifest header (`hook.<runtime>.<hook>`). `check-on-edit` is
  connected by both commands; the session start and end hooks only by `init --session-hook`. A file the repository's
  `.gitignore` hides holds no record and is connected per copy of the project, by a first `init` or `init --hooks`
  (`core/install/init-hooks.ts`), never by `upgrade`. A file that is not plain
  JSON is refused, and the hint of the adapter (`adapter_<name>_check_hook_hint`, and the session hook hint) is what a
  person pastes then (adr-20261221-jig-connects-its-hooks-into-the-runtime-config, which replaces ADR-0024's
  "never edits" and keeps its detection by substring).
- `adapter_<name>_notify_hook_hint <project-root>` — advisory only, writes nothing:
  prints the snippet that connects the runtime's notification hook to
  `.ai/scripts/jig-notify-hook`, prints nothing when a settings file already names it,
  and **exits 2 when the runtime has no event for a session that waits for the person**
  (Codex). `status` and `doctor` ask it only while `notify.interactive` is true
  (adr-20261010-a-waiting-session-reaches-telegram).
- `checkHookHint <project-root>` (the port's adapters only) — advisory only, writes nothing: prints the snippet that
  connects the runtime's after-edit hook to `.ai/scripts/jig-check-hook` (Claude Code's `PostToolUse` on
  `Edit|Write|MultiEdit`; Codex's on `apply_patch`, in `.codex/hooks.json`), prints nothing when a settings file already
  names it. `status`, `init` and `doctor` show it as `check-on-edit hook (<runtime>)`; `init --session-hook` writes the
  Claude Code entry into the settings file it creates
  (adr-20261216-a-check-on-every-edit-reports-to-the-agent). The same hook hands a file's knowledge at its first edit in a
  session, so a project that wants neither disconnects it (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session).

Adapters contain no SDLC logic; the only transform today is Codex's invocation syntax
(`/jig-x` → `$jig-x`).

An adapter may also ship files of its own under `adapters/<name>/agents/`: the runtime's reader agent
(`jig-reviewer`), which every review subagent starts as, and the reader of a T2 plan
or of a T3/T4 design (adr-20261216-a-t2-plan-is-read-fresh-before-code). The TypeScript port's adapter names the directory the
runtime reads them from (`.claude/agents`, `.codex/agents`), and its `init` and `upgrade` place them whole like a
skill's files; the bash `adapter.sh` has no such function and the bash installer never places them
(adr-20261208-a-reviewer-starts-as-jigs-reader-agent).

Two notes on the fourth function, because it is the odd one out. It is the reason
`status` sources adapters at all — vendor knowledge (which config file, what shape,
how to detect the entry) belongs here, and `status` only prints a generic line from the
answer. And its exit 2 means *"not applicable to this runtime"* — a capability marker.
That is **not** the same as a profile's `verify.sh` exit 2, which means "this check did
not run"; the two share a number, not a meaning.

A command calls a capability function only when the adapter defines it (`command -v`),
so an adapter written before a capability existed keeps working — the same "granted,
never assumed" rule the profile contract below states.

## Profile contract

`profiles/<stack>/profile.yaml` declares what the profile is and what it can do:

- `name`, `description`;
- `detect` — globs whose presence means this stack is here, or `always`. This is the one
  place the mapping "manifest → stack" is written down; no command re-derives it.
- `requires` — another profile this one implies (no stock profile uses it; a profile built on
  another uses `extends`, as `laravel` over `php`);
- `scope` — capabilities the profile understands: `changed` (ADR-0013), `map` (ADR-0041),
  `explain`, `environment`.
- `covers` / `checks` — a profile above names a check of a profile below that its own
  replaces (a project's `myapp`: `covers: [laravel:tests]`); the profile below names the check
  by role (`checks: [tests]`) and nothing about who covers it. A cover reaches the role down the
  named profile's `extends` chain, as a layer's row does. `jig verify` decides which covers
  hold in a run and hands them down (adr-20261107-a-profile-covers-a-check-of-another,
  adr-20261118-laravel-builds-on-php).
- `checks.<role>.command|full|narrowed` — the check table: a check's command and its
  arguments for a full and a narrowed run, with a whole-word `{selection}` where the narrowed
  selection goes. `jig verify` lints it and hands the rows down as `JIG_VERIFY_CHECKS`; a
  `verify.sh` reads them through `jp_check_cmd` (adr-20261117-a-profile-declares-its-checks-in-a-table).
  A layer writes the same rows, plus `drop: true`, for a role of its base: `jig verify` merges
  them top-down into what the base receives, and names the layer
  (adr-20261118-a-layer-overrides-its-bases-checks-by-role).

`profiles/<stack>/verify.sh` is run from the repository root and exits 0 pass, 1 fail,
**2 skip**, **3 incomplete** — a check that started and did not finish, which is neither a
pass nor a fail and means run it again; a profile killed by a signal (128+N) says the same
without knowing it. A profile answers `pass` only for a check that could have failed on this
project: one that is true wherever the profile can run at all is a guard, not evidence, and a
profile with nothing else skips (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). It
prints one line per check, because a profile runs several (shellcheck and tests; phpunit and
phpstan), and a profile-level result hides which of them ran.

Capabilities are granted, never assumed. `jig verify` passes `JIG_VERIFY_SCOPE` and
`JIG_VERIFY_FILES` only to a profile whose `scope` declares support, and explicitly
*unsets* both for every other profile rather than leaving whatever the caller's
environment held — profiles are copied into projects and `upgrade` preserves
user-modified ones, so a script written before a capability existed will meet a framework
that has it. `JIG_VERIFY_MAPPED` follows the same rule for `map`.

A project's own `verify.sh` sources `scripts/lib/profile.sh` (`jp_*`) as
`$(dirname "$0")/../../scripts/lib/profile.sh`: profiles and scripts sit at the same depth in
the source and in both install modes, so the path is the contract and no capability is needed.
The stock profiles no longer use it (they are modules), but it stays shipped for those scripts.
It is the one dependency from profile content into the scripts layer, and its functions are a
distributed interface — never renamed, never given a new meaning — because a user-modified
profile meets whatever library the upgrade installed
(adr-20260918-profiles-narrow-per-check-with-project-tools).

A shipped profile carries only rules true for any project of its stack. Which path affects
which check in one project is that project's `.ai/verify/<profile>.map`, and `jig verify`
parses it — never the profile — so every profile reads the same decisions (ADR-0041).

## Install modes

Framework-owned in a project: `.ai/scripts/`, `.ai/profiles/`, `.ai/templates/knowledge/`,
`.ai/templates/scheduler/`, `.ai/templates/spec/`, `.ai/templates/AGENTS.md` and the installed skills. Project-owned: `.ai/knowledge/`, `.ai/specs/`, `.ai/verify/`, `.ai/config.yaml`, `AGENTS.md`.
The split matters to `upgrade`, which carries framework-owned files forward and never
touches the rest (ADR-0011).

`AGENTS.md` is project-owned with exactly one hole in it: the region between
`<!-- jig:begin -->` and `<!-- jig:end -->` is the framework's, and `upgrade` replaces it
under the same install / replace / keep-modified table it applies to a whole file. What
jig last wrote there is recorded as one manifest **header** key,
`instructions.section: <hash> <path>` — not a body entry, because the body is whole-file
ownership keyed by path and every reader splits an entry on its first space. Upgrade never
claims a region it has no record of; adoption happens once, through the `jig-init` skill
with a human's consent, and `jig init` records it only when the region is byte for byte
what jig would write — and never re-derives a record it already holds, so re-running
`init` cannot re-baseline a section a human edited. The parser is
the port's `core/install/section.ts` (once `scripts/lib/section.sh`), shared by init, upgrade, status and doctor —
one function produces the text for hashing, comparing and writing, so the three cannot
disagree about what the section is
(adr-20260924-jig-owns-a-marked-section-of-the-instructions).

A third owner sits outside the split: `.ai/config.local.yaml` belongs to the person whose
clone it is. It is gitignored, created by nobody but them, and never touched by `init` or
`upgrade`; `cfg` reads it before `.ai/config.yaml`, for a fixed list of keys only
(ADR-0038). A few of those keys are local-only — `agent.git` — and `cfg` never reads them from
`.ai/config.yaml` at all (adr-20260921-agent-git-rights-are-a-local-setting).

`copy` (default): framework files are copied into the project and hashed in
`.ai/manifest`. `link` (developing the framework itself): `.ai/scripts`, profiles,
templates and skills are relative symlinks into the source checkout, the manifest has no hash lines
and `jig.source` is `.`. In link mode `upgrade` creates any symlink missing for the current
config; nothing is copied. In either mode it rewrites the manifest header only when it placed
something, or when the source it would record is the one already recorded, or when a project that
carries unreleased code (`X.Y.Z+<sha>`) upgrades from a released source
(adr-20260922-upgrade-records-the-source-it-installed-from, as amended).
