---
id: rule-verify
type: rule
status: active
summary: "Constraints on running checks: exit codes decide results, the changed-file list is computed once, capabilities are named before they are granted."
domains:
  - verify
topics: []
load: domain
requires: []
paths:
  - "profiles/**"
  - tests/run.sh
  - scripts/lib/profile.sh
  - "next/ts/src/core/verify/**"
reviewed_at: 2027-01-01
---
# Verify rules

The project-wide invariants on capability granting and on "a skip is not a pass" are in
the global `RULES.md` (ADR-0013). What follows binds changes inside this domain.

## Invariants

- A profile is run from the repository root (a module in-process, a project's own `verify.sh` in a subshell), and its exit code is the only
  thing that decides its result — pass, fail, skip or incomplete. `cmdVerify` never inspects
  a profile's output to turn one of those into another; profiles are user-modifiable and their
  prose is not an API. One narrow exception, added for the third state below: when a covered
  profile's own result is already skip, `cmdVerify` reads its printed `<check>: skip (…)`
  lines for the `scope: ...` wording ADR-0013 already asks every scope-aware profile to use, to
  tell "this diff never reached the check" from "the check could not run". This never changes
  which of the four results the profile got — only which of two skip-caused endings the *run*
  reports, and only toward the safer one: a profile that phrases its skip differently is read
  as the cautious default (skip, not narrowing), never the other way
  (verify-knows-a-change-maps-to-no-check).
- Exit code 2 means skip and must stay distinguishable from 0. Collapsing skip into pass
  would let an unrunnable check report success.
- Exit code 3 means **no verdict was produced**: the check started and did not finish, or
  nothing was checked at all. It must stay distinguishable from both 0 and 1. A profile
  killed by a signal (128+N) means the first and needs no profile change to say so.
  `jig verify` exits 3 for either, and the line it prints says which.
- **A run where nothing passed and nothing failed is not a pass, and the three ways that
  happens are told apart.** The bash `cmd_verify` (0.51.2) ended in `[ "$failn" -eq 0 ]`, so a set of pure skips
  answered 0 — success on a project not one line of which had been examined, read as success by
  `jig task ship` and the autopilot. What decides is **whether there was anything to check, and
  whether the change at hand was why it went unchecked**: a profile covering the stack took
  part and its checks all skipped for a reason of its own — a missing tool, a broken
  profile — and there was something to check that was not (refuse, exit 3); only fallback
  profiles took part, so nothing covers the project at all (nothing to install, nothing to
  wait for — do not refuse, and do not say `ok`: say that nothing here checks this project,
  and have `jig task ship` say it again where it has consequences); or a covered profile ran
  and every one of its checks skipped because the diff never reached its scope — the tools are
  fine, this change simply is not theirs (a documentation-only edit beside a `shell` profile,
  say) — which does not refuse either, and says so in its own words rather than borrowing
  either of the other two (verify-knows-a-change-maps-to-no-check). Collapsing any two of the
  three is a defect, and a test that cannot tell them apart does not cover this rule. **The
  profile declares which of the first two it is** — `verifies: nothing`, read only by
  `Profiles.isFallback` — and it is never inferred, least of all from `detect: always`:
  `detect` says when a profile applies, not what it asserts, and a profile that applies
  everywhere and does check something (a secret scanner, a licence-header check) would
  otherwise ship unverified the day its tool went missing. Absence means the profile verifies
  something, which is the cautious default. It cannot be computed from a run — a profile with
  no checks and one whose checks could not run give identical skips and exit 2, and
  `jig task ship` must answer without running anything at all. **The third state is told apart
  from the first by the profile's own printed skip reasons**, not by a declaration: every
  `<check>: skip (…)` line naming a `scope: ...` reason means the run over-narrowed rather than
  found a gap; any skip line that does not is read as the first state, the cautious default.
- **Incomplete outranks fail**, in `cmdVerify`, in `ProfileRun.end`, in the shell profile (`core/verify/profiles/shell.ts`)
  and in `tests/run.sh` alike. A run something was killed in is not evidence, so the failures
  beside it are not evidence either.
- The changed-file list is computed once, in `changedFiles` (`core/verify/scope.ts`) — or, under `--files`,
  taken from the caller in `namedFiles` instead — and shared. Two profiles must never
  disagree about what changed in the same run.
- **A `--files` run never starts a full set and is never a task's verification.** Profiles are
  told `JIG_VERIFY_FULL_RUN=ci` whatever `verify.full_run` says; a profile without
  `scope: [changed]` is skipped with a `scope:` reason and is left out of the run's covers, by
  the same gate in the loop that decides covers and the loop that runs profiles (ADR-0041,
  amendment 2026-11-25).
- The changed-file list includes staged, unstaged and untracked files: a project is
  verified in the state it is in, not the state it was committed in.

## Rules

- A new capability gets a name in `profile.yaml`'s `scope` list and is passed only to
  profiles that name it. Adding a capability that older profiles could observe by default
  would break profiles written before it existed. Two capabilities are declared per check
  instead — `JIG_VERIFY_CHECKS` by the check table's rows (below), and this one: `JIG_VERIFY_COVERED` reaches a profile only for a check it lists under `checks`,
  because what it honours is a named check, not the whole protocol, and the name is what a
  cover is validated against (adr-20261107-a-profile-covers-a-check-of-another).
- **A profile's check table is handed down, and its rows are the declaration.** `jig verify`
  lints the `checks.<role>.<field>` lines of a profile's installed `profile.yaml`, and a table
  with a problem is `RESULT <p>: fail (profile.yaml:<line>: <reason>)` (`PLAN <p>: error (…)`
  under `--explain`) without the profile running: an unknown key is otherwise ignored in
  silence. It writes the rows to a file and hands its path as `JIG_VERIFY_CHECKS` only to a
  profile that has rows; every other profile runs with it unset, so a caller's own value never
  reaches one, and `scope` has no word for it. A profile reads the table through
  `ProfileRun.checkCmd` (`jp_check_cmd` in a project's own `verify.sh`), never `profile.yaml` itself, so a merged table of a later layer changes what
  `jig verify` writes and no profile; a role or field the table lacks fails the check (a PLAN skip
  under `--explain`), never a skip a passing sibling check would hide and never a quiet command
  of the profile's own
  (adr-20261117-a-profile-declares-its-checks-in-a-table).
- **A layer's override never does nothing in silence.** A layer's `checks.<role>.<field>` rows and
  `drop: true` address the nearest profile of its `extends` chain that lists the role; a layer's
  own role shadows a base's role of the same name. `jig verify` lints every layer of the stack
  before any profile runs, and refuses the run (`FAIL <layer>: profile.yaml:<line>: …`) for a role
  no profile of the chain lists, a base with no check table of its own, a `narrowed` the base never
  reads, a non-empty `checks:` on a pure layer, a bad `drop`, a field or a drop over a role a layer
  below already dropped, and two branches over one base touching one role. The merge is `jig verify`'s (`Profiles.merged`, top layer wins field by
  field), and every overridden check is named with its layer (`verify: <base>:<role>: <fields>
  from <layer>`). A dropped check is skipped with `scope: dropped by <layer>`, by `ProfileRun.covered`
  first and `checkCmd` as a safety net, and a cover whose covering role is dropped does not
  hold — unless that dropped role is itself covered by a cover that holds, when the drop has no
  effect and the cover follows the chain to that runner (the suite runs once). A profile whose every check is dropped is named as such (decided from the merged table,
  not the profile's output); the wording changes, the run's exit code does not
  (adr-20261118-a-layer-overrides-its-bases-checks-by-role).
- `jig verify --explain` asks a profile for a plan only when it declares `scope: [..., explain]`.
  A profile in this mode MUST name every check as full, filtered, skipped or conditional;
  a conditional answer MUST name a possible full run. It MUST NOT run a project tool,
  probe its version or change the project. The coordinator MUST NOT take the clone's
  busy record, run an older profile lacking the capability, or read a plan as a check's
  verdict: a plan never makes a check pass. The one decision a pair of plans may make is
  that no check needs to run — the probe of a flag-less run, which passes a change only when
  its narrowed plan skips every check the full plan would start
  (adr-20261213-verify-passes-a-change-no-check-reads). A missing plan is an error, not a successful preview. The existing
  `jp_*` run and verdict functions retain their meanings for installed user profiles.
  Where a profile has separate plan and run branches, a test MUST compare their check
  names and skip decisions on the same inputs, so a changed run branch cannot leave
  a green but blind preview.
- **A run that dies without a failure is not a pass, so it is not claimed as one.** `Killed: 9`
  and `Terminated: 15` reach a waiting process as 128+N, and until they had an outcome of their
  own they were indistinguishable from a failing test. On one night that misreading cost four
  investigations — three attempts and two hours for one author, 24 phantom `verify::` failures
  for one reviewer — and not once was the cause in the code. Exit code 3 means "run it again",
  never "it is broken". What this catches is death **by a signal**; a test starved rather than
  killed still reads as an ordinary failure, and that limit is stated rather than papered over
  (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
- **One test run per clone, and the second one waits.** `jig verify` claims a record every
  worktree of the clone can see (`<clone root>/.ai/runtime/verify/busy/run`, created exclusively by
  `busyClaim` because eight waiters must not wake together;
  adr-20261023-a-claim-is-an-exclusive-create) and waits while another run holds it. One kind of run goes beside it:
  with `verify.test_files_skip_wait` on, a `--files` run that names only test files (`core/verify/test-files.ts`) does not
  wait for a holder of another checkout; it writes `skips: clone` into its step record instead. Commands that change a
  checkout's files ask `core/checkout/verifying.ts`, which knows both, and a run that takes the record waits until no
  marked run is left in its own checkout. A record
  is live only while `kill -0` on its pid succeeds *and* its mtime is within `verify.busy_ttl`;
  `0` switches the mechanism off, and `CI` switches it off by itself, because parallelism there
  is deliberate. While it runs the holder may append `tests:` lines, the tests seen so far, and `first_failed:`, the first that failed (`core/verify/counts.ts`), and the
  shell runner's own record says `by: tests/run.sh`: a reader takes fields by name, and `jig monitor` reads these two
  (adr-20261226-jig-monitor-reads-what-runs-now). Nothing in it may fail `jig verify`: a record that cannot be taken lets the run
  go ahead. The rule this replaces — "avoid simultaneous duplicate full runs" — was obeyed by
  every one of the eight agents that between them produced load average 364; it was written for
  one actor and said nothing about a population.
  When the checks run through a `docker exec … <container>` prefix (`sharedKey` in `core/verify/runenv.ts`: Devilbox,
  or a `run.exec` of that form), the run also claims a record per container in the machine cache,
  `<cache>/jig/verify-env/<key>/busy/run`, by the same mechanics, so two clones sharing one
  container wait for each other. The clone record is always taken first, then the container's;
  `JIG_VERIFY_ENV_HELD` keeps a nested run from waiting for its own. A record carries its holder's ttl, which
  decides its expiry, and a run releases only a record whose pid is its own. Compose, Sail, DDEV and the
  host get no key: their container belongs to one project (amendment 2026-11-25 of
  adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
- **A profile answers `pass` only for a check that could have come out false on this
  project.** A test that is true wherever the profile can run at all is not a check — it is
  an entry in a tally, and a tally entry is indistinguishable from evidence to everything
  downstream. `generic` asserted "is this a git repository", which the project-root check has
  already refused by then; that one entry kept `pass > 0`, and `pass > 0` painted green every
  run in which each real check had skipped. Such a test is a guard: it may fail the run, and
  it may not pass it. `ProfileRun.end` already encodes the rule — exit 2 when no applicable check ran
  — and a profile that predates the library is not exempt from it.
- **A narrowing that selects nothing is not a pass.** A profile that narrows its tests
  confirms every filter selects at least one test before running it; one that selects none
  runs the full set and says why. A runner reports an empty selection as `0 passed`, exit 0,
  and a pass nothing produced is the defect the scope protocol exists to prevent (ADR-0041).
- **A test selected by two filters runs once.** The shell profile starts `tests/run.sh` once per filter, so a filter whose
  tests another filter selects too is dropped (`distinctFilters`, `core/verify/profiles/shell.ts`), in the plan and in the
  run alike. The names decide, not the text; a partial overlap keeps both (ADR-0041, amendment 2026-12-26).
- **A development tool comes from the project's environment, never from a global
  install.** pytest, eslint, PHPUnit and the like are read from `vendor/bin`,
  `node_modules/.bin`, `bundle exec` or the project's virtualenv; only the stack's own
  toolchain (`go`, `cargo`, `composer`, the package manager) is taken from `PATH`. A global
  copy checks the project with another version and without its plugins, and a green verdict
  from it says nothing (adr-20260918-profiles-narrow-per-check-with-project-tools). Missing,
  the check skips and says where it looked.
- **A profile narrows each check on its own terms.** Linters by file; tests only where the
  stack ties a source file to its tests; whole-program analysis (mypy, `typecheck`) never.
  Documentation and `.ai/` reach no check (`ProfileRun.isDoc`).
- **What decides is whether a path could change a check's result, not what extension it has.**
  A stack with its own asset build has three kinds of front-end path, not one. The source is
  read by neither the test runner nor a browser, so it reaches no test. What *defines* the
  build — the package manifest, its lock file, the bundler's configuration — can alter every
  built asset, and a browser test loads the built assets under the same test command, so it
  runs the full set. And two kinds of path look like the first and behave like the second:
  the served directory, which holds what the browser actually loads, and the test suite's own
  files, where a front-end file may be a fixture or a snapshot a test asserts on. Until this
  was written, a Vue component ran a Laravel project's entire back-end suite; "anything that
  is not the stack's own extension needs no test" would have been the wrong cut the other
  way, and both halves have to be asserted for the rule to be covered at all.
- **A profile that falls back to the full set names the path that made it.** `not narrowable`
  was one wording for four situations — a file that defines the build, a file that can affect
  any test, a source no test is named after, and a path the profile cannot map at all — and
  the person reading it could act on none of them. The reason belongs to the profile, because
  only it knows its stack; the shared library only names the path (`ProfileRun.decideCause`), and it
  names none for a path the project's own map widened, since attributing that line to a rule
  of the profile's would be a wrong explanation rather than a missing one.
- **A project's checks are never run on the host by guess.** `jig verify` decides once,
  before any profile, where the project's commands run (`resolveRunEnv`); a sign of a
  container that no detector recognised is a refusal with exit 3, never a host run with a
  warning. Under an environment, a profile without the `environment` capability is not run
  at all. A shipped profile that declares the capability runs every project command through
  `ProfileRun`'s `run`, `version`, `exec`, `have` or `ask` (`jp_run`, `jp_version`, `jp_exec` or `jp_have` in a project's own script): a bare `command -v`, a host's absolute
  path or a shell function would escape the prefix
  (adr-20261001-checks-run-where-the-project-runs). Git is the exception, the other way: a
  question about the checkout goes through `ProfileRun.git()` and is answered on the host, never
  behind the prefix — a task worktree's `.git` names a host path the container does not have. The edit hook is the
  second path that runs a tool behind a prefix (`runBoundedTool`, `core/editcheck`): only a prefix that can start
  nothing, with the tool taken from the project's files or the container's `PATH`, never this machine's
  (adr-20261231-the-edit-hook-checks-in-a-running-container).
- **A script with no test of its own narrows by the functions the diff edited.** The shell
  profile reads `git diff` against `JIG_VERIFY_BASE`, names the functions that changed, looks
  them up by word in the other scripts, follows the functions that mention them to a fixpoint
  (twenty rounds at most), and runs the tests of every script reached, each decided by the
  project map (`JIG_VERIFY_MAPPED_ALL`, parsed by `cmdVerify` for every tracked file) or the
  built-in rules. A global, a `source`, a new or removed function, a new file, an untested
  caller, or a fixpoint that does not settle is ALL: a name that did not exist before has
  callers nobody can list. The proof is by damage (`conventions/detectors.md`): break the
  function and watch the red land in the selected tests.
- **Under `verify.full_run: ci`, a narrowed run never starts a full set.** The key is the
  project's claim that CI runs the full set, and the full set runs there or on `--full`, never
  because a narrowed run decided it needed one (adr-0041, amendment 2026-10-08). Every built-in
  profile, through `ProfileRun`'s `select`, `fullLeftToCi` and `planFull`/
  `planSelect`, never runs it: an ALL beside filters is dropped and the filters run; an ALL
  alone, a filter that selects nothing (the whole check, as before) and a runner that cannot
  narrow leave the check to CI. The
  check's line is `skip (scope: <why>, full set left to CI)`, a scope skip by the rule of #141, and
  `cmdVerify` counts those lines into its own summary line naming `--full`. Without the key
  nothing changes. A project's own runner that narrows by `JIG_VERIFY_FILES` owes the same: this repository's TypeScript
  suite is never run whole by a narrowed run, and a selector that fails or gives no answer fails the test, never reads as
  "nothing to run" (`next/ts/tools/affected-tests.ts`; adr-20261212, amendment 2026-12-26). The shell profile unsets `JIG_VERIFY_FULL_RUN`, `JIG_VERIFY_BASE` and
  `JIG_VERIFY_MAPPED_ALL` before the suite starts, and `tests/run.sh` clears them for every test.
- **A shipped profile knows its stack, never a project.** A files-to-checks rule true for
  one project's layout belongs in that project's `.ai/verify/<profile>.map`. The map is
  parsed by `mapApply` (`core/verify/map.ts`), for `jig verify` and for this repository's `next/ts/tools/affected-tests.ts`;
  CI's `ci-scope.sh` has a reader of its own. A profile reads decisions, never the map file.
- **A check stands down only for a profile that will run it, and the profile below never
  names the one above.** The covering profile declares `covers: [<profile>:<check>]`; the
  covered one names its check by role in `checks` and calls `ProfileRun.covered`, and nothing in it
  knows who covers it. `covers` (`core/verify/covers.ts`) decides once per run: both profiles start (the same
  gates the run applies), the covering one applies to the project (`Profiles.applies`, its
  `detect`), and the covered one names the check — otherwise a warning, and the check runs.
  Covers chain to the profile that finally runs the check, and a circle of covers is
  dropped. A cover names a profile but reaches the role down its `extends` chain, as a layer's
  row does (`covers: [laravel:tests]` covers `php:tests`), so a role that moved down a stack
  never leaves a cover dropped in silence. A covered check's map goes with it: `<lower>.map` is read for that profile after
  its own, and a covering profile that cannot read maps does not take tests whose map would
  be dropped. A pure layer's `.ai/verify/<layer>.map` follows the tests the same way, to the
  profile that owns `tests` in its chain, topmost layer first, before that profile's own map
  (adr-20261118-laravel-builds-on-php). A profile jig placed with neither a `verify.sh`, a TypeScript module (a stock profile's) nor an
  `extends` fails the run rather than skipping: its checks run nowhere, and a base would run them
  its own way. The skip starts `scope:` (`scope: covered by myapp, php:tests`): the check's
  tools are fine and the work is someone else's, so a run where everything else narrowed
  away is not read as a gap in coverage.
- **A test suite run by a narrowed profile must not pass the scope on.** The shell profile hands
  its `tests/run.sh` the scope (`JIG_VERIFY_SCOPE`, `JIG_VERIFY_FILES`; ADR-0041, amendment
  2026-12-16); the runner keeps it from the tests. The one thing this repository's runner hands
  on is the path of that list, as `JIG_TEST_CHANGED_FILES`, which two tests read
  (`next-ts::test_next_ts_named_test_files_pass`, and `next-ts::test_next_ts_checks_pass` to run the test files the
  change reaches; adr-20261212, amendments 2026-12-18 and 2026-12-26) and no profile does. Beside it goes `JIG_TEST_COUNTS`,
  the file the running `jig verify` counts tests in (`JIG_VERIFY_COUNTS` in a profile's environment), which `next-ts` hands to
  `next/ts/tools/test.ts`; that runner drops both names, so no TypeScript test sees them. `tests/run.sh`
  unsets `JIG_VERIFY_SCOPE`, `JIG_VERIFY_FILES`, `JIG_VERIFY_MAPPED`, `JIG_VERIFY_EXPLAIN`, `JIG_VERIFY_COVERED`, `JIG_VERIFY_CHECKS`, `JIG_VERIFY_BUSY_HELD`, `JIG_VERIFY_COUNTS`
  and `CI` for every test:
  a test that runs a profile directly otherwise takes the scope of the run that started the
  suite.
- **This repository's `tests/run.sh` takes the clone's run record as well, and that is local
  to it.** The framework promises the record through `jig verify` only; a project's own runner
  is outside the contract. Here it is inside, because the review skills ask for targeted runs
  by test name and `jig verify` cannot express one — it narrows by changed file — so the raw
  runner is the ordinary way to run a targeted set rather than an edit-time convenience. It
  takes no record in a tree that is not a jig project, and none when it inherits
  `JIG_VERIFY_BUSY_HELD` from the `jig verify` that started it, which answers for the record whether it holds it or
  went beside its holder. Started by hand it does not read marks
  (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
- **The raw test runner is not the evidence path.** `tests/run.sh` reads no configuration:
  it does not know `verify.full_run`, never consults `.ai/verify/<profile>.map`, and prints
  no mode header — so its output cannot be the narrowed-mode evidence a task is closed on.
  It is the tool for running a named filter during an edit; the run that counts goes through
  `cmdVerify`.
- **A repeated full run is not additional evidence.** A suite that passed proves, run again,
  that it still passes. What has actually got through this suite was invisible to that: nine
  `worktree-bootstrap` tests passed against the wrong fixtures, and `section.sh` had no test
  at all on Windows, which turned `main` red. The first was caught by reading the fixtures,
  the second by writing the test that was missing — neither by a second run. This is why the
  full set is run where it is cheap and parallel, in CI, and why a local repeat of it is a
  cost with no yield: it competes for the machine with the CI pass holding the merge and
  returns a confidence it did not produce.
- `detect` globs live in `profile.yaml` and nowhere else. No command re-derives the
  mapping from root manifest to stack.
- A profile prints one line per check it ran, because a profile runs
  several and a single profile-level result hides which of them fired.
- **A check that depends on an external tool names that tool's version in its verdict,
  and never refuses because of it.** Linters disagree with themselves across releases —
  shellcheck reports SC2015 in 0.10.0 and not in 0.11.0 — so the same tree honestly
  passes on one machine and fails on another. That is a fact to make legible, not a
  failure to suppress: without the version in the line, "green here, red there" has no
  visible cause. Refusing an unexpected version is the opposite mistake; it fails the
  gate for shipping an ordinary distribution rather than for anything about the code,
  and the tool is optional in the first place
  (adr-20261126-jig-1-0-is-rewritten-off-bash-and-the-pilot-picks-the-language).
- **A test decides its own environment; it never inherits one.** A check that needs a
  tool supplies it as a stub on `PATH`; a check that needs a tool *gone* builds a `PATH`
  from an explicit tool list. The suite gave three different verdicts for one commit —
  564/564 on the maintainer's Mac, 542/548 on a macOS runner, 545/548 on Linux — entirely
  because tests read the machine instead of stating what they needed.
- **A version probe must never be able to fail the thing it annotates.** Under `set -e`
  with `pipefail`, `x=$(tool --version | sed ...)` takes the pipeline's status, so a tool
  that is installed but cannot answer `--version` aborts the profile before it prints
  anything — for that check and every check after it. Guard the assignment and fall back
  to `unknown`.
