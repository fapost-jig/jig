# Scheduling housekeeping

Jig does not implement a scheduler (SPEC §34). These are examples to copy; nothing
here is installed or activated for you.

Both triggers are optional and independent. Either one alone is enough, and running
both is harmless — `jig housekeeping` is idempotent and cheap when nothing is due.

## 1. Session hook (Claude Code)

`.ai/scripts/jig-session-hook` starts Jig in the background, which checks the age of
`.ai/runtime/last-housekeeping` against `housekeeping.cadence` and runs housekeeping only
when it is due. The session never waits on it, and when nothing is due nothing is written.
It needs the TypeScript Jig: where `.ai/scripts/jig` runs the bash Jig, the hook does
nothing, and `jig status` says so.

`jig init --session-hook` adds this to `.claude/settings.json` for you: one new entry, no other byte of the
file changed, and only when the file is plain JSON (adr-20261221-jig-connects-its-hooks-into-the-runtime-config).
To add it by hand, put this in your project's `.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": ".ai/scripts/jig-session-hook" }
        ]
      }
    ]
  }
}
```

If the file already has a `SessionStart` array, add the entry to it rather than
replacing it. `jig status` reports whether the hook is installed.

Jig connects no session-start hook in Codex, so Codex users should use a scheduler below.

## 2. External scheduler

Pick the one your machine uses. Replace `/path/to/project` with the project root.

- `cron.txt` — a crontab line.
- `launchd.plist` — macOS, per-user agent.
- `systemd.service` + `systemd.timer` — Linux, per-user units.

Housekeeping exits `3` when a task needs consolidating. That is not a failure: it means
a human or an agent should look, and it is deliberately distinct from `1`, which is a
real error.
