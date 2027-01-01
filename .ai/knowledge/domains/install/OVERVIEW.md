---
id: domain-install
type: domain
status: active
summary: "Installing and upgrading the framework: the framework-owned split, copy and link modes, the adapter contract."
domains:
  - install
topics: []
load: domain
paths:
  - "adapters/**"
  - install.sh
  - .github/scripts/release-tag.sh
  - install.ps1
  - scripts/jig.cmd
  - templates/gitattributes
  - scripts/lib/globalskill.sh
  - .github/scripts/release-lib.sh
  - next/ts/src/core/install/global-skill.ts
reviewed_at: 2027-01-01
---
# Install

Getting the framework into a project, keeping it current, and never destroying what the
project owns.

## Responsibility

- The framework-owned / project-owned split: `.ai/scripts/`, `.ai/profiles/`,
  `.ai/templates/knowledge/`, `.ai/templates/scheduler/`, `.ai/templates/spec/`,
  `.ai/templates/AGENTS.md`, the
  installed skills and, by the TypeScript port only, each runtime's reader agent (`.claude/agents/jig-reviewer.md`,
  `.codex/agents/jig-reviewer.toml`; adr-20261208-a-reviewer-starts-as-jigs-reader-agent) are carried forward by upgrade; `.ai/knowledge/`, `.ai/specs/`,
  `.ai/verify/`, `.ai/config.yaml` and `AGENTS.md` are never touched (ADR-0003,
  ADR-0011, ADR-0041) — with the single exception of `AGENTS.md`'s marked section, below. `init` does not create `.ai/verify/` either: a project that wants a
  map writes it. A first `init` without `--profiles` and without `.ai/config.yaml` writes
  the detected profiles into the config it creates — only the top layers, never a profile that
  is the base of another detected one; with `--profiles`, or when the config
  exists, detection only suggests (adr-20260918-init-activates-detected-profiles). What
  `init` and `upgrade` install is the stack, `profiles:` closed over `extends`: a base a listed
  layer reaches is installed, kept up to date and never deleted, while `profiles:` itself is
  never edited; a project's own profile is never installed over, and a stack that does not
  resolve is refused before a file is placed
  (adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack). Neither is `.ai/config.local.yaml`, which is not the project's either: it
  belongs to the clone's owner and is never created by `init` — only by hand or by
  `jig config set --local` at the owner's request (ADR-0038). `init` does write
  its line into `.gitignore`, through the same append-missing-lines merge as every other
  `templates/gitignore` line; `upgrade` never touches `.gitignore` or `.gitattributes`, so an older project
  gets a line only from the person or a repeated `init`, and `status`/`doctor` warn until it has this one.
  `upgrade` names the template lines the project lacks (`core/install/project-lines.ts`): it asks git
  (`check-ignore --no-index`, `check-attr`) whether a path under each rule is covered, so a wider rule,
  `info/exclude` or a global ignore counts, and a file line that is the rule, commented or negated, is the
  person's answer. They go into the run's text, `manual_steps`, the commit and the pull request (link
  mode: text only, ignore lines only). It names rather than writes because, with no record, a line never
  there cannot be told from one removed, and what a human removed is never restored
  (adr-20260924-jig-owns-a-marked-section-of-the-instructions). `*.log` is left unnamed on purpose: nothing
  of Jig's depends on it. Run by the
  project's own copy, which is no framework checkout, a repeated `init` without `--from` or `JIG_SOURCE`
  takes the manifest's recorded source, else the global framework, by the lookup `upgrade` uses
  (`core/install/source.ts`), and refuses before any write a source that is not at the project's
  `jig.version` (in link mode, its release number): moving to another version is `upgrade`'s.
  Run by a jig of another version from its own source or with `--from`, a repeated `init` is not refused, because
  `install.ps1` runs it in the chosen project and stops on a nonzero exit. It keeps the project's `jig.version` when
  any file or link was kept as a conflict, and says how to finish the move: the manifest never names a version whose
  files are not there. `jig.source` is the new source, and the entries keep their hashes, so `upgrade` replaces the old files.
- A project's own `AGENTS.md` or `CLAUDE.md` is kept by `init`, and then no agent there is
  told about Jig. `init` warns, `status` and `doctor` keep reporting it, from each adapter's
  `adapter_<name>_instructions_hint`; the text to merge is
  the marked region of `templates/AGENTS.md`, installed as the framework-owned
  `.ai/templates/AGENTS.md` so a project with no framework checkout has it. That template
  is the single source of the section; `docs/install.mdx` carries the only other copy, for
  pasting by hand, and a test holds the two equal — markers included, because a section
  pasted without them is a section nothing updates.
- **The marked section is the one part of a project-owned file that upgrade writes.**
  Between `<!-- jig:begin -->` and `<!-- jig:end -->` in `AGENTS.md`, `jig upgrade` applies
  the same table it applies to a file: `replace` when the region still hashes to what the
  manifest header records under `instructions.section: <hash> <path>`, `keep-modified` when
  it does not or when the markers were removed, `keep-malformed` when the pair cannot be
  read unambiguously, `keep-unmarked` when there is nothing of jig's there, and
  `keep-conflict` when markers exist that jig has no record of writing. Upgrade never
  adopts a section: only `jig init` records one, and only when the region is byte for
  byte the marked region of the source's own `templates/AGENTS.md` — claiming an identical
  region destroys nothing, while somebody's own words between markers are never taken. An
  existing record is carried forward, never re-derived, so a re-run of `init` cannot
  re-baseline a section a human edited. `replace AGENTS.md (Jig section)` is inside
  `upgradePending`'s filter, so a stale section is pending work like any other path;
  `keep-unmarked` is deliberately outside it, so a project that keeps its own instructions
  is never blocked from verifying by that choice. The parser is `core/install/section.ts`
  (`section*`): it compares and hashes the region normalised to LF and writes it back
  in the file's own line endings, so a CRLF checkout neither reads as modified nor ends up
  with mixed endings (ADR-0037,
  adr-20260924-jig-owns-a-marked-section-of-the-instructions).
- Two install modes: `copy` (files copied and hashed in `.ai/manifest`) and `link`
  (relative symlinks into a source checkout, used when developing the framework itself).
- The upgrade decision table: already-placed, install, replace, keep-modified, delete —
  decided per path from the manifest hash, the on-disk file and the staged source. All
  three are compared, and the first question asked is whether the file already holds the
  staged bytes: an upgrade places files one at a time and writes the manifest once at the
  end, so an interruption leaves new bytes against an old recorded hash, and reading that
  as an edit made the state permanent. Repeating the command is what finishes an
  interrupted run; nothing is journalled and nothing is rolled back
  (adr-20260926-an-interrupted-upgrade-is-repeated-not-rolled-back). Both sides of every
  comparison are hashed in one hash space, filter-free — see the glossary, and note that
  `--no-filters` alone does not answer it. A file is placed by
  copying it beside its destination and renaming over it, never by writing onto the
  destination: one of the files an upgrade replaces is `.ai/scripts/jig`, the script the
  shell is running at that moment, and a shell reads its script from an open descriptor as
  it goes — rewriting that file in place makes it read the new bytes at the offset it had
  reached. Every run ends in one summary line (`N placed, M kept, K conflict(s); manifest
  updated|unchanged`), and an upgrade that applied nothing leaves `.ai/manifest` untouched
  instead of repointing `jig.source`/`jig.version` at the checkout it was offered
  (adr-20260922-upgrade-records-the-source-it-installed-from). A reconciliation counts as
  applied: it is the one outcome that changes the manifest body while writing no file, and
  left out of that count a repeat of an interrupted run would write nothing and report
  `manifest unchanged`. The source already recorded
  is the exception, written back whether or not anything was placed: in link mode the
  project runs that checkout's scripts, so its version moves with it; while `.ai/scripts` leads elsewhere than the
  source offered, the recorded version stays and the run says how to move the link. So is a project recording
  unreleased code (`X.Y.Z+<sha>`) upgraded from a released source: its bytes are the release's,
  and the header says so (adr-20260922, amended 2026-11-07). A real run ends by
  asking the install it has just made whether anything is still not installed, and naming
  it — `upgradePending`, the same predicate `jig doctor` uses, run as a subprocess of the
  project's own dispatcher because an upgrade is carried out by the code of the version
  being replaced, whose own stage is satisfied by construction. That dispatcher finds itself
  physically, through its links (scripts/jig's launcher, since the cut-over): in link mode it is
  the linked checkout, so the check reads that checkout, not the source the manifest records; the
  port, which runs the check in its own process, takes the same root (core/install/upgrade.ts
  `selfCheck`). Never on a dry run:
  `status`, `verify` and `doctor` each run one on every invocation (ADR-0017).
  In copy mode a real run is a unit of work (adr-20260930-an-upgrade-is-a-unit-of-work):
  older running code hands the run to the source's dispatcher (the TypeScript port: to the source's port launcher,
  refusing a newer source that has none, core/install/handoff.ts); a dirty tree, an unpinned
  CRLF clone, a started task on this checkout's HEAD (`checkoutOccupants`, the rule
  `task start` reads) or a `jig verify` in this checkout refuse it before anything is touched; it works on `jig/upgrade-<to>` (`jig/upgrade-<version>+<build>[.dirty][-<n>]` from unreleased code) cut from the base branch, commits once only
  after that self-check confirms the install, and ships as far as `agent.git` allows. Where
  its branch will reach origin it does all of this in Jig's own tree instead, never touching
  the checkout (only the CRLF stop remains), and under the personal `upgrade.merge: agent`
  (the default) it ships at level `merge` whatever `agent.git` says: pull request, merge on
  green CI, its branch let go and the base moved as `jig refresh` moves it. A waiting branch is
  carried on only when its tips here and on origin agree and it holds nothing but Jig's commits,
  or what the person accepted by the tip's id (`jig upgrade --accept-commits`)
  (adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself). Link
  mode stays an in-place upgrade.
- Connecting hooks: `core/install/hook-entries.ts` (the table of groups, one source for hints, created file and insertion), `core/install/runtime-config.ts` (the pure editor and decision table), `core/install/hooks.ts` (read, write, records) and `core/install/hook-connected.ts` (the one test of "connected", read at the run's root and the clone's main checkout)
  (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). A file the repository's `.gitignore` hides is per copy of the
  project and is decided apart: no record, written only by a first `init`, `init --hooks` (`core/install/init-hooks.ts`) or
  `--session-hook`, `keep-ignored` elsewhere, never pending (the same ADR, amendment of 2027-01-01).
- The adapter contract: where each runtime's skills live and how a skill is transformed
  on the way in; in the TypeScript port also where its agents live (`adapters/<name>/agents/*`, placed
  whole like a skill file, never counted as a pending upgrade).
  The port's adapters are a closed registry (`core/install/adapters.ts`, claude and codex): it never
  runs an `adapter.sh`. `init` and `upgrade` refuse an adapter outside it ("not available in this
  version of jig"); `jig status` and `jig doctor` skip one silently, as bash skipped an adapter without
  the hint function asked (task port-leftovers).
- The global framework: `install.sh` bootstraps a per-user checkout at the newest release
  tag, `jig self-update` moves it forward, and `jig status` compares the version it declares
  with the project's installed one. A plain `jig upgrade` finds its source in a fixed order
  (`upgradeSource`): the checkout the running jig belongs to, the manifest's recorded source
  when it is a checkout on this machine, then the global framework; the manifest records the
  global framework as `jig.source: global`, never as the installing person's path
  (adr-20261029-the-manifest-names-the-global-framework-not-its-path). Release tags are the update channel and `main` the
  development channel (ADR-0033). Moving the global framework never changes a project; only
  `upgrade` does. A copy-mode `init` or `upgrade` takes a released source only — at its tag and
  without local changes, dry run included, refused as `unreleased-source` — unless `--unreleased`, which records the build version
  in the manifest, and the project's own `jig version` names that build when the copy declares its number (`jigVersion`); an unreleased source is not measured for pending (`upgradePending` 4), and
  `status`, `self-update` and `install.sh` name the development channel
  (adr-20261106-copy-mode-projects-take-released-code-only). A copy-mode `init` or `upgrade` from a source without
  `scripts/jig.mjs` (the bundle the project's own `jig` runs) is refused as `source-without-bundle`, dry run too, before
  anything is changed (`requireBundledSource`); `upgradePending` answers 5 for such a source and `jig doctor` warns "not measured". The test runner installs from a
  released copy of the checkout (`tests/run.sh`, `JIG_HOME`), built from what git sees in the
  working tree; a test that changes a copy of it releases the copy again (`fixture_release_source` in `next/ts/test/status-head-helpers.ts`).
- Windows (ADR-0037): `install.ps1` brings Git for Windows, runs `install.sh --no-path`, puts
  the checkout's `scripts\` on the user `PATH` and, with consent, prepares a first project.
  Where symlinks cannot be made, `install.sh` links nothing into `~/.local/bin` and `scripts/`
  goes on `PATH`; `init --link` and link-mode `upgrade` refuse before their first write.
  `scripts/jig.cmd` is framework-owned like `scripts/jig`; it starts the TypeScript port with Node where the port can
  start and fails naming the fix elsewhere (ADR-0037 as amended, adr-20261211-the-bash-jig-is-deleted), and `jig init` merges
  `templates/gitattributes` into the project's `.gitattributes`.
  Whatever the installer does on the user's behalf it says before doing it: that winget accepts
  its source and package agreements, that the Git identity it sets is global, and, before the
  "set up jig" question, that `init --session-hook` adds to `.claude/settings.json` a hook that
  runs housekeeping (which moves and later deletes workspaces) at each session start;
  `-NoSessionHook` leaves the hook out. `jig init` and `jig upgrade` themselves connect the after-edit check hook, in
  `.claude/settings.json` and `.codex/hooks.json`, as one new group each and nothing else changed, and record it in the
  manifest header so a removal stays removed; a file the project ignores gets its hook per copy instead, as above
  (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). That hook
  (`jig-check-hook`, `PostToolUse`), which runs the project's own linter and type check on the file the agent just
  edited, its checks silent where there is nothing to check; at a file's first edit in a session it also hands the agent that file's
  knowledge (adr-20261216-a-check-on-every-edit-reports-to-the-agent, adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session).
  Unreleased code is one of those things: when the installed jig reports `X.Y.Z+<sha>`
  (`jig version`, the same test `jig init` refuses by), the installer says so before the folder
  question and asks, defaulting to no, whether to set the project up from it anyway; only a typed
  yes adds `--unreleased` to `jig init`, and `-Yes` takes the no. It asks the installed jig rather
  than reading `-Ref`, because a jig older than that check takes any source and has no flag to pass.
  **And some folders it refuses to prepare at all**: the home folder, anything containing it,
  the root of a drive or share (unless that root is itself a repository, the exception a
  `subst` drive or a dedicated volume needs), and a folder inside a repository whose root is
  elsewhere —
  `Get-JigProjectDirRefusal`, on every candidate, before the folder is created and before
  `git init`, `jig init`, `git add -A` and the first commit can reach it. `-Yes` does not
  turn it off and no flag does. The default path was the dangerous one: a fresh PowerShell's
  current directory is the profile, Q1 offered it and Q2 defaulted to yes
  (adr-20260926-the-installer-refuses-a-folder-it-must-not-own). Two facts worth keeping in
  mind when that code is touched: `jig init` writes at the **repository root**
  (`jig_require_repo` in 0.51.2), which is what makes a folder inside somebody else's repository the
  wrong place rather than merely an odd one; and the guard's own tests carry both halves —
  every shape refused and every shape it must stay silent about — because the rest of
  `tests/install.t.ps1` installs into folders deep inside the profile and an over-wide rule
  turns them red. `conventions/detectors.md` is the reasoning, applied by analogy: its `paths`
  deliberately do not claim `install.ps1`, which is a feature and not a check on this
  repository's own artifacts. The Git installer the no-winget path downloads is not
  checked against a hash or signature — a known gap, not a guarantee.
- `jig doctor`: whether jig works on this machine and in this project, one line and a `fix:`
  per check. A reporting command — it reads what `status` and `upgrade` read and
  writes nothing. At a terminal it prints what needs a person first and the passing checks in
  one line; in a pipe, the same lines in check order, byte for byte as before the output layer
  (adr-20261005-output-is-decorated-only-on-a-terminal). Its first line, when `scripts/jig` started the run, names the
  engine the launcher chose: `ok engine: port (bundle|sources: <file>)`
  (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).
- The launchers' Node (`scripts/jig`, `scripts/jig.cmd`, and so a project's `.ai/scripts/jig`): the `runtime/` of the
  machine-wide install before `node` on PATH, its root being the one the launcher is a version directory of, else the
  one the `jig` on PATH is (after its links), else the default root under `$HOME` (then `%USERPROFILE%`). Only the Node
  is taken, never that version's code. A first `node` on PATH that is too old hands the call to the next one that is new
  enough, before any download; a first `node` that cannot run at all ends it. `scripts/package.json` (`"type": "commonjs"`) goes
  into every project with the launcher: without it Node 14 to 18 crash on the extensionless file in a `"type": "module"`
  project. `hookStartsPort` mirrors the rule (adr-20261211-the-bash-jig-is-deleted, amendment of task launcher-old-node;
  adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback, amendment of task launcher-runtime-node).
- A launcher at the machine's root (a `versions/X.Y.Z` directory's root, or 0.51.2's checkout at the default root) that
  finds no Node 24.15+ runs the root's own installer with `--runtime-only` (`install.ps1 -RuntimeOnly` on Windows) once
  in the call, under the lock `<root>/.runtime.new-lock/owner`, then runs on the runtime's Node; it fails naming the
  command when none was placed. A project's copy never downloads. `jig version` alone never heals
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment of task launcher-heals-runtime).
- Releases: a merge into `main` that raises `JIG_VERSION` is tagged `v<JIG_VERSION>` by the
  `release` job in CI once the tests pass; `.github/scripts/release-tag.sh` decides (ADR-0034).
  The tag of a tree of the port sits on a release commit on top of `main` that adds the bundle as
  `scripts/jig.mjs`; the installer refuses such a tag without it, and copy mode copies it into
  `.ai/scripts/` with the rest of `scripts/`. The launcher keeps Node's compile cache of it in
  `<root>/cache` beside the versions, or `jig/compile-cache` in Jig's per-user cache directory for a project's copy, never in a
  tracked tree (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).
  Raise the version in the pull request that should become the release, in `scripts/VERSION`
  (one line, `X.Y.Z`; what the bundle and CI read) and in the `JIG_VERSION="X.Y.Z"` line
  `scripts/lib/version.sh` repeats it in (for Jig 0.51.2, which reads a
  newer source's version only there, upgrading from it or rolling back to it). The two must agree:
  `.github/scripts/release-lib.sh` refuses a checkout where they differ, in the `changelog` job and
  in the release. The port reads `scripts/VERSION` and takes `version.sh` only from a source that has none (0.51.2's own
  test fixtures change only that file). Write it as `major.minor.patch` without leading zeros: patch for a fix,
  minor for a new capability, major for a change that breaks commands, the `.ai/` layout, the
  `init`/`upgrade` contract or the installer — minor instead while below `1.0.0`. A version never
  goes back.

### The project's config file is documentation, and jig never edits it

`.ai/config.yaml` is the team's: committed, reviewed like code, written by nobody but a person
(ADR-0024). An absent key takes its default, so a file a version behind still works — and that
is the trap, because the file is also the only place anyone ever sees *which* keys exist. After
`jig upgrade` it goes on describing the version it was written for, and a capability the new
version brought is one nobody was offered.

The answer is a report, never a write. `KEY_ROWS` (`core/config/registry.ts`) is the one
list of `<key> <default>` this framework reads; `jig doctor` and `jig upgrade` compare a project's file against it, and where that is said was decided,
not defaulted:

- `jig upgrade` prints one line at the end of a real run. That is the moment the two part
  company, and it is said once.
- `jig doctor` repeats it on demand, and `jig config keys` prints the whole inventory. Doctor
  already reported the mirror case — a local-only key written into the project file, where
  nothing reads it — and both halves of one question belong in one command.
- `jig status` does not. An unmentioned key is something to look at, not something a task is
  waiting on, and a line printed at every session start stops being read.

Two rules keep the report from crying wolf. A commented line counts as a mention, because the
file documents as much as it configures and the template ships keys exactly that way — read
strictly, a project would be told on its first day that it is missing three of them. And
`LOCAL_ONLY_KEYS` is left out entirely: `cfg` never reads the project layer for those,
so naming one would ask a person to write a line that does nothing.

The inventory is written by hand, which is the part that would rot. `next/ts/test/config-keys-registry.test.ts`
is what stops it: it reads every literal config reader call out of `next/ts/src/` and refuses to
pass unless the call sites, the registry, `schemas/config.md`,
`templates/config.yaml` and `docs/configuration.mdx` agree on one set of keys and one set of
defaults. A key is added in all five places, or the suite names the one that was forgotten.

## Boundaries

Outside: what a skill or profile *says*. Adapters contain no SDLC logic; the only
transform today is Codex's invocation syntax (`/jig-x` → `$jig-x`).

The installer and `self-update` only read release tags. Only the CI `release` job creates them,
and it never tags a version its commit does not declare (ADR-0034). The release script lives under
`.github/` so that `init`, which copies `scripts/`, never installs it into a project.

Outside: running checks (domain `verify`). This domain installs `profiles/`; it does not
know what a profile does.

Adapters touch runtime layers only. An adapter that started making SDLC decisions would
put vendor-specific behaviour underneath vendor-neutral skills, which is the inversion
`ARCHITECTURE.md` forbids.

## Entry points

Under `next/ts/src/core/` unless said otherwise; the bash names these ported are in tag v0.51.2.

- `install/init.ts` — `cmdInit`; its `Installer` class holds `placeSymlink` and the copy of a framework file.
- `install/upgrade.ts` — `cmdUpgrade`, the `Upgrade` class (`stageUnion`, `hashTable`, `processPath`, `doSection`, `link`),
  `upgradePending`; `upgrade-accept.ts` — what on a waiting upgrade branch is not Jig's and the words that ask for consent;
  `upgrade-land.ts`, `upgrade-branches.ts` and `upgrade-forge.ts` — `--land`, the branch moves and the
  pull request.
- `install/manifest.ts` — the manifest reader and writer; the `ManifestHead`'s `section` is the record of the marked
  section.
- `install/section.ts` — `sectionState|Read|Hash|ReportState|Write`.
- `install/adapters.ts` — the closed registry of adapters; `adapters/<runtime>/adapter.sh` stays in the tree: the port
  reads its presence as the adapter's (`init`, `doctor`) and never runs it, and Jig 0.51.2 sources it from a newer source.
- `install.sh` — the per-user bootstrap; cannot source libraries, so it carries copies of the
  release-ordering helpers and of the output blocks (`_install_out_init`, `_install_block`,
  held to the port's `Out.status` by `tests/install.t.sh`).
- `install.ps1` — `Install-Jig`, `Initialize-JigProject`, `Uninstall-JigFramework`; its output
  blocks are `Test-JigTerminal`, `Get-JigBlockLines`, `Write-JigBlock`, `Write-JigResult`
  (adr-20261005-the-installer-speaks-one-form-in-two-shells); tested by
  `tests/install.t.ps1`, which runs only on Windows CI.
- `doctor/doctor.ts` — `doctor`, one check per line of its report.
- `install/upgrade.ts` — its report: `line` (one per path), `note`, `flush` (the grouped replacements at a
  terminal), `summaryText` (the summary in plain words, for the report and the commit message alike).
- `output.ts` — the output layer: the `Out` class decides plain or terminal form once;
  `status`, `detail`, `group`, `gap`, `summary` are the blocks a report is built from, and `heading`, `section`,
  `row`, `join` (with `WIDTH`) draw a report read by section, as `jig status` is at a terminal;
  `next/ts/test` pins their bytes.
- `scripts/jig.cmd` — the PowerShell entry; `.github/WINDOWS_RELEASE_CHECKLIST.md` — what CI cannot
  check before a release that changes installation on Windows.
- `install/self-update.ts` — `cmdSelfUpdate`.
- `install/global-skill.ts` — the one framework file outside a project: `jig-pr-review` linked
  (or copied with a `.jig-global` marker) into `~/.claude/skills` and `~/.agents/skills` by
  `install.sh` and `self-update`, never over the person's own
  (adr-20261112-the-pr-review-skill-is-installed-per-user): `placeGlobalSkill`, run by `jig self-update
  --place-skill <source> <version>`, which `install.sh` runs with the version it installed.
  `scripts/lib/globalskill.sh` is the bash half that Jig 0.51.2's `self-update` sources from the release it moved to;
  `install.sh` sources nothing of it. Its `jig_global_node_handover`, the first step of `jig_global_skill_place`, places
  Node in the root of a machine still on 0.51.2's layout when 0.51.2's own `self-update` has moved it to a release in
  place (`install.sh --runtime-only`, `install.ps1 -RuntimeOnly`); the file stays for that reason
  (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment of machine-upgrade-0512).
- `version.ts` — `releaseVersion`, `versionNewer`, `sourceVersion`, `sourceTakenVersion`, `versionCore`,
  `sourceWhere`, `requireReleasedSource`; `install/self-update.ts` — `newestRelease`.
- `.github/scripts/release-tag.sh` — whether to tag a release; run by the `release` job of
  `.github/workflows/ci.yml`.
- `.github/scripts/release-lib.sh` — the version readers and the release rules every script under
  `.github/scripts/` needs, `jig_release_version` to `jig_release_notes_gap` copied from
  0.51.2's `common.sh`: nothing under `.github/` sources `scripts/lib`, except
  `.github/scripts/ci-shell-plan.sh`, which sources the kept `scripts/lib/profile.sh` as a project's
  own `verify.sh` does (pinned by `tests/release-tag.t.sh`).
