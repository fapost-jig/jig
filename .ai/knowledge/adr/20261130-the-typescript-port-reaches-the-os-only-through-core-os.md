---
id: adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os
type: adr
status: accepted
date: 2026-11-30
domains:
  - core
paths:
  - "next/ts/**"
  - .github/scripts/ci-os-adapters.sh
  - tests/ci-os-adapters.t.sh
summary: Why the TypeScript port touches paths, files and processes only through next/ts/src/core/os/, in one path form (/, C:/x, case-folded on Windows only, identity on POSIX), enforced by the architecture test and tested by the os-adapters job on Linux on every run and on macOS and Windows wherever the OS layer can differ.
reviewed_at: 2026-12-16
---
# The TypeScript port reaches the operating system only through `core/os/`

## Context

The TypeScript port (`next/ts/`) is the same Node program on Linux, macOS and Windows, but the
operating system under it is not: separators and drive letters, case-insensitive names, files held
open by another process, symlinks a user may not create, `git.exe` and `.cmd` shims, `PATH` spelled
`Path`, CRLF. Jig is mostly files and `git`, so a port can match bash on macOS and differ on Windows.
The Windows parity run found exactly that: `core/context/ledger.ts` built `${dir}/` and `${root}/`
over `C:\...` paths and compared them as strings, so a document inside the repository looked outside
it. Twenty-odd modules imported `node:path` and `node:fs` and each handled these differences — or
did not — on its own. Parity runs on Windows only nightly and per phase (spec stack-migration,
"Where parity runs"), so a divergence written into a port could live for a whole phase. The owner
decided on 2026-11-30 to put one adapter layer between the port and the OS before the leaf ports
start.

## Decision

- **One directory owns the OS.** Only `next/ts/src/core/os/**` imports `node:path`, `node:fs` and
  `node:os` — `paths.ts` for paths, `files.ts` for files — and only `core/os/process.ts` imports
  `node:child_process`. Nothing else in `src/` reads `process.platform`. `test/architecture.test.ts`
  holds this, including the subpath forms (`path/win32`, `fs/promises`) and the built-in reached
  without an import.
- **One form of a path inside the port.** A path is normalised on entry (`paths.fromOs`): `/`
  separators; on Windows `C:\x`, `c:/x` and `/c/x` are the one absolute path `C:/x`. A
  repository-relative path has no leading `./`. Paths are compared through the adapter (`same`,
  `inside`, `relTo`), case-folded on Windows only — bash compares bytes on macOS, and parity follows
  it. A path goes back to the OS only through the adapter (`toOs`). On Linux and macOS `fromOs` and
  `toOs` are the identity, byte for byte: nothing collapses `..`, `.` or `//`, so parity with bash is
  untouched there.
- **Files.** A write goes through a temporary file and a rename, the temporary's name chosen by the
  caller as the bash code it ports chooses it; on Windows a rename refused because another process
  holds the target (EPERM, EBUSY, EACCES) is retried a bounded number of times. Links are read, never
  created by the port; `symlinkSupported` is a probe for tests and later ports.
- **Processes.** `core/exec.ts` stays the one executor and starts programs through
  `core/os/process.ts`, which on Windows resolves a program through `PATH`/`Path` and `PATHEXT`, runs
  an `.exe` directly and a `.cmd`/`.bat` shim through `cmd.exe /d /s /c` with every argument quoted,
  refusing an argument `cmd.exe` cannot be given safely (`%`, `!`, `"`, a line break) instead of
  escaping it: a shim that forwards `%*` makes `cmd.exe` read the line a second time, where a `"`
  toggles its quoting and a later `&` would start a command. The child's environment is built without a duplicate `PATH`/`Path`. Line-oriented output is
  split with `outputLines`, which drops the CR of a CRLF.
- **Storage keeps its boundary.** `core/os/files.ts` is imported only by `core/storage/**` (and the
  adapter itself), so the rule of the 1.0 ADR — every read and write of Jig's state goes through the
  storage module — still holds; `core/os/process.ts` only by `core/exec.ts`.
- **The adapters' tests run on every OS on every pull request** (`npm run test:os`, the `os-adapters`
  job of `ci.yml`, required through `ci-ok`), including the light pull requests into the epic. They
  are not parity: the Windows rules of `paths` run on every OS, the real Windows behaviour on the
  Windows runner.
- **An exemption is named and expires.** A module that cannot move yet is listed in the
  architecture test with its reason, and the test fails once the module no longer needs it.

## Alternatives

- **A linter rule (ESLint `no-restricted-imports`).** Rejected: the port checks its boundaries with
  one test and no dependency, and a linter would add a toolchain for one rule.
- **Normalise only where a comparison happens (`slashed()` at the call).** That was the state that
  produced the bug: each port must remember it, and a missed call is invisible on macOS.
- **Case-fold on macOS too, since APFS is case-insensitive by default.** Rejected: bash compares
  bytes there, and parity is with bash.
- **Escape every argument for `cmd.exe`.** Rejected: `%` and `!` expansion cannot be escaped reliably
  in every `cmd.exe` mode, and a `"` is read twice when the shim forwards `%*`; a refused argument is a
  clear error, a mis-escaped one runs something else.
- **Leave `#!` scripts to Git Bash and write the tests' stubs as `.cmd` on Windows** (amendment).
  Rejected: a user's own extensionless wrapper under Git Bash is the deciding case, and bash ran it;
  the port would silently run the real program behind it instead.

## Consequences

- A port writes no OS handling of its own; a Windows divergence is fixed once, in the adapter, and
  its test runs on Windows on the next pull request instead of the next phase run.
- The adapters are a contract: a new need (another file operation, another program) is added there,
  with its test, never as a local `node:fs` import.
- `core/context/ledger.ts` is exempted (`WAITING` in the architecture test): task `cached-recordings`
  fixed its Windows path divergences, and task `replay-gaps` moves it onto the adapters and drops the
  exemption.

> **Amendment (2026-11-30, task replay-gaps).** `core/context/ledger.ts` is on the adapters: its
> path comparisons (the `Linked:` paths, the repository root) go through `paths`, and `WAITING` in
> the architecture test is empty.

> **Amendment (2026-12-10, task windows-port-parity).** An extensionless file starting with `#!` is a
> program too, as Git Bash finds it: in each `PATH` directory it comes before the `PATHEXT` names, and
> the first directory with either wins, so a user's own wrapper (and a test's stub) runs in place of a
> real program later on `PATH`. It runs by the interpreter its `#!` line names (`/usr/bin/env X` is X,
> any other its last part, `/bin/sh` is `sh`), found on `PATH` as an executable or a shim; a POSIX
> shell (`sh`, `bash`, ...) only as an MSYS program (one beside `msys-2.0.dll`, or Git for Windows'
> launcher in `<git>/bin`, whose runtime is in `<git>/usr/bin`), never WSL's `System32\bash.exe`, which
> would run the script in Linux; and so is a POSIX shell the port asks for by name (`bash` for a
> project's `verify.sh` or gate hook, `sh -c` for its setup command, `bash` for an installer). A script
> whose interpreter is not there (PowerShell with only Git's `cmd` directory on `PATH`) is passed over,
> so a shell wrapper beside a `.cmd` (npm, composer) still leads to the `.cmd`. Unlike bash, the port
> does not take `/bin/sh` from Git Bash's root when `PATH` lacks it. An MSYS program — a shell started by
> name or a script's interpreter — reads its own command line and expands globs in it, so that line is
> written for it as Git for Windows quotes for MSYS: an argument with a blank or one of
> `\ " ' { } [ ] ( ) ? * ~` goes in double quotes with `\` and `"` escaped; in one that starts with a
> drive (`C:`) the runtime reads backslashes literally, so they are left as they are, and such an argument
> holding a `"` or ending in `\` is refused, as an argument `cmd.exe` cannot be given is.
>
> The port also makes links now, against "Links are read, never created by the port" above: a link to
> a directory for a task worktree (`core/os/files.ts`), a symbolic link where Windows allows one
> (Developer Mode, an administrator) and an NTFS junction otherwise; `jig doctor` names the kind it
> will make.

> **Amendment (2026-12-16): the `os-adapters` job runs on Linux alone.** The adapters' tests still run on every
> OS on every pull request that runs the suite, as part of the `ts` job, whose suite (`test/**/*.test.ts`) holds
> `test/os/*.test.ts` and `test/architecture.test.ts`; the `os-adapters` job, required through `ci-ok`, runs them
> on Linux on every run, light ones included. A light pull request into a base listed in
> `.github/scripts/ci-untested-base.sh` no longer runs them on macOS and Windows; the push that merges it into
> the epic does, through `ts`. See adr-20261216-a-release-pull-request-runs-every-platform.

> **Amendment (2026-12-16, second): `os-adapters` runs on macOS and Windows where the OS layer can differ.** The first amendment of the day is replaced (owner, 2026-12-16).
> `os-adapters` runs on Linux on every run, light ones included. On macOS and Windows (Git Bash) it runs on a push to
> `main` or to an epic branch, the nightly run, a manual dispatch and a release pull request, and on any other pull
> request only when that pull request changes the OS layer: `next/ts/src/core/os/**`, `next/ts/test/os/**`,
> `next/ts/test/architecture.test.ts`, `next/ts/package.json`, `next/ts/package-lock.json`,
> `.github/scripts/ci-os-adapters.sh`, or the `os-adapters` job of `ci.yml`. `scope` decides it
> (`.github/scripts/ci-os-adapters.sh`, given the event, its `windows` answer and the pull request's base; anything it
> cannot tell runs all three) and publishes `os_adapters_platforms` and the job's matrix; `ci-ok.sh` refuses `linux`
> on any run but a pull request that is not a release, and, with its own copy of the path list, on a pull request
> whose diff touches the OS layer. Why: what `test:os` finds depends on the adapters' code, Node and the runner's
> image, and the owner chose the list above as what a pull request must touch to change the answer on macOS or
> Windows. The tests also load a few files outside it (`test/helpers.ts`, and `core/exec.ts`, `core/errors.ts`,
> `core/clock.ts`, `core/context.ts` through the adapters); a change there that breaks only on macOS or Windows
> shows on `main` or in the nightly run, not on the pull request. That risk is accepted because macOS runners are the
> scarcest (GitHub dropped macOS jobs on #880, #881 and #913). An image update is caught on `main` and by the nightly
> run. On a pull request that is not a release `ts` runs on Linux alone (adr-20261212, amendment "a pull request runs
> `ts` on Linux alone"), so a change to the OS layer is checked on macOS and Windows before the merge by these legs,
> and every other change is checked there by the whole suite on the push to `main`. This narrows the Decision's
> "tested on every OS on every pull request" to every pull request that changes what those tests read.

> **Amendment (2026-12-26): `os-adapters` leaves macOS out where the run asks for no macOS runner.** On an ordinary push to `main`,
> and on a pull request during the macOS pause, it runs on Linux and Windows (`os_adapters_platforms=linux-windows`;
> adr-20261226-ordinary-runs-ask-for-no-macos-runner).
