# Tests that scripts/jig-notify-hook sends a waiting session's Telegram message through the TypeScript port
# (next/ts/src/core/notify/session.ts; tasks port-notify-hook and notify-hook-port-only), with the hook's contract
# unchanged: `bash <hook> <permission|input>` with the runtime's JSON on stdin, exit 0 and nothing printed whatever
# happens, and no record of work going on in the checkout. The hook only starts the port, through the launcher beside it
# (scripts/jig); where the port cannot start, the launcher fails (a message and exit 1, before any Node runs), the hook
# discards that, and nothing is sent.
#
# The hook is not a `jig` call and its send is detached, outliving the hook, so the replay of the bash recordings never
# held it. These tests run the scenes of the bash hook's former
# tests (tests/notify.t.sh at v0.51.2) on the checkout's own hook, whose scripts/ sit beside next/ts: the port runs
# there. The port's in-process tests are next/ts/test/notify-session.test.ts.
#
# A stub `node` first on PATH records the launcher's call of the port and runs the real one, so a test can tell the
# port sent. A stub `curl` stands in for Telegram, as it did in the bash tests of the autopilot's messages.
#
# The port's send is this program started again, detached, by the real node with the hook's node flags
# (startSelfDetached passes process.execArgv on). The stub adds one flag that changes nothing, `--disable-warning=` a
# word of this test's own (NHT_TAG), so a test finds its own sender among the machine's processes and waits for as long
# as it runs: a loaded machine waits longer, a fast one not at all, and a sender that exits without its record fails the
# test at once instead of at a deadline.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

NHT_TOKEN='123456:AAbbCC_dd-EEff'

# _nht_write_stubs <dir> — <dir>/bin/curl, answering with <dir>/response (default `{"ok":true,"result":{}}`), the HTTP
# code in <dir>/code (default 200) and exit <dir>/exit (default 0), recording its argv, stdin and text; and
# <dir>/bin/node, recording its arguments in <dir>/node before it runs the real node with --disable-warning=$NHT_TAG.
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
exec '$real' '--disable-warning=$NHT_TAG' "\$@"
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
  NHT_TAG="nht-sender-$(printf '%s' "$NHT_STUB" | cksum | cut -d ' ' -f 1)"
  _nht_write_stubs "$NHT_STUB"
  PATH="$NHT_STUB/bin:$PATH"
  export PATH NHT_STUB NHT_HOOK NHT_TAG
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

# _nht_done <file> <text> — <file> holds the sender's record, one that contains <text>, and no temporary file of the
# sender is left beside it.
_nht_done() {
  [ -f "$1" ] || return 1
  case "$(cat "$1")" in *"$2"*) ;; *) return 1 ;; esac
  [ -z "$(find "${1%/*}" -name 'notify.*' -print -quit)" ]
}

# _nht_sender_runs — a process carries this test's NHT_TAG: its sender still runs. Git Bash on Windows has no pgrep,
# and its ps shows no command line: there PowerShell asks Windows for a node process whose command line carries the
# tag. 2 where neither can tell.
_nht_sender_runs() {
  if command -v pgrep >/dev/null 2>&1; then
    pgrep -f -- "$NHT_TAG" >/dev/null 2>&1
    return
  fi
  command -v powershell >/dev/null 2>&1 || return 2
  powershell -NoProfile -NonInteractive -Command \
    "if (Get-CimInstance Win32_Process -Filter \"Name = 'node.exe' AND CommandLine LIKE '%$NHT_TAG%'\") { exit 0 } else { exit 1 }" \
    >/dev/null 2>&1
}

# nht_wait <file> [<text>] — wait for the sender's record, one that contains <text> when given, and for its cleanup,
# for as long as the port's sender runs; once it has exited the record is there or the test fails. The ceiling
# (600 s) only bounds a sender that hangs, and is the whole wait where nothing can tell whether it runs. Where asking
# costs a PowerShell (Windows), it is asked at most every 2 seconds.
nht_wait() {
  local f="$1" text="${2:-}" deadline=$((SECONDS + 600)) rc asked=-2
  while [ "$SECONDS" -lt "$deadline" ]; do
    _nht_done "$f" "$text" && return 0
    if ! command -v pgrep >/dev/null 2>&1 && [ $((SECONDS - asked)) -lt 2 ]; then
      sleep 0.1
      continue
    fi
    asked=$SECONDS
    rc=0
    _nht_sender_runs || rc=$?
    if [ "$rc" -eq 1 ]; then
      # Gone: what it left is final. Read it once more, past the poll that saw it running.
      _nht_done "$f" "$text" && return 0
      fail "the sender exited and recorded nothing${text:+ with [$text]} in $f, or left temporary files beside it; it holds: [$(cat "$f" 2>/dev/null)]; beside it: [$(find "${f%/*}" -maxdepth 1 -name 'notify*' 2>/dev/null | tr '\n' ' ')]"
    fi
    sleep 0.1
  done
  fail "the sender recorded nothing${text:+ with [$text]} in $f in 600 s, or left temporary files beside it; it holds: [$(cat "$f" 2>/dev/null)]"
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

# A cwd spelled with JSON escapes (a Windows runtime writes `C:\\Users\\...`) is decoded, not passed over: here every
# `/` of the checkout's path is written `\/`, and the hook, run from elsewhere, still finds that checkout.
test_notify_hook_ts_decodes_an_escaped_cwd() {
  nht_setup
  local repo escaped
  repo=$(pwd -P)
  escaped=$(printf '%s' "$repo" | sed 's|/|\\/|g')
  mkdir -p "$repo/../elsewhere"
  (
    cd "$repo/../elsewhere" || exit 1
    printf '{"cwd":"%s","notification_type":"permission_prompt"}' "$escaped" | bash "$NHT_HOOK" permission
  )
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  nht_by_port permission
  assert_contains "$(sed -n 1p "$NHT_STUB/text")" "· T-1"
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

# _nht_runtime — every file under .ai/runtime with its checksum: what a run records of the checkout.
_nht_runtime() {
  (cd .ai/runtime 2>/dev/null && find . -type f -exec cksum {} + | sort) || true
}

test_notify_hook_ts_where_the_port_cannot_start_nothing_is_sent() {
  nht_setup
  local copy before waited=0
  # A copy of the scripts with neither the bundle nor next/ts beside it, as an installed copy without the port: the
  # launcher fails ("no scripts/jig.mjs beside the launcher", exit 1) without starting a node, the hook discards its
  # message, and nothing is sent. The launcher is wrapped by a script that logs the words it was handed and the status it
  # ended with, so the test sees the hand-over happen and fail.
  copy=$(_run_out .scripts)
  mkdir -p "$copy"
  cp "$(_nts_root)/scripts/jig" "$copy/jig.real"
  cp "$(_nts_root)/scripts/jig-notify-hook" "$copy/"
  # shellcheck disable=SC2016 # the wrapper expands its own variables, not this test
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/launcher-argv"\nsh "%s/jig.real" "$@"\nrc=$?\nprintf "%%s\\n" "$rc" >> "%s/launcher-rc"\nexit "$rc"\n' \
    "$NHT_STUB" "$copy" "$NHT_STUB" > "$copy/jig"
  before=$(_nht_runtime)
  NHT_HOOK="$copy/jig-notify-hook"
  nht_hook permission '{"cwd":"'"$(pwd -P)"'"}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_hook input '{}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_quiet
  # Both runs are detached: wait, up to 120 s, for the second one to end.
  while [ "$waited" -lt 1200 ]; do
    [ "$(wc -l < "$NHT_STUB/launcher-rc" 2>/dev/null | tr -d ' ')" = 2 ] && break
    sleep 0.1
    waited=$((waited + 1))
  done
  assert_eq "$(printf '__notify-hook permission\n__notify-hook input')" "$(cat "$NHT_STUB/launcher-argv" 2>/dev/null)"
  assert_eq "$(printf '1\n1')" "$(cat "$NHT_STUB/launcher-rc" 2>/dev/null)" "the launcher did not fail"
  assert_no_file "$NHT_STUB/node" "a node was started"
  # Failed before anything was recorded: not the checkout, not a session's work.
  assert_eq "$before" "$(_nht_runtime)"
}

# A machine whose only Node is the one the installer placed: none on PATH, one in the default install root's runtime/
# ($HOME/.local/share/jig, where a desktop app's hook finds it with no jig on its PATH). A project's launcher takes that
# Node and the hook sends (task launcher-runtime-node).
test_notify_hook_ts_sends_with_only_the_install_roots_node() {
  nht_setup
  local home tools tool found
  home=$(_run_out .home)
  mkdir -p "$home/.local/share/jig/runtime/bin"
  mv "$NHT_STUB/bin/node" "$home/.local/share/jig/runtime/bin/node"
  # A PATH of the tools the hook and the port need, each a wrapper that execs the one this run's PATH finds, and the
  # curl stub: no node, and no jig of the machine's own whose install would be looked in first.
  tools=$(_run_out .tools)
  mkdir -p "$tools"
  for tool in bash sh cat dirname readlink git rm mktemp; do
    found=$(env -i PATH="$PATH" /bin/sh -c "command -v $tool") || fail "$tool was not found"
    case "$found" in /*) ;; *) fail "$tool is not a program: $found" ;; esac
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$found" > "$tools/$tool"
    chmod +x "$tools/$tool"
  done
  # Under Git Bash the port runs the curl stub (a #! script) by an interpreter it finds on PATH as an MSYS executable;
  # bash took /bin/sh from its own root whatever PATH said, and a wrapper of sh is a script, which the port does not
  # take for an interpreter. So that PATH gets the directory of Git's own sh, checked to hold no node and no jig.
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*)
      found=$(env -i PATH="$PATH" /bin/sh -c "command -v sh") || fail "sh was not found"
      found=${found%/*}
      for tool in node node.exe jig jig.cmd; do
        [ ! -e "$found/$tool" ] || fail "$found holds $tool: it cannot stand in this test's PATH"
      done
      tools="$tools:$found"
      ;;
  esac
  PATH="$NHT_STUB/bin:$tools" HOME=$home nht_hook permission '{"cwd":"'"$(pwd -P)"'"}'
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
  nht_wait .ai/workspace/tasks/T-1/notify "$(printf '\twait\tok')"
  nht_by_port permission
  assert_file_contains "$NHT_STUB/stdin" "https://api.telegram.org/bot$NHT_TOKEN/sendMessage"
}
