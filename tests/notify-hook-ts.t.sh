# Tests that scripts/jig-notify-hook sends a waiting session's Telegram message through the TypeScript port
# (next/ts/src/core/notify/session.ts, task port-notify-hook) wherever the port can start beside it, with the hook's
# contract unchanged: `bash <hook> <permission|input>` with the runtime's JSON on stdin, exit 0 and nothing printed
# whatever happens, and no record of work going on in the checkout.
#
# The hook is not a `jig` call and its send is detached, outliving the hook, so no replay of the bash recordings holds it
# (tests/parity-notify-ts.t.sh says why for a phase run's send). These tests run the scenes of the bash hook's tests in
# tests/notify.t.sh on the checkout's own hook, whose scripts/ sit beside next/ts: the port runs there. An installed copy
# has no port beside its hook until the cut-over (spec stack-migration, Phase 6), so tests/notify.t.sh keeps holding the
# bash path, which every installed project still takes. The port's in-process tests are next/ts/test/notify-session.test.ts.
#
# A stub `node` first on PATH records the hook's call of the port and runs the real one, so a test can tell the port
# sent and not the bash fallback. A stub `curl` stands in for Telegram as in tests/notify.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

NHT_TOKEN='123456:AAbbCC_dd-EEff'

# _nht_write_stubs <dir> — <dir>/bin/curl, answering with <dir>/response (default `{"ok":true,"result":{}}`), the HTTP
# code in <dir>/code (default 200) and exit <dir>/exit (default 0), recording its argv, stdin and text; and
# <dir>/bin/node, recording its arguments in <dir>/node before it runs the real node.
_nht_write_stubs() {
  local real
  real=$(command -v node) || fail "node was not found"
  cat > "$1/bin/curl" <<STUB
#!/bin/sh
d='$1'
out=""
: > "\$d/argv"
while [ \$# -gt 0 ]; do
  printf '%s\n' "\$1" >> "\$d/argv"
  case "\$1" in
    -o) out=\$2; shift 2; continue ;;
    --data-urlencode)
      case "\$2" in text@*) cp "\${2#text@}" "\$d/text" ;; esac
      shift 2; continue ;;
  esac
  shift
done
cat > "\$d/stdin"
[ ! -f "\$d/stderr" ] || cat "\$d/stderr" >&2
if [ -f "\$d/response" ]; then cat "\$d/response" > "\$out"; else printf '{"ok":true,"result":{}}' > "\$out"; fi
if [ -f "\$d/code" ]; then cat "\$d/code"; else printf 200; fi
n=\$(cat "\$d/calls" 2>/dev/null || printf 0)
printf '%s\n' \$((n + 1)) > "\$d/calls"
[ ! -f "\$d/exit" ] || exit "\$(cat "\$d/exit")"
exit 0
STUB
  cat > "$1/bin/node" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >> '$1/node'
exec '$real' "\$@"
STUB
  chmod +x "$1/bin/curl" "$1/bin/node"
}

# nht_setup — an installed repository on task T-1's branch, no autopilot run, the Telegram keys set,
# `notify.interactive: true`, the stubs first on PATH; NHT_HOOK is the checkout's hook, beside the port.
nht_setup() {
  local root
  _nts_need_node
  root=$(_nts_root)
  NHT_HOOK="$root/scripts/jig-notify-hook"
  assert_file "$NHT_HOOK"
  assert_file "$root/next/ts/src/cli/main.ts"
  _nts_deps "$root/next/ts"
  fixture_jig_repo
  jig task new T-1 >/dev/null
  jig task start T-1 >/dev/null
  printf '# Login redirect loses the return URL\n' > .ai/workspace/tasks/T-1/task.md
  NHT_STUB=$(_run_out .stub)
  mkdir -p "$NHT_STUB/bin"
  _nht_write_stubs "$NHT_STUB"
  PATH="$NHT_STUB/bin:$PATH"
  export PATH NHT_STUB NHT_HOOK
  {
    printf 'notify.telegram.token: %s\n' "$NHT_TOKEN"
    printf 'notify.telegram.chat_id: -100123\n'
    printf 'notify.interactive: true\n'
  } >> .ai/config.local.yaml
  git remote add origin git@github.com:example/shop.git
}

# nht_hook [<kind> [<payload>]] — run the hook as the runtime does, from the repository; RC and OUT hold what the
# runtime would see.
nht_hook() {
  local payload="${2:-}" in
  in=$(_run_out .stdin)
  printf '%s' "$payload" > "$in"
  run bash "$NHT_HOOK" ${1+"$1"} < "$in"
  rm -f "$in"
}

# nht_wait <file> [<text>] — wait for the sender's record, one that contains <text> when given, and for its cleanup.
nht_wait() {
  local f="$1" deadline=$((SECONDS + 60))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -f "$f" ]; then
      case "$(cat "$f")" in
        *"${2:-}"*)
          [ -n "$(find "${f%/*}" -name 'notify.*' -print -quit)" ] || return 0
          ;;
      esac
    fi
    sleep 0.1
  done
  fail "the sender recorded nothing${2:+ with [$2]} in $f, or left temporary files beside it"
}

# nht_quiet — nothing was sent and nothing recorded.
nht_quiet() {
  sleep 1
  assert_no_file "$NHT_STUB/calls" "curl was called"
  assert_no_file .ai/workspace/tasks/T-1/notify "a send was recorded"
  assert_no_file .ai/runtime/notify "a session send was recorded"
}

# nht_by_port — the port ran the hook's last send: the hook called it.
nht_by_port() {
  assert_file_contains "$NHT_STUB/node" "__notify-hook ${1:-}"
}

test_notify_hook_ts_sends_a_waiting_tasks_message_and_prints_nothing() {
  nht_setup
  local before
  before=$(ls .ai/runtime/working 2>/dev/null || true)
  nht_hook permission '{"session_id":"abc","cwd":"'"$(pwd -P)"'","hook_event_name":"Notification","message":"Claude needs your permission to use Bash","notification_type":"permission_prompt"}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  nht_by_port permission
  assert_eq "$(printf '⏸ shop · T-1\nLogin redirect loses the return URL\nWaiting for your permission')" \
    "$(cat "$NHT_STUB/text")"
  assert_file_contains "$NHT_STUB/stdin" "https://api.telegram.org/bot$NHT_TOKEN/sendMessage"
  assert_not_contains "$(cat "$NHT_STUB/argv")" "$NHT_TOKEN"
  assert_not_contains "$(cat "$NHT_STUB/node")" "$NHT_TOKEN"
  # A notification is not work going on in the checkout.
  assert_eq "$before" "$(ls .ai/runtime/working 2>/dev/null || true)"
  assert_eq "" "$(find .ai/workspace/tasks/T-1 -name 'notify.*')"
}

test_notify_hook_ts_sends_nothing_unless_interactive_is_true() {
  nht_setup
  jig config unset notify.interactive --local >/dev/null
  nht_hook permission '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_quiet
  jig config set notify.interactive false --local >/dev/null
  nht_hook input '{}'
  nht_quiet
  nht_by_port input
}

test_notify_hook_ts_without_a_task_names_the_branch_and_status_sees_a_failure() {
  nht_setup
  git checkout -q -b scratch
  printf '{"ok":false,"description":"Bad Request: chat not found"}' > "$NHT_STUB/response"
  printf 400 > "$NHT_STUB/code"
  nht_hook input '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_wait .ai/runtime/notify "chat not found"
  nht_by_port input
  assert_eq "$(printf '⏸ shop · scratch\nWaiting for your answer')" "$(cat "$NHT_STUB/text")"
  assert_eq "" "$(find .ai/runtime -name 'notify.*')"
  run jig status
  assert_contains "$OUT" "notify: Telegram messages are failing: HTTP 400: Bad Request: chat not found (a waiting session,"
}

test_notify_hook_ts_input_is_silent_during_an_autopilot_run_and_permission_is_not() {
  nht_setup
  jig task autopilot T-1 start >/dev/null
  nht_hook input '{}'
  nht_quiet
  jig config set notify.autopilot false --local >/dev/null
  jig task autopilot T-1 stop --reason 'Which provider?' >/dev/null
  nht_hook input '{}'
  nht_quiet
  nht_hook permission '{}'
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  assert_contains "$(cat "$NHT_STUB/text")" "Waiting for your permission"
}

test_notify_hook_ts_finds_the_checkout_from_the_payloads_cwd() {
  nht_setup
  local repo
  repo=$(pwd -P)
  mkdir -p "$repo/../elsewhere"
  (
    cd "$repo/../elsewhere" || exit 1
    printf '{"session_id":"x", "cwd" : "%s", "message":"m"}' "$repo" | bash "$NHT_HOOK" permission
  )
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  nht_by_port permission
  assert_contains "$(sed -n 1p "$NHT_STUB/text")" "· T-1"
}

test_notify_hook_ts_falls_back_to_its_directory_for_an_escaped_cwd() {
  nht_setup
  nht_hook permission '{"cwd":"C:\\Users\\me\\shop","notification_type":"permission_prompt"}'
  assert_eq 0 "$RC"
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  nht_by_port permission
}

test_notify_hook_ts_exits_0_and_prints_nothing_whatever_goes_wrong() {
  nht_setup
  local repo
  repo=$(pwd -P)
  nht_hook bogus '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_hook
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  # Not a Jig project.
  mkdir -p "$repo/../plain"
  git -C "$repo/../plain" init -q
  nht_hook permission '{"cwd":"'"$repo/../plain"'"}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  # A directory that does not exist.
  nht_hook permission '{"cwd":"/nonexistent/jig"}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_quiet
  # curl itself failing.
  printf 7 > "$NHT_STUB/exit"
  printf 000 > "$NHT_STUB/code"
  printf '' > "$NHT_STUB/response"
  printf 'curl: (7) Failed to connect\n' > "$NHT_STUB/stderr"
  nht_hook permission '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_wait .ai/workspace/tasks/T-1/notify "failed: curl: (7) Failed to connect"
  nht_by_port permission
}

test_notify_hook_ts_a_port_that_cannot_start_leaves_the_send_to_bash() {
  nht_setup
  # A node too old for the port: the launcher refuses before anything is sent, and bash sends instead, once.
  cat > "$NHT_STUB/bin/node" <<'STUB'
#!/bin/sh
printf 'jig: error: Node 22.18 or later is needed, found 20.0.0\n' >&2
exit 1
STUB
  chmod +x "$NHT_STUB/bin/node"
  nht_hook permission '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  sleep 1
  assert_eq 1 "$(cat "$NHT_STUB/calls")"
  assert_contains "$(cat "$NHT_STUB/text")" "Waiting for your permission"
}
