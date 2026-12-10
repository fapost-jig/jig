---
id: adr-20261209-the-port-becomes-jig-with-bash-as-its-fallback
type: adr
status: accepted
date: 2026-12-09
domains:
  - install
paths:
  - scripts/jig
  - scripts/jig.cmd
  - scripts/jig-bash
  - tests/run.sh
  - next/ts/test/jig-launcher.test.ts
  - .ai/knowledge/adr/0037-windows-runs-jig-through-git-bash.md
  - "scripts/jig-session-*"
summary: Why scripts/jig launches the TypeScript port for the whole run where it can start and hands it to the bash Jig (scripts/jig-bash) elsewhere, and the order of the rest of the cut-over.
reviewed_at: 2026-12-09
---
# `scripts/jig` launches the TypeScript port for the whole run where it can start and hands the run to the bash Jig, moved to `scripts/jig-bash`, everywhere else; the cut-over then goes in ordered parts

## Context

Every command is ported (spec `stack-migration`, Phase 5), yet `jig` still means bash: `scripts/jig` was the bash
dispatcher, and the port was reachable only as `scripts/jig-next-ts`. Phase 6 makes the port Jig and deletes the bash
code and its tests. Three facts shape how:

- **Nothing places a runnable port in an installation yet.** The installer clones a release tag; `next/ts/dist/` and
  `next/ts/node_modules/` are gitignored, so a version directory has neither `jig.mjs` nor the port's dependencies, and
  a copy-mode project copies `scripts/` and so gets no `jig.mjs` either. From the sources without its dependencies the
  port runs only part of the way: `yaml` is loaded lazily, but `zod` comes with `schemas/*`, which every write of task
  state reaches, so such a run fails in the middle of its work.
- **Every caller names `.ai/scripts/jig` and `scripts/jig`** — CI in installed projects, colleagues' clones, the
  profiles, the runtimes' hooks, the skills (ADR-0024 forbids rewiring them, and the spec keeps the names).
- **The bash tests and the parity recordings are bash's** until they are deleted: the replays compare the port with
  what bash did, so the runner must keep running bash.

The whole of Phase 6 is weeks of work, not one change, so it goes in parts, each a pull request that leaves the epic
green.

## Decision

1. **`scripts/jig` is the launcher of Jig**, a sh/JavaScript polyglot like `scripts/jig-next-ts`. Its shell part picks
   the Node (the install root's `runtime/` in a version directory, else PATH) and runs the port when the files beside
   it allow it: `jig.mjs` beside it, or a framework checkout whose `next/ts/node_modules` holds `zod` and `yaml`.
   Otherwise it execs `bash scripts/jig-bash`. Its JavaScript part checks the Node's version and hands a Node too old
   for the port to bash as well, passing on bash's exit status or signal. `scripts/jig.cmd` makes the same choice and
   starts Node directly; its bash branch is the Git Bash one it had (ADR-0037, amended for this).
2. **The choice is made once, for the whole run.** A run is the port or bash from start to end: bash's calls of
   itself go through `$JIG_SELF`, which is `scripts/jig-bash`, and the port's stay in the port. Bash still starts
   another checkout's or project's `jig` as a run of its own — the status page's redraw through a project's
   `.ai/scripts/jig`, `jig upgrade`'s check of the installed copy and its hand-off to a newer source, `self-update`
   handing itself to the global jig — and so does the port (the status page's redraw in another checkout); such a
   run makes its own choice at its own launcher. This is not the
   dispatcher the spec rejected, which sent some commands of one run to the port and others to bash.
3. **The bash dispatcher is `scripts/jig-bash`**, unchanged otherwise. The test runner calls it (`tests/run.sh`
   `JIG_BIN`), so the bash tests and the recordings taken from them stay bash's. Bash's `self-update` compares the
   running checkout with the global jig's, not the two files, since the global jig is now the launcher beside it.
4. **`scripts/jig-next-ts` stays as it is**, the port with no fallback: the notification hook relies on it refusing,
   and `jig upgrade` hands a run to a source's port through it. It goes with the bash code.
5. **The rest of the cut-over goes in this order**, each part its own task: a release carries `scripts/jig.mjs`, so
   the global jig and copy-mode projects run the port and the fallback is left for a machine without Node; the
   notification hook and the session hooks start only the port; `JIG_VERSION` moves out of `scripts/lib/version.sh`;
   the installer and the release script stop sourcing `scripts/lib`; the parity check runs once more on every
   operating system and then goes, with the recorder, the recordings and their cache; the bash tests the replays did
   not cover become the port's tests or are written off with a reason; `scripts/jig-bash`, `scripts/lib/` and the
   fallback are deleted, and `jig-next-ts` with them; CI runs the TypeScript suite, checks rollback to 0.51.2 and
   measures Windows against the ten minutes the spec asks for.

## Alternatives

- **Switch `scripts/jig` to the port with no fallback.** Rejected: every installation and every copy-mode project
  would fail at once, since none has the bundle, and a checkout without its dependencies would fail in the middle of
  a write.
- **Fall back when the port fails.** Rejected: a port that failed half way may have written; running bash after it
  would do the work twice. The fallback is decided before the port starts, from files only.
- **Let `scripts/jig-next-ts` fall back too, and make `scripts/jig` a copy of it.** Rejected for now: the notification
  hook depends on its refusal to fall back to bash's sender without sending twice. One launcher remains when
  `jig-next-ts` goes.
- **Point the test runner at the launcher.** Rejected: the bash tests would run the port wherever the release copy
  had its dependencies, and the recordings would no longer be bash's.
- **An environment variable choosing the engine.** Rejected: a key a person must know; bash stays reachable as
  `scripts/jig-bash` until it is deleted.

## Consequences

- Where the port can start — a framework checkout with its dependencies installed, a directory with the bundle — it is
  `jig` now, called by the global jig, the projects' `.ai/scripts/jig`, `jig.cmd` and the session hook alike.
  Elsewhere nothing changes yet: bash runs as before, through one more exec.
- Where the port is `jig`, what it still refuses is refused: `jig version --json`, and the parts of `jig status` it
  names as not ported (the notification hook line under `notify.interactive: true`, among others). Those are ported
  before a release carries the bundle, so no installation meets them.
- Which engine ran is named by `jig doctor` (the launcher tells it); the rule is the files above, which
  `next/ts/test/jig-launcher.test.ts` holds (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).
- Any change under `scripts/` takes the parity recordings anew on every operating system (their key hashes every
  tracked file outside `next/`, `docs/`, `.ai/` and `.github/`), which the rename does once.
- In replays that link the port's dependencies into the release copy, a nested `.ai/scripts/jig` call now runs the
  port, where it ran bash before; a difference that causes is the epic's full run's to find.
- Rollback stays safe: formats are unchanged, and 0.51.2's `jig upgrade` puts its own bash `scripts/jig` back and
  removes `scripts/jig-bash`, a framework file its source no longer has.

> **Amendment (2026-12-09, task cut-over-release-bundle).** The first part after this one shipped: a release tag sits
> on a commit on top of `main` that adds `scripts/jig.mjs`, so the global jig and copy-mode projects run the port, and
> the fallback is left for a machine without a Node new enough and for a copy without the bundle. The launcher reports
> its choice to `jig doctor` (`globalThis.jigLauncher` for the port, `JIG_ENGINE` with the reason for bash, unset by
> `scripts/jig-bash` as it starts); that variable selects nothing
> (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).

> **Amendment (2026-12-09, task notify-hook-port-only).** The notification hook no longer relies on
> `scripts/jig-next-ts` refusing (decision 4 and the third alternative): it starts the port through `scripts/jig` with
> the hidden word `__notify-hook`, and bash's sender is gone. Where the launcher falls back, `scripts/jig-bash` refuses
> that word before it reads a setting or records anything, so the hook still never sends twice; there it sends nothing,
> which `jig status` and `jig doctor` of either engine say instead of "connected", judging by the project's own
> `.ai/scripts/jig` with the launcher's test. That launcher looks for the install root's `runtime/` Node only from a
> version directory, so a copy-mode project on a machine whose only Node is the installer's runs bash, and its hook
> sends nothing. `jig-next-ts` stays only for `jig upgrade`'s hand-off to a source's port, until it goes with the bash
> code.

> **Amendment (2026-12-09, task launcher-runtime-node).** The launcher's Node (decision 1) is the `runtime/` of the
> machine-wide install wherever the launcher sits, not only in a version directory, and still before PATH's `node`: the
> installers place a runtime exactly where the system's Node is missing or older than 22.18, so PATH first would send
> such a machine to bash. The install root is, in this order, the one the launcher is a version directory of; the one
> the `jig` on PATH (`jig.cmd` for `scripts/jig.cmd`) is a version directory of, after its links, which covers an install
> made with `--install-dir` and Windows, where the version's `scripts\` is on PATH; and the default root,
> `$HOME/.local/share/jig` (`%USERPROFILE%\.local\share\jig` for `jig.cmd`), for a run whose PATH lacks the `jig` link, as
> a desktop app's hook may. Only the Node is taken from the install, never its code: a project's copy runs its own
> files. The installer writes no record of its root, so nothing new is upgraded or uninstalled and no key is filled.
> The version floor is unchanged (the JavaScript part checks it), and bash's reason is now `no Node on PATH or in the
> install root's runtime`. `hookStartsPort` and `_status_notify_hook_sends` (since task session-hooks-port `_status_hooks_reach_port`) look in the same roots, so a copy-mode
> project on a machine whose only Node is the installer's runs the port and its notification hook sends.

> **Amendment (2026-12-09, task session-hooks-port).** The session hooks start only the port too, as the notification
> hook does: `jig-session-hook` runs `.ai/scripts/jig __session-hook` detached, and the port reads the cadence and, when
> housekeeping is due, runs it with the checkout recorded and its report in `housekeeping.log`;
> `jig-session-end-hook` hands the runtime's JSON, detached as well (a runtime kills an end hook that runs long), to
> `__session-end-hook`, which marks the session's records `ended:`.
> The session start's idle path starts Node in the background and reads files only, no git (ADR-0038). Neither word
> records the checkout before it runs: a session starting is not work, and a recorded run would take the
> end's own marks off again. Neither hook sources `scripts/lib` any more. Where the launcher falls back, `jig-bash`
> refuses both words before it reads a setting or records anything, so there housekeeping is not triggered and a
> session's records lapse by `checkout.busy_ttl` only; `jig status` and `jig doctor` of either engine say the installed
> hooks do nothing there, by the same test of the project's launcher (`hookStartsPort`, `_status_hooks_reach_port`).
> Bash learns no hook code it would lose with the fallback.

> **Amendment (2026-12-09, task launcher-sourced).** Callers keep how they call the launcher, not only its name: Jig UI
> on Windows sources it in Git Bash (`. .ai/scripts/jig <args>`, and `. "$(command -v jig)" version --json` for the
> machine's version), as 0.51.2's dispatcher allowed. Sourced from bash, `$0` is the caller's and an `exec` would replace
> the caller's shell, so the shell part tells a source from a run by whether it may `return` at its top level, then
> sources itself again in a subshell with its path from `BASH_SOURCE`: there the port or the fallback runs exactly as
> when run as a program, the caller gets the run's exit as the source's status, and nothing of the launcher is left in
> its shell. 0.51.2 also left `set -eu` and its functions behind and ended a caller on any failure; a caller that runs
> it as `bash -c` sees the same output and exit either way. Sourcing from a shell other than bash (no `BASH_SOURCE`) is
> not supported, as before.

> **Amendment (task machine-upgrade-0512).** Decision 5's deletion of `scripts/lib/` keeps one file,
> `scripts/lib/globalskill.sh`: 0.51.2's `jig self-update` sources it by that path from the release it moved to in
> place and calls `jig_global_skill_place`, whose first step places Node in such a root
> (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, its amendment of machine-upgrade-0512). It
> must stay sourceable on its own, without `common.sh`. And with `scripts/jig-bash` gone, the launchers (`scripts/jig`,
> `scripts/jig.cmd`) still answer `version` alone, from `scripts/VERSION`, as exactly `jig X.Y.Z` when they cannot
> start the port: 0.51.2 asks the release so and goes back to the old one on any other answer.

## Amendment: a Node too old at the machine's root (task launcher-heals-runtime)

At the machine's root the JavaScript part no longer hands a Node too old to bash: it places the root's runtime and
runs the call on it, and without `jig-bash` a failed heal names the command and exits 1; the shell part and
`jig.cmd` do the same where there is no Node at all. Elsewhere decision 1 holds. See
adr-20261208-the-machine-wide-install-keeps-one-directory-per-version, amendment "the launcher heals a root left
without Node".

## Amendment: the last parity run (task retire-parity)

Decision 5's last parity run "on every operating system" ran in full on Linux only: run 48510712683 replayed every
share, 316 of 317 green and the 317th a broken-pipe race of bash's own, entered as intended. Windows replays were
switched off in CI by the owner on 2026-12-10, in the owner's words «давай виндовс отключаем. прогоним тесты виндовс уже на тс» ("let us switch Windows off; we will run the Windows tests on the TypeScript port") (task windows-port-parity: a
share took about half an hour under Git Bash); that decision amends Decision 5 for Windows. macOS did not finish one: its shares were cancelled for want of a runner (runs 48400361362 and 48510712683). The owner waived the macOS run as well on 2026-12-10, in the owner's words «да, допиши, macOS тоже отменили» ("yes, add it: macOS was cancelled too"); that decision amends Decision 5 for macOS.
The check was retired on that evidence; what the retirement leaves untested on the port is in
adr-20261210-parity-is-retired-after-its-last-run.
