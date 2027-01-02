---
id: adr-20261221-jig-connects-its-hooks-into-the-runtime-config
type: adr
status: accepted
date: 2026-12-21
domains:
  - install
  - housekeeping
paths:
  - next/ts/src/core/install/hook-entries.ts
  - next/ts/src/core/install/runtime-config.ts
  - next/ts/src/core/install/hooks.ts
  - next/ts/src/core/install/adapters.ts
  - scripts/jig-session-hook
  - scripts/jig-check-hook
  - next/ts/src/core/install/upgrade.ts
  - next/ts/src/core/install/init.ts
  - next/ts/src/core/doctor/doctor.ts
  - next/ts/src/core/housekeeping/branches.ts
  - next/ts/src/core/install/hook-connected.ts
  - next/ts/src/core/install/init-hooks.ts
summary: Why jig init and jig upgrade connect check-on-edit into the runtimes' own settings files themselves (one new group, no other byte changed), remember a removal in the manifest header, and leave the session hooks behind a flag; replaces ADR-0024's never-edits rule.
supersedes: adr-0024-framework-never-edits-runtime-config
reviewed_at: 2027-01-02
---
# Jig connects its own hooks into the runtime's config, and remembers what a person removed

## Context

adr-0024-framework-never-edits-runtime-config had Jig print the lines for a hook and a person paste them. For a person who
does not read a settings file, that means the after-edit check (adr-20261216-a-check-on-every-edit-reports-to-the-agent) never
runs: `jig init` prints a paragraph, the paragraph scrolls away, and the project works without its checks. The owner asked on
2026-12-18 why `jig upgrade` does not connect the hooks, and the answer turned out to be a list of reasons that no longer hold.

ADR-0024 refused for three reasons. There was no JSON parser (bash, ADR-0002): Jig is TypeScript now, and `JSON.parse` is always
there. The manifest knew only whole-file ownership: adr-20260924-jig-owns-a-marked-section-of-the-instructions has since given
it one header fact for a region inside a project's file. And a session hook starts a background process at every session start,
which is a consent of its own (amendment of 2026-09-10): that part stands.

## Decision

- **check-on-edit is connected by `jig init` and `jig upgrade`**, for each runtime in `adapters:`: a group in `hooks.PostToolUse`
  of `.claude/settings.json` (Claude Code) and of `.codex/hooks.json` (Codex). The file is created when it is not there. In a file
  that is there, Jig inserts **one new group at the end of the file's own `hooks.<Event>` list** (a new `<Event>` key, or a new
  `hooks` key, when the file has none) and changes no other byte: not a foreign group, not one with the same matcher, not the
  formatting, indentation, line endings, byte order mark or final newline of the file. The insertion and the group Jig later
  replaces are found by a small scanner of strict JSON (`core/install/runtime-config.ts`), and the result is read back: it must
  be the file's old value plus exactly that one group, or Jig writes nothing.
- **Only plain JSON is edited.** A file with comments or a trailing comma, a root or `hooks` that is not an object, an event
  that is not a list, a key repeated on the path, text that is not UTF-8, a symbolic link, or a directory in the way is
  refused: the file is left as it is, the output says `keep-malformed` with the reason, and the lines to paste go to the
  manual steps. A failed write is the same refusal, never a crash.
- **The group is Jig's own, found by its script's name** (`jig-check-hook`), and what Jig wrote is recorded in the manifest
  header, one fact for each hook: `hook.<runtime>.<hook>: <sha1 of the group's JSON> <file>`. The decision table is that of the
  marked section: nothing of ours and no record: install (unless the script's name is in another settings file the runtime
  reads, `.claude/settings.local.json`, which is gitignored and so is read at the main checkout of the clone as well, for Jig's own tree and a task's worktree hold none: then nothing is written, so the check does not run twice); a group equal to what this
  version writes and no record: `already-placed`, recorded; a group whose hash is the record's, which this version writes
  differently: `replace` (only that group's text); a group that is not the record's: `keep-modified`; more than one:
  `keep-conflict`; a group in another form with no record: the person's own, nothing; **no group but a record: `keep-removed`**.
- **A removal is remembered.** A hook the person deletes does not come back at the next upgrade. To turn it back on they paste
  the lines `jig doctor` and `jig init` show; an identical group is taken as Jig's again (`already-placed`).
- **Running `jig init` or `jig upgrade` is the consent** to write Jig's own group into a runtime's file. The write is visible
  before and after: a line in the output (`install .claude/settings.json (check-on-edit hook)`), `--dry-run` which prints the same
  and writes nothing, and the upgrade's commit and pull request, whose message lists the hooks connected and how to turn one off.
  It changes nothing but Jig's group, and what a person removes stays removed. This replaces the rule of ADR-0024 that no
  script of Jig's edits a runtime's file that exists. It differs from the marked section of `AGENTS.md`, which waits for the
  `jig-init` skill to adopt it because its text is prose that a person edits: a hook group is a machine entry that a person
  only keeps or removes, so there is nothing to adopt, and no group of Jig's with no record is written at once.
- **Session hooks stay a consent of their own.** `jig init --session-hook` connects `SessionStart` and `SessionEnd` and, since
  the flag is the consent, now also into a file that is there. `jig upgrade` never adds them. The notification hook stays in
  the person's own `.claude/settings.local.json`, written by the agent through the `jig-setup` skill after the person has said yes.
- **What stays of ADR-0024.** The scripts of the hooks are framework-owned (`scripts/jig-session-hook`, `jig-check-hook`, the
  end hook), manifested and upgraded like any other script. Detection by `jig status` and `jig doctor` is the read-only substring
  test of the script's name, in either settings file. Codex has no session hook, and says so. `jig init` asks nothing. A Codex
  hook runs only after the person approves it in `/hooks`: Jig cannot see that, so `jig init` and the upgrade name it.
  The hooks keep their names and their call through `bash` (ARCHITECTURE.md, "the runtime hooks"), and an upgrade still deletes
  no file outside `.ai/` and the adapters' skills and agents directories: such a path is kept and reported `keep-outside`
  (RULES.md, removals; ADR-0024 was cited there for the same line).
- The hints a person pastes, the file `jig init` creates and the group inserted are built from one table
  (`core/install/hook-entries.ts`), so they cannot drift apart.

## Alternatives

- **Keep printing the lines.** Rejected: the person this is for never pastes them, and a check that does not run is the failure
  this decision exists to end.
- **Rewrite the whole file with `JSON.stringify`.** Rejected, for the reason ADR-0024 rejected a `jq` round trip: it loses the
  formatting and the order the person chose, and a diff of someone else's file is what makes an upgrade unreviewable.
- **Insert into a foreign group with the same matcher.** Rejected: it edits an object Jig did not write. Claude Code and Codex
  both allow several groups with one matcher, so a new group costs nothing.
- **Support JSONC (comments, trailing commas).** Rejected: a scanner for it would be more than the plain case and would be
  trusted with files it cannot check by `JSON.parse`. A refusal with the lines to paste costs the person one paste.
- **A setting that turns the hooks off.** Rejected: a key the person must find and fill in is what zero configuration avoids.
  Removing the entry says the same and is remembered.
- **A local mark of refusal** (`.ai/config.local.yaml`). Rejected: it would not reach colleagues, where the manifest and
  `settings.json` are committed and shared.
- **Connect the session hooks too.** Rejected: they start a background process at every session start.

## Consequences

- A project that upgrades gets `check-on-edit` once, including a person who earlier chose not to paste it: the output and the
  pull request of the upgrade say how to turn it off for good.
- `jig status` and `jig verify` count a hook's `install` and `replace` lines as pending upgrade, like the section's `replace`;
  `keep-*` lines never block anything.
- An older Jig that rewrites the manifest drops the `hook.*` lines it does not know. After such a rollback, a hook the person had
  removed may be connected once more by the next upgrade, and is then remembered again. There is no protection against it.
- A hook group Jig changes between versions is replaced only while it is what Jig wrote; a person's edit of it is kept and
  reported as `keep-modified`.
- Every new hook Jig connects is one more row of `core/install/hook-entries.ts` and inherits all of the above.

## Amendment (2027-01-01): a file git hides is connected only when asked

The decision above assumed that the file Jig writes is tracked. Where the repository's `.gitignore` hides it, the hook stayed
in one copy of the project while its record went to everybody, and every other copy read "you removed it". **A hook in a
hidden file is connected only on a person's word, in the copy where they give it, so a removal needs no memory: nothing
brings the hook back by itself.** A copy is a clone or a worktree. There is no new state.

- **Hidden** means git does not track the file and a `.gitignore` of the repository hides it (`git -c core.excludesFile=
  check-ignore -v`, the source a `.gitignore`, the pattern not negated). A person's own excludes do not count, so the answer
  is the same in every clone. A git that fails means not hidden.
- **`jig init --hooks`** (`core/install/init-hooks.ts`) writes the hooks of hidden files and nothing else: no manifest, no
  `.gitignore`, no framework file, no source needed. A jig of another version than the project's is refused (link mode is not
  compared). Of a shared file it only reports. `--session-hook` and `--quiet` are its only companions. Exit 1: a file left
  without its hook (not editable, two groups, git could not answer) or a refusal.
- **The first `jig init`** (no manifest yet) connects hidden hooks too; a repeated one says `keep-ignored`. `--session-hook`
  is itself the request for the session hooks.
- **`jig upgrade` never writes a hidden file**, does not leave Jig's tree for one, and says `keep-ignored`, which is not
  pending. In its own tree it judges the file of the checkout it was started in. Nothing of a hidden file goes into its commit,
  pull request or manual steps. `jig doctor` names `jig init --hooks`.
- **One place decides the step** that every message names (`stepFor` and `hooksStep`, `core/install/hooks.ts`), by the code the
  printed command will run and not by the manifest: the version `.ai/scripts` declares, through its link, as it is when the
  person runs the command. The running jig's version or newer: `.ai/scripts/jig init --hooks`. Older, or none declared: that
  code may not know the flag, so a copy says `jig upgrade` first, and a link (or a directory kept where the link belongs), which
  no upgrade renews, names the running jig's own `jig init --hooks`. The refusal of `--hooks` compares the manifest, not in
  link mode. A line of a run that leaves something to merge says so. Versions cannot tell an unreleased build from the release
  of the same number, so until the release that brings `--hooks` an older checkout of that number reads as knowing it.
- **No `hook.*` record is written or read for a hidden file.** An old one stays in the manifest.
- **A changed group.** Each entry of `hook-entries.ts` lists in `formerly` the hashes of its earlier groups; in a hidden file
  that is how Jig knows its own former group (`upgrade` and `doctor` name it, `--hooks` replaces it). The list is appended to,
  never replaced; `test/hook-groups-pinned.test.ts` holds it. It is empty: no group has changed since 1.4.0.

What changes above, for a hidden file only: check-on-edit is connected by the first `jig init` and by `jig init --hooks`, not by
`jig upgrade`; the next step stands in the `keep-malformed` line and `--hooks` prints the lines, which are not in the manual
steps; there is no record, so a removal is not remembered, `keep-removed` and `keep-modified` are never said, and a person's
edit of the group is left silently; consent is the first install, `--hooks` or `--session-hook`, and shows in the command's
output; `jig init --session-hook` works after an old record; a hidden hook's `install` and `replace` are never pending.
`jig doctor` compares the group's hash only there, by `formerly`.

Unchanged: one new group and no other byte, plain JSON only, the read-back, no second copy of a hook named in another
settings file, `jig upgrade` never connects the session hooks, `jig init` asks nothing.

Not covered: a file hidden only by personal excludes behaves as a shared one, with the old fault. A hidden file later tracked
falls under the table above; one committed without the group while an old record lives still reads `keep-removed`.

Rejected: a sentence alone (it had nowhere to lead: `jig init` answered `keep-removed`); a record per copy under
`.ai/runtime/` (it guards only against a repeated `init` restoring a hook, which no longer happens); sending people to a plain
`jig init` (it changes shared files); letting `jig upgrade` write the file (a write outside its commit, pending in every fresh
clone, and removals brought back); `git add -f`; counting personal excludes.

## Amendment (2027-01-02, task JIG-70-codex-windows-hook-command): Codex's Windows command, and the first former group

- **What the string must do.** Codex runs `commandWindows` in the session's folder, in PowerShell (`-NoProfile
  -Command`) or, without one, in `cmd.exe /C` (read in codex 0.167.0, not seen in a live session). So it must work in
  both, find the project's top folder from any subfolder, run Git's bash and never the `bash` on PATH, and keep the
  hook's status 2, which `powershell -Command` answers as 1. It is a git alias that starts with `!`, ending in
  `; exit $LASTEXITCODE`; `test/codex-windows-hook.test.ts` runs it on Windows in CI. This is still the call through
  `bash` that this decision keeps.
- **`formerly` is no longer empty.** The Codex check-on-edit group changed, and its former hash is listed. The sentence
  above ("no group has changed since 1.4.0") held until this change.
- **Approval.** Codex hashes the matcher, the time limit and the command of its own platform, so where a run replaces
  exactly that former group it asks only Windows users to approve the hook again. Any other install or replacement asks
  as before.

Rejected: a loop over `git rev-parse --show-toplevel` in `cmd` syntax (a syntax error in PowerShell, and the console
code page spoils a path that is not ASCII); a PowerShell one-liner (does not run in `cmd`); starting the port with node
(the top folder still has to be found, and the script's filtering of the port's output is lost); an alias without quotes
that names the script alone (it relies on the exec bit and takes `bash` from PATH through the shebang).
