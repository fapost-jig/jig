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

`scripts/jig` is the launcher of Jig (adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback): a sh/JavaScript
polyglot that runs the TypeScript port for the whole run where it can start — `jig.mjs` beside it, or a framework
checkout with `next/ts/node_modules` holding `zod` and `yaml`, and a Node of 22.18 or later — and hands the run to the
bash dispatcher, `scripts/jig-bash`, everywhere else; `scripts/jig.cmd` makes the same choice on Windows. The test
runner calls `scripts/jig-bash` directly (`JIG_BIN`), so the bash tests and their recordings stay bash's. A release
carries `jig.mjs` on a commit of its own on top of `main`, and the launcher switches on Node's compile cache before it
imports it and tells `jig doctor` which engine it chose: `globalThis.jigLauncher` for the port, `JIG_ENGINE` (the
reason) for bash (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).

`scripts/jig-bash` is the single bash dispatcher: it resolves its own real path (symlink-safe),
sources `lib/version.sh`, `lib/common.sh`, `lib/config.sh`, then sources
`lib/<command>.sh` and calls `cmd_<command>`. One library file per command, one test
file per command (`tests/<command>.t.sh`). Shared parsers live in their own libraries
(`lib/frontmatter.sh`, `lib/manifest.sh`, `lib/section.sh`) and are sourced by the commands
that need them. How a report looks is one such library, `lib/output.sh`: whether stdout is a
terminal is decided there and nowhere else in `scripts/`, and a command that prints through its
blocks prints today's bytes to a pipe (adr-20261005-output-is-decorated-only-on-a-terminal). The
two installers, which run before any checkout exists, speak the same blocks through their own
copies (adr-20261005-the-installer-speaks-one-form-in-two-shells). JSON is written in one such library, `lib/json.sh`: a command that offers `--json` runs its body as
a producer through `json_run`, which prints the one envelope line every `--json` read shares, and
builds every string with `json_quote` (adr-20261015-a-read-is-one-json-envelope; schemas/json.md;
`conventions/json-output.md`). The housekeeping log is read through `lib/hklog.sh`, sourced by
`status`, `task` and `queue`: "which flags still stand" is decided there once. It is the one shared
library that calls a command library's function — its rechecks ask `task_state_get` — so a reader
of the rechecks sources `lib/task.sh` before it; `queue`, which may not source `task.sh`, reads only
the last run's lines (`hklog_ids`) to tell `jig queue next` which dependencies have landed, and
`jig queue prune` which of them are met (adr-20261107-a-finished-task-leaves-the-queue). `lib/forgecache.sh` follows the same rule: `housekeeping` writes the
forge cache, `upgrade` adds the pull request it has just opened, `task` and `status` read it, and
all of them find it through `_task_borrowed_tasks_root`. A subject large enough to crowd out its command gets a library of its own even
with a single caller: `lib/bootstrap.sh` (carrying state into a new worktree, with
`tests/bootstrap.t.sh`) is sourced by `lib/task.sh` alone, which keeps that file about the task
lifecycle; so is `lib/land.sh`, landing a task's pull request on the staging branch — the approval,
the merge on the forge, the direct merge in a temporary tree, the unforced push
(adr-20261111-a-task-lands-on-staging-through-its-pull-request), tested in `tests/task.t.sh` with the
ship it ends; so is `lib/prdo.sh`, a person's pull-request actions (`jig task request-review`,
`merge-pr`, `pr-status`), beside land.sh and promote.sh, tested in `tests/prdo.t.sh`; land.sh, a
part of the same `task` command, sources it too for `_prdo_view`, the forge's word on where a
pull request goes when no ship recorded it. `lib/prgitlab.sh` is the same for `jig pr`: the GitLab half of it (glab and its
account, the merge request, its diff, the read-back and the post) is sourced by `lib/pr.sh` alone
and tested through `tests/pr.t.sh`. `lib/reviewers.sh` is shared by two commands, `pr` and
`task`: who may review a pull request this clone opens, read from the forge — `jig pr reviewers`
lists the candidates, `jig task ship --reviewer` resolves a name to one login before the push
(adr-20261113-reviewers-are-read-from-the-forge); it is tested in `tests/task.t.sh` with the ship
and the landing whose approval waits for those reviewers. `lib/promote.sh` ("prepare for prod": `jig task promote`, with
`tests/promote.t.sh`) follows the same rule; it reads a task's staging state through common.sh's
`jig_staging_branch_problems` and `jig_staging_states` and never recomputes them.
`jig_staging_branch_problems` and `jig_branch_carries_staging` answer the same question — is this a
clean task branch — for promote and for ship and land; until they are one walk (task
unify-clean-branch-walks) a change to that rule goes into both.
`lib/checkout.sh`, which the dispatcher sources for every command, holds one such answer of its
own: `jig_checkout_occupants` ("who occupies this checkout's HEAD"), the one rule `task start` and
`upgrade` both refuse on (adr-20260930-an-upgrade-is-a-unit-of-work, amended 2026-10-05), and
`jig_checkout_taken` ("which other session holds this task"), the one rule `jig queue next` and
`jig queue list` read (adr-20261030-a-task-another-session-works-on-is-not-advised).
`lib/owntree.sh` holds the steps of a write made in Jig's own tree, which never moves a checkout
(adr-20261104-a-write-goes-in-jigs-own-tree): `spec` and `knowledge` write through it, `writes` is
its command (`jig writes`, what waits and carrying it further), `upgrade` builds and ships in its tree
through the level-free steps `ot_lock_and_sweep`, `ot_tree_add` and `ot_close` without being a write
(adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself), and `housekeeping` and `status` read
it; `task` reads it for the actions table's `drop-item` row, which asks `ot_spec_drop_refusal`, the
one guard of `jig spec drop --json`, of local refs; it sources nothing and calls the `jig_ship_*` steps every ship takes.
A helper that two commands must never disagree about lives in `lib/common.sh` instead —
`jig_base_fast_forward` and `jig_branch_worktree` ("move the base forward without switching a
checkout" — `refresh` and `upgrade` after its merge),
`jig_git_touched_files` ("what did this task touch"), `jig_upgrade_commits_are_jigs` and
`jig_upgrade_superseded` ("is every commit on this upgrade branch Jig's, and has a newer Jig on the
base overtaken it" — `upgrade` before it carries a branch on, housekeeping before it deletes one), `jig_staging_in_use` and `jig_staging_states`
("is this project on a sound staging flow, and which tasks' work is on its staging branch" —
`task list --json`, `status` and housekeeping all show it), `jig_parked_states` ("which of these
task branches wait at the staging branch, and why" — from git and the forge cache, laid over by
task.sh's `_task_parked_read` with what only the owner knows, which `task current`, `task list`,
`task resume` and `status` all ask, and whose ids `task start` and `status` hand to
`jig_checkout_occupants`, which sources no command library;
adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status), `jig_branch_carries_staging` ("what does this task
branch carry that was merged into it from anything but the base and clean task branches" — `task
ship` and `task land` refuse on it), `jig_task_base` and `jig_base_ref`
("which branch is this task judged against, and by which ref"), `jig_spec_link` and `jig_spec_epic`
("which spec does this task follow, and is it on an epic" — `task start` and `spec` both read them),
`jig_task_ref`, `jig_task_ref_dir` and `jig_task_links` ("which task or spec in a neighbouring
repository does this reference name, and where are its documents" — `context` reads a task's
`Linked:` lines with them, and a moved task's target is the same grammar),
`jig_fresh_base_ref` ("which commit is the freshest base to cut from"), `jig_knowledge_docs` and
`jig_knowledge_is_global` ("which files are knowledge documents"), `jig_knowledge_source`
("is this document a stub for an existing file") and `jig_knowledge_read_path` ("which file does an agent
read for it"), `jig_valid_id` ("which name may become a
task or spec directory" — a roadmap names task ids, so the two grammars may not drift), `jig_trash_dest` ("where does this go in trash" — housekeeping and
`jig spec remove` both put things there), `jig_status_page_touch` with `jig_status_page_dirty` and
`jig_status_page_flush` ("redraw the status page" — task, spec and housekeeping all trigger it, and
none of them may source `status.sh`, so the redraw is a `jig status --refresh` process),
`jig_record_changed`, `jig_revision_bump` and `jig_revision_read` ("a Jig write landed: raise the
clone's revision" — every writer of task, spec and knowledge records calls the first, and every
`--json` read reports the last; adr-20261016-the-clone-revision-is-a-claimed-name) with
`jig_revision_claim` ("has anybody written since this revision" — the check `jig queue` writes
under; adr-20261019-the-queue-is-one-file-written-against-a-revision), `jig_task_epic` ("which
epic is this task built on" — `task start` cuts the branch from it and `jig queue` puts the task on
its level; same adr), `jig_queue_file`, `jig_pause_request`, `jig_pause_request_refusal` and
`jig_pause_cancel_refusal` ("where is the queue, is a pause of this task requested, and may one be
asked or cancelled" — `jig queue request|cancel` writes the request, and `task` honours it at a
stage boundary — `autopilot stage`, and `pause --if-requested`, which `context resolve --stage` runs
as a process — and offers it in the actions table;
adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary), `jig_queue_items` and
`jig_queue_place` ("what is queued, and where does this task stand" — the one parser of the queue's
items and dependencies: `jig queue list --json` reads through the first, `status` and `context`
show a task's place through the second), `jig_utc_epoch` and `jig_utc_ago` ("how long ago was this
UTC time" — the status page's ages and a pause request's age in `status` and `context`),
`jig_ship_check_staged`, `jig_ship_commit`, `jig_ship_push`, `jig_ship_pr` and `jig_ship_merge` ("carry a
change as far as `agent.git` allows" — `task ship`, `spec ship` and a copy-mode `jig upgrade` take the
same git steps and keep their own gates; adr-20260922-spec-work-ships-by-the-agent-git-level,
adr-20260930-an-upgrade-is-a-unit-of-work, and for the merge
adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci), `jig_verify_busy_dir`,
`jig_verify_busy_ttl` and `jig_verify_busy_holder` ("is `jig verify` running in this clone, and where" —
`verify` holds the record, and `upgrade` will not replace the scripts of a checkout it is running in), and
`jig_worktree_leftover` ("clear what `git worktree remove` left: links and empty directories only" —
housekeeping for a task worktree, `owntree.sh` for its tree, `pr.sh` for a review tree). One command
library never sources another: `context`
and `knowledge` share code only through `common.sh`.

When a command needs another domain to *act* — not to answer — it runs that command through the
dispatcher as a process: `jig spec remove` abandons a task with `"$JIG_SELF" task abandon <id>`.
The alternative, sourcing `task.sh` or moving its writer into `common.sh`, would give `state` a
second writer; running the command keeps one. Reading a peer's files directly is allowed and
makes the reader depend on that file's shape, which the owning domain records.

**Reporting commands are the exception, and a narrow one.** `status` and `measure` exist
to summarise what other commands already answer, so they source those libraries and call
their entry points — `status` sources six (`spec` for its `specs:` and `drafts:` counts), `measure`
sources `task` and `knowledge`. What they may not do is *recompute* the answer: a second implementation of "how many documents
are stale" is how the report and `jig knowledge stale` come to disagree, and the disagreement
is invisible until someone reads both. A reporting command therefore consumes a peer's
output, never reimplements it, and never writes anything — with one exception: `status` writes the
status page, `.ai/runtime/status.html`, and the slow counts its redraws reuse,
`.ai/runtime/status-counts`, and nothing else
(adr-20260924-the-status-page-keeps-the-readers-place). Where a peer only printed formatted
text, it gains an unformatted producer the report calls (`spec_list_rows`, `spec_phase_rows`,
`_task_autopilot_facts`), rather than the report parsing its columns. Setup a peer needs before its
functions work is exposed as a function of that peer (`km_init`) rather than transcribed —
a copied prologue silently misses the step the original later gains.

Why a dispatcher and not one executable per command: every command needs the same
repository detection, config reader and error helpers; sourcing them once in the
dispatcher removes that boilerplate from each command and gives one place for `--help`
and version.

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
  `test/`, `tools/`, generated `schemas/`). Its launcher is `scripts/jig-next-ts` plus a `.cmd` for
  Windows, renamed `jig-next` later in the epic; in a version directory of the machine-wide install both run
  `<root>/runtime`'s Node, which the installers place when the system's is older than 22.18, before `node` on PATH
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version). `scripts/` is copied whole into projects by `init`,
  so Phase 6 removes or renames the `jig-next-*` files before 1.0 is released. `scripts/jig` itself launches the port
  where it can start (Scripts layout above); `jig-next-ts` stays the port with no fallback until the bash code goes.
- **Layers.** `src/cli` parses arguments and prints; `src/core` is plain functions
  taking a context (`root`, `exec`, `clock`, `env`); `src/core/os/` is the only code that reaches
  the operating system — `paths.ts` (one path form: `/`, `C:/x` on Windows, case-folded comparison
  on Windows only, the identity on POSIX), `files.ts` (temporary file and rename, a bounded retry
  on Windows), `process.ts` (`PATH`/`PATHEXT`, `.cmd` shims through `cmd.exe` with unsafe
  arguments refused, extensionless `#!` scripts by their MSYS interpreter as Git Bash runs them) and `lines.ts` (CRLF) — and nothing else imports `node:path`, `node:fs`,
  `node:os` or `node:child_process` or reads `process.platform`
  (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os); `src/core/exec.ts` is the
  one executor (`git`, `gh`, `glab`: no shell, hidden window, `git -c core.fsmonitor=false -C
  <dir>`; tests inject a table-driven fake; besides that allow-list, `runCheckTool` starts the
  project's own check tools for a profile module) and the only importer of `core/os/process.ts`;
  `src/core/storage/` is the only importer of `core/os/files.ts` and of the YAML parser; `src/schemas` holds the zod schemas whose JSON Schemas are
  committed under `next/ts/schemas/`. Core never imports cli. `test/architecture.test.ts` enforces
  these boundaries over the imports, with no exemption: a file not yet moved onto `core/os` could
  only be named in its `WAITING` list with the reason, and the test fails once the file no longer
  needs it; the list is empty since `core/context/ledger.ts` moved (task replay-gaps). Path
  comparisons go through `paths` (`same`, `inside`, `relTo`), never a `${dir}/` prefix built by
  hand. `tools/check-deps.ts` holds the dependency rules (exact pins,
  lockfile, licences, no native module in what is bundled into `dist/jig.mjs`).
- **A port is proven by replaying the bash recordings** (`conventions/parity.md`). For `jig
  context` that is `tests/parity-context-ts.t.sh`: five shares of `tests/context.t.sh` plus the
  other files' tests that call it, each recorded and replayed under `jig verify`; the bash sources
  those recordings come from are mapped to it in `.ai/verify/shell.map`. For `jig queue` it is
  `tests/parity-queue-ts.t.sh`: four shares of `tests/queue.t.sh` as at `v0.51.2` (the bash tests
  left the checkout with the port and are put back into a private copy to record) plus the other
  files' tests that call `queue list` or `queue next`, every subcommand replayed, writes included. A port reads a file 0.51.2
  reads exactly as 0.51.2 does, never refusing it on read (adr-20261126, Schemas, amendment of
  2026-11-27).
- **Reading today's files.** `state`, `config.yaml`, `config.local.yaml` and `profile.yaml` are read
  line by line exactly as bash reads them; only knowledge frontmatter goes through the YAML parser,
  its differences from `fm_get`/`fm_list` listed in `next/ts/test/fixtures/frontmatter-differences.md`.
  A write produces the bytes `jig task set` would, and `test/invariant.test.ts` reads it back with
  the real bash dispatcher, `scripts/jig-bash`.
- **The bash oracle is the rollback baseline.** The storage tests that source bash
  libraries (`test/helpers.ts` `bashLib`) source
  `scripts/lib` as at tag `v0.51.2`, extracted once per test run with `git cat-file`, never the epic
  checkout: an epic edit to a bash reader or writer must not move the oracle together with the new
  code. The one piece taken from the checkout is the clock seam: its clock section (`JIG_NOW`) is
  sourced after the baseline, and a `date` shell function lays it over the baseline's own `date`
  reads. A missing tag fails the tests (CI's test jobs fetch it); the whole-CLI helper (`bashJig`)
  stays on the checkout, since it tests the command surface.
- **Under `jig verify`.** The node profile leaves an unnarrowable run to CI, and CI runs only the
  OS adapters' tests (`npm run test:os`, the `os-adapters` job, on Linux, macOS and Windows) on
  pull requests into the epic, so the TypeScript checks run as a bash test: `tests/next-ts.t.sh`,
  which `.ai/verify/shell.map` maps `next/ts/**` and `scripts/jig-next-ts*` to. It installs
  `node_modules` with `npm ci` when the lockfile is newer and runs `npm run check`. Node 22.18 or
  later is required on the epic: without it the test fails rather than skips.
- **The pilot command in TypeScript (`jig context`, task pilot-context-ts).** `src/cli/context.ts`
  parses the five forms; the core is `src/core/context/` (stateless, selectors, required rows and
  cache, resolve, linked documents, ledger), with `core/knowledge`, `core/task` (current task by
  branch, workspace guard), `core/staging` (parked tasks, read from the local forge cache only),
  `core/queue`, `core/git` and `core/checkout/record.ts` (the dispatcher prelude every working
  command runs). A pause requested of a task is honoured in-process, without the nested
  `task pause` / `queue cancel` processes bash starts; the queue write takes the revision claim as
  `_queue_commit` does. A knowledge document the YAML reader refuses is read with a port of bash's
  `fm_get`/`fm_list` line reader (`storage/frontmatter-bash.ts`), so the port never refuses a file
  0.51.2 reads. The status-page redraw of `jig_record_changed` is drawn by `core/status/status.ts` when the command ends. The bundle loads `yaml`
  and `zod` lazily and is built unminified (`tools/bundle.ts`), so a reader of `jig.mjs` finds the
  code by its `// src/core/context/<file>.ts` markers and function names.
  `tests/parity-context-ts.t.sh` replays every recorded `jig context` call on the port in shares;
  it runs the port from the checkout (`$ROOT/scripts/jig-next-ts`), because the release copy has no
  `node_modules`, and installs them through `tests/lib/next-ts.sh`, shared with `tests/next-ts.t.sh`.
  It records in the C locale: several of bash's sorts in `context.sh` follow the caller's locale,
  the port sorts by bytes in every locale (the spec's "sorting is byte order").
- **`jig config` in TypeScript (task port-config).** `src/cli/config.ts` reads the words in bash's
  order (arguments are checked before a repository is required; `keys` requires an initialised
  project) and decides its own `--json`: only `set`, `unset` and `keys` answer with an envelope, and
  the refusal's `jig: error:` line and any warning still go to stderr beside it, as `json_run` does.
  The core is `src/core/config/` (`registry.ts` the key rows and the local key lists, pinned byte for
  byte to bash's `jig_config_key_rows` at v0.51.2 by `test/config-registry.test.ts`; `validate.ts`
  `jig_config_value_problem`; `text.ts` the awk line edits; `command.ts` the four subcommands) and
  `src/core/json.ts` (`json_quote`: control bytes as `\u00xx`, never `\b`/`\f`). Its bash tests left
  the checkout: `tests/parity-config-ts.t.sh` records `tests/config.t.sh` as it is at tag v0.51.2, in
  a private copy of the release copy with that file put back, so a machine with no kept recording can
  take one; the tests of that file that check bash readers other commands still use (`jig_agent_git`,
  the git flow, the registry against call sites, schema, template and docs) are
  `tests/config-readers.t.sh`.
- **`jig queue` in TypeScript (task port-queue-read).** `src/cli/queue.ts` parses every subcommand
  in bash's order (argument refusals before `jig_require_init`); the core is `src/core/queue/`:
  `apply.ts` is the one port of `_queue_apply` (canonical order, placement, every write op and its
  refusals), `list.ts` and `next.ts` the two reads (the advice gathered from task state, taken
  records, the last housekeeping run and spec Epic: lines), `change.ts`, `refs.ts` and `prune.ts`
  the writes, landed through `write.ts` with the revision claim of `_queue_commit`. A `--json` run
  is `json_run`'s envelope, with the refusal's `jig: error:` line still on stderr. A landed write asks
  for the status page's redraw, which `core/status/status.ts` draws when the command ends.
- **`jig spec` in TypeScript, in part (tasks port-spec, port-spec-rest, port-owntree-users).** `src/cli/spec.ts`
  dispatches as `cmd_spec` does and ports `new`, `resume`, `list`, `read`, `draft`, `plan`, `stop`, `done`,
  `link`, `close`, `item`, `drop` and `remove`; `list` and `read` answer `--json` among their own words, and
  `item` and `drop` too. `item` and the own-tree form of `drop` (`map.ts`, `item.ts`, `drop.ts`) are writers of
  `core/owntree`. Two flags would run another bash command and are refused by name until `jig task` is
  ported: `spec item file --new` (`task new`) and `spec remove --abandon-unstarted` (`task abandon`). The
  other subcommands (`epic`, `ship`) stay bash's alone and the port refuses them. `spec stop` sends no
  Telegram message until notify is ported; `awk.ts` holds the C-locale rules the ported awk relied on
  (ASCII `[[:space:]]` and lowercase, awk's numeric coercion). The core is `src/core/spec/`:
  `roadmap.ts` reads a roadmap and spec.md as bytes in the C locale (`[[:space:]]` is ASCII, `—` its
  three bytes, the item handles a digest of bytes), pinned to `spec_phase_items` and friends at
  v0.51.2 by `test/spec-roadmap.test.ts`; `project.ts` the merged tasks (closed workspaces and the
  housekeeping log) and the epic's roadmap ref, the edit waiting in Jig's own tree being
  `core/owntree`'s `writeWaiting`;
  `start.ts` the branch a spec is cut on or taken up again on. Output that comes from a file a person
  wrote is written as bytes (`Io.outBytes`), and `draft write` reads standard input as bytes. Not
  ported: the status-page redraw after a write (`tests/parity/intended.tsv`). Its bash tests left
  `tests/spec.t.sh`, which keeps the subcommands still bash's: `tests/parity-spec-ts.t.sh` records
  that file as it is at v0.51.2 and replays only the ported subcommands' calls
  (`parity.sh check --argv`), in two sets of shares, one per task, so a later port adds a set
  instead of reshuffling the kept recordings of the earlier ones.
- **`jig knowledge` in TypeScript (tasks port-knowledge-read, port-knowledge, port-knowledge-writes,
  port-owntree-users).** `src/cli/knowledge.ts` ports every read (`--json` forms included) and
  every write to the working tree: `new` (plain, `--source`, `--copy`), `paths add|remove`, `summary`,
  `stages`, `supersede`, and `accept`, `reject` and `reviewed` in their text form. The decisions that
  commit in Jig's own tree (`decide`, and `accept|reject|reviewed` with `--json` or `--revision`:
  `_km_decide_main`) are `src/core/knowledge/decide.ts`, a writer of `core/owntree` that runs the
  working-tree writes with the tree as the project for the span bash points `JIG_PROJECT` at it. A write
  reads and writes the document as a binary string, one character per byte (`storage/knowledge.ts`), so
  bytes that are not UTF-8 survive as they do through bash's awk, and raises the revision once per
  frontmatter write, as `_fm_replace` does. A write asks for the status page's redraw, drawn by
  `core/status/status.ts` when the command ends. `tests/knowledge.t.sh` left the checkout with the port:
  `tests/parity-knowledge-ts.t.sh` records it from its copy at v0.51.2 and replays every call; the
  self-check of the framework's own knowledge is `tests/repo-knowledge.t.sh`.
- **`jig verify` in TypeScript, the core (task port-verify).** `src/cli/verify.ts` and `src/core/verify/`
  port `cmd_verify` with the profile machinery it reads: arguments and refusals, `--list`, `--explain`,
  the scope (`verify.full_run`, CI, the task's merge base, `--files`), the stack over `extends`, the
  layer lint and check table, covers, the project map (ADR-0041), the summary and exit codes. A
  profile plugs in through `profileModule(name)` (`core/verify/profile-run.ts`, the registry
  `core/verify/profiles/index.ts`): a ported stock profile is a module on `core/verify/profile-lib.ts`
  (the counterpart of `scripts/lib/profile.sh`), used only while the installed `verify.sh` is the
  stock one (its manifest hash, or the framework source's bytes). Every stock profile with a
  `verify.sh` is a module (laravel, which has none, runs on php's), on the host and in an
  environment alike (`run.exec`: `ProfileHost.exec` hands the module the prefix and the run's token,
  and `profile-lib.ts` starts every tool behind them and asks `have` there, as `jp_exec`/`jp_have`
  do; task port-profiles-tail). Only a project's own `verify.sh` — a profile of its own, or its copy
  of a stock profile it edited — runs through the compatibility path, which it keeps in 1.0. A
  ported profile's bash tests are replayed on its module by `tests/lib/parity-profile.sh`.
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
  only by `runInEnvironment`. The staleness gate reads `upgradePending` (`core/install/upgrade.ts`,
  the dry run of `jig upgrade`) before any profile starts. `tests/parity-verify-ts.t.sh`
  records tests/verify.t.sh and the `jig verify` tests of tests/runenv.t.sh,
  tests/profile-environment.t.sh and tests/hostruntime.t.sh as they were at v0.51.2 and replays
  their calls; tests/verify.t.sh is gone. The calls a replay cannot hold (a PATH with no toolchain;
  the upgrade gate, which reads a replay's unreleased checkout as unknown; a process beside the
  call: a live holder of a run record, a TERM, a reader of the live output) are held by the port's
  own tests (next/ts/test/verify-installed.test.ts, verify-processes.test.ts, verify-cli.test.ts),
  and `tests/verify-bash.t.sh` keeps the bash a TypeScript run still starts or the test runner uses
  (the stock profiles' scripts, jp_exec and the sweep, the run record tests/run.sh takes, read
  through a GNU-shaped `stat` too).
- **Writes in Jig's own tree in TypeScript, with `jig writes` and `jig refresh` (task port-owntree).**
  `src/core/owntree/` is the port of `lib/owntree.sh`: `owntree.ts` holds one write as an object —
  `begin`, `fetch`, `open`, `claim`, `commitPaths`, `takeInBase`, `ship`, then `answerJson` or
  `answerText`, and `close()` in a `finally` for what bash's exit handler did (the tree, the lock, the
  temporary files) — beside the reads every caller shares (`judge`, `waiting`, `recordRead`,
  `recordWrite`, `recordOver`, `targets`) and the refusal sentences the actions table asks too
  (`msg*`); `lock.ts` the clone's lock and `jig_verify_busy_holder`; `record.ts` the record. What
  leaves the machine is `src/core/forge/`: `net.ts` is `jig_net` (a deadline under the lock, one
  call capped by `JIG_NET_CALL`, cut off with SIGTERM, stderr before stdout), and `forge.ts` one
  object per command holding the GitHub account it resolved (`jig_gh_resolve`), origin through git
  as that account with no prompt, `jig_forge_kind`, and the ship steps (`require_commits`,
  `account`, `push`, `pr`, `merge` with its CI wait, `pr_state`). A step dies by throwing; the write
  turns that into its note through `capture`, which keeps what the step printed, as `_ot_capture`
  did. `src/core/git/refs.ts` holds the ref questions `jig spec` asked first and
  `src/core/git/fastforward.ts` `jig_base_fast_forward`. `ot_spec_drop_refusal` is ported at depth
  `state` only (`core/spec/drop.ts`), what `spec drop` itself asks; the depth the actions table asks
  waits for that table's port. A write asks for the status page's redraw (`core/status/status.ts`). The writers
  (`spec item|drop`, `knowledge decide`) prove the writer path of the module by their replays
  (`tests/parity-spec-ts.t.sh`, `tests/parity-knowledge-ts.t.sh`, each with a share of the write tests of
  `tests/writes.t.sh`); `tests/parity-writes-ts.t.sh` replays the calls of `writes` and `refresh` recorded
  from `tests/writes.t.sh` and `tests/refresh.t.sh` at v0.51.2.

## Adapter contract

`adapters/<name>/adapter.sh` is sourced by `init`, `upgrade` and `status`, and defines:

- `adapter_<name>_skills_dir` — project-relative directory for skills.
- `adapter_<name>_install_skill <src-skill-dir> <project-root>` — copies and transforms
  a skill, printing every written path so the caller can record it in the manifest.
- `adapter_<name>_install_instructions <project-root> <templates-dir>` — runtime
  instruction files (`CLAUDE.md` for Claude; nothing for Codex, which reads `AGENTS.md`).
- `adapter_<name>_session_hook_hint <project-root>` — advisory only, writes nothing:
  prints how to enable the housekeeping trigger, prints nothing when it is already
  enabled, and **exits 2 when the runtime has no session hook at all** (ADR-0024).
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
- `adapter_<name>_install_session_hook <project-root>` — called only by
  `init --session-hook`. Creates the runtime's config file with the session-start hook entry and the session-end one (`jig-session-end-hook`) **when
  that file is absent**, printing the created path; exits 2, touching nothing, when a
  file already exists there or the runtime has no hook. It never edits an existing file:
  creating one parses nothing, editing one would need a JSON parser the framework does
  not have (ADR-0024, ADR-0002).
- `adapter_<name>_notify_hook_hint <project-root>` — advisory only, writes nothing:
  prints the snippet that connects the runtime's notification hook to
  `.ai/scripts/jig-notify-hook`, prints nothing when a settings file already names it,
  and **exits 2 when the runtime has no event for a session that waits for the person**
  (Codex). `status` and `doctor` ask it only while `notify.interactive` is true
  (adr-20261010-a-waiting-session-reaches-telegram).

Adapters contain no SDLC logic; the only transform today is Codex's invocation syntax
(`/jig-x` → `$jig-x`).

An adapter may also ship files of its own under `adapters/<name>/agents/`: the runtime's reader agent
(`jig-reviewer`), which every review subagent starts as. The TypeScript port's adapter names the directory the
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

Profiles share `scripts/lib/profile.sh` (`jp_*`), sourced as
`$(dirname "$0")/../../scripts/lib/profile.sh`: profiles and scripts sit at the same depth in
the source and in both install modes, so the path is the contract and no capability is needed.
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
`scripts/lib/section.sh` (`jig_section_*`), shared by init, upgrade, status and doctor —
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
