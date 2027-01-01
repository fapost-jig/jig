---
id: adr-20261216-a-check-on-every-edit-reports-to-the-agent
type: adr
status: accepted
date: 2026-12-16
domains:
  - install
  - verify
paths:
  - scripts/jig-check-hook
  - "next/ts/src/core/editcheck/**"
summary: Why the runtime's after-edit hook runs the project's own fast checks of the edited file and reports a finding to the agent in the same turn (status 2), and what it never does.
reviewed_at: 2027-01-01
---
# ADR: A check on every edit reports to the agent in the same turn

## Context

An agent learns that its edit broke the linter, the types or the formatting only when `jig verify`
runs, or at the first review: several edits later, when the cause is no longer in front of it. Both
runtimes call a hook after each edit (Claude Code's `PostToolUse` on `Edit|Write|MultiEdit`, Codex's on
`apply_patch`), and a hook that ends with status 2 shows its stderr to the model in that same turn.

Two things stand in the way of reusing `jig verify` for this. `verify` is work in a checkout: it
records itself, takes the one-run-per-clone lock (`verify.busy_ttl`), refuses while framework files
are not installed, runs tests, and leaves the project-wide checks to CI under `verify.full_run: ci`. A
hook on every edit must neither wait for another `verify` nor leave records. And the hooks of Jig so
far (`jig-session-hook`, `jig-session-end-hook`, `jig-notify-hook`) answer nothing: they start the
port detached, exit 0 and print nothing, because their work is not the runtime's business. This one's
answer is.

## Decision

- `scripts/jig-check-hook` is a framework-owned script, installed as `.ai/scripts/jig-check-hook`
  like the other hooks. It hands the runtime's JSON to the port's hidden word `__check-hook` through
  the launcher and, **unlike the other hooks, waits and passes the port's status and stderr on**: 2
  with the findings, or 0 and nothing. Every trouble of its own — no launcher, no Node, any status but
  2 — is 0 and nothing, so that only a real finding of a project's own check reaches the agent.
- The port's run (`next/ts/src/core/editcheck/`) records no checkout and takes no lock. It reads the
  edited files from the payload (Claude Code's `tool_input.file_path`; Codex's `apply_patch` patch:
  `Add File`, `Update File`, `Move to`, never `Delete File`) and, for each file inside the project that
  is code, exists and is not git-ignored, runs the fast checks of the file's stack. Never a test, never
  a check that rewrites the file.
- The stack is the file's, by the **nearest manifest** walking up to the project root (`package.json`,
  `composer.json`, `pyproject.toml` and its kin; shell by extension or shebang), not the activated
  `profiles:`: a sub-package is checked though the root activates no such profile. The verdict still
  comes from the profiles: the tool is the project's own (`node_modules/.bin`, `vendor/bin`, the Python
  environment; shellcheck from PATH) and the arguments are the narrowed ones of the profile's check
  table with the project's layers over it (`Profiles.merged`), the stock ones where the profile is not
  installed (adr-20260918-profiles-narrow-per-check-with-project-tools).
- The first version knows four stacks. TypeScript/JavaScript: eslint when the project has a
  configuration, prettier `--check` when it has prettier and its configuration, tsc. PHP: phpstan
  when `phpstan.neon(.dist)` exists, pint `--test`. Python: ruff, `ruff format --check`, mypy when the
  project configures it. Shell: shellcheck. Other stacks are silent until asked for.
- tsc works only on the whole project: it runs whole and its output is **filtered to the diagnostics of
  the edited file**. mypy runs on the edited file, which it checks with the modules it imports, and its output
  is cut to that file the same way. What the edit caused in other files stays with verify and review, and an
  error that was in the project already is not repeated on every edit.
- Each check is bounded at 15 seconds with its whole process tree; the checks of one edit run in
  parallel. A check stopped at the limit is silent and is remembered in `.ai/runtime/check-on-edit`
  (local, outside git) and skipped for 24 hours, so a slow project-wide check does not cost every
  edit its limit. The runtime's own hook timeout in the snippets is 60 seconds.
- Where the checks run is `jig verify`'s own answer (`resolveRunEnv`, core/verify/runenv.ts), asked through
  `core/editcheck/placement.ts`. Where verify would run them in an environment (a prefix: `run.exec`, Sail, a
  compose service that mounts the project, a devcontainer, DDEV, Lando) or would refuse, the hook is silent:
  running host tools by guess is ruled out by adr-20261001-checks-run-where-the-project-runs, and a
  container round trip per edit is a decision of its own. Where verify puts a directory first on PATH
  (`run.path`, Herd), the hook does the same for every tool it looks for or starts. The answer may ask
  docker, so it is kept for ten minutes in `.ai/runtime/check-on-edit-env`, keyed by the project's root and
  the values of `run.exec` and `run.path`; on this repository asking costs about 45 ms and the kept answer a
  file read. A resolver that fails is silence. The environment's prefix is never
  started from the hook: verify starts it only to probe an environment it has already chosen, which is
  silence for the hook whatever the probe says, and a prefix that is a wrapper script could outlive any
  limit put on it. docker's questions are cut off after 5 seconds, and an answer a cut-off question led
  to is silence, kept like any other: a hung docker daemon costs one edit a few seconds, not every edit
  the runtime's hook timeout.
- A file name that starts with `-` reaches a tool as `./name`, never as an option.
- Output on failure: status 2, stderr beginning `jig check-on-edit: <file>: <check> failed (<command>)`,
  then the tool's output, at most 40 lines per check and 8000 characters in all.
- Connection follows adr-0024. `jig init --session-hook`, which creates `.claude/settings.json` whole
  where none exists, puts the `PostToolUse` entry there too. In an existing file the adapter prints
  the lines (Claude Code) or a `.codex/hooks.json` snippet (Codex, with a note that Codex asks to approve
  the hook in `/hooks`), found connected by the substring `jig-check-hook`. `jig status`, `jig init` and
  `jig doctor` show it as `check-on-edit hook (<runtime>): installed | not installed`.

## Alternatives

- **`jig verify --files` from the hook.** Rejected for the reasons in Context: it is work in a
  checkout, with a record, a lock and a refusal on pending framework files, and it skips the
  project-wide checks that are the most useful here.
- **Only the activated profiles.** Rejected: this repository activates `generic` and `shell`, and its
  TypeScript lives in `next/ts`; a profile-driven hook would have been silent for all of it. Every
  monorepo has the same shape.
- **Show every tsc diagnostic.** Rejected: errors that were there before the edit would repeat on every
  edit of every other file and teach the agent to ignore the hook.
- **No check on an edit that only the whole project can answer.** Rejected: type errors are the findings
  that cost the most rounds later.
- **No limit of Jig's own, the runtime's timeout only.** Rejected: a slow project-wide check would cost
  the runtime's whole timeout on every edit.
- **Run behind the environment's prefix.** Deferred: a container round trip per edit is its own decision.
- **Printed lines only, everywhere.** Rejected: opt-in by paste leaves most projects without the hook, and
  the hook is silent where a project has nothing to check.

## Consequences

- An agent sees lint, type and format findings of a file the moment it writes it, from the project's
  own tools and rules, with no configuration of Jig's.
- The check hook is the one hook that answers. A launcher that cannot start the port still makes it do
  nothing, and `jig status` shows `installed` only by the substring test; whether it reaches the port is
  `session hook`'s question, asked of the same launcher.
- Two new files under `.ai/runtime/` (`check-on-edit`, `check-on-edit-env`), gitignored with the rest of it.
- Not checked on a live Codex nor on Windows when it was written (docs/known-issues.mdx). Errors that an
  edit causes in other files, and projects that run in an environment, are left to verify.
- Adding a stack is adding its manifest, its tool lookup and its check-table role to `editcheck/plan.ts`.

## Hypothesis

Expected effect: with the hook on, tasks show fewer findings of the kind lint, types and formatting at
`jig verify` and at the first review, and fewer red `verify` runs on lint and typecheck, than the tasks
before it. Cost: seconds per edit (the median and the longest of ten real runs are in the pull request
that introduced it), and one more place a project's own tool can be slow. To be judged by the task
`improvement-hypotheses` of the spec `self-improvement`, from the tasks' own records before and after;
this decision builds no machinery for the verdict.

> **Amendment (2026-12-17).** The hook no longer speaks only of findings. At the first edit of a file in a session it also hands
> the agent the rows `jig context` resolves for the file, once per document per session: at status 0 on stdout as the
> runtime's `additionalContext` JSON (the wrapper now keeps the port's two streams apart), or after the findings on stderr at
> status 2, and a third file, `.ai/runtime/context-on-edit`, keeps what was handed. The two jobs are independent: the knowledge
> is handed wherever the checks run, including where this decision makes the checks silent
> (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session).

> **Amendment (2026-12-21, task hooks-on-upgrade).** Connection no longer follows adr-0024's paste: `jig init` and `jig upgrade`
> connect this hook themselves, as one new group in the runtime's own `.claude/settings.json` / `.codex/hooks.json`, remember a
> removal, and print the lines only where the file cannot be edited
> (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). The session hooks stay behind `jig init --session-hook`.

> **Amendment (2026-12-31, task check-on-edit-environments).** "Run behind the environment's prefix" is no longer deferred.
> The hook runs its checks there when the prefix is `docker exec`, `docker container exec` or `docker compose … exec` and
> the container answers and sees the checkout, and its placement starts such a prefix for verify's probe; any other prefix
> stays silent and is never started (adr-20261231-the-edit-hook-checks-in-a-running-container).

> **Amendment (2027-01-01, task JIG-58-hook-in-ignored-settings).** Of the 2026-12-21 amendment: where the repository's
> `.gitignore` hides the runtime's file, `jig upgrade` does not connect this hook and no removal is remembered; the first
> `jig init` and `jig init --hooks` connect it, in one copy of the project
> (adr-20261221-jig-connects-its-hooks-into-the-runtime-config, amendment of the same date).
