---
id: domain-verify
type: domain
status: active
summary: The profile contract, profile activation and detection, and the scope protocol for narrowed checks.
domains:
  - verify
topics: []
load: domain
paths:
  - "profiles/**"
  - schemas/verify-map.md
  - ".ai/verify/**"
  - scripts/lib/profile.sh
  - schemas/profile.md
reviewed_at: 2026-12-13
---
# Verify

How a project's own checks are described, selected and run, and how a check reports what
it actually did.

## Responsibility

- The profile contract: `profile.yaml` (`name`, `description`, `detect`, `requires`,
  `extends`, `scope`, `covers`, `checks`, the check table `checks.<role>.<field>`) and a profile's run — a stock profile is a TypeScript module, a project's own is a `verify.sh` — with its four exit codes: 0 pass, 1 fail, **2 skip**,
  **3 incomplete**: a check that started and did not finish, which is neither a pass nor a
  fail and means run it again. A profile killed by a signal (128+N) says the same without
  knowing it. `jig verify` itself exits 3 for a run that produced no verdict at all — one
  where nothing passed and nothing failed
  (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
- Which profiles are active: explicit activation in `.ai/config.yaml`, and detection from
  root manifests (`Profiles.detect`), which a first `jig init` turns into activation
  (adr-20260918-init-activates-detected-profiles). Detection skips dependency directories
  and `.ai/`. What the active set reaches is decided in one place, the stack below; `jig doctor` and `jig status` name an installed profile it does not reach, since such a profile never runs.
- Which profiles run: the stack, `profiles:` closed over `extends` (`Profiles.stack`, the one
  resolver; a layer before its base). A stack that does not resolve (a missing base, a cycle,
  a project profile under a stock name) is refused before any profile runs; a layer with no
  `verify.sh` and no module is not run and says its checks run in its bases
  (adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack).
- The profile library (`ProfileRun`; `scripts/lib/profile.sh` stays for a project's own `verify.sh`) and the shipped profiles — twelve modules and the `laravel` layer over `php`: where each
  finds its tools and how it narrows each check
  (adr-20260918-profiles-narrow-per-check-with-project-tools).
- The scope protocol: computing the changed-file list once and handing it to profiles
  that declared they understand it, via `JIG_VERIFY_SCOPE` and `JIG_VERIFY_FILES`
  (ADR-0013).
- The CI-backed mode (ADR-0041): with `verify.full_run: ci` a flag-less run narrows to what
  changed since the merge base with the current task's base (`taskBase`, ADR-0039;
  `git.base_branch` without a task), and `--full` or a non-empty `CI`
  restore the full set. The mode and its reason are printed in a header line. A narrowed run
  under `ci` never starts a check's full set: profiles run what they can name and print
  `full set left to CI`, and the summary counts those checks (adr-0041, amendment 2026-10-08).
- The run the caller names (ADR-0041, amendment 2026-11-25): `--files <list>|-` replaces the
  changed-file list with the named paths (`namedFiles`), tells every profile `ci`, skips
  a profile that cannot narrow, and takes `JIG_VERIFY_BASE` from `taskMergeBase`, the
  one resolver of the task's merge base it shares with the `ci` mode. It is the implement
  stage's tool; plain `jig verify` stays the verify stage's evidence.
- The pass of a change no check reads (adr-20261213-verify-passes-a-change-no-check-reads,
  `inert.ts` and `inertLine` in `verify.ts`): before a plain run, under `local` and `ci` alike, the
  profiles plan the change since the task's base twice, narrowed and not; when the narrowed plan
  skips every check the full plan would start, the run prints one line naming the paths and starts
  nothing. A profile without `changed` and `explain`, `.ai/config.yaml`, `.ai/profiles/`,
  `.ai/verify/`, no base or no change keep the run as it was.
- The project map `.ai/verify/<profile>.map` (`schemas/verify-map.md`): parsed and validated
  here, handed as `JIG_VERIFY_MAPPED` to profiles declaring `scope: [changed, map]`.
- Where the project's checks run (adr-20261001-checks-run-where-the-project-runs):
  `resolveRunEnv` decides once per run — `run.exec`, the detectors (Sail, DDEV,
  Lando, devcontainer, docker compose, Devilbox, Herd), the signs that refuse, the readiness
  probe — and the prefix reaches profiles declaring `scope: [..., environment]` as
  `JIG_RUN_EXEC`. A host runtime not first on `PATH` (Herd, or `run.path`) is a directory
  `cmdVerify` puts first on `PATH` for every profile, not a prefix.
- The host runtime check (`hostRuntimeReport`): when the checks run on the host,
  `jig doctor` and `jig verify --explain` compare the host's php, node and python with what
  the project asks for (`composer.json` `require.php`, `package.json` `engines.node`,
  `.python-version`). Common constraint forms are judged; any other is "could not compare",
  never an ok. `hostVersion` is the one place that names which binary the host runs.
- Honest reporting: a narrowed run says what it narrowed to, and an ignored scope is
  printed rather than dropped.
- Which covers hold in a run: a profile's `covers: [<profile>:<check>]` against the covered
  profile's `checks`, among the profiles the run starts and where the covering profile
  applies (`covers`). The covered profile gets `JIG_VERIFY_COVERED` and prints the
  skip with `ProfileRun.covered`; the covered profile's map goes with its tests to the covering one.
  A cover reaches its role down the named profile's `extends` chain (`covers: [laravel:tests]`
  covers `php:tests`). Stock `laravel` is a pure layer over `php` that overrides `php:tests`
  with `php artisan test`, so a Laravel project runs its suite once, and a pure layer's
  `.ai/verify/<layer>.map` follows the tests to the profile that runs them
  (adr-20261118-laravel-builds-on-php).
- The check table: `Profiles.checkTable` lints a profile's `checks.<role>.<field>` lines
  before it runs (a bad table fails the profile), `Profiles.checkRows` turns them into rows,
  and the rows reach a profile that has them as `JIG_VERIFY_CHECKS`, read by `ProfileRun.checkCmd`.
- Layer overrides: a layer's `checks.<role>.<field>` rows (and `drop: true`) address the nearest
  profile of its `extends` chain that lists the role. `Profiles.checkLayers` lints every layer
  of the stack before anything runs (a bad layer table refuses the run),
  `Profiles.merged` overlays the layers' fields on the base's own rows, top layer winning,
  and is the one producer of `JIG_VERIFY_CHECKS`. `jig verify` prints
  `verify: <base>:<role>: <fields> from <layer>`; a dropped check is skipped by `ProfileRun.covered` as
  `scope: dropped by <layer>` (adr-20261118-a-layer-overrides-its-bases-checks-by-role).

## Boundaries

Outside: what any individual check *does*. The shell profile running shellcheck
is content, not framework. Outside: installing profiles into a project — that is domain
`install`, which owns `Profiles.sourceDir` and the upgrade decision table; this domain
owns `Profiles.installedDir` and the contract the installed files must satisfy.

One property of profile content is still a rule for any profile that walks the tree:
inside git, take the file list from git (`git ls-files -co --exclude-standard`, skipping
paths no longer on disk), not from the filesystem. Agent runtimes nest whole worktrees
inside the repository, and git lists such a tree as one directory entry instead of a second
copy of the project.

`Profiles` sits on that seam and is claimed here because its subject is the profile
contract. A change to how profiles are *copied* still belongs to `install`.

## Entry points

All under `next/ts/src/core/verify/` unless said otherwise; the names that bash had are in tag v0.51.2.

- `verify.ts` — `cmdVerify`; `scope.ts` — `changedFiles`, `namedFiles`, `taskMergeBase`; `map.ts` — `mapCheck`,
  `mapApply`; `covers.ts` — `covers`, `profileMaps` (the one place that orders a profile's maps: its pure layers'
  first, then its own), `overrideLines`.
- `profiles.ts` — the `Profiles` class: `checkTable`, `checkRows` (the check table), `checkLayers`, `overrides`,
  `merged` (layer overrides), `layerMaps` (a pure layer's map follows the tests), and `active`, `stack`, `detect`,
  `isFallback`, `supports`, `applies`, `checkRequires`; `hasModule` says whether a stock profile is a module.
- `profile-lib.ts` — `ProfileRun`, the library a module writes its profile on: `covered`, `checkCmd`, `changed`,
  `changedAny`, `decide`, `pathMatches`, `isDoc`, `firstMissing`, `files`, `git` (on the host, whatever the environment), `version`, `run`, `exec`, `have`, `skip`,
  `end`; under `verify.full_run: ci`, `select`, `fullLeftToCi`, `planFull`, `planSelect`. `scripts/lib/profile.sh`
  (`jp_begin`, `jp_covered`, `jp_check_cmd`, …) is the same library for a project's own `verify.sh`.
- `profile-run.ts` — how a profile runs: a stock profile's module, or a project's own `verify.sh` through the
  compatibility path (`runCompat`, `moduleStandsIn`).
- `runenv.ts` — `resolveRunEnv`, `sharedKey`; `hostruntime.ts` — `hostRuntimeReport`, `hrSatisfies`.
- `profiles/python.ts` — the reference profile on the library; each profile's header comment states where its tools
  come from and how it narrows.
- `profiles/shell.ts` — the reference for what a shipped profile may know about a project (nothing beyond its stack's
  conventions).
- `profiles/<stack>/profile.yaml` — the one place the mapping "root manifest → stack" is
  written down; its keys are described in `schemas/profile.md`.
