# Contributing to Jig

This repository is the framework and also uses it: Jig is developed with Jig. Read
[AGENTS.md](AGENTS.md) — the instructions every agent here follows — and the durable knowledge it
points to before changing framework behaviour:

- [`.ai/knowledge/GLOSSARY.md`](.ai/knowledge/GLOSSARY.md) — canonical terms;
- [`.ai/knowledge/RULES.md`](.ai/knowledge/RULES.md) — invariants that must not be violated;
- [`.ai/knowledge/adr/`](.ai/knowledge/adr/) — accepted decisions; propose a new ADR rather than
  silently contradicting one.

User documentation is the [site](https://jig.fapost.in); its sources are in [`docs/`](docs/).

## Working rules

- `main` accepts changes only through pull requests.
- Work starts with the `jig-task` skill, which classifies it by risk and names the route. Task notes
  live in `.ai/workspace/tasks/<id>/`, which is ignored; lasting intent goes to `.ai/knowledge/`.
- A decision that changes architecture, distribution, lifecycle semantics or the safety of a
  destructive operation gets an ADR, named `YYYYMMDD-<slug>.md`, created with
  `jig knowledge new adr <slug>`.
- Jig is TypeScript (`next/ts`) and needs Node 24.15 or later (25.7 on the 25 line;
  adr-20261217-jig-needs-node-24-15); the bash Jig is deleted (adr-20261211-the-bash-jig-is-deleted).
  The shell that stays — the launcher's shell part, the runtime hooks, the installers, the CI scripts, the test runner
  and the three files left in `scripts/lib` — is POSIX sh / bash 3.2 with no dependency but Git. The port is tested under `next/ts/test/`; the installer, the CI scripts, the runner and the
  hooks' shell scenes under `tests/`. Skills stay short; mechanics go to scripts (ADR-0001).
- Everything that leaves the machine — code, comments, knowledge, skills, documentation, commit
  messages — is written in English.

## Setting up to develop Jig

A copy-mode project takes framework files only from a release (a checkout at its `v<version>` tag);
from anything else `jig init` and `jig upgrade` refuse with `unreleased-source`, unless given
`--unreleased` (ADR `20261106-copy-mode-projects-take-released-code-only`). So keep two Jigs apart:

1. **The global Jig stays on a release.** `~/.local/share/jig` is installed with `install.sh` and no
   `--ref`, updated only with `jig self-update`, and never touched with `git checkout` or `git pull`.
   Check it with `git -C ~/.local/share/jig status -sb`; a release shows `## HEAD (no branch)` and
   nothing under it. If it sits on a branch, return it: `git -C ~/.local/share/jig checkout
   v<version>`. A file edited or added there makes it unreleased too, as on a branch.
2. **Develop in a clone of its own**, for example `~/src/jig`. It installs itself in link mode, and
   in it you call `.ai/scripts/jig`, not `jig` ([below](#which-jig-you-are-running)).
3. **Ordinary projects take releases only.** To try unreleased Jig on a real project, use a throwaway
   branch or clone of that project and run `jig upgrade --from ~/src/jig --unreleased`. The manifest
   then says `jig.version: X.Y.Z+<sha>`; never commit that into the project's main line.

## Link mode

A normal project copies Jig in, so the whole team shares a committed version. This repository
installs itself in **link mode** (`jig init --link`): scripts, profiles, templates and skills are
symlinks into the checkout, so a change takes effect immediately. On Windows, link mode needs
Developer Mode for real symbolic links.

Adding or renaming anything framework-owned — a skill, a profile, a template — is not finished until
`jig upgrade` has placed it: until then a new skill exists in `skills/` but not in `.claude/skills/`
or `.codex/skills/`. `jig verify` refuses to run while anything is pending.

### Which `jig` you are running

There are two, and they are never the same files:

- **`.ai/scripts/jig`** — this checkout's own. The link is committed (Git stores it as a symlink,
  not a copy) and it is relative, `.ai/scripts -> ../scripts`, so every `git worktree` resolves it
  inside itself. A worktree therefore runs **its own branch's** scripts, which is what makes it safe
  to develop a command and test it in the same working copy.
- **`jig` on `PATH`** — the release. `install.sh` clones it into `~/.local/share/jig` and links
  `~/.local/bin/jig` to it, so `which jig` answers with the link. Either way it resolves its own
  location and runs the code sitting next to it, and it never redirects a call into a
  project's `.ai/scripts`. Run it in this repository and you are testing the release against your
  branch's files — occasionally what you want, and never what you meant while debugging a change.

Either one runs the TypeScript port: `scripts/jig` runs it from `jig.mjs` beside it, or from `next/ts/src` once
`next/ts/node_modules` is installed (`cd next/ts && npm ci --ignore-scripts`; the `next-ts` tests do it too). A
task worktree gets them from this repository's `worktree.setup`; a checkout made any other way has none, and until
you install them its `.ai/scripts/jig` stops with an error that names that command. `jig doctor` says whether the
bundle or the sources ran. The release carries
the bundle as `scripts/jig.mjs` on a commit of its own (the `release` job); never put one in your checkout's
`scripts/`: git ignores it there, and the launcher would run it in place of your sources.

So in this repository, call `.ai/scripts/jig`. That is why the skills spell the path out wherever
they hand over a command to run, rather than the shorter `jig`. Prose that merely names a command —
in `AGENTS.md`, or in a skill's explanation — says `jig task set …` and means the same executable.

If typing the path grates, a wrapper in `~/.zshrc` (or `~/.bashrc`) picks the project's copy when
there is one and the release otherwise. It is a personal convenience, not something Jig installs or
expects:

```bash
jig() {
  local dir=$PWD
  while [ -n "$dir" ]; do
    if [ -x "$dir/.ai/scripts/jig" ]; then
      "$dir/.ai/scripts/jig" "$@"
      return
    fi
    dir=${dir%/*}
  done
  command jig "$@"
}
```

`command jig` then still reaches the release, which is how you ask for it deliberately.

### `jig upgrade` and which source it copies from

`jig upgrade` needs a framework checkout to install from, and the two executables find one
differently. The release on `PATH` brings its own: `~/.local/bin/jig` is a symlink and gets resolved,
so it lands in `~/.local/share/jig`. A project's `.ai/scripts/jig` cannot do that — the path it
resolves to stays `<project>/.ai/scripts`, whose parent is not a framework checkout — so it falls
back to the source recorded in `.ai/manifest`.

- **Here, your own `.ai/scripts/jig upgrade`.** This repository's manifest records `jig.source: .`,
  itself, so the upgrade refreshes the links from the checkout you are working in. That is what you
  want, and the release on `PATH` would not do it.
- **In an ordinary project, either, with one catch.** The manifest names the checkout whoever
  installed it used. When that path still exists, `jig self-update` moves it to the new release and
  the project's own `.ai/scripts/jig upgrade` picks it up from there. When it does not — a
  teammate's clone, a checkout since moved — the local one stops with `cannot determine the
  framework source root`. `command jig upgrade` gets you out of that, because it brings its own
  source and records it on the way.

Calling the wrong one is not destructive. In link mode every framework path is a symlink the release
did not create, so it meets `keep-conflict` on all of them, places nothing, leaves `.ai/manifest`
untouched — and ends by saying exactly that:

```text
jig upgrade: 0 placed, 0 kept, 27 conflict(s); manifest unchanged
nothing was placed from /home/you/.local/share/jig, so this project stays installed from /home/you/src/jig
hint: to install it from that checkout instead, run `jig init --link --from /home/you/.local/share/jig`
```

That hint is the real way to move a project to another checkout: choosing where a project's framework
comes from is an install decision, and `upgrade` only carries an existing install forward. An upgrade
that places files from a new source records it; one that placed nothing changes nothing — not the
files and not the manifest. So a project whose recorded checkout has gone keeps pointing at it
whenever there was nothing to place: because its files already match the new source, or because they
are symlinks the upgrade did not create. Then `jig init --from <dir>` (with `--link`, in link mode)
is the way out, and the command prints that line itself.

## Tests

This repository sets `verify.full_run: ci`: a plain `jig verify` checks what changed, through
[`.ai/verify/shell.map`](.ai/verify/shell.map), and CI runs the full set on every pull request. So
`jig verify` is what you run to check a change, and a name filter is how you rerun one file while you
work on it. Keep the unfiltered set for the moment you mean to run everything: it takes 5–6 minutes
on an idle machine, and the machine is shared — eight agents that each started it at once turned
those six minutes into forty, and blocked two reviews for the best part of an hour.

```bash
.ai/scripts/jig verify             # what this change touched — start here
bash tests/run.sh knowledge::      # one file's tests
bash tests/run.sh knowledge::test_reject   # a filter that matches no test exits 1
.ai/scripts/jig knowledge check
bash tests/run.sh                  # everything, in parallel — CI's job
```

On your machine a run takes a quarter of the cores (two tests at a time on eight), so that you can go on working: a test keeps
more than one core busy through the git and Jig processes it starts. `JIG_TEST_JOBS=<n>` sets another width, `1` runs the tests
one at a time, and `npm test` and `node tools/test.ts` below read the same variable. In CI there is one test per core.

Several filters run their union (`tests/run.sh json:: writes::`). `JIG_TEST_SHARD=2/3` runs the second of three shares, so a
slow platform can split the suite across machines: every third test starting with the second, or,
with `JIG_TEST_DURATIONS=<report>`, shares balanced by measured duration. `JIG_TEST_REPORT=<file>`
writes each test's exit code, seconds and name, the form `JIG_TEST_DURATIONS` reads.
`JIG_TEST_SKIP=file::test,...` reports the named tests as skipped; an entry `file::` skips the whole file. `tests/install.t.ps1` runs only on
Windows CI.

`JIG_TEST_TIMEOUT=<seconds>` is the longest one test may run (default 3600, in CI 1800; `0` turns the limit off; it is a whole number
of at most eight digits, anything else exits 2). The longest test in the CI reports takes about 90 seconds, and the TypeScript suite's one test (`next-ts::test_next_ts_checks_pass`, which CI skips) took 19 minutes on an 8-core Mac at one file per core and takes longer at a quarter of them, so a test over the limit is hung. The
runner then prints `TIMEOUT <file::test> (running for N s, …)` at once, writes the test's process tree (`ps -ef`) into its log,
stops the test and what it started (TERM, then KILL), and counts the test as **failed**: `FAIL`, exit 1, never "not
completed", because a hang can be a bug and "run it again" would hide it. One watchdog process serves the whole run, in
both modes (`JIG_TEST_JOBS=1` too). The scenes in `tests/runner.t.sh` that prove the stop of the whole tree run on every platform, Git Bash included
(main's Windows shares); the test's own process is the one that is always stopped. Ctrl-C stops the tree of every running test too.

### The TypeScript suite

Jig's own tests are under `next/ts/test` and run by Node; the shell tests under `tests/` are what still ships as shell —
the installers, the CI scripts, the test runner, the hooks' scenes and the three files left in `scripts/lib`
(adr-20261212-ci-runs-the-typescript-suite-in-a-job-of-its-own). In `next/ts`, after `npm ci --ignore-scripts`:

```bash
node tools/test.ts test/queue-read.test.ts      # one file (or several, or a glob)
node tools/test.ts --shard 2/5                  # one share of the suite, as a CI share runs it
npm test                                        # the whole suite
npm run test:rollback                           # 0.51.2 reads what this code wrote (needs the v0.51.2 tag)
npm run check                                   # all of it, with the type check, schemas, bundle, dependency rules
```

`tools/test.ts` runs them in the environment `tests/run.sh` gives a test (a HOME of its own, no system git config, a
fixed identity, nothing a test must not inherit), so a run here sees what a CI share sees. On a Mac whose `git` is Apple's
`/usr/bin/git`, both runners put the git behind that shim first on the tests' `PATH`: the shim looks it up at every start, which
made more than a quarter of a test run's processor time. `--durations <file>` writes how
long each file took; `test/durations.tsv`, a table of those numbers from a Windows run, deals a share's files by time, so
the shares end together. A file the table does not know costs its mean: refresh the table from the `ts-durations-*`
artifacts of a CI run when shares drift apart. `next-ts::test_next_ts_checks_pass` runs `npm run check` for an
unscoped local `jig verify`; CI runs the same in shares of its own jobs (`ts`, `ts-checks`, `rollback`) and skips that test.
`jig verify --files next/ts/test/<x>.test.ts` runs `next-ts::test_next_ts_named_test_files_pass` instead: the
type check and the named test files alone, in seconds. A source or helper under `next/ts/src` or `next/ts/test` pulls the
`next-ts::` group, and there `test_next_ts_checks_pass` runs, besides the type check, the schema drift, the architecture,
the bundle and the dependency rules, only the test files that reach the changed files by import, or by a path written in the
test, as a helper started as a process of its own is (`next/ts/tools/affected-tests.ts`, which does not walk through the CLI
dispatcher, so a test that drives Jig through `jig <command>` is left to CI). A generated schema `next/ts/schemas/*.json` runs
the tests that reach its generator `tools/gen-schemas.ts`. A file the import graph cannot see — a page, a template, a profile,
a fixture, a table, `package.json` — runs the tests that build its path. When over half of the suite is reached, only the
changed test files and the tests that import or read a changed file directly run. A narrowed run never runs the whole suite:
it prints
`left to CI: <path>: <why>` for a path it cannot place, and CI's `ts` job runs the whole suite on the pull request, so a
regression only an unselected test sees shows up there. `jig verify --full` runs `npm run check` here. CI skips the
named-files test for the same reason.
A pull request that is not a release runs `ts` on Linux alone, and the OS adapters' tests (`npm run test:os`, the
`os-adapters` job) on Linux, and on macOS and Windows too when it changes the OS layer: `src/core/os/`, `test/os/`,
`test/architecture.test.ts`, `package.json`, `package-lock.json`, the `os-adapters` job of `ci.yml`, or
`.github/scripts/ci-os-adapters.sh`.
It also runs, on macOS and Windows, the test files it adds or changes (`next/ts/test/**/*.test.ts` in its own diff, no more:
a change to a source they merely reach does not count), in the `ts-other-os` job (`.github/scripts/ci-ts-other-os.sh`), so a
test that fails on one OS only fails on the pull request and not on `main` after the merge.
A push to `main` leaves macOS to the nightly run, unless its version has no release tag yet, a `red-main` issue is open or the
last green nightly run is 36 hours old. When GitHub is short of macOS runners for days, `CI_MACOS_PAUSED=1` in
`.github/scripts/ci-macos.sh` takes the macOS jobs out of a pull request that is not a release too; the task that writes a
release's notes sets it back to 0 once the nightly run has been green on its first attempt five days in a row
([why](.ai/knowledge/adr/20261226-ordinary-runs-ask-for-no-macos-runner.md)). A release pull request, a push to an epic branch, the nightly run and a manual dispatch run both on all
three (`.github/scripts/ci-ts-matrix.sh`, `.github/scripts/ci-os-adapters.sh`). Code that behaves differently by OS
belongs in `src/core/os/`, where those tests reach it on every OS before the merge.

A test in `next/ts` is written in one of three test layers: on data; on the core with real git, through `coreCtx` and
`repoOnce` of `next/ts/test/kit.ts`; or, only in `next/ts/test/scenario/` and at most two tests to a command's file, through
the whole CLI. The files of the old kind are listed in `next/ts/test/ratchet.tsv`, which only shrinks, and each file has a
time budget. The rules and the reasons: [`.ai/knowledge/conventions/test-layers.md`](.ai/knowledge/conventions/test-layers.md).

### PowerShell without a Windows machine

`install.ps1` and `tests/install.t.ps1` can be parsed, and the installer's functions loaded, in a
PowerShell container on any machine, so a syntax error is caught here rather than by a Windows CI
round. What a green run there proves is narrow, and all three limits are permanent, not a gap
waiting to be closed:

- **pwsh 7, not Windows PowerShell 5.1.** The image reports `7.5.0`. On Windows the installer is
  invoked by 5.1 — `Invoke-JigInstaller` in `tests/install.t.ps1` runs
  `$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe`, and `smoke-windows` runs the test
  file itself with `shell: powershell`.
- **Linux, not Windows.** `$PSVersionTable.Platform` is `Unix`: no `$env:USERPROFILE`, no `C:\`
  drive roots, no 8.3 short names, no hidden attribute on `.git`. The installer's refusals are
  almost entirely Windows path semantics, so the container does not exercise them at all.
- **No git in the image.** `Get-Command git` finds nothing, so every branch that asks git goes
  unexecuted rather than passing.

So the container closes syntax and pure functions that touch neither git nor a Windows path;
end-to-end scenarios stay with the `smoke-windows` job. Pull the image first if it is not on the
machine — `docker pull mcr.microsoft.com/powershell:7.5-azurelinux-3.0-arm64`, 344 MB, and the tag
ends in the host architecture.

```bash
docker run --rm -v "$PWD:/w" -w /w mcr.microsoft.com/powershell:7.5-azurelinux-3.0-arm64 \
  pwsh -NoProfile -Command '
    foreach ($f in "install.ps1", "tests/install.t.ps1") {
      $errs = $null
      [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$null, [ref]$errs)
      if ($errs) {
        "$f : $($errs.Count) parse error(s)"; $errs | ForEach-Object { $_.ToString() }; exit 1
      }
      "$f : parses clean"
    }
    $env:JIG_INSTALL_NO_MAIN = "1"
    . ./install.ps1
    "functions loaded: " + (Get-Command -CommandType Function -Name *-Jig* | Measure-Object).Count
  '
```

Run from the repository root, it prints:

```
install.ps1 : parses clean
tests/install.t.ps1 : parses clean
functions loaded: 25
```

The count moves as the installer gains functions; what it answers is whether dot-sourcing reached
the end, so read it as non-zero with no error above it rather than as a number to match. A file that
does not parse is named with its line and column, and the run stops there with exit status 1, so the
command can also be chained ahead of a commit.

Run `shellcheck` on every changed shell file, tests included; CI runs an older ShellCheck that can
flag what a newer local one lets through.

Documentation changes: in `docs/`, run `npx mint broken-links` and `npx mint validate` (Node is a
maintainer tool here, not a dependency of Jig).

### The one required check

The branch rules on `main` and `epic/**` require **`ci-ok`** and nothing else. It is a job that
needs every other one, runs with `always()`, and fails when a job failed, was cancelled, or was
skipped although `scope` and the event required it to run (`.github/scripts/ci-ok.sh`) — so the
merge button stays off while the suite runs, and a skipped job counts only when `scope` decided it.

Do not require a matrix job by name. `test` is named `${{ matrix.os }} ${{ matrix.shard }} (<suite>)`; when
`scope` skips it the expression is never expanded, and GitHub reports one skipped check named after
the expression instead of `ubuntu-latest 1/2` and the rest. A rule naming those waits for a status
nobody will send, and the pull request cannot be merged although its CI is green. `test-windows`
(`windows-latest (Git Bash) ${{ matrix.shard }} (<suite>)`) behaves the same way. A new job therefore joins
`ci-ok`'s `needs` rather than the rule. It is also why the number of shares on any platform can be
changed without touching the branch rules: the share count is in the job names, and `ci-ok`'s name
never moves. The count now changes from run to run: `scope` sizes each platform by the work the run
selected (`.github/scripts/ci-matrix.sh`).

### What a pull request tests

A pull request runs the tests its change reaches — the same answer a local `jig verify` acts on, from
`.ai/verify/shell.map` and the shell profile — and the whole suite only where the profile cannot name
them, for a change to `.github/`, `tests/run.sh`, `tests/lib/` or `JIG_VERSION`, and nightly
(adr-20261110-a-pull-request-runs-the-tests-its-change-reaches). The `scope` job's log says which
(`scope: selected (…; tests: …)`). A test the nightly run is the first to fail is one a change
skipped: the `red-main` issue names it, and the fix is usually a line in `shell.map`.

One job stands outside `ci-ok`'s `needs`: `red-main`, which runs after it on main's pushes and
nightly runs and decides nothing about a merge. While main is red it keeps one open issue labelled
`red-main` — opened by the first red run, commented on by each further one, closed by the next
green run of the whole suite on every platform (`.github/scripts/red-main.sh`). GitHub's notification of that issue is how a red
main reaches the maintainer; watch the repository to receive it.

### Routing evals

A runtime picks a skill by its `description:`, so the descriptions have tests of their own.
`tests/routing/<skill>.cases` holds prompts the skill must win (`+ <prompt>`) and prompts it must not
(`- <prompt>`, usually a neighbour's); `tests/routing.sh` scores every prompt against every
description and prints one `ok`/`FAIL` line per case with the scores that decided it:

```bash
bash tests/routing.sh              # the report
bash tests/run.sh routing::        # as part of the suite, which is how CI runs it
```

A prompt is won by the one skill whose description shares the most words with it, each word
weighted by how few descriptions use it, with a phrase the description quotes (`"review"`) counting
once more. It is word overlap, not a model: no key, no network, the same answer everywhere.

- A new skill needs a case file with at least one `+` and one `-` line, or the check fails.
- A changed description runs these tests locally and in CI (`.ai/verify/shell.map` routes
  `skills/*/SKILL.md` to `routing::`). When it loses a case, reword the description before the case;
  change the case only when the prompt was ambiguous in the first place.
- Write most prompts as a user would ask them rather than copying the description's quoted phrases:
  a case that only repeats the description proves little.

## Releases

The pull request that raises the version also writes the release's entry in
[`docs/changelog.mdx`](docs/changelog.mdx) — a `## <version>` section that says what
matters about each user-visible change — a new capability, a fix, a change someone has to act on —
and only that: a line or two is the guide against bloat, not a limit, and the detail stays on the
page the entry links. It is the only moment anyone knows what the version contains, so CI asks for
it: the `changelog` job refuses a pull request whose `JIG_VERSION` has no tag yet and no section on
that page. How the section reads — its Upgrade, What's new and Fixed blocks, the shape of an item
and the callouts — is in
[`skills/jig-release/references/release-notes.md`](skills/jig-release/references/release-notes.md).

The changelog is not the only page a release changes. The same pull request revises
[`docs/known-issues.mdx`](docs/known-issues.mdx) and [`docs/roadmap.mdx`](docs/roadmap.mdx): an
entry the release fixes is removed, one it only narrows is rewritten, a fault the release introduced
or uncovered is added, and the roadmap says what is done and what comes next. Then it walks the
other pages under `docs/`: a page that describes behaviour the release changed is corrected, and a
capability the release added gets a place where a user will look for it — a line removed is as
welcome as a line added.

Raise the version in `scripts/VERSION`, and the `JIG_VERSION` line `scripts/lib/version.sh` repeats it
in for Jig 0.51.2, which reads a newer source's version there (CI refuses the two apart), only in the release's notes task — the last pull
request, cut from the freshest `main` — together with its changelog entry. Feature work, an epic's
final pull request included, never raises it. The notes task records the commit of `main` its notes
describe (`jig task set <id> notes_through <sha>`), and `jig task ship` and the `changelog` job refuse
it while `main` has commits after that one (adr-20261112-release-notes-name-the-commit-they-describe). The version is
`major.minor.patch` without leading zeros — patch for a fix, minor for a new capability, major for a
change that breaks commands, the `.ai/` layout, `init`/`upgrade` or the installer (before `1.0.0`,
such a change raises minor). After the merge, CI runs the tests and tags `v<JIG_VERSION>` itself; a
merge that leaves the version alone creates nothing, and a version lower than the latest release
fails the job. Nobody tags by hand (ADR-0034).

This repository installs Jig from itself (`.ai/manifest`: `jig.source: .`, link mode), so the same
pull request runs `jig upgrade` after raising the version: `.ai/manifest` then records the release
the moment it exists, and no pull request after it exists only to record it. The `changelog` job
refuses a release whose manifest records another version.

A release is planned with the `jig-release` skill: it proposes which live tasks go in and at what
level, orders them in the queue, and has the notes task write the notes against the merged pull
requests' diffs; a release epic is built only when tasks must reach `main` together.
A red `main` gets no tag, so a release pull request has to show, before it merges, that the tag
will follow. CI holds it to two things. A change to `JIG_VERSION` runs the whole suite on every
platform, Windows (Git Bash) included, whatever else the diff touches, and it does so on the release
pull request itself, the one pull request that runs every platform (`.github/scripts/ci-windows.sh`,
`.github/scripts/ci-matrix.sh`, `.github/scripts/ci-ts-matrix.sh`); the tag waits for a whole-suite
proof of `main`'s tree on every platform. And the `changelog` job refuses a pull request that changes
`JIG_VERSION` while the latest finished `ci` run on `main` is not green, naming that run
(`.github/scripts/main-green-check.sh`): fix `main` first, then re-run the job. A run without a verdict
(cancelled, skipped or neutral) is looked past, and a run still in progress is not waited for. A version already tagged on origin
releases nothing and passes, as on a pull request that brings `main` into an epic. Both checks answer
when the pull request's CI runs, not at the merge, so after the merge watch CI on `main` until the tag
exists.

After a release pull request merges, the push to `main` reuses its run when the branch was up to
date with `main`, or tests only what differs from the tree it tested, and the tag follows that proof
(`.github/scripts/ci-reuse.sh`, adr-20261216-a-release-pull-request-runs-every-platform). Any other
pull request leaves `main` nothing to reuse, so its merge is tested in full, the TypeScript suite on Linux and Windows. The
nightly run tests the whole suite on `main` whatever happened.

A release that changes installation on Windows also goes through
[`.github/WINDOWS_RELEASE_CHECKLIST.md`](.github/WINDOWS_RELEASE_CHECKLIST.md).
