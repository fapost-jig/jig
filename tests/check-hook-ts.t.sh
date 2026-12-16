# Tests that scripts/jig-check-hook runs the project's checks of an edited file through the TypeScript port
# (next/ts/src/core/editcheck/; task check-on-edit), and answers the runtime: status 2 with the findings on stderr when a
# check of the file failed, status 0 and nothing printed in every other case, a launcher that cannot start the port
# included. It is the one runtime hook that waits and passes the port's status on (adr-20261216-a-check-on-every-edit-
# reports-to-the-agent); the others only start the port and exit 0 (tests/session-hooks-ts.t.sh).
#
# The scenes use a stub `shellcheck` on PATH, which records its arguments and answers as the test says, so they hold on a
# machine without shellcheck and need no network. The checks of the other stacks, the payloads and the limits are held by
# next/ts/test/editcheck*.test.ts.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

# cht_setup — an installed repository, a stub of shellcheck first on PATH that fails with a finding (CHT_STUB/exit 0 makes it
# pass) and records each call in CHT_STUB/calls, and a shell script to edit, scripts/x.sh; CHT_HOOK is the checkout's own
# hook (absolute), beside next/ts as a link-mode install has it: the port runs from its sources and finds the project from the
# payload's cwd. No symbolic link: Git Bash's `ln -s` copies, and a hook copied away from next/ts cannot start the port.
cht_setup() {
  _nts_need_node
  CHT_ROOT=$(_nts_root)
  assert_file "$CHT_ROOT/scripts/jig-check-hook"
  assert_file "$CHT_ROOT/next/ts/src/cli/main.ts"
  _nts_deps "$CHT_ROOT/next/ts"
  fixture_jig_repo
  unset CI REMOTE_CONTAINERS CODESPACES IS_DDEV_PROJECT LANDO
  CHT_HOOK="$CHT_ROOT/scripts/jig-check-hook"
  CHT_STUB=$(_run_out .stub)
  mkdir -p "$CHT_STUB/bin"
  cat > "$CHT_STUB/bin/shellcheck" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >> '$CHT_STUB/calls'
if [ -f '$CHT_STUB/exit' ] && [ "\$(cat '$CHT_STUB/exit')" = 0 ]; then exit 0; fi
printf 'In %s line 2:\necho \$x\n     ^-- SC2086: Double quote to prevent globbing.\n' "\$(for a in "\$@"; do :; done; printf '%s' "\$a")"
exit 1
STUB
  chmod +x "$CHT_STUB/bin/shellcheck"
  PATH="$CHT_STUB/bin:$PATH"
  export PATH CHT_ROOT CHT_STUB CHT_HOOK
  mkdir -p scripts
  printf "#!/bin/bash\nx=\$1\necho \$x\n" > scripts/x.sh
}

# cht_hook <payload> [<dir>] — the hook as the runtime runs it, the JSON on stdin, from <dir> (default: the repository);
# CHT_RC, CHT_ERR and CHT_OUT hold the status, stderr and stdout the runtime would see.
cht_hook() {
  local in
  in=$(_run_out .stdin)
  printf '%s' "$1" > "$in"
  set +e
  ( cd "${2:-.}" && bash "$CHT_HOOK" < "$in" > "$CHT_STUB/stdout" 2> "$CHT_STUB/stderr" )
  CHT_RC=$?
  set -e
  CHT_OUT=$(cat "$CHT_STUB/stdout")
  CHT_ERR=$(cat "$CHT_STUB/stderr")
  rm -f "$in"
}

# cht_quiet — the hook said nothing and answered 0, and no check was started.
cht_quiet() {
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  assert_no_file "$CHT_STUB/calls" "a check was started"
}

cht_claude() {
  printf '{"session_id":"s","cwd":"%s","hook_event_name":"PostToolUse","tool_name":"%s","tool_input":{"file_path":"%s"}}' "$(pwd -P)" "${2:-Edit}" "$1"
}

test_check_hook_ts_a_failing_check_answers_2_with_its_output_on_stderr() {
  cht_setup
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "jig check-on-edit: scripts/x.sh: shellcheck failed (shellcheck -s bash -e SC1091 scripts/x.sh)" "$(printf '%s\n' "$CHT_ERR" | sed -n 1p)"
  assert_contains "$CHT_ERR" "SC2086: Double quote to prevent globbing."
  assert_eq "-s bash -e SC1091 scripts/x.sh" "$(cat "$CHT_STUB/calls")"
}

test_check_hook_ts_a_clean_file_is_silent() {
  cht_setup
  printf 0 > "$CHT_STUB/exit"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  assert_eq "-s bash -e SC1091 scripts/x.sh" "$(cat "$CHT_STUB/calls")"
}

test_check_hook_ts_finds_the_project_from_the_payloads_cwd_and_a_relative_path() {
  cht_setup
  local repo
  repo=$(pwd -P)
  mkdir -p ../elsewhere
  cht_hook '{"cwd":"'"$repo"'","tool_name":"Write","tool_input":{"file_path":"scripts/x.sh"}}' ../elsewhere
  assert_eq 2 "$CHT_RC"
  assert_contains "$CHT_ERR" "jig check-on-edit: scripts/x.sh: shellcheck failed"
}

test_check_hook_ts_reads_a_codex_patch() {
  cht_setup
  printf "#!/bin/bash\necho \$y\n" > scripts/y.sh
  cht_hook '{"cwd":"'"$(pwd -P)"'","tool_name":"apply_patch","tool_input":{"command":"*** Begin Patch\n*** Add File: scripts/y.sh\n+#!/bin/bash\n*** Delete File: scripts/gone.sh\n*** End Patch\n"}}'
  assert_eq 2 "$CHT_RC"
  assert_contains "$CHT_ERR" "jig check-on-edit: scripts/y.sh: shellcheck failed"
  assert_eq "-s bash -e SC1091 scripts/y.sh" "$(cat "$CHT_STUB/calls")"
}

test_check_hook_ts_is_silent_for_files_it_does_not_check() {
  cht_setup
  local repo
  repo=$(pwd -P)
  printf '# notes\n' > notes.md
  printf "#!/bin/bash\necho \$z\n" > ignored.sh
  printf 'ignored.sh\n' >> .gitignore
  printf '#!/bin/bash\n' > .ai/own.sh
  printf 'data\n' > data.csv
  cht_hook "$(cht_claude "$repo/notes.md")"
  cht_quiet
  cht_hook "$(cht_claude "$repo/ignored.sh")"
  cht_quiet
  cht_hook "$(cht_claude "$repo/.ai/own.sh")"
  cht_quiet
  cht_hook "$(cht_claude "$repo/data.csv")"
  cht_quiet
  cht_hook "$(cht_claude "$repo/scripts/missing.sh")"
  cht_quiet
  printf "#!/bin/bash\necho \$o\n" > "$CHT_STUB/outside.sh"
  cht_hook "$(cht_claude "$CHT_STUB/outside.sh")"
  cht_quiet
}

test_check_hook_ts_is_silent_when_the_checks_run_in_an_environment() {
  cht_setup
  jig config set run.exec 'docker compose exec -T app' --local >/dev/null
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  cht_quiet
}

test_check_hook_ts_is_silent_for_an_unreadable_payload_and_outside_a_project() {
  cht_setup
  cht_hook ''
  cht_quiet
  cht_hook 'not json at all'
  cht_quiet
  cht_hook '{"tool_input":{"file_path":'
  cht_quiet
  mkdir -p ../bare
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh" | sed 's|"cwd":"[^"]*"|"cwd":"/"|')" ../bare
  cht_quiet
}

test_check_hook_ts_where_the_port_cannot_start_it_is_silent() {
  # Neither the bundle nor next/ts beside the launcher: it fails (a message, exit 1) before any Node runs, and the hook
  # discards that: status 0 and nothing printed, not the launcher's message.
  cht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp "$CHT_ROOT/scripts/jig" "$CHT_ROOT/scripts/jig-check-hook" .ai/scripts/
  CHT_HOOK="$(pwd -P)/.ai/scripts/jig-check-hook"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  assert_no_file "$CHT_STUB/calls"
}

test_check_hook_ts_without_a_launcher_it_is_silent() {
  cht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp "$CHT_ROOT/scripts/jig-check-hook" .ai/scripts/
  CHT_HOOK="$(pwd -P)/.ai/scripts/jig-check-hook"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
}

test_check_hook_ts_passes_on_only_the_ports_status_2() {
  # A launcher that answers 1 with a message, and one that answers 3, are not findings.
  cht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp "$CHT_ROOT/scripts/jig-check-hook" .ai/scripts/
  CHT_HOOK="$(pwd -P)/.ai/scripts/jig-check-hook"
  printf '#!/bin/sh\necho "launcher trouble" >&2\nexit 1\n' > .ai/scripts/jig
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
  printf '#!/bin/sh\necho "odd" >&2\nexit 3\n' > .ai/scripts/jig
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
  printf '#!/bin/sh\necho "a finding" >&2\nexit 2\n' > .ai/scripts/jig
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "a finding" "$CHT_ERR"
}

test_check_hook_ts_records_no_checkout() {
  cht_setup
  local before
  before=$(cd .ai/runtime 2>/dev/null && find . -type f ! -name check-on-edit-env | sort || true)
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "$before" "$(cd .ai/runtime 2>/dev/null && find . -type f ! -name check-on-edit-env | sort || true)"
  # What the hook keeps is the answer of where the checks run, for ten minutes.
  assert_file .ai/runtime/check-on-edit-env
}
