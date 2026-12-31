---
id: adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session
type: adr
status: accepted
date: 2026-12-17
domains:
  - install
  - verify
paths:
  - scripts/jig-check-hook
  - "next/ts/src/core/editcheck/**"
summary: Why the after-edit hook also hands the agent the rows of jig context for an edited file, once per document per session, on stdout at status 0 as additionalContext (stderr after the findings at status 2), without a session id nothing, and what it never does.
reviewed_at: 2026-12-31
---
# ADR: The edit hook hands an agent a file's knowledge once a session

## Context

The knowledge in `.ai/knowledge/` reaches an agent through `jig context`, which the route asks for at its stages. Work beside
the route — a fix in the chat, a round of changes on an open pull request, a manual merge into an epic — has no stage, so the
session never asks, and the written rules of the project are met first by a reviewer. A client project's second epic review
found six violations of rules that had been in `.ai/knowledge/` for four to twenty days before the code; the session had not
called `jig context` once. A convention with `load: always` and `paths: operations/**` would have been named by the first edit
of any file under `operations/`.

The after-edit hook of adr-20261216-a-check-on-every-edit-reports-to-the-agent already runs at every edit, in both runtimes, and
already waits and answers. It answers with status 2 and stderr, which the model reads as "your edit broke something". Rules
that apply to every file of a domain are not that, and said on every edit they are the noise that decision rejected so that the
agent would not learn to ignore the hook.

## Decision

- **Two independent jobs in the one hook.** The port's run (`next/ts/src/core/editcheck/hook.ts`) keeps the checks of the
  earlier decision and adds the knowledge of the edited files (`context.ts`). Neither waits for the other or hides the other's
  failure: the knowledge is handed wherever the checks run (a project whose checks are silent because they run in an
  environment, one with no stack, one with no checks at all), and a check that cannot run, or a resolve that dies (a stub whose
  source is gone), leaves the other job's answer as it was.
- **What is handed.** For each edited file of the payload (at most 8) that is inside the project, not under `.ai/`, exists and is
  not git-ignored, the rows of `jig context --no-task --files <file>` resolved in the process (`statelessContext`, its stderr
  dropped): `global:`, `matched:` with its reason, and `finding:`. Documentation is included, unlike the checks, because it
  has conventions of its own (`docs/**`). Paths and reasons only, never document bodies: this repository's three global
  documents alone are 99 KB.
- **Once per document per session.** The item is the document's path for a `global:` or `matched:` row, the whole row for a
  `finding:`; a row already handed to the session is left out, and a file with nothing new says nothing. Ten files of one domain
  name its convention once. The session is the payload's `session_id`, with `/<agent_id>` after it for a Claude Code subagent;
  each part must be `[A-Za-z0-9._:-]{1,200}`. **Without a usable session id nothing is handed**: the promise of once cannot be
  kept, and handing on every edit is noise without bound.
- **The memory** is one gitignored file, `.ai/runtime/context-on-edit` (the third beside `check-on-edit` and
  `check-on-edit-env`): a line `<seconds since the epoch>\t<session key>\t<item key>`. Lines a day old are dropped when it is
  written, so a session longer than a day, or one whose context was compacted, is handed the documents again; at most the 5000
  newest lines stay. It is written through a temporary file and a rename. Two sessions writing at once may lose an update, which
  costs a document handed twice. Rows are recorded only when they are going to the agent, and when the memory could not be
  written nothing is handed.
- **The channel.** With no finding of a check: status 0 and, on stdout, `{"hookSpecificOutput":{"hookEventName":"PostToolUse",
  "additionalContext":"<text>"}}`, which both runtimes show the model as context. With a finding: status 2 and on stderr the
  findings as before, then the same text after them, since how a JSON on stdout combines with status 2 is not documented and
  stderr at 2 is shown as written. The text is a header line, then for each file `<path>:` and its new rows as `jig context`
  prints them, at most 6000 characters, cut at a row; rows cut are not recorded and come with a later edit.
- **The wrapper keeps the streams apart.** `scripts/jig-check-hook` captures the port's stderr with file
  descriptors alone, no temporary file (scripts never delete a path they did not validate inside `.ai/`). At status 2 it prints
  that on stderr and exits 2, as before; at status 0 it prints the port's stdout only when it begins with
  `{"hookSpecificOutput"` (anything else a launcher prints is dropped); any other outcome is status 0 and
  nothing. An old wrapper with the new port loses the context (its stdout was discarded), a new wrapper with an old port
  sees an empty stdout: each way is safe.
- **No setting.** The hook is opt-in by being connected, and a project that does not want the knowledge disconnects it; the cost
  is a few hundred characters once per document per session.

## Alternatives

- **Status 2 and stderr for the knowledge.** Rejected: the model reads it as a broken edit, and routine rules on that channel are
  the noise adr-20261216-a-check-on-every-edit-reports-to-the-agent rejected.
- **Document bodies.** Rejected: 99 KB for the global documents of this repository; the budget of the context is the agent's.
- **Paths with each document's `summary:`.** Not now: it is no longer what `jig context` resolves, and the global documents have
  no summary. It can be added if the bare paths turn out unread.
- **A `PreToolUse` hook, before the first edit.** Rejected: a second installation in every project's settings, the rule is needed
  by the next edit and not by this one, and `PreToolUse` can block.
- **`SessionStart` with every document.** Rejected: it does not know which files will be touched and hands everything.
- **The memory in the task's workspace.** Rejected: work beside the route has no task.
- **The file as the item.** Rejected: ten files of one domain would hand the same convention ten times.
- **Without a session id, hand on every edit.** Rejected: noise without bound.

## Consequences

- An agent working beside the route is told, at the first edit of a file, which documents the project holds for it and why, and
  is asked to read them. Whether it does is up to it: the hook hands paths, as `jig context` does, and no acknowledgement
  is recorded.
- The check hook now speaks on two channels, and the wrapper decides which of the port's two streams the runtime sees.
- A third file under `.ai/runtime/`, gitignored with the rest of it.
- A Codex subagent's hook payload carries the parent's session id, so a Codex subagent is not handed what its
  parent was (docs/known-issues.mdx); like the rest of the hook it has not been checked on a live Codex nor on Windows.
- A project with a large `jig context` for one file pays up to 6000 characters at the first edit, and the rows cut come later.

> **Amendment (2026-12-31).** The rows handed include `exemplar:` rows, the files a matched document names as examples
> to follow (adr-20261231-knowledge-points-at-exemplary-code). Their item key is `exemplar:` and the path alone, not the
> whole row: the ids in the row depend on the edited file, and one file is handed once a session. The header text is
> unchanged.
