# Tests that scripts/jig-check-hook runs the project's checks of an edited file through the TypeScript port
# (next/ts/src/core/editcheck/; task check-on-edit), and answers the runtime: status 2 with the findings on stderr when a
# check of the file failed, and, for the checks, status 0 and nothing printed in every other case, a launcher that cannot
# start the port included (the knowledge of a first edit may come on stdout at status 0, below). It is the one runtime hook
# that waits and passes the port's status on (adr-20261216-a-check-on-every-edit-reports-to-the-agent); the others only start the port and exit 0 (tests/session-hooks-ts.t.sh).
#
# It also holds what the wrapper does with the port's two streams, now that the port may hand a file's knowledge on stdout at
# status 0 (adr-20261217-the-edit-hook-hands-a-files-knowledge-once-a-session): the JSON that begins `{"hookSpecificOutput"` goes
# on, anything else a launcher prints does not, stderr goes on only at status 2, and no temporary file is made. The scenes of the
# checks name no session, so they hear no knowledge; the scenes of the knowledge name one (CHT_SESSION).
#
# The scenes use a stub `shellcheck` on PATH, which records its arguments and answers as the test says, so they hold on a
# machine without shellcheck and need no network, and a stub `docker` that answers at once and says nothing, so that no scene
# depends on the docker of the machine it runs on (the hook asks it where the check runs, and gives it five seconds). The checks of the other stacks, the payloads and the limits are held by
# next/ts/test/editcheck*.test.ts.
# shellcheck shell=bash

# shellcheck source=lib/next-ts.sh
. "$JIG_HOME/tests/lib/next-ts.sh"

# cht_setup — an installed repository, a stub of shellcheck first on PATH that fails with a finding (CHT_STUB/exit 0 makes it
# pass) and records each call in CHT_STUB/calls, a stub of docker beside it, and a shell script to edit, scripts/x.sh; CHT_HOOK is the checkout's own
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
  # Where the check runs is asked of the environment, `docker ps` among the questions when docker is on PATH. The machine's
  # docker is nobody's business here: a slow one silenced the hook (see the scene on it below).
  _nts_stub_docker "$CHT_STUB/bin"
  PATH="$CHT_STUB/bin:$PATH"
  export PATH CHT_ROOT CHT_STUB CHT_HOOK
  mkdir -p scripts
  printf "#!/bin/bash\nx=\$1\necho \$x\n" > scripts/x.sh
}

# cht_hook <payload> [<dir>] — the hook as the runtime runs it, the JSON on stdin, from <dir> (default: the repository);
# CHT_RC, CHT_ERR and CHT_OUT hold the status, stderr and stdout the runtime would see. CHT_BASH is the shell that runs it
# (default `bash` on PATH). CHT_IGNORE_PIPE, when set, runs the hook with SIGPIPE ignored, as a CI runner may leave it: the
# ignore is inherited through every exec, so a write to a closed pipe fails with EPIPE instead of killing the writer silently.
cht_hook() {
  local in
  in=$(_run_out .stdin)
  printf '%s' "$1" > "$in"
  set +e
  ( cd "${2:-.}" && if [ -n "${CHT_IGNORE_PIPE:-}" ]; then trap '' PIPE; fi && "${CHT_BASH:-bash}" "$CHT_HOOK" < "$in" > "$CHT_STUB/stdout" 2> "$CHT_STUB/stderr" )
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

# cht_claude <file> [<tool>] — Claude Code's payload for an edit of <file>. It names no session unless CHT_SESSION is set: the
# knowledge handed at a first edit needs a session to be handed once (core/editcheck/context.ts), and the scenes of the checks
# are about the checks.
cht_claude() {
  local session=""
  if [ -n "${CHT_SESSION:-}" ]; then session="\"session_id\":\"$CHT_SESSION\","; fi
  printf '{%s"cwd":"%s","hook_event_name":"PostToolUse","tool_name":"%s","tool_input":{"file_path":"%s"}}' "$session" "$(pwd -P)" "${2:-Edit}" "$1"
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

# The scenes never ask the machine's docker. The test unsets CI, so where the check runs is asked of the environment
# (core/verify/runenv.ts devilbox(): `docker ps` when docker is on PATH), and an answer slower than the five seconds the hook
# gives that question (PLACEMENT_ASK_SECONDS, core/editcheck/placement.ts) is a silent hook, not a check: the scenes failed
# on Windows runners, which carry Docker, under four parallel workers. The stub docker answers at once and says nothing; a
# docker that sleeps, placed behind it on PATH, is what the machine's would be.
test_check_hook_ts_does_not_depend_on_the_machines_docker() {
  cht_setup
  mkdir slow-docker
  printf '#!/bin/sh\nsleep 6\n' > slow-docker/docker
  chmod +x slow-docker/docker
  PATH="$CHT_STUB/bin:$PWD/slow-docker:${PATH#"$CHT_STUB/bin:"}"
  export PATH
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC" "the hook went silent: $CHT_ERR"
  assert_contains "$CHT_ERR" "jig check-on-edit: scripts/x.sh: shellcheck failed"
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

test_check_hook_ts_is_silent_when_the_checks_run_through_a_wrapper() {
  # A prefix that could start something is not one the hook runs.
  cht_setup
  jig config set run.exec './bin/in-container' --local >/dev/null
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

# A launcher that exits without reading its stdin (a stub, or one that could not start Node) must add nothing to its answer.
# The payload is larger than any pipe buffer, so the hook's write to the launcher must fail, and SIGPIPE is ignored as a CI
# runner may leave it, so it fails with EPIPE instead of a silent death: the complaint of `printf` used to land on the hook's
# own stderr, beside or in place of the port's finding.
test_check_hook_ts_a_launcher_that_reads_no_payload_adds_nothing_to_its_answer() {
  cht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp "$CHT_ROOT/scripts/jig-check-hook" .ai/scripts/
  CHT_HOOK="$(pwd -P)/.ai/scripts/jig-check-hook"
  local big
  big=$(head -c 1048576 /dev/zero | tr '\0' a)
  export CHT_IGNORE_PIPE=1
  printf '#!/bin/sh\necho "a finding" >&2\nexit 2\n' > .ai/scripts/jig
  cht_hook "$big"
  assert_eq 2 "$CHT_RC"
  assert_eq "a finding" "$CHT_ERR"
  assert_eq "" "$CHT_OUT"
  printf '#!/bin/sh\necho "launcher trouble" >&2\nexit 1\n' > .ai/scripts/jig
  cht_hook "$big"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
  assert_eq "" "$CHT_OUT"
  printf '#!/bin/sh\necho '"'"'{"hookSpecificOutput":{}}'"'"'\nexit 0\n' > .ai/scripts/jig
  cht_hook "$big"
  assert_eq 0 "$CHT_RC"
  assert_eq '{"hookSpecificOutput":{}}' "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  unset CHT_IGNORE_PIPE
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

test_check_hook_ts_the_first_edit_of_a_session_hands_the_files_knowledge_as_json_on_stdout() {
  cht_setup
  printf 0 > "$CHT_STUB/exit"
  mkdir -p .ai/knowledge/conventions
  printf -- '---\nid: convention-scene\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - "scripts/**"\nsummary: scene.\n---\n# scene\n' > .ai/knowledge/conventions/scene.md
  CHT_SESSION=sess-1
  export CHT_SESSION
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
  assert_contains "$CHT_OUT" 'matched:   .ai/knowledge/conventions/scene.md  (paths: scripts/**)'
  assert_contains "$CHT_OUT" '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"jig context-on-edit: '
  assert_contains "$CHT_OUT" 'scripts/x.sh:\nglobal:    .ai/knowledge/'
  assert_eq 1 "$(printf '%s\n' "$CHT_OUT" | wc -l | tr -d ' ')"
  # Handed once: the same file again, and the same session, says nothing.
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  # Another session is handed it again.
  CHT_SESSION=sess-2
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_contains "$CHT_OUT" '"additionalContext":"jig context-on-edit: '
  # No session: nothing.
  unset CHT_SESSION
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq "" "$CHT_OUT"
}

test_check_hook_ts_a_finding_and_the_knowledge_come_on_stderr_at_status_2() {
  cht_setup
  CHT_SESSION=sess-1
  export CHT_SESSION
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "jig check-on-edit: scripts/x.sh: shellcheck failed (shellcheck -s bash -e SC1091 scripts/x.sh)" "$(printf '%s\n' "$CHT_ERR" | sed -n 1p)"
  assert_contains "$CHT_ERR" "SC2086: Double quote to prevent globbing."
  assert_contains "$CHT_ERR" "jig context-on-edit: the project's knowledge for the files you just edited"
  assert_contains "$CHT_ERR" "global:    .ai/knowledge/"
  # The knowledge was handed with the finding: the next failing edit repeats the finding only.
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_contains "$CHT_ERR" "SC2086"
  assert_not_contains "$CHT_ERR" "jig context-on-edit:"
  unset CHT_SESSION
}

# cht_launcher <script> — a launcher beside a copy of the hook that is the script.
cht_launcher() {
  cht_setup
  rm -rf .ai/scripts
  mkdir -p .ai/scripts
  cp "$CHT_ROOT/scripts/jig-check-hook" .ai/scripts/
  CHT_HOOK="$(pwd -P)/.ai/scripts/jig-check-hook"
  printf '%s\n' "$1" > .ai/scripts/jig
}

test_check_hook_ts_passes_on_stdout_only_the_ports_json_at_status_0() {
  local json='{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"read this"}}'
  cht_launcher "#!/bin/sh
printf '%s\n' '$json'"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "$json" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  # Whatever else the launcher prints is the launcher's: not the runtime's.
  cht_launcher "#!/bin/sh
echo 'Node warning: something' >&2
echo 'a line of the launcher'
exit 0"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  # JSON-looking text that is not the hook's answer, and the answer after another line, are dropped.
  cht_launcher "#!/bin/sh
printf '%s\n' '{\"other\":1}'"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq "" "$CHT_OUT"
  cht_launcher "#!/bin/sh
echo 'noise'
printf '%s\n' '{\"hookSpecificOutput\":{}}'"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq "" "$CHT_OUT"
  # Any other status is silence, JSON or not; at 2 the stderr goes on and the stdout does not.
  cht_launcher "#!/bin/sh
printf '%s\n' '{\"hookSpecificOutput\":{}}'
echo 'odd' >&2
exit 3"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "" "$CHT_ERR"
  cht_launcher "#!/bin/sh
printf '%s\n' '{\"hookSpecificOutput\":{}}'
echo 'a finding' >&2
exit 2"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_eq "a finding" "$CHT_ERR"
}

test_check_hook_ts_needs_no_temporary_file() {
  # The streams are kept apart with file descriptors alone: nothing is made in TMPDIR, and no TMPDIR to write in changes nothing.
  cht_launcher "#!/bin/sh
echo 'a finding' >&2
exit 2"
  mkdir "$CHT_STUB/tmp"
  local before="${TMPDIR-}"
  TMPDIR="$CHT_STUB/tmp"
  export TMPDIR
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "a finding" "$CHT_ERR"
  assert_eq "" "$(ls -A "$CHT_STUB/tmp")"
  TMPDIR="$CHT_STUB/not-there"
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "a finding" "$CHT_ERR"
  assert_eq "" "$CHT_OUT"
  if [ -n "$before" ]; then TMPDIR="$before"; export TMPDIR; else unset TMPDIR; fi
}

test_check_hook_ts_parses_and_runs_under_the_stock_bash_3_2_of_macos() {
  # A runtime hook must be bash 3.2: there a `case` pattern's `)` inside a `$( … )` was read as the end of the substitution, and
  # the hook did not even parse. PATH's bash may be newer and passes it; /bin/bash is the stock one where it exists.
  if [ ! -x /bin/bash ]; then
    printf 'no /bin/bash on this machine: nothing to check against the stock shell\n'
    return 0
  fi
  cht_setup
  CHT_ROOT=$(_nts_root)
  /bin/bash -n "$CHT_HOOK"
  CHT_BASH=/bin/bash
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  assert_eq 2 "$CHT_RC"
  assert_eq "" "$CHT_OUT"
  assert_contains "$CHT_ERR" "jig check-on-edit: scripts/x.sh: shellcheck failed"
  printf 0 > "$CHT_STUB/exit"
  mkdir -p .ai/knowledge/conventions
  printf -- '---\nid: convention-scene\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - "scripts/**"\nsummary: scene.\n---\n# scene\n' > .ai/knowledge/conventions/scene.md
  CHT_SESSION=sess-bash32
  export CHT_SESSION
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  unset CHT_SESSION CHT_BASH
  assert_eq 0 "$CHT_RC"
  assert_eq "" "$CHT_ERR"
  assert_contains "$CHT_OUT" '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"jig context-on-edit: '
}

# Codex on Windows starts the hook through a git alias (core/install/hook-entries.ts), and git hands the alias its own
# variables. A check started by the hook must not see them: in a worktree GIT_DIR would point its git elsewhere.
test_check_hook_ts_drops_the_variables_a_git_alias_adds() {
  cht_setup
  printf '#!/bin/sh\nenv > "%s"\nexit 0\n' "$CHT_STUB/env" > "$CHT_STUB/bin/shellcheck"
  # shellcheck disable=SC2089,SC2090 # the quotes are part of the value, as git writes it
  ( GIT_DIR="$(pwd -P)/.git" GIT_WORK_TREE="$(pwd -P)" GIT_PREFIX=scripts/ GIT_EXEC_PATH="$(git --exec-path)"
    GIT_CONFIG_PARAMETERS="'core.abbrev'='12'"
    export GIT_DIR GIT_WORK_TREE GIT_PREFIX GIT_EXEC_PATH GIT_CONFIG_PARAMETERS
    cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
    assert_eq 0 "$CHT_RC" "$CHT_ERR" ) || fail "the hook did not end with 0"
  assert_file "$CHT_STUB/env" "the check did not run"
  assert_eq "" "$(grep -E '^(GIT_DIR|GIT_WORK_TREE|GIT_PREFIX|GIT_EXEC_PATH|GIT_CONFIG_PARAMETERS)=' "$CHT_STUB/env" || true)"
}

# The git alias runs the hook with Git's own bash by its full path, while PATH may name another one first (WSL's on
# Windows): the hook starts the launcher with the bash that runs it.
test_check_hook_ts_starts_the_launcher_with_the_bash_that_runs_it() {
  cht_setup
  local real
  real=$(command -v bash)
  mkdir "$CHT_STUB/other"
  printf '#!/bin/sh\necho "not this bash" >&2\nexit 7\n' > "$CHT_STUB/other/bash"
  chmod +x "$CHT_STUB/other/bash"
  CHT_BASH="$real"
  PATH="$CHT_STUB/other:$PATH"
  export CHT_BASH PATH
  cht_hook "$(cht_claude "$(pwd -P)/scripts/x.sh")"
  PATH="${PATH#"$CHT_STUB/other:"}"
  unset CHT_BASH
  assert_eq 2 "$CHT_RC" "$CHT_ERR"
  assert_contains "$CHT_ERR" "jig check-on-edit: scripts/x.sh: shellcheck failed"
}
