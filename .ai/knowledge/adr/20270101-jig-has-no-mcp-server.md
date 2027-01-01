---
id: adr-20270101-jig-has-no-mcp-server
type: adr
status: accepted
date: 2027-01-01
domains:
  - install
paths:
  - scripts/jig.cmd
  - next/ts/src/core/install/runtime-config.ts
summary: "Why Jig ships no MCP server: the shell lost about 10 of 10,429 measured jig calls, standard input already carries long text, and what would reopen the decision (Windows and Codex are not measured)."
---
# Jig has no MCP server; agents call it through the shell

## Context

A server with one tool `jig` (`args`, `cwd`, `stdin`) was proposed, not for speed but because text in arguments would need no shell quoting and a document no temporary file. We counted that gain in three weeks of this repository's Claude Code transcripts, macOS and zsh only: 10,429 shell calls that ran `jig`.

- Lost to the shell: 10 (a wrong directory 4, a command kept in a variable that zsh did not split 3, an unquoted glob 2, a command that did not parse 1), and one more possible.
- Of 1,124 double-quoted texts (`--reason`, `--summary`, …), 27 held a live `$` or backtick, each a variable put there on purpose.
- Calls made only to write a file for `--from` or `--message-file`: 86 found, about 400 if every file whose origin we could not trace had its own call.

Not seen by this count: a command that succeeded in the wrong checkout, calls through a variable, Windows, Codex.

## Decision

Jig ships no MCP server. Text goes through standard input where a command takes it (`jig task artifact write|append … --from - <<'EOF'`), else through a file; PowerShell has no such heredoc, so there it is a file.

## Alternatives

- **The one tool.** It would have saved 6 of those 10 calls and at most about 4% of the rest; the other 4 were a wrong directory, and a wrong `cwd` is as easy to pass and may run on the wrong checkout. Its price: an entry per runtime (Claude Code's `.mcp.json`, approved by the person; Codex's TOML, which the editor of adr-20261221-jig-connects-its-hooks-into-the-runtime-config cannot write), tests on three systems, and a new dependency or a protocol written by hand. Codex ends a tool call after 60 seconds by default and Claude Code does not move a subagent's call to the background, so `verify` and `ship` stay in the shell and skills describe two ways. Allowing the tool by name allows `task ship` too. Claude Code loads a tool's schema on demand by default, which costs a search call first, unless the server is set to load upfront. A server started before `jig upgrade` keeps its own old code until restarted.
- **A tool per command.** More schemas in the context for the same gain.
- **Sharing a process with `jig serve`.** The proposed tool starts a child `jig` for each call, so there is little to share; that idea is decided on its own.

## Consequences

Reopen this when any of these is seen: text damaged on the way to `jig` in live Windows or Codex sessions where a file or standard input does not help (`jig.cmd` loses inner double quotes, adr-0037-windows-runs-jig-through-git-bash; how often it hurts is not known); a runtime Jig supports that has MCP but no shell; or a repeated count where the shell loses more than 1% of the calls.
