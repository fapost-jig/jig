---
id: adr-0041-ci-backed-projects-verify-changed-files
type: adr
status: accepted
date: 2026-09-16
domains:
  - verify
  - profiles
paths:
  - "profiles/**"
  - schemas/verify-map.md
  - ".ai/verify/**"
  - "skills/jig-verify/**"
  - tests/run.sh
  - next/ts/src/core/verify/profiles/shell.ts
summary: Why a project that declares CI runs the full set gets a flag-less jig verify narrowed to changes since the merge base, and why the files-to-checks map is the project's file, parsed by jig verify.
reviewed_at: 2026-12-26
---
# ADR-0041: A project whose CI runs the full set verifies by changed files, through a project-owned map

## Context

ADR-0013 made narrowing opt-in and ended with "the evidence that a task is done is an unscoped
run". In a project whose CI runs every check on each pull request, that local full run repeats
CI and adds no signal from checks the change cannot affect; on this repository it takes minutes,
and people interrupted it.

Discovery found four facts that shaped the answer:

- `--changed` without `--base` diffs against `HEAD`. Once a task's work is committed its list is
  empty and a supporting profile reports `skip`: "make `--changed` the default" would verify
  nothing after the first commit.
- Only the shell profile could narrow. php, laravel, node and go declare no `scope`, so a mode
  that relies on narrowing gives them nothing until they learn it (task
  `profiles-scope-and-languages`). The contract has to serve profiles written later.
- The shell profile's files-to-tests table was this repository's layout (`adapters/*`,
  `profiles/*`, the session hook), copied into every project that uses the profile. There it
  either ran everything or matched by accident.
- `tests/run.sh` reports `0 passed` and exits 0 for a filter that selects nothing. A narrowed
  run could pass without running a test — in any project with a `profiles/` directory, before
  this decision.

A committed config key is read by CI as well, so a project whose CI calls `jig verify` would
narrow the one run the key relies on.

## Decision

- **`verify.full_run: local | ci`** in `.ai/config.yaml`, default `local`, a project key (not in
  the local layer, ADR-0038). `ci` is the project's claim that CI runs the full set; no script
  checks it. Any other value is an error.
- **With `ci`, a flag-less `jig verify` narrows to what changed since the merge base with
  `git.base_branch`** — committed on the branch, staged, unstaged and untracked — through the
  ADR-0013 protocol unchanged. The merge base is resolved once and named in a header line
  (`verify: scope changed since origin/main@<sha> (verify.full_run: ci, full set runs in CI)`).
  With no merge base the working tree alone is used and the header says so. The base is the
  configured one, not the current task's: `verify` must work in projects without tasks, and for a
  branch cut from an epic the list is a superset — more checks, never fewer. `--base <ref>` works
  without `--changed` in this mode.
- **A full run is always reachable**: `--full`, or a non-empty `CI` environment variable, both
  named in the header. Explicit `--changed`/`--base` win over `CI`; `--full` with either is an
  error. `--changed` without `--base` keeps its meaning (against `HEAD`, for iteration). With
  `local` the output is unchanged.
- **A project map, `.ai/verify/<profile>.map`**: project-owned and committed, never created or
  touched by `init` or `upgrade`. Lines are `<glob> <decision>`; the first match wins; a decision
  is `-` (no check affected), `ALL`, or profile-specific filters; `-` and `ALL` stand alone; globs
  follow `detect`. Format: `schemas/verify-map.md`.
- **`jig verify` parses the map, never a profile.** A profile declaring the new capability
  `scope: [changed, map]` receives `JIG_VERIFY_MAPPED`, one `<path><TAB><decision>` line per
  changed file, `?` where no line matched. Every other profile has the variable unset (the
  ADR-0013 rule). A broken line fails that profile without running it, naming file and line. The
  core carries filter tokens without knowing what they mean.
- **A shipped profile holds only rules true for any project of its stack.** The shell profile
  keeps: documentation and knowledge affect no test; `tests/<x>.t.sh` → `<x>::`; `<x>.sh` →
  `<x>::` when `tests/<x>.t.sh` exists; a changed `.shellcheckrc` lints the whole tree; anything
  else runs everything. This repository's rows moved to its own `.ai/verify/shell.map`.
- **A narrowing that selects nothing is not a pass.** A profile that narrows tests confirms each
  filter selects at least one test before running it; one that selects none runs the full set and
  says why.
- **Evidence** (`jig-verify`): `jig verify` as the project configured it. With `ci` the narrowed
  report is sufficient when it names the mode; CI on the pull request proves the full set, and a
  red CI sends the task back to verify.

This narrows ADR-0013's last sentence for projects that declare `ci`; the rest of ADR-0013 stands.

## Alternatives

- **`verify.scope: full | changed`.** Names the mechanism, not why narrowing is safe, and
  `changed` already means "against `HEAD`" on the flag.
- **Check that CI exists** (look for workflow files). A workflow file does not say it runs the
  full set; the script would vouch for what it cannot know.
- **An unrecognised path is left to CI instead of `ALL`.** Fastest, but a change to a shared
  library would run no local test, and every regression would cost a CI round trip.
- **The map in `.ai/config.yaml`.** The config is flat `key: value`; a map is an ordered list with
  first match, and every command reads that parser.
- **The map beside the installed profile.** In link mode `.ai/profiles/<name>` is a symlink into
  the source, so the file would ship; in copy mode it mixes owners in a framework-owned directory.
- **The map inside the project's `verify.sh`** (kept by `upgrade` as keep-modified). Every later
  profile update then passes the project by.
- **A profile finds and parses the map itself** (`JIG_VERIFY_MAP`). The parser would be repeated
  in every profile and they would drift on what one map means. Rejected by the maintainer at the
  gate.
- **No `CI` detection, `--full` only.** A project whose CI calls `jig verify` would have to
  remember to add the flag.

## Consequences

- In a project that keeps `local`, nothing changes. A project that declares `ci` saves the time
  its profiles can narrow; today that is the shell profile only, and the others report
  `scope ignored` until `profiles-scope-and-languages` teaches them.
- `map` is now part of the distributed profile contract, like `scope` in ADR-0013: removing it
  later means an upgrade across profiles, and user-modified ones stay behind as keep-modified.
- A project with an unmodified shell profile runs everything where a jig-specific row used to
  narrow — more checks, never fewer.
- `tests/run.sh` clears `JIG_VERIFY_SCOPE`, `JIG_VERIFY_FILES`, `JIG_VERIFY_MAPPED` and `CI` for
  every test. The first narrowed run on this repository failed because a test that runs a profile
  directly inherited the scope of the run that started the suite; the leak predated this decision
  and became constant with it.
- The shell profile reads test names from the text of `tests/*.t.sh` rather than sourcing them,
  so it never executes a project's tests to decide which to run. A form it does not recognise can
  only make a filter look empty, which runs the full set.
- This repository's CI does not run shellcheck over the source; narrowed lint covers every changed
  file, but linter-version drift on untouched files is visible only in a full local run.

> **Amendment (2026-09-18).** This repository's CI reads the same map. A `scope` job runs
> `.github/scripts/ci-scope.sh` on the change — from the pull request's base, or for a push from the
commit of the last successful run on the branch, never the previous tip: a merge during a run
replaces the run queued before it, and measured from the previous tip that one's changes would
never be checked on `main` (it happened on the first day, to the change that introduced this):
> when every changed path is decided `-` by the map, or is documentation the map names no line for
> (`*.md`, `docs/`, `.ai/knowledge/`, `.ai/specs/`), the run is `light` — the knowledge check only;
> anything else, a path under `.github/`, a map that does not parse, or a change that cannot be
> measured is `full`. There is no partial run: a change to code gets every platform. Skipped jobs,
> not `paths-ignore`, so a required check reads them as passed. A nightly full run on `main` catches a
> map line that let a change skip the tests it needed. It was a pull request deleting two spec files
> that ran the whole suite on three platforms.

> **Amendment (2026-11-06): a pull request is measured from its merge parent.** "The pull
> request's base" was read as the event's `pull_request.base.sha` — where the branch started. The
> run checks out `refs/pull/<n>/merge`, the pull request merged into its base as the base is now,
> so every commit that landed on `main` since the branch started counted as the pull request's
> own: #394, two spec files, ran the full suite because `main` had changed
> `scripts/lib/config.sh` meanwhile. `ci-scope.sh` and `ci-windows-scope.sh` now take the merge
> commit's first parent (`HEAD^1`), so `HEAD^1..HEAD` is exactly the pull request's change; no
> first parent leaves the base empty and runs everything. `main-green-check.sh` still reads
> `base.sha`, and only to ask whether the change raises the version against it.

> **Amendment (2026-10-08): under `ci` a narrowed run never starts a full set.** The owner found
> that in his Laravel project, which declares `verify.full_run: ci`, an agent's `jig verify` still
> ran the whole suite locally whenever a change touched `routes/`, `config/`, `database/`, a
> manifest or a path no test is named after — the laravel profile answered ALL and ran it, and only
> the shell profile read `JIG_VERIFY_FULL_RUN` at all. His decision: the full set runs in CI and
> locally only when someone asks for it. So, for every built-in profile, through
> `scripts/lib/profile.sh` (`jp_select`, `jp_full_left_to_ci`, `jp_plan_full`, `jp_plan_select`):
> where a narrowed run under `ci` would start a check's full set, it does not: an ALL beside filters
> is dropped and the filters run; an ALL alone, a filter that selects nothing (the whole check, as
> a missing filter always widened it) and a runner that cannot narrow leave the check to CI, the
> check's line saying so (`skip (scope: <why>, full set left to CI)`). An ALL alone is
> left to CI as well. This reverses the shell profile's rule of 2026-10-01 (#155) that "ALL alone stays a full
> run, because a narrowed run that selected nothing would be a pass nothing produced": that
> argument is answered by the run not being a pass — the check is a skip with a `scope:` reason, the
> summary counts it (`verify: N check(s) left their full set to CI …; jig verify --full runs it
> here`), and a run where nothing else ran says it verified nothing here. The decision about the
> full set is CI's, on the pull request, which is what `ci` claims. `--full` and a non-empty `CI`
> run profiles unnarrowed, unchanged. A profile a user edited (keep-modified) keeps running the
> full set until it adopts the helpers: the existing `jp_*` functions keep their meanings.
>
> The same holds for linters and static analysis (same day, the owner's answer after the tests): a
> linter that can take files or packages runs on the changed ones (phpstan, pint, ruff, mypy,
> eslint, rubocop, shellcheck, `go vet`, `cargo fmt`/`clippy`, `dart analyze`/`format`); where it
> would run the whole tree — its configuration changed, or it cannot narrow (`tsc`, `swift build`) —
> the check is left to CI the same way. `mypy` is the one tool that narrows only under `ci`: checked
> alone, a file misses what it breaks in code that calls it, which CI finds; files named on its
> command line also bypass its `exclude`, so a changed file in an excluded directory is checked
> there. `tsc` (the `typecheck` script) is always left to CI in a narrowed run.

> **Amendment (2026-11-10): there is a partial run.** "There is no partial run" above is replaced by adr-20261110-a-pull-request-runs-the-tests-its-change-reaches: a pull request or a push runs the tests the shell profile says the change reaches (`suite: selected`), and the whole suite runs nightly, by hand, for a change of `JIG_VERSION`, of `.github/` or of the test harness, and wherever the profile answers ALL. In CI the ALL is not deferred: `ci-scope.sh` asks the profile without `verify.full_run: ci`.

> **Amendment (2026-11-11): the base is the current task's.** "The base is the configured one, not
> the current task's" above is reversed (issue #458). A task cut from an epic (ADR-0039) measured
> from `git.base_branch` re-ran the whole epic's diff: `ship-to-staging`'s own change was 9 files,
> its verify took 24 and about 707 s, a sibling task's tests among them, and the longer an epic lives
> the more every task pays. A flag-less run under `ci` now asks `jig_task_base` for the task in this
> checkout — the answer `task ship`, housekeeping and context already judge it by — and the header
> names it (`… (base of task <id>; verify.full_run: ci, …)`). Several live tasks on the branch give
> their base only when they agree on it. No task, tasks that disagree, or a recorded base this clone
> cannot resolve (an epic deleted after its merge, never fetched) keep `git.base_branch`, never the
> working tree alone; `--base <ref>` still overrides. Projects without tasks are unchanged.

> **Amendment (2026-11-25): a run the caller names, for the implement stage.** `--changed` narrows to
> the whole diff since the task's base, so on a long task every small run during implementation paid
> for the whole task (a Laravel project: 200 changed files, 116 test files, 18 minutes in one
> process), and in `local` mode a path mapped to ALL started the full set. Agents answered with rituals
> of their own around the stack's runner (`docker exec … artisan test`), outside the run environment,
> the check table and the clone's run record. `jig verify --files <list>|-` takes the list from the
> caller instead of from git: the named paths, root-relative and normalised in `_verify_named_files`,
> **replace** the changed-file list (they are the run's one list, handed to every profile as always).
> Such a run never starts a full set, whatever the project's `verify.full_run`: profiles are told `ci`
> (`JIG_VERIFY_FULL_RUN`), so an ALL is left — the check's line keeps the existing `full set left to
> CI` wording, the header and the summary say the full set is left to the task's own `jig verify`. A
> profile that does not declare `scope: [changed]` is not run at all (it would run its full set) and
> holds no cover for that run, so a check it covers runs in its own profile. `JIG_VERIFY_BASE` is the
> merge base with the task's base, for profiles that diff inside a file; it never widens the list.
> `--files` cannot be combined with `--full`, `--changed` or `--base`. It is never a task's
> verification: `jig-verify` runs plain `jig verify`; `jig-implement` uses `--files`. Nothing in
> `task.sh` reads either run, so that line is held by the skills. A profile of the project's own that
> declares `changed` but starts a full set without `jp_full_left_to_ci` still can.

> **Amendment (2026-12-13): a change no check reads passes in one line, under `local` too.** A flag-less
> `jig verify` first plans the change since the task's base twice, narrowed and not, and when every
> check the full plan would start is skipped by the narrowed one, it passes with one line naming the
> paths instead of a full run (`local`) or a narrowed run whose every check skips (`ci`). A profile
> that does not declare `changed` and `explain` cannot prove it and keeps the run as above; `--full`
> and a non-empty `CI` always run. The detail is adr-20261213-verify-passes-a-change-no-check-reads.

> **Amendment (2026-12-16): the shell profile hands its suite the scope.** A narrowed run of the shell profile
> starts `tests/run.sh` with `JIG_VERIFY_SCOPE=changed` and `JIG_VERIFY_FILES` naming a list of the changed paths,
> made for the run and removed after it; `JIG_VERIFY_BASE`, `JIG_VERIFY_FULL_RUN` and `JIG_VERIFY_MAPPED_ALL` stay
> unset, and an unscoped run sets nothing. This restores what 0.51.2's `profiles/shell/verify.sh` gave the suite,
> which the TypeScript module had dropped: an in-process profile's tools got the host's environment, and only the
> `verify.sh` path made the list. Two hops, two rules: the profile hands the scope to the runner, and the runner
> drops it for each test (the consequence above). Under an environment (`run.exec`) nothing is handed on — the
> prefix carries neither the host's environment nor a host path. This repository's runner uses it to run exactly
> the TypeScript test files a narrowed run named (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own,
> amendment of the same day).

> **Amendment (2026-12-26): a test selected by two filters runs once.** The shell profile starts `tests/run.sh` once per
> filter, so `next-ts::` beside `next-ts::test_next_ts_checks_pass` ran the TypeScript suite twice in one `jig verify`. A
> filter whose tests another filter selects too is dropped, in the plan and in the run alike. This is decided on the names
> the filters select, not on their text; filters that share only some tests all stay, and no test is dropped. Where a
> `tests/*.t.sh` may define a test the profile does not read (`eval`, a sourced file, a form of definition it does not know), only a filter that contains another
> filter's text drops it. The same day this repository's own suite stopped bypassing `verify.full_run: ci`
> (adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own, amendment of the same day).
