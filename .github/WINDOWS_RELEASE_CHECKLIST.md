# Windows release checklist

Run before tagging a release that changes how Jig is installed or run on Windows
(`install.ps1`, `install.sh`, `scripts/jig.cmd`, directory links, `jig doctor`).

CI runs on `windows-latest`, which is an administrator with Git already installed. It
cannot show what a first-time user sees, so this list is walked by a person on a clean
machine. Record the result in the release pull request: date, Windows version, and every
item that did not pass.

## Machine

- A clean Windows 11 virtual machine, restored from a snapshot for each run.
- Claude Code installed from its official installer. Git for Windows **not** installed.
- Two accounts: a standard user without administrator rights, and an administrator.
  Run the list once for each.

## Install

1. Open Windows PowerShell 5.1 (not PowerShell 7) and paste the one line from README.
2. Git for Windows gets installed. As the standard user, note whether Windows asked for
   an administrator password, and whether the installer then continued without rights.
3. The installer asks at most four questions: project folder, make it a git repository,
   name and e-mail for git, set up jig (one more comes first on the development channel,
   below). The first one is the check CI cannot make: you
   pasted the line without changing directory, so the current directory is your profile,
   and the installer must **refuse** it instead of offering it as the folder. Note whether
   the refusal reads as an instruction -- a yellow `warn` block that names the folder, says
   that jig itself is installed, and sets the three commands to run (`mkdir`, `cd`,
   `jig init`) off under the sentence that introduces them -- and that typing a folder name
   at the same question then works. Each question starts with a cyan `ask` on the same line
   as the question and its answer. Note the time from paste to the last answer, download
   time excluded.
4. Each step's result is a green `ok` (or a yellow `warn`) line, and no line shows raw
   escape codes such as `←[32m`. `jig doctor` lists what needs you first, then the passing
   checks in one `ok    N passed: …` line, and ends with `doctor: N ok, N warn, 0 fail`.
   Note every `warn`.
5. The closing line tells you what to say to the agent.

## Development channel

- Run the installer again with `-Ref main` on a `main` that is past the release tag, in a new
  empty folder. Before the folder question it says the Jig is on the development channel and
  names `jig init --unreleased`; the question after it shows `[y/N]`. Enter skips the project
  with a yellow `warn` and the run ends in success; `y` sets the project up, and its
  `.ai/manifest` records `jig.version: X.Y.Z+<sha>`.

## First session

6. Open the project folder in Claude Code. Say the phrase from step 5. The agent runs
   `jig task …` commands and they succeed.
7. After the session starts, `.ai/runtime/last-housekeeping` exists: the session hook ran.
8. In the project, `git log --stat` shows one first commit; `git ls-files -s .ai/scripts/jig`
   shows mode `100755`.

## Codex

9. In native Codex (PowerShell), ask the agent to run `.ai/scripts/jig status`. It
   succeeds through `jig.cmd`.

## Parallel work

10. `jig task new demo` and `jig task start demo --worktree` succeed; `jig doctor` reports
    directory links as `junction`.
11. Commit something on the task branch, merge it into `main`, close the task
    (`jig task set demo class T0`, `status ready`, `knowledge_consolidated true`, then
    `status consolidated`), run
    `jig housekeeping`. The worktree directory is gone, and the project's
    `.ai/workspace/` still holds every other task.

## Repeat and remove

12. Paste the install line again: nothing is reinstalled, no second PATH entry, no new commit.
    After a release that has a newer version, the same line leaves one entry, at the place of the
    old one, naming the new version's `scripts` (or the bin directory where links can be made);
    the previous version's directory is still under `%USERPROFILE%\.local\share\jig\versions`.
13. From 0.51.2 without Node (task machine-upgrade-0512; CI cannot run it): on a machine with 0.51.2 installed and
    no `node` on PATH, press Jig UI's "Update Jig" (or run `jig self-update` in Git Bash). `%USERPROFILE%\.local\share\jig`
    is still one folder, now at the new release, with `runtime\node.exe` in it; `git status` there lists nothing; the
    PATH entry is unchanged; `jig doctor` names the port as the engine; `jig self-update` again says it is current.
14. The `-Uninstall` line from README, exactly as written there
    (`& ([scriptblock]::Create((irm …/install.ps1))) -Uninstall`): the jig PATH entry and
    `%USERPROFILE%\.local\share\jig` (every version under it) are gone; Git for Windows is still installed. CI runs
    `-Uninstall` only as `-File`, so this is the one check of the README form.
