---
id: adr-20261231-the-edit-hook-checks-in-a-running-container
type: adr
status: accepted
date: 2026-12-31
domains:
  - install
  - verify
paths:
  - "next/ts/src/core/editcheck/**"
summary: Why the edit hook runs checks in a container only through docker exec and compose exec shapes, reads only the markers of its own guard script, never starts a container and ends only processes with its own token.
---
# ADR: The edit hook checks in a container that is already running

## Context

`adr-20261216-a-check-on-every-edit-reports-to-the-agent` made the checks silent wherever `jig verify` would run them
behind a prefix, and deferred running them there: "a container round trip per edit is its own decision". Sail and compose
are the ordinary case for a PHP project, so for them the hook checked nothing.

Measured on 2026-12-31 on the maintainer's Mac: `docker exec … true` 56 ms at the median, `docker compose exec -T … true`
86 ms, six at once 117 and 163 ms. Two facts rule out putting the prefix before the command and believing the answer. A
stopped or missing container answers 1, which eslint, phpstan, pint and ruff answer for a finding. And `ddev exec` starts
a stopped project before it runs anything (read in DDEV's source, not run).

## Decision

- **Only a prefix whose shape starts nothing is run**: `docker exec`, `docker container exec`, `docker compose … exec`, with
  known options before and after `exec`, no `--detach`, and no word after the container's or service's name
  (`startsNothing`, `core/editcheck/container.ts`). Anything unknown is silence. DDEV, the devcontainer CLI and wrapper
  scripts stay silent: the goal of the task that asked for them is not met for these, and this is why.
- **The placement is verify's own**, its probe included (the environment answers and shows this checkout), cut off at
  5 seconds and kept for ten minutes. An environment that later leaves a check without a begin marker is kept as silence
  for ten minutes too.
- **Only markers are read.** The tool runs inside a POSIX `sh` script (`sh`, `env`, `sha256sum`) that writes a begin
  marker, compares the sha256 of every file of the edit with this machine's, runs the tool with `2>&1` and writes an end
  marker with its status. The client's status is never read. No begin marker is the environment not answering; a begin
  without an end is silence unless the limit fired; 125 (another file there), 126, 127 and 128 and above are silence.
- **Two guards against another tree**: the probe compares a worktree's `.git`, and the hashes are compared at every run. A
  hash alone passes another tree once an edit is reverted; a probe alone compares nothing for a main checkout and does not
  see a lagging synchronised folder.
- **The hook ends only its own processes.** Every check of one run carries `JIG_VERIFY_RUN=<host>-<pid>-<random>`, the
  token verify makes. When a limit fired, the hook runs verify's sweep for that token once, after all checks, bounded at
  5 seconds. Told to stop, it starts the same sweep without waiting for it. It never ends anything else and never starts,
  stops or builds a container.
- A check stopped there is remembered apart (`<check>@environment`), so a slow container does not skip the same check on
  this machine, nor the other way round.

## Alternatives

- **The prefix before the command, the client's status believed.** A stopped container becomes a finding in every edit.
- **`timeout` inside the container.** In Alpine (BusyBox) it ended the process and left two children running.
- **`docker inspect` instead of the probe.** A second copy of verify's rules, and nothing for `run.exec`.
- **A process that stays in the container.** New state to manage for about 50 ms.
- **Every environment.** `ddev exec` starts a project, and a wrapper may do anything.
- **Running DDEV through `docker exec` of our own.** The hook and `jig verify` would check in different ways.

## Consequences

- In a project on Sail, one compose service, Lando, Devilbox, a devcontainer without its CLI, or a `run.exec` of those
  shapes, the agent sees lint, type and format findings in the turn that made them, when the container runs and sees the
  checkout.
- A task worktree whose container mounts only the main checkout stays silent.
- A container started while silence is kept is used after ten minutes at the latest.
- **A leftover can stay**: a hook killed outright, or stopped together with its sweep's client, leaves its processes until
  the next `jig verify` ends them by the dead pid of the token. So does a docker client that dies by itself while the
  container lives: only a limit or a stop of the hook sweeps.
- The tools may write caches in the mounted folder as the container's user, as they already do under `jig verify`;
  phpstan with Larastan boots the application there, with whatever the container reaches.
- Not tried on a live project in a container, on Windows, or from Codex.

## Hypothesis

Expected effect: in projects whose checks run in a container, tasks show fewer lint, type and format findings at
`jig verify` and at the first review than before. Cost: about 0.1 s of container round trip per edit, plus the tool's own
time, under the same 15 second limit. To be judged by the task `improvement-hypotheses` of the spec `self-improvement`,
with the check-on-edit hook's own.
