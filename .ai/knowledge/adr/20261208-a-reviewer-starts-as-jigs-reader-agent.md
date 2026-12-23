---
id: adr-20261208-a-reviewer-starts-as-jigs-reader-agent
type: adr
status: accepted
date: 2026-12-08
domains:
  - install
  - skills
  - task
paths:
  - "adapters/*/agents/**"
  - "next/ts/src/core/install/**"
  - skills/jig-task/references/delegation.md
  - skills/jig-review/SKILL.md
  - skills/jig-architecture-review/SKILL.md
  - skills/jig-autopilot/SKILL.md
  - tests/run.sh
  - next/ts/src/core/knowledge/inventory.ts
summary: Why every review subagent starts as a framework-owned reader agent (jig-reviewer) per runtime with no model in the file, placed by the TypeScript init and upgrade, not counted as a pending upgrade, with a general-purpose fallback; amends the rejected agent-definition alternative of adr-20261005.
reviewed_at: 2026-12-16
---
# A reviewer starts as Jig's reader agent: a framework-owned agent definition per runtime, with no model in it

## Context

Every review stage — the two readers of a code review (adr-20261030-a-review-reads-behaviour-and-standards-apart),
a re-review, an architecture review — runs in a fresh subagent (adr-20261015-every-review-is-a-fresh-reader). In
Claude Code that subagent was `general-purpose`: it inherits every built-in tool and every MCP tool of the session,
and its first request carried about 51k tokens in a `claude -p` session in a task worktree and about 64k in the
maintainer's desktop sessions. Measured on 2026-12-01, review and re-review grew from about 0.3 to about 1.0 cost
units per merged pull request after the two-reader review, largely from that start; before it, half the reviews ran on
a plugin's narrow `code-reviewer` agent that started at about 12k.

adr-20261005-jig-names-the-roles-not-the-models rejected installing agent definitions in `.claude/agents/`: their
content would have carried the local model setting, so the manifest hash would differ between clones and `upgrade`
could not tell a person's edit from Jig's. That reason holds only for a file that carries the model.

## Decision

- **One reader agent per runtime, framework-owned.** `adapters/claude/agents/jig-reviewer.md` is placed as
  `.claude/agents/jig-reviewer.md` (`tools: Read, Grep, Glob, Bash`), `adapters/codex/agents/jig-reviewer.toml` as
  `.codex/agents/jig-reviewer.toml` (Codex's project custom agents; `name`, `description`, `developer_instructions`).
  Both say the same short standing instruction: read and follow the skill the brief names, leave the change as found
  but for what the skill asks (a T4 reviewer's revert of a fix), never commit, push, stash, reset or switch branches,
  use the shell for `jig`, read-only git, searching and the tests the skill asks for, record through `jig`.
- **No model in the file.** The model stays the person's `claude.review_model` / `codex.review_model`, passed in the
  call: Claude Code's Agent `model` parameter takes precedence over a definition; in Codex a model in the file would
  override the one a spawn asks for, so the file must not have one. With no line, the session's model, as before.
  The file is therefore the same in every clone, and the manifest owns it whole like a skill (ADR-0003).
- **Placed like skills, by the TypeScript `init` and `upgrade`.** The adapter names an agents directory and stages
  `adapters/<name>/agents/*` into it: copied and listed in the manifest in copy mode, a file link in link mode; the
  agents directory is a delete root, so a file the source drops is removed while a person's own agents are never
  touched (they are not in the manifest). A source without the directory, 0.51.2 and earlier, places none.
- **A missing reader agent is not a pending upgrade.** `upgradePending` leaves out the `install` and `link` lines of
  the agents directories; a `replace` line stays pending. The bash `init` and `upgrade` are frozen during the stack migration and never place the file, so
  counting it would make the TypeScript `jig status` and `jig verify` call every bash-installed project stale, for a
  file whose absence only costs tokens.
- **The skills start every reviewer subagent as `jig-reviewer`** (delegation.md, "The reader agent"), and fall back
  to the general-purpose subagent, with one line in the report, where the runtime does not offer it: an older install,
  an untrusted project in Codex (which loads project agents only in trusted ones), a deleted file. The brief, the two
  readers, the review model and the external-process contract are unchanged.

## Alternatives

- **Keep `general-purpose`.** About 51–64k per reader, two readers and a re-review per task.
- **The model in the definition.** The objection of adr-20261005 stands for that variant: a per-clone file.
- **`model: inherit`.** Not needed — an absent model already means the session's — and it would outrank
  `CLAUDE_CODE_SUBAGENT_MODEL`.
- **Preload the review skill (`skills:` in the definition).** Every reader would start with `jig-review` whole,
  the architecture reader included, which needs another skill.
- **`omitClaudeMd: true`.** A smaller start, but the reader would lose `AGENTS.md` and `CLAUDE.md`, rules it reviews
  against.
- **Restrict the shell to `jig` by permission rules.** `tools` takes tool names, not Bash patterns; command rules live
  in the project's `.claude/settings*.json`, which Jig does not edit (ADR-0024). The limit is the agent's instruction.
- **A read-only Codex sandbox (`sandbox_mode`).** A reviewer writes its findings and receipt through `jig`, which a
  read-only sandbox refuses.
- **Agents in the user's home (`~/.claude/agents/`, `~/.codex/agents/`).** Jig installs into a project, not a home,
  and a home file would serve every project at whatever version wrote it last.
- **Change the bash installer too.** The bash side stays at 0.51.2 during the migration; the difference is intended.

## Consequences

- Measured in a `claude -p` session in the task's worktree, an empty task on Opus: the first request of a
  `general-purpose` subagent carried 50,841 tokens, of a `jig-reviewer` one 13,772.
- The reader's tools are narrow by the runtime only in Claude Code, and the shell is still a shell: what keeps a
  reviewer from writing is its instruction, as it was for the general-purpose subagent; the records it writes go
  through `jig`, whose gates are unchanged.
- Projects installed by the bash Jig keep the general-purpose reader until they upgrade with the TypeScript one.
- Parity: the release copy the bash recordings and the port's replays run from leaves out `adapters/*/agents/` (and
  this checkout's links to them), so an install compares like with like and `tests/parity/intended.tsv` gains no entry;
  the placing is proven by the port's own tests. A missing reader agent is not pending, a changed one is (`replace`).
- Undoing it: remove `adapters/*/agents/`, the adapter's agents directory and its staging in `init` and `upgrade`, the
  `upgradePending` filter and the inventory skip, and the reader-agent section of delegation.md with its pointers; the
  next TypeScript `upgrade` deletes the placed copies (they are in the manifest), and a link-mode project removes its
  links by hand.

## Amendment (2026-12-16): the reader of a T2 plan

`jig-reviewer` also reads a T2 plan before code (adr-20261216-a-t2-plan-is-read-fresh-before-code).
There it follows its brief instead of a skill, records nothing through `jig` and answers in its
report, and runs on the `delegate: implement` model; both mirrors say so. Review stages are unchanged.

## Amendment (2026-12-23): the reader of a T3/T4 design

`jig-reviewer` also reads a T3/T4 design before its gate
(adr-20261216-a-t2-plan-is-read-fresh-before-code, amendment of 2026-12-23). As in a plan check it
follows its brief instead of a skill, records nothing through `jig` and answers in its report; it runs
on the `delegate: review` model. Both mirrors say so.
