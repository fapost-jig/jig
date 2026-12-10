# Tests that scripts/jig-session-hook and scripts/jig-session-end-hook only start the TypeScript port (task
# session-hooks-port; next/ts/src/core/housekeeping/session-hook.ts and next/ts/src/core/checkout/end.ts), with the hooks'
# contract unchanged: the runtime calls them by path, the end hook with its JSON on stdin, and they exit 0 and print
# nothing whatever happens. Each hands its run to the launcher beside it (scripts/jig) with a hidden word; where the port
# cannot start, the launcher's bash fallback refuses the word and nothing is done, which `jig status` and `jig doctor`
# say.
#
# The hooks are not `jig` calls, and the session start's run is detached, so the replay of the bash recordings never
# held them. These tests run the scenes of the bash hooks' former tests (tests/housekeeping.t.sh and tests/checkout.t.sh
# at v0.51.2) on the checkout's own hooks, whose scripts/ sit beside next/ts: the port runs there. The port's in-process
# tests are next/ts/test/session-hooks.test.ts.
#
# A stub `node` first on PATH records the launcher's call of the port, runs the real one and records that it finished, so
# a test can tell the port ran the hook and wait for a detached run to end. While `$SHT_STUB/hold` exists, the stub holds
# the port back before it starts.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

# sht_setup — an installed repository with forge and fetch off (the policy, not the network), no session id of the
# test's own, and the node stub first on PATH; SHT_ROOT is the checkout whose scripts sit beside next/ts, SHT_END its end
# hook.
sht_setup() {
  local real
  _nts_need_node
  SHT_ROOT=$(_nts_root)
  SHT_END="$SHT_ROOT/scripts/jig-session-end-hook"
  assert_file "$SHT_END"
  assert_file "$SHT_ROOT/next/ts/src/cli/main.ts"
  _nts_deps "$SHT_ROOT/next/ts"
  fixture_jig_repo
  sed -e 's|^forge:.*|forge: none|' -e 's|^housekeeping.fetch:.*|housekeeping.fetch: false|' .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml
  unset CLAUDE_CODE_SESSION_ID
  SHT_STUB=$(_run_out .stub)
  mkdir -p "$SHT_STUB/bin"
  real=$(command -v node) || fail "node was not found"
  cat > "$SHT_STUB/bin/node" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >> '$SHT_STUB/node'
while [ -f '$SHT_STUB/hold' ]; do sleep 0.1; done
'$real' "\$@"
rc=\$?
printf '%s\n' "\$*" >> '$SHT_STUB/done'
exit \$rc
STUB
  chmod +x "$SHT_STUB/bin/node"
  PATH="$SHT_STUB/bin:$PATH"
  export PATH SHT_STUB SHT_ROOT SHT_END
}

# sht_scripts_from_checkout — the project's .ai/scripts is the checkout's scripts/, as a link-mode install of a
# framework checkout whose dependencies are installed: the session hook finds its project two levels above itself.
sht_scripts_from_checkout() {
  rm -rf .ai/scripts
  ln -s "$SHT_ROOT/scripts" .ai/scripts
}

# sht_wait_for <file> [<lines>] — wait for <file> to hold at least <lines> lines (default: to exist), up to 120 s of
# wall-clock time, where no port runs that could be followed (the bash fallback's hand-over): a passing test leaves at
# the first poll that sees it.
sht_wait_for() {
  local f="$1" lines="${2:-0}" deadline=$((SECONDS + 120))
  while [ "$SECONDS" -lt "$deadline" ]; do
    [ -e "$f" ] && [ "$(wc -l < "$f" | tr -d ' ')" -ge "$lines" ] && return 0
    sleep 0.1
  done
  [ -e "$f" ] && [ "$(wc -l < "$f" | tr -d ' ')" -ge "$lines" ]
}

# sht_done — how many runs of the port have finished.
sht_done() {
  if [ -f "$SHT_STUB/done" ]; then wc -l < "$SHT_STUB/done" | tr -d ' '; else printf '0\n'; fi
}

# sht_wait_done <n> — wait, up to 120 s, until <n> runs of the port have finished: the end hook's run is detached.
sht_wait_done() {
  local deadline=$((SECONDS + 120))
  while [ "$SECONDS" -lt "$deadline" ]; do
    [ "$(sht_done)" -ge "$1" ] && return 0
    sleep 0.1
  done
  fail "the port's detached run did not finish ($(sht_done) of $1 finished)"
}

# sht_end_run <session> [<hook>] — the end hook run as the runtime runs it, from the repository, with this checkout's cwd.
sht_end_run() {
  run bash -c "printf '{\"session_id\":\"$1\",\"cwd\":\"%s\"}' \"\$PWD\" | '${2:-$SHT_END}'"
}

# sht_end <session> [<hook>] — sht_end_run, then wait for the port's run it started to finish.
sht_end() {
  local n
  n=$(sht_done)
  sht_end_run "$@"
  sht_wait_done $((n + 1))
}

# _sht_runtime — every file under .ai/runtime with its checksum: what a run records of the checkout.
_sht_runtime() {
  (cd .ai/runtime 2>/dev/null && find . -type f -exec cksum {} + | sort) || true
}

# --- session start: housekeeping when due ----------------------------------------------------------------------------

test_session_hooks_ts_start_runs_housekeeping_when_due() {
  skip_unless_symlinks
  sht_setup
  sht_scripts_from_checkout
  assert_no_file .ai/runtime/last-housekeeping
  run .ai/scripts/jig-session-hook
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  # Followed, not timed: the stub records the port's run as it ends.
  sht_wait_done 1
  assert_file .ai/runtime/last-housekeeping "the hook did not run housekeeping"
  assert_file_contains "$SHT_STUB/node" "__session-hook"
  # Run as `jig housekeeping` would be: its checkout recorded, its report in the log.
  assert_file_contains .ai/runtime/checkout "command: housekeeping"
  assert_file .ai/runtime/housekeeping.log "the hook left no housekeeping log"
}

test_session_hooks_ts_both_run_without_scripts_lib_and_the_executable_bit() {
  # A project committed from Windows records .ai/scripts/jig as 100644, so a teammate's checkout has no executable bit.
  # The bash hook once tested -x and gave up silently: housekeeping never ran for anyone on macOS or Linux. A copy of the
  # hooks and the launcher with no scripts/lib beside them, the port's sources where the launcher looks for them
  # (../next/ts): the hooks need nothing of the bash Jig.
  skip_unless_symlinks
  sht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts .ai/next
  cp "$SHT_ROOT/scripts/jig" "$SHT_ROOT/scripts/jig-session-hook" "$SHT_ROOT/scripts/jig-session-end-hook" .ai/scripts/
  ln -s "$SHT_ROOT/next/ts" .ai/next/ts
  chmod -x .ai/scripts/jig
  assert_no_file .ai/scripts/lib
  run .ai/scripts/jig-session-hook
  assert_eq 0 "$RC"
  sht_wait_done 1
  assert_file .ai/runtime/last-housekeeping "the hook did not run housekeeping for a jig without the executable bit"
  assert_file_contains "$SHT_STUB/node" "__session-hook"
  mkdir -p .ai/runtime/working
  printf 'command: status\n' > .ai/runtime/working/gone-session
  sht_end gone-session .ai/scripts/jig-session-end-hook
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  assert_file_contains .ai/runtime/working/gone-session "ended: "
}

test_session_hooks_ts_end_returns_before_the_port_has_run() {
  # The runtime kills an end-of-session hook that runs long (Claude Code after 1.5 s), and starting Node can take that on
  # a loaded machine: the hook hands the payload to a detached run and returns. The stub holds the port back until the
  # hook has returned.
  sht_setup
  CLAUDE_CODE_SESSION_ID=gone-session jig status >/dev/null
  : > "$SHT_STUB/hold"
  sht_end_run gone-session
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  assert_not_contains "$(cat .ai/runtime/working/gone-session)" "ended:"
  rm -f "$SHT_STUB/hold"
  sht_wait_done 1
  assert_file_contains .ai/runtime/working/gone-session "ended: "
}

test_session_hooks_ts_start_writes_nothing_when_housekeeping_is_not_due() {
  # The idle path: no record of work in the checkout, since a session starting is not work, and no log line. The port's
  # word is run here in the foreground, as the hook runs it detached.
  skip_unless_symlinks
  sht_setup
  sht_scripts_from_checkout
  mkdir -p .ai/runtime
  : > .ai/runtime/last-housekeeping
  local before
  before=$(_sht_runtime)
  CLAUDE_CODE_SESSION_ID=starting-session run bash .ai/scripts/jig __session-hook </dev/null
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  assert_file_contains "$SHT_STUB/node" "__session-hook"
  assert_eq "$before" "$(_sht_runtime)"
  # Once the cadence (here 0 days) says it is due, it runs.
  printf 'housekeeping.cadence: 0d\n' >> .ai/config.local.yaml
  run bash .ai/scripts/jig __session-hook </dev/null
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  assert_file_contains .ai/runtime/checkout "command: housekeeping"
  assert_file .ai/runtime/housekeeping.log
}

test_session_hooks_ts_start_exits_0_when_the_project_is_not_initialised() {
  # A hook that can fail is a hook that can break the session it is attached to, so every giving-up path returns 0.
  sht_setup
  cp "$SHT_ROOT/scripts/jig-session-hook" ./hook-copy
  rm -rf .ai
  run ./hook-copy
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

# --- session end: a finished session's records stop counting ---------------------------------------------------------

test_session_hooks_ts_end_hides_that_sessions_work_records() {
  sht_setup
  CLAUDE_CODE_SESSION_ID=gone-session
  export CLAUDE_CODE_SESSION_ID
  jig task new T-2 >/dev/null
  # One record named by the session, one named by a task it worked on.
  jig status >/dev/null
  jig task show T-2 >/dev/null
  assert_file_contains .ai/runtime/working/T-2 "session: gone-session"

  CLAUDE_CODE_SESSION_ID=live-session
  run jig status
  assert_contains "$OUT" "working here: task T-2 (jig task show T-2,"
  assert_contains "$OUT" "working here: another session ("

  sht_end gone-session
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  assert_file_contains "$SHT_STUB/node" "__session-end-hook"
  assert_file_contains .ai/runtime/working/T-2 "ended: "
  assert_file_contains .ai/runtime/working/gone-session "ended: "

  run jig status
  assert_not_contains "$OUT" "working here:"
}

test_session_hooks_ts_end_leaves_other_sessions_records_live() {
  sht_setup
  CLAUDE_CODE_SESSION_ID=gone-session
  export CLAUDE_CODE_SESSION_ID
  jig status >/dev/null
  printf 'command: verify\nsession: neighbour\n' > .ai/runtime/working/T-9
  printf 'command: verify\n' > .ai/runtime/working/neighbour

  sht_end gone-session
  assert_eq 0 "$RC"
  assert_not_contains "$(cat .ai/runtime/working/T-9)" "ended:"
  assert_not_contains "$(cat .ai/runtime/working/neighbour)" "ended:"
  unset CLAUDE_CODE_SESSION_ID
  run jig status
  assert_contains "$OUT" "working here: another session (jig verify,"
}

test_session_hooks_ts_end_then_a_resumed_session_is_live_again() {
  sht_setup
  CLAUDE_CODE_SESSION_ID=same-session
  export CLAUDE_CODE_SESSION_ID
  jig status >/dev/null
  sht_end same-session
  assert_file_contains .ai/runtime/working/same-session "ended: "
  # The same id comes back: its next command rewrites the record whole.
  jig status >/dev/null
  assert_not_contains "$(cat .ai/runtime/working/same-session)" "ended:"
  CLAUDE_CODE_SESSION_ID=another
  run jig status
  assert_contains "$OUT" "working here: another session ("
}

test_session_hooks_ts_end_releases_the_task_it_took_and_a_resumed_session_takes_it_back() {
  sht_setup
  jig task new T-3 >/dev/null
  jig queue set T-3 --priority 2 >/dev/null
  CLAUDE_CODE_SESSION_ID=gone-session
  export CLAUDE_CODE_SESSION_ID
  jig task start T-3 >/dev/null
  assert_file .ai/runtime/taken/T-3/gone-session

  CLAUDE_CODE_SESSION_ID=other-session
  run jig queue next
  assert_contains "$OUT" "taken"

  # The hook's own run records nothing, so it does not take its marks off again.
  sht_end gone-session
  assert_eq 0 "$RC"
  assert_file_contains .ai/runtime/taken/T-3/gone-session "ended: "
  run jig queue next
  assert_not_contains "$OUT" "taken"

  CLAUDE_CODE_SESSION_ID=gone-session
  jig status >/dev/null
  assert_not_contains "$(cat .ai/runtime/taken/T-3/gone-session)" "ended:"
}

test_session_hooks_ts_end_is_silent_without_a_session_or_a_project() {
  sht_setup
  local before
  jig status >/dev/null
  before=$(_sht_runtime)
  run bash -c "printf '{}' | '$SHT_END'"
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  run bash -c "cd / && printf '{\"session_id\":\"x\",\"cwd\":\"/nonexistent\"}' | '$SHT_END'"
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  # Run by hand at a terminal-less prompt with nothing on stdin.
  run bash "$SHT_END" </dev/null
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  sht_wait_done 3
  assert_eq "$before" "$(_sht_runtime)"
}

test_session_hooks_ts_end_marks_from_the_payloads_checkout_not_its_own_directory() {
  sht_setup
  CLAUDE_CODE_SESSION_ID=gone-session
  export CLAUDE_CODE_SESSION_ID
  jig status >/dev/null
  local root
  root=$PWD
  run bash -c "cd / && printf '{\"session_id\":\"gone-session\",\"cwd\":\"$root\"}' | '$SHT_END'"
  assert_eq 0 "$RC"
  sht_wait_done 1
  assert_file_contains .ai/runtime/working/gone-session "ended: "
}

# --- where the port cannot start ---------------------------------------------------------------------------------------

test_session_hooks_ts_where_the_port_cannot_start_nothing_is_done_and_status_says_so() {
  # A copy of the scripts with neither the bundle nor next/ts beside it, as an installed copy without the port: the
  # launcher hands each run to the bash Jig without starting a node, and bash refuses the hook's word. Its jig-bash is a
  # wrapper that logs the words it was handed, so the test sees the hand-over happen.
  sht_setup
  local before
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp -R "$SHT_ROOT/scripts/lib" .ai/scripts/lib
  cp "$SHT_ROOT/scripts/jig" "$SHT_ROOT/scripts/jig-session-hook" "$SHT_ROOT/scripts/jig-session-end-hook" .ai/scripts/
  cp "$SHT_ROOT/scripts/jig-bash" .ai/scripts/jig-bash.real
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s/bash-argv"\nexec bash "%s/jig-bash.real" "$@"\n' \
    "$SHT_STUB" "$PWD/.ai/scripts" > .ai/scripts/jig-bash
  CLAUDE_CODE_SESSION_ID=gone-session jig status >/dev/null
  before=$(_sht_runtime)

  run .ai/scripts/jig-session-hook
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  sht_wait_for "$SHT_STUB/bash-argv" || fail "the session hook did not reach the launcher"
  sht_end_run gone-session .ai/scripts/jig-session-end-hook
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  # Both runs are detached: wait for the second hand-over to be logged.
  sht_wait_for "$SHT_STUB/bash-argv" 2 || fail "the session end hook did not reach the launcher"
  assert_eq "$(printf '__session-hook\n__session-end-hook')" "$(cat "$SHT_STUB/bash-argv")"
  assert_no_file "$SHT_STUB/node" "a node was started"
  # Refused before anything was read or recorded: no housekeeping, no mark, no record of work.
  assert_eq "$before" "$(_sht_runtime)"
  assert_no_file .ai/runtime/last-housekeeping

  # With both hooks connected, status and doctor say they do nothing here.
  mkdir -p .claude
  # shellcheck disable=SC2016 # the runtime expands $CLAUDE_PROJECT_DIR, not this test
  printf '%s\n' '{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],' \
    '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.ai/scripts/jig-session-end-hook" } ] } ] } }' \
    > .claude/settings.json
  run jig status
  assert_contains "$OUT" "session hook (claude): does nothing (.ai/scripts/jig runs bash here; jig doctor says why)"
  run jig doctor
  assert_contains "$OUT" "installed, but does nothing: .ai/scripts/jig runs bash here"
}
