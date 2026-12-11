---
id: adr-20261208-the-machine-wide-install-keeps-one-directory-per-version
type: adr
status: accepted
date: 2026-12-08
domains:
  - install
paths:
  - install.sh
  - install.ps1
  - docs/install.mdx
  - docs/upgrading.mdx
  - tests/install.t.sh
  - tests/install.t.ps1
  - scripts/lib/globalskill.sh
  - scripts/jig
  - scripts/jig.cmd
  - next/ts/src/core/install/self-update.ts
summary: Why the machine-wide install keeps one checkout per version under versions/, switches ~/.local/bin/jig by renaming a link to a file, keeps the previous version, and how rollback to 0.51.2 and the Node runtime fit.
---
# The machine-wide install keeps one directory per version, switched by renaming a link to a file, and places its own Node only where the system's is too old

## Context

Up to 0.51.2 the installer left one git checkout at `~/.local/share/jig`, and both a repeat run and
`jig self-update` moved that checkout in place (`git checkout --detach <tag>`). Jig 1.0 is rewritten
off bash (spec `stack-migration`), and its spec asks three things of the machine-wide install:

- **Rollback.** 0.51.2 is the baseline 1.0 stays compatible with and rolls back to; formats do not
  change, so going back is only a question of which code runs.
- **A process finishes on the version it started on.** A checkout moved in place under a running
  `jig` changes the files it has yet to read: the bash dispatcher sources each command's library
  only when the command runs (`. "$JIG_LIB/$cmd.sh"`).
- **A runtime.** 1.0 runs on Node; people and CI runners may have none, or an old one.

Facts that decide the shape:

- `scripts/jig` resolves the chain of links to *its own file* and then takes the directory
  logically (`cd … && pwd`). A link to a directory on the way stays in `JIG_LIB`; a link to the file
  does not.
- `jig_global_executable` (0.51.2 included) resolves the `jig` on `PATH` physically and accepts any
  `…/scripts/jig` of a source checkout. Nothing needs the checkout to be at `~/.local/share/jig`.
- Renaming one link over another is one `rename(2)`, but `mv` onto a link to a *directory* moves
  into that directory (GNU and BSD), `ln -sfn` is an unlink and a create, and `mv -T` is GNU only.
- On Windows, renaming a file over a file on one NTFS volume is atomic (`MoveFileEx` with
  `MOVEFILE_REPLACE_EXISTING`); a directory or a junction cannot be renamed over an existing one,
  and Git Bash without Developer Mode makes no links to files at all.
- The TypeScript launcher (`scripts/jig-next-ts`) needs Node 22.18 or later (23.6 on the 23 line):
  type stripping without a flag. "Node 22" is not enough.

## Decision

**Layout.** `~/.local/share/jig` is the install root. Each version is a full checkout in a
directory of its own: `versions/<X.Y.Z>`, detached at tag `vX.Y.Z`, or `versions/<branch>` for the
development channel (`--ref main`; a `/` in the name becomes `-`). `~/.local/bin/jig` is a link to
one version's `scripts/jig` — a link to a **file**, relative when both directories are at their
defaults. That link is the only record of which version is current; there is no `current` file.

**Switch.** A new version is cloned into `versions/.new-<pid>`, verified there (`jig version` must
equal the tag's version), renamed to `versions/<X.Y.Z>`, and only then made current: a new link
`~/.local/bin/.jig.new-<pid>` is renamed over `~/.local/bin/jig`. At no moment is there no `jig`,
and a process that started earlier keeps its `JIG_LIB` — the old version's own directory, which is
kept. A version that fails verification never sits under a version's name, and a failed run puts the
link back where it was. A branch directory is fast-forwarded in place, as before: the development
channel is not atomic.

**Which version.** An explicit `--ref` is what it names, older releases included (this is how a
person goes back to one); a repeat run without `--ref` keeps a branch on its branch and otherwise
moves to the newest release, never backwards. An existing version directory is reused only when it
is the clean root of a checkout of the repository asked for, at that ref.

**Retention.** The current and the previous version are never removed: the previous one is the
rollback without a network and the place a running process still reads. Older ones are removed at
the end of a successful run that made another version current — the only run that knows which
version came before — and only when named `X.Y.Z`, not a link, and the clean root of a checkout of
the repository installed from, clean meaning a status git could read that lists no change,
untracked files included (`--untracked-files=all`, as `jig_source_changes` asks).
Branch directories and anything with changes stay.
RULES.md lists this deletion.

**Migration.** A repeat run that finds an older installer's single checkout at the install root —
clean, of the repository asked for, at a release tag or on a branch — renames it aside, creates the
root and `versions/`, renames it into `versions/<its version>`, and switches a `jig` link that
selected it. Between the first rename and the switch `jig` names nothing, for the time three renames
and a mkdir take, once. Any failing step puts back what the steps before it moved. A checkout with
changes or of another remote is refused untouched, as before.

**Where links cannot be made** (Git Bash without Developer Mode), the version's own `scripts/` goes
on `PATH` instead, as the checkout's did; `install.sh` names it in its closing line, whose three
forms `install.ps1` parses are kept. Replacing that entry in the user's `PATH` on a switch is
`install.ps1`'s (the amendment below). That switch is not atomic, and does
not need to be for running work: an open terminal keeps the `PATH` it started with, and the version
it names is kept.

**Runtime** (follow-up item `installer-node-runtime`, decided here so this record describes the
whole install). The system Node is used when it is 22.18 or later (23.6 on the 23 line), the same
test as `scripts/jig-next-ts`; otherwise the installer places Node 24 LTS under
`~/.local/share/jig/runtime/`, downloaded as `.tar.gz` (no `xz` is assumed) or, on Windows, `.zip`
unpacked with `Expand-Archive`, checked against the release's `SHASUMS256.txt`, from an address an
environment variable can override so tests use a local fake. The launchers look there before
`PATH`. Platforms Node does not publish a build for — musl/Alpine, 32-bit — are named as unsupported
at install, never half-installed.

**Rollback to 0.51.2.** Formats do not change in 1.0, so any version can run any project the
other wrote. Going back is making 0.51.2 current: pointing the link at the kept directory, or
`install.sh --ref v0.51.2`, which installs it beside the others; in 1.0 also
`jig self-update --version 0.51.2` (`port-self-update`), which uses this same layout and switch.
0.51.2's own code on the new layout: its `jig self-update` finds its version directory and moves it
forward in place (the directory named `0.51.2` then holds a newer release), which the next run of
the installer accepts; its installer refuses the install root as "not a git checkout" and changes
nothing. Both are held by tests/install.t.sh.

This amends ADR-0033's installer clauses (where the install lives, how a repeat run moves it, what
an explicit `--ref` does, what a failed run undoes), and ADR-0033 says so in an amendment note. The
rest of it stands: release tags are still the update channel, and neither the installer nor
`self-update` touches a project.

## Alternatives

- **`~/.local/share/jig` as a link to the current version directory**, with `~/.local/bin/jig`
  unchanged. Rejected: the dispatcher's `JIG_LIB` would go through that link, so a process started
  before a switch would source the new version's libraries; and a link to a directory cannot be
  renamed over portably.
- **A `current` file naming the version.** Rejected: a second record of what the link already says,
  which can disagree with it, and 0.51.2's `jig_global_executable` never reads it.
- **Moving the checkout in place, as before.** Rejected: no rollback without a network, and a
  running process reads a mix of two versions.
- **A junction switched on Windows.** Rejected: two renames with a window between them, and the
  logical path a process starts from goes through the junction.
- **Git worktrees of one bare repository instead of full clones.** Rejected for now: a worktree's
  `.git` file names the shared repository, 0.51.2's `self-update` was never run on one, and a few
  megabytes per version do not justify the difference.

## Consequences

- `jig self-update` in 1.0 installs into `versions/` and switches the same link; until then the bash
  `self-update` moves the current version directory in place, which is what the next installer run
  expects.
- Every path that spelled `~/.local/share/jig/scripts/jig` now names a version under `versions/`;
  `jig_global_source` returns the version directory, so the per-user `jig-pr-review` links into it
  and is re-placed with each version.
- A project installed in link mode from the global jig (`jig init --link`) links into the version
  directory that was current then and stays on that version: `jig upgrade` keeps a link it did not
  make for the current directory as a conflict, and once a later switch has removed that version the
  links name nothing. Moving it is deleting those links and running `jig init --link` again;
  docs/upgrading.mdx says so. Before, the checkout's path never changed. Link mode is meant for
  Jig's own repository, which links to itself, not to the global jig.
- Two versions take the disk of two checkouts.
- Windows without links keeps one entry on `PATH`, replaced on each switch (the amendment below).

> **Amendment (2026-12-08).** Where no link exists, the version in use is the one `PATH` names, and
> `install.ps1` keeps that entry single. `install.sh` takes as current the first `PATH` entry that
> ends in `/scripts` and whose parent directory, compared physically (Git Bash spells one directory
> two ways), is a directory of `versions/` that is a Jig source root; only without one is it the
> newest release. So after going back to an older release a repeat run keeps that release as the
> previous version instead of removing it. `install.ps1` replaces the first of its own entries on the
> user's `PATH` (`<root>\scripts`, `<root>\versions\<name>\scripts`) with the
> new one, in place, drops its other ones, the single checkout's `<root>\scripts` included, and does
> the same in the link form, where the bin directory takes the place; the rest of `PATH` keeps its
> order. Without a link the bin directory stays on `PATH`, since other tools live there, but a `jig`
> link in it into the root's `scripts` or a version's, left from a time links could be made, is
> removed: it would name an older version ahead of the new entry. The root is recognised in the
> user-profile spelling and in any other spelling of the same directory (8.3 names), compared by
> short path. `-Uninstall` removes those entries and the bin directory's, a `jig` link into the root's `scripts` or a version's,
> and each directory of `versions/` only when it is not a link or reparse point, is a Jig source
> root and has a clean `git status` (untracked files included); then `versions/` and the install
> root only when they are empty. A version with changes is named and stays, and so does what holds it.

## Amendment: `jig self-update` in the TypeScript port

`jig self-update [--version X.Y.Z]` does not copy what the installer knows; it works out which release is wanted and runs an
installer.

- It runs the installer of the **newer of the current and the target version**, taken from the repository with `git show
  <ref>:install.sh`. Forward, that is the installer of the release being installed, which is the only code that knows the
  layout of that release. Backward (`--version`), it is the installer of the current version with `--ref v<older>`:
  0.51.2's installer refuses a root that holds `versions/`. A current version on a branch uses the installer of its
  upstream.
- A run whose code is older than the global jig hands the run to that jig **only when it has a port launcher**; the bash
  `self-update` of 0.51.2 knows neither `--version` nor `versions/` and is never given the run.
- A global jig that is a checkout outside the install (not `versions/<name>` of a root, and not the single checkout at
  `~/.local/share/jig` that the installer migrates) is refused, and nothing changes: the installer would otherwise move
  someone's working checkout into `versions/`. The way to update it is git.
- `--install-dir` and `--bin-dir` are passed only when they differ from the defaults, because either one turns off the
  relative link and the global skill in the installer.
- On Windows the PATH entry is what selects a version, so the run is the `install.ps1` of the same release (`-NoInit
  -NoGitInstall -Yes`).
- Running the installer is an exception to the port's "no bash", stated here and in ARCHITECTURE.md: `runInstaller`
  (core/os/process.ts) starts `bash install.sh` or `powershell -File install.ps1` with this process's streams; nothing
  else of Jig's bash is called. The run deletes one thing of its own: the `jig-self-update.*` directory it made under the
  temporary directory (`TMPDIR`, else the system's) to hold the installer, removed whatever happens. RULES.md lists it.
- On Windows an install outside the default directories is refused, since `install.ps1` takes no root or bin directory;
  the default directories there are under `USERPROFILE`, as `install.ps1` reads them (PowerShell and cmd set no `HOME`).
  A folder of `versions/` is taken for an install only when its name is the installer's for its ref, or a release
  version (a folder 0.51.2's own `self-update` moved forward in place).

## Amendment: the runtime step

The paragraph on the runtime above says what is placed; this records how (task `installer-node-runtime`).

- **Who places it.** `install.sh` on macOS and Linux (`_install_node_runtime`, run right after the version is cloned and
  verified and before the link is switched: earlier, a `runtime/` would sit in a root that has no `versions/` yet);
  `install.ps1` on Windows, with a `.zip`. Under Git Bash `install.sh` skips the step silently, since Git Bash has no
  `unzip` to rely on and `jig self-update` on Windows goes through `install.ps1`. `jig self-update` on POSIX runs the
  installer, so the step covers it too.
- **Kept, not refreshed.** The system's Node is used when it passes the launcher's threshold; failing that, a `runtime/`
  whose `bin/node` answers a version that passes is kept as it is. Nothing replaces a working runtime (a running
  `runtime\node.exe` cannot be replaced on Windows, and moving to a newer LTS is a task of its own). A `runtime/` that is
  there but does not run is left alone with a warning, never deleted unchecked.
- **Non-fatal, except a SHA256 mismatch.** An unsupported platform (musl, 32-bit, other systems), no `curl`/`wget` or
  hash tool, an unreachable mirror, no line for the platform in `SHASUMS256.txt`, or an unpacked `node` that does not run
  is a warning and the install goes on: until the cut-over Jig runs on bash, and a network failure at nodejs.org must not
  break its install. The warning names what to do (install Node 22.18 or later, or run the installer again). A download
  whose SHA256 differs from `SHASUMS256.txt` is `_install_die`: a corrupted or replaced file is not "no network".
  Success is a `note:` line, `Placed Node v<ver> in <root>/runtime: the system's Node is <missing|vX, older than 22.18>`.
- **Source and marker.** `${JIG_NODE_MIRROR:-https://nodejs.org/dist}/latest-v24.x/`: a value starting with `/` is a local
  directory read with `cp` (tests; no `file://`), anything else is fetched with `curl -fsSL`, else `wget -q`. One
  `SHASUMS256.txt` gives both the version and the hash of `node-v<ver>-<platform>.tar.gz`; the installer pins no version.
  The archive is unpacked in `<root>/.runtime.new-<pid>`, the unpacked `bin/node` must report exactly that version, the
  marker `.jig-runtime` (archive name and its SHA256, one line) is written, and the directory is renamed to `runtime/` in
  one step, only if `runtime/` does not exist (checked again right before). The staging directory goes whatever happens;
  a `runtime/` this run placed is removed when a later step fails.
- **Launchers.** `scripts/jig-next-ts` is a sh/JS polyglot (line 1 `#!/bin/sh -`, which the shell profile's lint does not take for a sh script, line 2 `':' /*`: a command to sh, a string
  and the start of a block comment to JavaScript). Its shell part resolves its own links and, when it sits in
  `<root>/versions/<version>/scripts`, execs `<root>/runtime/bin/node` (or `runtime/node.exe` under Git Bash) before
  `node` from PATH; a checkout of a developer never takes another tree's runtime, since the grandparent must be named
  `versions`. It works with no Node on PATH, which a JavaScript restart could not. `node jig-next-ts` (handoff, hooks,
  tests) behaves as before. `scripts/jig-next-ts.cmd` does the same without labels or `goto`, which LF line endings break.
  The shell part must not contain the two characters that close a block comment.
- **Prune and uninstall.** `_install_prune` walks `versions/` only and never touches `runtime/`. `install.ps1 -Uninstall`
  removes `runtime/` only when it is a directory, not a link, that carries `.jig-runtime`; otherwise it stays with a
  warning and so does the root. RULES.md lists these deletions.
- **Windows.** `install.ps1` runs the step after `install.sh` (step 5): the version is already installed, made current
  and on the user PATH when Node is looked for. Its archive and sums go to `%TEMP%\jig-install-node-<pid>` and the
  unpacked tree to `<root>\.runtime.new-<pid>`; both are removed in a `finally`, whatever happens, which amends
  ADR-0033's "a failed install run deletes nothing but the Git installer". A SHA256 mismatch fails the run there too, but
  after the switch: the new version stays current and only the runtime is missing, so the run is repeated, not undone.
  The architecture is read from `PROCESSOR_ARCHITEW6432` before `PROCESSOR_ARCHITECTURE` (a 32-bit PowerShell on 64-bit
  Windows says `x86`); `x86` is named as unsupported. A local `JIG_NODE_MIRROR` folder is copied, an `http(s)` one is
  fetched with `Invoke-WebRequest`.

## Amendment: a project's launcher takes the runtime too

Task `launcher-runtime-node`. The runtime served only the launchers in a version directory, so a copy-mode project's
`.ai/scripts/jig` on a machine whose only Node is the installer's ran bash. The launchers (`scripts/jig`,
`scripts/jig.cmd`) now find the install root from anywhere: the root they are a version directory of, else the root of
the `jig` on PATH (followed through its links; `jig.cmd` on Windows), else the default root under `$HOME`
(`%USERPROFILE%` for `jig.cmd`), and take its `runtime/` Node before PATH's — only the Node, never that version's code.
The installers are unchanged: they write no record of where they installed
(adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback, amendment of task launcher-runtime-node).

## Amendment: a machine still on 0.51.2's layout (task machine-upgrade-0512)

0.51.2's `jig self-update`, which Jig UI's "Update Jig" runs, moves its single checkout at the install root to the newest
release in place, asks the release `jig version` (exactly `jig X.Y.Z` on stdout, or it checks the old commit out again),
then sources the release's `scripts/lib/globalskill.sh` and calls `jig_global_skill_place`. 0.51.x is frozen, so the
hand-over is the release's, at those two points. Without a system Node 22.18+ the moved root had no `runtime/`, and its
first run went to bash; once bash is deleted it would not run, and the probe would fail and keep the machine on 0.51.2.

- **The probe.** `scripts/jig` (its shell part and its JavaScript part) and `scripts/jig.cmd` answer `version` alone
  from `scripts/VERSION`, as `jig X.Y.Z`, when they cannot start the port and there is no `jig-bash` beside them.
- **Node, once, in the root.** `jig_global_node_handover` in `scripts/lib/globalskill.sh`, called first by
  `jig_global_skill_place`, acts only on a checkout's own root with no `versions/`, at the default root (`$HOME`, or
  `%USERPROFILE%` in Git Bash): it runs the release's `install.sh --runtime-only --install-dir <root>`, or on Windows
  `install.ps1 -RuntimeOnly` (only it places Node there). Both place Node in `<root>/runtime` where the system's is too
  old, and do nothing else: no clone, no link, no PATH entry. `/runtime` and `/.runtime.new-*` are in `.gitignore`, so
  the checkout stays clean for 0.51.2's, the installer's and the port's checks. The launchers already look in the
  default root's `runtime/`. Where the root is a checkout, `--runtime-only` also names both in its `.git/info/exclude`,
  which every release checked out there obeys (0.51.2's `.gitignore` does not name them). It never fails the caller and writes only to stderr; `JIG_RUNTIME_HANDOVER` stops the
  installer it starts from starting another. `scripts/lib/globalskill.sh` stays when the bash Jig is deleted: 0.51.2
  sources it by that path. On Windows it acts only on the root under `%USERPROFILE%`, the one `install.ps1` serves.
- **The port's `self-update` on that layout** moves the root in place as 0.51.2 does — `git checkout --detach <tag>`,
  the release asked `jig version` (`jigVersionOf` in core/os/process.ts: `bash <root>/scripts/jig version`, or
  `<root>\scripts\jig.cmd version` on Windows), the old commit back on any other answer; `git pull --ff-only` on a
  branch — and then, forward or already current, runs the release's installer with `--runtime-only` (`-RuntimeOnly`).
  Going back (`--version 0.51.2`) places no Node. The per-user jig-pr-review is placed with the running code: its link
  names the same root. The root is **never renamed into `versions/`**: on Windows its `runtime\node.exe` may be the Node
  running that very process, and `<root>\scripts` is the PATH entry a running Jig UI or terminal holds. `git checkout`
  touches tracked files only, never `runtime/`.
- **What does not hold there.** "A process finishes on the version it started on" does not hold for such a root, as it
  did not under 0.51.2: the files change under a running process. In particular `cmd.exe` re-reads `scripts\jig.cmd`
  by offset after each line, so a release that changes the lines of `jig.cmd` before the one that ends the port's run
  could misdirect the `jig.cmd` that started the update; keep that head of `jig.cmd` stable. A root whose Node could not
  be placed during 0.51.2's update (offline) gets it from the next `jig self-update` while bash is still there, and
  after that from running the installer again.
- **Out of scope.** Moving such a root into `versions/` is left to reinstalling (`install.sh`, `install.ps1`), whose
  repeat run migrates it as before, or to a task after 1.0. That migration moves the root's `runtime/` (one carrying
  `.jig-runtime`) back up from `versions/<name>/runtime` to the new root, where the launchers look.
- **Refusals as 0.51.2's.** The port refuses a root with changes (untracked files included) before it checks anything
  out; a failed probe goes back to the branch or the commit it was on; a release whose installer knows no
  `--runtime-only` (0.51.2) is not asked to place Node.

## Amendment: the launcher heals a root left without Node (task launcher-heals-runtime)

The hand-over above runs once, inside 0.51.2's update, and Jig UI kills that update after two minutes; a root whose
Node step was cut off, like a versions root whose install could not download Node, would run nothing but `jig version`
once the bash Jig is gone. "After that from running the installer again" no longer needs the person:

- **Who heals.** The launchers, on a call that finds no Node 22.18 or later. The machine's root is the one the hand-over
  serves: a version directory's root, or 0.51.2's single checkout (`.git`, `install.sh`, no `versions/`) at the default
  root; on Windows only the root under `%USERPROFILE%`, the one `install.ps1 -RuntimeOnly` serves. `scripts/jig`'s shell
  part heals when there is no Node at all; its JavaScript part when the Node is too old, and then runs the call on the
  runtime's Node; `scripts/jig.cmd` when there is no `node.exe`. Each runs the root's own installer — `install.sh
  --runtime-only --install-dir <root>`, or `install.ps1 -RuntimeOnly` (also from Git Bash, whose `install.sh` places no
  Node) — with `JIG_RUNTIME_HANDOVER=1`, stdin closed and its stdout on stderr, and says on stderr what it does.
- **Once per call, and proven by the file.** The installer ends 0 when it placed nothing, so the launcher looks for the
  runtime's Node again; without one it prints the exact command (with "remove `<root>/runtime`" first when a runtime/
  is there, which the installer leaves as it is) and exits 1 — or, while `jig-bash` is still beside it, warns and
  runs bash. Never for `jig version` alone (the probe answers without Node) and never under `JIG_RUNTIME_HANDOVER`. A
  runtime that is the running too-old Node itself is not healed again.
- **One download at a time.** The lock is `<root>/.runtime.new-lock/owner`, claimed by an exclusive create
  (adr-20261023-a-claim-is-an-exclusive-create: `set -C` in sh, `open 'wx'` in JS, `mkdir` of an `owner` folder in
  cmd.exe) inside a directory made with `mkdir -p`; both names fall under the `/.runtime.new-*` rule of `.gitignore`
  and of the checkout's `.git/info/exclude`, so a legacy root stays clean. The sh and JS owner holds the pid of the
  installer (not of the launcher: a killed call leaves its installer running); another call waits for it, up to ten
  minutes, moves an owner whose process is gone aside at once and claims again, and says which file to delete if no
  jig is running. `jig.cmd` cannot learn `install.ps1`'s pid: its waiter stops when `runtime\node.exe` appears, and
  lets a lock go that it waited ten minutes on. A root this user cannot write fails at once with the command. The
  lock is let go by deleting the owner and a plain `rmdir` (RULES.md, deletion invariant).
- **Only a release's directory.** A versions root counts only when the launcher's directory is `versions/X.Y.Z`: a
  clone in some folder named `versions` is not an install.
- **Nowhere else.** A project's copy or a framework checkout never downloads: without `jig-bash` beside it, it names the
  public installer command and exits 1. The normal path is unchanged: the heal is reached only where no Node was found.
- **jig.cmd's head is kept.** The heal lines come after the line that ends the port's run, so the lines before it stay
  as they were (cmd.exe re-reads the file by offset, above).
- **Not proven here.** The shell part's Git Bash heal (through `install.ps1`) has no test; `jig.cmd`'s heal is tested
  only on a Windows runner. A 0.51.2 install made with `--install-dir` elsewhere is not a root here, as for the
  hand-over: it gets the public installer command.

> **Amendment (2026-12-11, task delete-bash).** The bash Jig is deleted (adr-20261211-the-bash-jig-is-deleted): where
> the launchers above say "while `jig-bash` is still beside it, warns and runs bash", they now always fail with the
> command that fixes the root, exit 1. `scripts/lib/globalskill.sh` stays, self-contained, for 0.51.2's update, and
> `jig version` alone still answers from `scripts/VERSION` without Node. `jig.cmd`'s head is unchanged.
