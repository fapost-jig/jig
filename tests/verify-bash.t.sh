# Tests of the bash `jig verify` that a replay cannot hold (ARCHITECTURE.md, Scripts layout; domains/verify).
#
# What was tests/verify.t.sh. Its `jig verify` calls are recorded at v0.51.2 and replayed on the TypeScript port by
# tests/parity-verify-ts.t.sh, and the port's own tests are next/ts/test/verify-*.test.ts. What stays here:
#   - of the calls a replay cannot hold to the port (_PVT_UNREPLAYABLE there), the one whose subject is bash's alone: a run
#     record read through a `stat` that answers like GNU's, as the library tests/run.sh takes the record with does; the port
#     reads a record's age from the file system and never starts `stat`. The others are held by the port's own tests
#     (next/ts/test/verify-installed.test.ts, verify-processes.test.ts, and verify-cli.test.ts for the upgrade gate);
#   - the bash code a run of the TypeScript jig still starts or that the test runner itself uses: the stock profiles' verify.sh
#     and their plans (each moves to its port-profile-<name> task), the shell profile's map, jp_exec and the sweep run in a
#     container, and the run record tests/run.sh takes through _verify_busy_acquire;
#   - checks of this repository's own files (.ai/verify/shell.map) and of `jig config set verify.busy_ttl`.
# shellcheck shell=bash

# _fixture_probe_profile <name> <scope-line> — install a fixture profile at
# .ai/profiles/<name> whose verify.sh reports the JIG_VERIFY_SCOPE /
# JIG_VERIFY_FILES it observes (including the contents of the files list, so
# a test can assert on individual changed paths) and touches "<name>.ran" in
# the project root so a test can prove whether it ran at all. <scope-line>
# is a full profile.yaml line (e.g. "scope: [changed]") to declare scope
# support, or "" to omit the key entirely.
_fixture_probe_profile() {
  local name="$1" scope_line="$2"
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reporting the scope env vars it receives.\n'
    printf 'detect: always\n'
    [ -z "$scope_line" ] || printf '%s\n' "$scope_line"
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOF
#!/usr/bin/env bash
touch "$name.ran"
echo "$name: scope=\${JIG_VERIFY_SCOPE:-<unset>}"
if [ -n "\${JIG_VERIFY_FILES:-}" ] && [ -f "\${JIG_VERIFY_FILES:-}" ]; then
  echo "$name: files-set"
  cat "\$JIG_VERIFY_FILES"
else
  echo "$name: files-unset"
fi
if [ -n "\${JIG_VERIFY_MAPPED:-}" ] && [ -f "\${JIG_VERIFY_MAPPED:-}" ]; then
  echo "$name: mapped-set"
  cat "\$JIG_VERIFY_MAPPED"
else
  echo "$name: mapped-unset"
fi
exit 0
EOF
  chmod +x ".ai/profiles/$name/verify.sh"
}

# _map_check <map-file> — validate a project map exactly the way `jig verify`
# does, without an installed project: source the framework's own
# scripts/lib/verify.sh in a throwaway subshell and call `_verify_map_check`
# directly. Prints its `<line>: <reason>` output; returns its exit code.
_map_check() {
  bash -c '
    set -eu
    . "$JIG_HOME/scripts/lib/verify.sh"
    _verify_map_check "$1"
  ' _ "$1"
}

# _map_apply <map-file> <path...> — the `_verify_map_apply` decision for each
# path, sourcing the framework's own scripts/lib/verify.sh directly rather
# than going through `jig verify`, so the map protocol's own mechanics
# (precedence, `-`/ALL, `**`/`*`, no filesystem glob expansion, CRLF) are
# tested in isolation from the CLI and from any one profile.
_map_apply() {
  local map="$1" files
  shift
  files=$(_run_out .maplist)
  printf '%s\n' "$@" > "$files"
  bash -c '
    set -eu
    . "$JIG_HOME/scripts/lib/verify.sh"
    _verify_map_apply "$1" "$2"
  ' _ "$map" "$files"
  rm -f "$files"
}

# _verify_profile_maps_v: the maps that exist for a profile, the pure layers it
# runs the tests of first (topmost first), then its own; relative paths.
test_verify_profile_maps_lists_the_existing_maps_layers_first() {
  fixture_repo
  local n
  for n in php laravel; do
    mkdir -p "root/$n"
    printf '#!/usr/bin/env bash\nexit 0\n' > "root/$n/verify.sh"
  done
  printf 'name: php\nchecks: [tests]\nchecks.tests.command: phpunit\n' > root/php/profile.yaml
  printf 'name: laravel\nextends: php\n' > root/laravel/profile.yaml
  mkdir -p root/warehouse root/shop .ai/verify
  printf 'name: warehouse\nextends: laravel\n' > root/warehouse/profile.yaml
  printf 'name: shop\nextends: warehouse\n' > root/shop/profile.yaml
  # shellcheck disable=SC2016  # expanded by the inner bash -c, not this shell
  local call='e=$(printf "shop\twarehouse\nwarehouse\tlaravel\nlaravel\tphp\n"); _verify_profile_maps_v v "$PWD/root" php "$e"; printf "[%s]" "$v"'
  # shellcheck disable=SC2016  # expanded by the inner bash -c, not this shell
  local harness='
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"; . "$JIG_LIB/verify.sh"
  '
  run bash -c "$harness$call"
  assert_eq "[]" "$OUT" "$OUT"
  : > .ai/verify/shop.map
  : > .ai/verify/php.map
  run bash -c "$harness$call"
  assert_eq "[.ai/verify/shop.map .ai/verify/php.map]" "$OUT" "$OUT"
}

# --- scope protocol (--changed / --base) (ADR-0013) -------------------------

test_verify_explain_all_shipped_profiles_never_call_project_tools() {
  fixture_repo
  mkdir -p fake-bin vendor/bin .venv/bin node_modules/.bin tests
  for tool in go cargo swift dart flutter dotnet gradle mvn php composer bundle npm pnpm yarn bun shellcheck poetry; do
    cat > "fake-bin/$tool" <<EOF
#!/bin/sh
printf '%s\\n' '$tool' >> '$PWD/tool-called'
exit 98
EOF
    chmod +x "fake-bin/$tool"
  done
  for tool in phpunit phpstan pint; do cp fake-bin/go "vendor/bin/$tool"; done
  for tool in ruff mypy pytest; do cp fake-bin/go ".venv/bin/$tool"; done
  for tool in jest eslint; do cp fake-bin/go "node_modules/.bin/$tool"; done
  printf '{"scripts":{"test":"jest","lint":"eslint .","typecheck":"tsc"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf '    rubocop (1.0)\n    rspec-core (1.0)\n' > Gemfile.lock
  printf '<project/>\n' > pom.xml
  printf 'plugins {}\n' > build.gradle
  printf '[package]\nname = "sample"\n' > Cargo.toml
  printf 'module example.com/sample\n' > go.mod
  printf 'name: sample\n' > pubspec.yaml
  printf '<?php\n' > artisan
  printf '#!/bin/sh\nexit 98\n' > tests/run.sh
  chmod +x tests/run.sh
  printf 'sample.go\n' > changed
  printf 'package sample\n' > sample.go

  for profile in dart dotnet generic go jvm node php python ruby rust shell swift; do
    run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 \
      JIG_VERIFY_SCOPE=changed JIG_VERIFY_FILES="$PWD/changed" \
      bash "$JIG_HOME/profiles/$profile/verify.sh"
    assert_eq 0 "$RC"
    assert_contains "$OUT" "PLAN $profile:"
    assert_no_file tool-called
  done
}

test_verify_explain_go_and_jest_name_possible_full_run() {
  fixture_repo
  mkdir -p fake-bin pkg node_modules/.bin
  for tool in go npm; do
    printf '#!/bin/sh\nprintf called >> "%s"\nexit 98\n' "$PWD/tool-called" > "fake-bin/$tool"
    chmod +x "fake-bin/$tool"
  done
  cp fake-bin/go node_modules/.bin/jest
  printf 'module example.com/sample\n' > go.mod
  printf 'package pkg\n' > pkg/sample.go
  printf 'pkg/sample.go\n' > changed
  profile_checks_env "$JIG_HOME/profiles/go"
  run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/go/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN go: static (go vet): filtered"
  assert_contains "$OUT" "PLAN go: tests (go test): conditional"
  assert_contains "$OUT" "full set possible"
  assert_no_file tool-called

  printf '{"scripts":{"test":"jest"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf 'export const answer = 42;\n' > source.js
  printf 'source.js\n' > changed
  profile_checks_env "$JIG_HOME/profiles/node"
  run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/node/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN node: tests (npm test): conditional"
  assert_contains "$OUT" "full set possible"
  assert_no_file tool-called
}

test_verify_explain_go_and_jest_under_ci_do_not_name_a_possible_full_set() {
  fixture_repo
  mkdir -p fake-bin pkg node_modules/.bin
  for tool in go npm; do
    printf '#!/bin/sh\nprintf called >> "%s"\nexit 98\n' "$PWD/tool-called" > "fake-bin/$tool"
    chmod +x "fake-bin/$tool"
  done
  cp fake-bin/go node_modules/.bin/jest
  printf 'module example.com/sample\n' > go.mod
  printf 'package pkg\n' > pkg/sample.go
  printf 'pkg/sample.go\n' > changed
  profile_checks_env "$JIG_HOME/profiles/go"
  run env JIG_VERIFY_FULL_RUN=ci PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/go/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN go: static (go vet): filtered"
  assert_contains "$OUT" "PLAN go: tests (go test): conditional"
  assert_not_contains "$OUT" "full set possible"
  assert_no_file tool-called

  printf '{"scripts":{"test":"jest"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf 'export const answer = 42;\n' > source.js
  printf 'source.js\n' > changed
  profile_checks_env "$JIG_HOME/profiles/node"
  run env JIG_VERIFY_FULL_RUN=ci PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/node/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN node: tests (npm test): conditional"
  assert_not_contains "$OUT" "full set possible"
  assert_no_file tool-called
}

# --- reproducibility: the verdict names the linter that produced it ----------

# Put a fake `shellcheck` on PATH, the way hk_stub_gh does for the forge tier.
# Two reasons over asserting against the real binary: the tests then run on a
# machine that has no shellcheck at all — an early `return 0` would be logged
# `ok` by this harness, which has no skip, making the test a silent pass — and
# the asserted version is fixed instead of whatever the runner happens to ship.
#
# Usage: sc_stub <version> <lint-exit-code>
sc_stub() {
  mkdir -p stub-bin
  cat > stub-bin/shellcheck <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf 'ShellCheck - shell script analysis tool\n'
  printf 'version: $1\n'
  printf 'license: GNU General Public License, version 3\n'
  exit 0
fi
exit $2
STUB
  chmod +x stub-bin/shellcheck
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# --- CI-backed projects: verify.full_run (ADR-0041) -------------------------
# `verify.full_run: ci` in .ai/config.yaml is the project's claim that CI runs
# the full set; a flag-less `jig verify` then narrows to what changed since
# the merge base with the current task's base, or git.base_branch without one,
# unless CI is set or --full is given.

# A task cut from an epic is measured from the epic (ADR-0039), not from
# git.base_branch: otherwise every task re-runs the whole epic's diff.
# _verify_epic_fixture <task-id>... — main, epic/x with a sibling's file, and
# task/kt cut from the epic with its own; each <task-id> is a live task on
# task/kt whose recorded base is epic/x.
_verify_epic_fixture() {
  local id
  fixture_jig_repo
  _fixture_probe_profile probe "scope: [changed]"
  cat >> .ai/config.yaml <<'EOF'
verify.full_run: ci
EOF
  git add -A
  git commit -q -m "add probe profile"
  git checkout -q -b epic/x
  echo sibling > sibling.txt
  git add sibling.txt
  git commit -q -m "a sibling task merged into the epic"
  git checkout -q -b task/kt
  echo own > own.txt
  git add own.txt
  git commit -q -m "the task's own work"
  for id in "$@"; do
    jig task new "$id" >/dev/null
    printf 'branch: task/kt\nbase_branch: epic/x\n' >> ".ai/workspace/tasks/$id/state"
  done
}

# --- project map: JIG_VERIFY_MAPPED protocol (ADR-0041) --------------------
# `.ai/verify/<profile>.map` is parsed once by `jig verify` itself and handed
# to a profile declaring `scope: [changed, map]` as JIG_VERIFY_MAPPED; a
# profile that only declares `scope: [changed]` must never see it, even when
# a map file happens to exist on disk.

# --- map protocol mechanics (_verify_map_check / _verify_map_apply) --------
# Exercised directly against the framework's own functions, without an
# installed project or a call to `jig verify`, so the map's own precedence
# and glob rules are pinned down in isolation (ADR-0041; schemas/verify-map.md).

# --- own map: this repository's .ai/verify/shell.map (ADR-0041) ------------

test_verify_own_shell_map_is_valid() {
  assert_exit 0 _map_check "$JIG_HOME/.ai/verify/shell.map"
}

test_verify_own_shell_map_decides_known_paths() {
  local out
  out=$(_map_apply "$JIG_HOME/.ai/verify/shell.map" \
    "scripts/jig-session-hook" \
    "adapters/claude/adapter.sh" \
    "profiles/shell/verify.sh" \
    "scripts/jig" \
    "templates/gitignore" \
    "skills/jig-review/SKILL.md" \
    "tests/routing/jig-review.cases" \
    "templates/AGENTS.md" \
    "AGENTS.md" \
    "docs/install.mdx" \
    "docs/manual-control.mdx" \
    "skills/jig-task/references/priority.md" \
    "docs/concepts.mdx" \
    ".ai/manifest" \
    "scripts/lib/land.sh" \
    "scripts/lib/status.sh")
  assert_contains "$out" "$(printf 'scripts/jig-session-hook\tsession-hooks-ts::')"
  # The launcher test bash's status and doctor share reaches the notify tests' every root.
  assert_contains "$out" "$(printf 'scripts/lib/status.sh\tstatus:: session-hooks-ts:: notify::')"
  assert_contains "$out" "$(printf 'adapters/claude/adapter.sh\tadapters::')"
  assert_contains "$out" "$(printf 'profiles/shell/verify.sh\tprofiles:: verify-bash::')"
  assert_contains "$out" "$(printf 'scripts/jig\tnext-ts:: dispatcher:: session-hooks-ts:: notify-hook-ts::')"
  assert_contains "$out" "$(printf 'templates/gitignore\tinit:: upgrade::')"
  assert_contains "$out" "$(printf 'skills/jig-review/SKILL.md\trouting::')"
  assert_contains "$out" "$(printf 'tests/routing/jig-review.cases\trouting::')"
  # One template is read by a suite the general templates/** line does not
  # name, and the specific line above it must win.
  assert_contains "$out" "$(printf 'templates/AGENTS.md\tinit:: upgrade:: adapters::')"
  # Prose, and the one page that is not prose. Both halves are asserted
  # together on purpose (conventions/detectors.md): a map that reports nothing
  # passes this test as easily as a correct one, so the line it must report
  # sits beside the lines it must stay silent about.
  assert_contains "$out" "$(printf 'docs/install.mdx\tadapters::test_docs_agents_section_matches_the_template')"
  assert_contains "$out" "$(printf 'docs/manual-control.mdx\tadapters::test_docs_priority_scale_matches_the_skill')"
  assert_contains "$out" "$(printf 'skills/jig-task/references/priority.md\tadapters::test_docs_priority_scale_matches_the_skill')"
  assert_contains "$out" "$(printf 'docs/concepts.mdx\t-')"
  assert_contains "$out" "$(printf 'AGENTS.md\t-')"
  assert_contains "$out" "$(printf '.ai/manifest\t-')"
  assert_contains "$out" "$(printf 'scripts/lib/land.sh\t?')"
}

# Every filter the map names selects a test: tests/run.sh takes a filter as a
# substring of <file>::<test>, and one that matches nothing narrows a run to
# fewer tests than the line promises, green all the same. Checked by name: the
# file part is a tests/<file>.t.sh, and a test part, when there is one, is the
# start of a test function in that file.
test_verify_own_shell_map_names_existing_tests() {
  local line tok file name missing=""
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line//$'\r'/}
    line=${line%%#*}
    set -f
    # shellcheck disable=SC2086
    set -- $line
    set +f
    [ $# -gt 1 ] || continue
    shift
    for tok in "$@"; do
      case "$tok" in
        - | ALL) continue ;;
      esac
      file=${tok%%::*}
      name=${tok#*::}
      if [ ! -f "$JIG_HOME/tests/$file.t.sh" ]; then
        missing="$missing $tok"
      elif [ -n "$name" ] && ! grep -q "^$name" "$JIG_HOME/tests/$file.t.sh"; then
        missing="$missing $tok"
      fi
    done
  done < "$JIG_HOME/.ai/verify/shell.map"
  assert_eq "" "$missing" "shell.map filters that select no test"
}

# A change to the TypeScript port of `jig task` runs the parity-task replays
# that hold it to the bash recordings, not only the skeleton's checks: a module
# of one command its own replays, a module every subcommand reads all of them.
test_verify_own_shell_map_runs_the_task_replays() {
  local out
  out=$(_map_apply "$JIG_HOME/.ai/verify/shell.map" \
    "next/ts/src/core/task/ship.ts" \
    "next/ts/src/core/task/merge.ts" \
    "next/ts/src/core/task/read.ts" \
    "next/ts/src/cli/task.ts" \
    "next/ts/src/core/task/promote.ts" \
    "next/ts/src/core/verify/map.ts")
  assert_contains "$out" "$(printf 'next/ts/src/core/task/ship.ts\tnext-ts::')"
  assert_contains "$out" "parity-task-ship-ts:: parity-task-land-ts:: parity-task-promote-ts::"
  assert_eq "$(printf 'next/ts/src/core/task/merge.ts\tnext-ts:: parity-ports:: parity-context-ts:: parity-config-ts:: parity-queue-ts:: parity-knowledge-ts:: parity-spec-ts:: parity-writes-ts:: parity-gh-ts:: parity-notify-ts:: parity-verify-ts:: notify-hook-ts:: session-hooks-ts:: parity-task-start-merge-ts:: parity-task-ship-ts:: parity-task-pause-resume-ts:: parity-task-bootstrap-ts::')" \
    "$(printf '%s\n' "$out" | grep '^next/ts/src/core/task/merge.ts')"
  assert_contains "$out" "$(printf 'next/ts/src/core/task/read.ts\tnext-ts::')"
  assert_contains "$(printf '%s\n' "$out" | grep '^next/ts/src/core/task/read.ts')" "parity-task-read-ts:: parity-task-receipt-ts:: parity-task-records-ts:: parity-task-ship-ts::"
  assert_contains "$(printf '%s\n' "$out" | grep '^next/ts/src/cli/task.ts')" "parity-task-autopilot-ts::"
  assert_contains "$(printf '%s\n' "$out" | grep '^next/ts/src/core/task/promote.ts')" "parity-task-promote-ts::"
  # The line it must stay silent on: a module outside the task port runs none.
  assert_not_contains "$(printf '%s\n' "$out" | grep '^next/ts/src/core/verify/map.ts')" "parity-task-"
}

# --- shell profile: map-driven and unmatched-filter narrowing --------------

# A tiny project with its own executable tests/run.sh stub, so a test can
# assert exactly which filter(s) the shell profile narrowed to without
# invoking this repository's own (heavy) test runner recursively. Logs each
# invocation's arguments to run-log, one call per line; "(full)" for a call
# with none.
_fixture_shell_scope_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles shell >/dev/null
  mkdir -p tests
  cat > tests/run.sh <<'EOF'
#!/usr/bin/env bash
if [ $# -eq 0 ]; then
  echo "(full)" >> run-log
else
  printf '%s\n' "$@" >> run-log
fi
exit 0
EOF
  chmod +x tests/run.sh
}

# --- shell profile: a change to a shared library narrows by function -------
#
# A script with no test file of its own used to be ALL. Now the functions the
# diff edited are looked up in the other scripts, transitively, and the tests
# of the scripts that mention them run. Anything the diff cannot name — a new
# or removed function, a global — stays ALL.

_fixture_shell_lib_project() {
  _fixture_shell_scope_project
  mkdir -p scripts/lib
  cat > scripts/lib/shared.sh <<'EOS'
# shared helpers
SHARED_GLOBAL=1

fa() {
  printf 'a\n'
}

fb() {
  printf 'b\n'
}

# one-line function
fc() { printf 'c\n'; }
EOS
  printf '#!/usr/bin/env bash\nuse_a() {\n  fa\n}\n' > scripts/lib/one.sh
  printf '#!/usr/bin/env bash\nuse_b() {\n  fb\n}\n' > scripts/lib/two.sh
  printf '#!/usr/bin/env bash\nuse_one() {\n  use_a\n}\n' > scripts/lib/three.sh
  printf 'test_x() { :; }\n' > tests/one.t.sh
  printf 'test_x() { :; }\n' > tests/two.t.sh
  printf 'test_x() { :; }\n' > tests/three.t.sh
  sc_stub 1.0.0 0
  git add -A
  git commit -q -m "baseline"
}

# _edit_fn <name> — add a line to the body of a function in the shared library.
_edit_fn() {
  awk -v fn="$1" '{ print } index($0, fn "() {") == 1 { print "  : edited" }' \
    scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
}

# Run the narrowed shell profile (explain) the way `jig verify --changed` does.
_shell_lib_plan() {
  run jig verify --explain --changed --profile shell
  assert_eq 0 "$RC"
}

test_verify_shell_library_function_edit_narrows_to_its_callers_tests() {
  _fixture_shell_lib_project
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): filtered (test filters: two::)"

  git checkout -q scripts/lib/shared.sh
  _edit_fn fa
  _shell_lib_plan
  # fa is called by use_a (one.sh), which three.sh calls: both tests, not two.
  assert_contains "$OUT" "test filters: one::,three::"
  assert_not_contains "$OUT" "two::"
}

test_verify_shell_library_function_without_callers_stays_full() {
  _fixture_shell_lib_project
  sed 's/^fc() { printf/fc() { : edited; printf/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  git diff --quiet scripts/lib/shared.sh && fail "the edit did not land"
  _shell_lib_plan
  # fc has no caller anywhere: nobody can say what reaches it, so the full set.
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

# A one-line function must not lend its name to the function after it when the
# callers are scanned: use_a follows nop in one.sh, and three.sh calls use_a.
test_verify_shell_library_one_line_function_does_not_hide_the_next_one() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nnop() { :; }\nuse_a() {\n  fa\n}\n' > scripts/lib/one.sh
  git add -A
  git commit -q -m "one-line function before the caller"
  _edit_fn fa
  _shell_lib_plan
  assert_contains "$OUT" "test filters: one::,three::"
}

test_verify_shell_library_comment_only_change_reaches_no_test() {
  _fixture_shell_lib_project
  sed 's/^# one-line function$/# a one-line function/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "no changed file maps to this check"
}

test_verify_shell_library_changes_the_diff_cannot_name_stay_full() {
  _fixture_shell_lib_project
  # A global, outside any function.
  sed 's/^SHARED_GLOBAL=1$/SHARED_GLOBAL=2/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A new function: nothing calls it yet, so its callers cannot be listed.
  printf '\nfd() { :; }\n' >> scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A removed function.
  sed '/^fb() {$/,/^}$/d' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A brand new file.
  printf 'fz() { :; }\n' > scripts/lib/fresh.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

test_verify_shell_library_caller_without_a_test_keeps_the_full_set() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nuse_b2() {\n  fb\n}\n' > scripts/lib/untested.sh
  git add -A
  git commit -q -m "a caller nobody tests"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

# The project map answers for a caller the change did not touch: a script with
# no .sh name is ALL by the built-in rules and would otherwise widen the run.
test_verify_shell_library_caller_is_mapped_by_the_project_map() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nfb\n' > scripts/entry
  chmod +x scripts/entry
  git add -A
  git commit -q -m "entry script"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"

  git checkout -q scripts/lib/shared.sh
  mkdir -p .ai/verify
  printf 'scripts/entry two::\n' > .ai/verify/shell.map
  git add -A
  git commit -q -m "map"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "test filters: two::)"
}

# --- shell profile: ALL beside filters under verify.full_run: ci -----------

# --- shell profile: .shellcheckrc widens the lint to the whole tree --------

# --- a run that dies is not a pass (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) ---
# A profile that started and did not finish is a third outcome, `incomplete`,
# never folded into `fail`: exit 3 is the profile itself saying so, and
# 128+N is the profile killed by a signal, which every stack profile reports
# through jp_run/jp_incomplete (scripts/lib/profile.sh) without being taught
# to.

# --- one run per clone (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) ---
# `jig verify` takes a run record shared by every worktree of the clone
# (`.ai/runtime/verify/busy/run`) and waits while another run holds it. CI is
# unset and JIG_VERIFY_BUSY_HELD is unset for every test (tests/run.sh), so
# the mechanism runs for real here unless a test sets verify.busy_ttl: 0.

# verify.busy_ttl: 0 is the escape hatch: a live record is ignored outright,
# nothing waits and nothing is written.
# verify_uutils_mkdir — put first on PATH a `mkdir` that answers as uutils' does at its
# worst: success though the directory is already there (Ubuntu 25.10 and
# later; adr-20261023-a-claim-is-an-exclusive-create).
verify_uutils_mkdir() {
  local real
  real=$(command -v mkdir)
  mkdir -p uubin
  printf '#!/bin/sh\nexec "%s" -p "$@"\n' "$real" > uubin/mkdir
  chmod +x uubin/mkdir
  PATH="$PWD/uubin:$PATH"
}

# `run` is the claim of the record, not `busy/`: where `mkdir` succeeds for a
# second maker, the second claim still fails and the first record stands.
test_verify_busy_claim_excludes_a_second_where_mkdir_excludes_nobody() {
  verify_uutils_mkdir
  mkdir -p rt
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/verify.sh"
    JIG_PROJECT=first; _verify_busy_claim "$PWD/rt" || exit 3
    JIG_PROJECT=second; _verify_busy_claim "$PWD/rt" && exit 4
    exit 0'
  assert_eq 0 "$RC" "the second claim was granted (rc $RC): $OUT"
  assert_file_contains rt/busy/run "checkout: first"
}

# Registering a key in JIG_CFG_LOCAL_KEYS is not one edit but three (see
# tests/checkout.t.sh's own checkout.busy_ttl test): the list, the value
# check in jig_config_value_problem, and schemas/config.md.
test_verify_busy_ttl_config_set_accepts_duration_and_rejects_garbage() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null

  run jig config set verify.busy_ttl 5m --local
  assert_eq 0 "$RC"

  run jig config show --local
  assert_eq 0 "$RC"
  assert_contains "$OUT" "verify.busy_ttl: 5m"
  assert_not_contains "$OUT" "ignored: verify.busy_ttl"

  run jig config set verify.busy_ttl nonsense --local
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not a duration"
}

# --- the jp_* interface exception (adr-20260918 amendment 2026-09-25) --------
#
# The amendment claims two things about changing jp_run's verdict for a killed
# check. Both are claims about profiles nobody here wrote, so both are run, not
# argued.

# --- a run that checked nothing is not a pass (M7) ---------------------------
#
# `cmd_verify` used to end in `[ "$failn" -eq 0 ]`, so a set of pure skips
# answered 0 — success on a project not one line of which had been examined,
# and `jig task ship` and the autopilot read that code. The rule is the
# domain's own ("a skip is not a pass"); these tests hold the exit code to it,
# and hold the new rule to its bounds so it cannot swallow a real answer.

# --- the cut inside "nothing was checked" ------------------------------------
#
# Two states used to be one. They differ by **whether there was anything to
# check**, and each of the two tests below reddens on exactly the mistake the
# other one guards against: run them against a `cmd_verify` that treats both
# alike and one of them fails whichever way it was collapsed.

# --- shell profile: shellcheck under verify.full_run: ci ---------------------

# --- a profile covers a check of another (covers / checks) --------------------
# A profile declares `covers: [<profile>:<check>]`; the covered profile names
# the check (`checks: [<check>]`) and is handed `JIG_VERIFY_COVERED` only when
# the cover holds in this run (adr-20261107-a-profile-covers-a-check-of-another).

# _fixture_cover_profile <name> [<line>...] — a project profile whose
# verify.sh prints the JIG_VERIFY_COVERED it observes and passes; each <line>
# is added to its profile.yaml.
_fixture_cover_profile() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reporting its covered checks.\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
echo "$name: covered=\${JIG_VERIFY_COVERED-<unset>}"
echo "$name: own: pass"
exit 0
EOS
}

# _node_cover_project — a node project with a `test` script and an npm on
# PATH that logs what it is asked to run, plus a project profile `upper`
# declaring it runs node's tests itself.
_node_cover_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles node >/dev/null
  printf '{"scripts": {"test": "x"}}\n' > package.json
  mkdir -p stub-bin
  cat > stub-bin/npm <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then echo 10.0.0; exit 0; fi
printf '%s\n' "\$*" >> "$PWD/npm.log"
exit 0
STUB
  chmod +x stub-bin/npm
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  _fixture_cover_profile upper "covers: [node:tests]" "scope: [explain]"
  printf 'profiles: [node, upper]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- a profile declares its checks in a table (checks.<role>.<field>) ------------
# `jig verify` lints the table, hands it down as JIG_VERIFY_CHECKS to a profile
# that has one, and unsets the variable for every other profile
# (adr-20261117-a-profile-declares-its-checks-in-a-table).

# _fixture_table_profile <name> [<line>...] — a project profile whose
# verify.sh asks the library for its `tests` check and runs `echo` with the
# command line the table gave it; each <line> is added to its profile.yaml.
_fixture_table_profile() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reading its check table.\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<'EOS'
#!/usr/bin/env bash
. "$(dirname "$0")/../../scripts/lib/profile.sh"
jp_begin tbl
if [ -n "${JIG_VERIFY_CHECKS:-}" ]; then echo "checks-file=set"; else echo "checks-file=<unset>"; fi
jp_check_cmd tests "echoer" full echo base || jp_end
jp_run echoer "" "${JP_CMD[@]}"
jp_end
EOS
}

_table_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_table_profile tbl "scope: [explain]" "checks: [tests]" \
    "checks.tests.command: echo" "checks.tests.full: --full  # all of it"
  printf 'profiles: [generic, tbl]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- profile stacks (extends) ---------------------------------------------------

# _fixture_stack_base <name> — a project profile that runs, answers a preview
# and leaves <name>.ran behind.
_fixture_stack_base() {
  local name="$1"
  mkdir -p ".ai/profiles/$name"
  printf 'name: %s\nscope: [explain]\n' "$name" > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
  echo "PLAN $name: tests: full (fixture)"
  exit 0
fi
touch "$name.ran"
echo "$name: own: pass"
exit 0
EOS
}

# _fixture_stack_layer <name> <base> [<extra profile.yaml line>...] — a pure
# layer: a profile.yaml and nothing else.
_fixture_stack_layer() {
  local name="$1" base="$2" line
  shift 2
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\nextends: %s\n' "$name" "$base"
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
}

# --- a layer overrides a check of its base (adr-20261118-a-layer-overrides-its-bases-checks-by-role) --

# _fixture_override_base <name> [<extra profile.yaml line>...] — a profile with a
# check table of two roles that asks the library for each check's command line
# and reports it, as `<name>: <role>: pass (cmd <words>)` (a `PLAN … full (cmd
# <words>)` under --explain). BASE_MODE=narrowed asks `tests` for its narrowed
# line, with the selection `s1 s2`.
_fixture_override_base() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\nscope: [explain]\nchecks: [tests, lint]\n' "$name"
    printf 'checks.tests.command: run-tests\nchecks.tests.full: --all\n'
    printf 'checks.tests.narrowed: --some {selection}\n'
    printf 'checks.lint.command: lint\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
. "\$(dirname "\$0")/../../scripts/lib/profile.sh"
jp_begin $name
for role in tests lint; do
  jp_covered "\$role" "\$role" && continue
  mode=full
  [ "\$role" = tests ] && mode=\${BASE_MODE:-full}
  jp_check_cmd "\$role" "\$role" "\$mode" -- s1 s2 || continue
  if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
    jp_plan "\$role" full "cmd \${JP_CMD[*]}"
  else
    jp_pass "\$role" "cmd \${JP_CMD[*]}"
  fi
done
[ -z "\${JIG_VERIFY_EXPLAIN:-}" ] || exit 0
jp_end
EOS
}

# _override_project <layer-line>... — a base and a pure layer `top` over it, the
# layer's profile.yaml lines given. The tests that passed lines are replayed now
# (tests/parity-verify-ts.t.sh); the one left here passes none.
# shellcheck disable=SC2120
_override_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_override_base base
  _fixture_stack_layer top base "$@"
}

# --- a run whose checks were all dropped ------------------------------------------

# _layer_refused <reason> <layer-line>... — `top` over `base` with those lines
# fails the whole run, in a run and in a preview, and nothing ran.
_layer_refused() {
  local want="$1"
  shift
  rm -rf .ai/profiles/top
  _fixture_stack_layer top base "$@"
  rm -f base.ran
  run jig verify --profile top
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "FAIL top: profile.yaml:"
  assert_contains "$OUT" "$want"
  assert_not_contains "$OUT" "RESULT"
  assert_no_file base.ran
  run jig verify --explain --profile top
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "PLAN top: error (profile.yaml:"
  assert_contains "$OUT" "$want"
  assert_not_contains "$OUT" "PLAN base"
}

test_verify_refuses_a_layer_whose_override_cannot_work() {
  _override_project
  _layer_refused "role 'nope' is in no checks: of top's chain (base)" 'checks.nope.full: --x'
  _layer_refused "drop must be exactly true" 'checks.tests.drop: false'
  _layer_refused "checks.tests.drop cannot be combined with another field of tests" \
    'checks.tests.drop: true' 'checks.tests.full: --x'
  _layer_refused "command cannot be []" 'checks.tests.command: []'
  # a pure layer lists no checks of its own, even an empty-looking one
  _layer_refused "a layer with no verify.sh runs no check of its own, so checks: must be empty" \
    'checks: [tests]'
}

# --- covers and overrides ---------------------------------------------------------

# _cover_override_project — `up` covers `low:tests`; `warehouse` is a pure layer
# over `up`. Both bases have a table and stand their checks down through the
# library.
_cover_override_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_override_base up 'covers: [low:tests]'
  _fixture_override_base low
  _fixture_stack_layer warehouse up
  printf 'profiles: [generic, warehouse, low]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- processes a run leaves in the container (adr-20261125-verify-ends-the-processes-it-started) ---
# Stopping `jig verify` does not stop what `docker exec` started in the
# container. Every command a profile runs under a prefix carries
# JIG_VERIFY_RUN=<token>; an interrupted run ends its own token's processes, a
# later run ends those of a token whose host pid is gone. The `docker` stub
# runs the command on this machine, so the "container" is this machine's
# /proc: the tests that read it skip where there is none (macOS).

_verify_orphans_need_proc() {
  case "$(uname -s)" in
    MINGW* | CYGWIN* | MSYS*) skip "Windows shells have no /proc environ of processes started through a stub" ;;
  esac
  [ -r "/proc/$$/environ" ] || skip "no readable /proc here (macOS): the processes of a container cannot be walked"
}

# _verify_orphans_gone <pid> — true when the process is gone or only a zombie.
_verify_orphans_gone() {
  [ -d "/proc/$1" ] || return 0
  grep '^State:[[:space:]]*Z' "/proc/$1/status" >/dev/null 2>&1
}

# _verify_orphans_wait_gone <pid> — wait up to 20 s for it to be gone.
_verify_orphans_wait_gone() {
  local until=$((SECONDS + 20))
  while [ "$SECONDS" -lt "$until" ]; do
    ! _verify_orphans_gone "$1" || return 0
    sleep 0.2
  done
  return 1
}

# _verify_orphans_detaching_stub — a `docker` whose client dies without taking
# the command with it, as `docker exec` without a TTY behaves: a command that
# carries the token (jp_exec's `env JIG_VERIFY_RUN=…`) runs in its own session,
# its pid in container.pid, and the stub waits for it like the client does.
_verify_orphans_detaching_stub() {
  command -v setsid >/dev/null 2>&1 || skip "no setsid here"
  cat > stub-bin/docker <<STUB
#!/usr/bin/env bash
shift
while [ \$# -gt 0 ]; do
  case "\$1" in
    -u|-w) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
if [ "\$1" = env ]; then
  ( setsid "\$@" </dev/null >/dev/null 2>&1 & echo \$! > "$PWD/container.pid" )
  until [ -s "$PWD/container.pid" ]; do sleep 0.1; done
  pid=\$(cat "$PWD/container.pid")
  while kill -0 "\$pid" 2>/dev/null; do sleep 0.2; done
  exit 0
fi
exec "\$@"
STUB
  chmod +x stub-bin/docker
}

test_verify_orphans_jp_exec_adds_the_token_only_under_a_prefix_and_with_a_token() {
  mkdir -p stub-bin
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s/wrap.log"\nshift\nexec "$@"\n' "$PWD" > stub-bin/wrap
  chmod +x stub-bin/wrap
  run bash -c '
    PATH="$(pwd)/stub-bin:$PATH"
    . "$JIG_HOME/scripts/lib/profile.sh"
    JIG_RUN_EXEC="wrap box" JIG_VERIFY_RUN_TOKEN=123-456 jp_exec echo with-token
    JIG_RUN_EXEC="wrap box" JIG_VERIFY_RUN_TOKEN="" jp_exec echo without-token
    unset JIG_RUN_EXEC
    f() { echo "ran on the host: $*"; }
    JIG_VERIFY_RUN_TOKEN=123-456 jp_exec f no-prefix
  '
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "with-token"
  assert_contains "$OUT" "ran on the host: no-prefix"
  assert_eq "box env JIG_VERIFY_RUN=123-456 echo with-token
box echo without-token" "$(cat wrap.log)"
}

test_verify_orphans_the_helper_ends_only_the_exact_token() {
  _verify_orphans_need_proc
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_PROJECT=$PWD
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/runenv.sh"
    RUNENV_EXEC="env"; RUNENV_WHERE="the test"
    h=$JIG_VERIFY_RUN_HOST
    env JIG_VERIFY_RUN=$h-111-222 sleep 120 & a=$!
    env JIG_VERIFY_RUN=$h-111-2222 sleep 120 & b=$!
    env JIG_VERIFY_RUN_TOKEN=$h-111-222 sleep 120 & c=$!
    env X=JIG_VERIFY_RUN=$h-111-222 sleep 120 & d=$!
    sleep 120 & e=$!
    sleep 1
    runenv_list_tokens_v listed
    printf "listed: %s \n" "$(printf "%s" "$listed" | tr "\n" " ")"
    runenv_end_token_v n $h-111-222
    echo "ended=$n"
    wait "$a" 2>/dev/null; kill -0 "$a" 2>/dev/null && echo "a=alive" || echo "a=gone"
    for p in b c d e; do eval "pp=\$$p"; kill -0 "$pp" 2>/dev/null && echo "$p=alive" || echo "$p=gone"; done
    kill "$b" "$c" "$d" "$e" 2>/dev/null; wait 2>/dev/null; true'
  assert_eq 0 "$RC" "$OUT"
  # Each listed token stands between blanks, so 111-222 cannot match inside 111-2222.
  assert_contains "$OUT" " $JIG_VERIFY_RUN_HOST-111-222 "
  assert_contains "$OUT" " $JIG_VERIFY_RUN_HOST-111-2222 "
  assert_contains "$OUT" "ended=1"
  assert_contains "$OUT" "a=gone"
  assert_contains "$OUT" "b=alive"
  assert_contains "$OUT" "c=alive"
  assert_contains "$OUT" "d=alive"
  assert_contains "$OUT" "e=alive"
}

test_verify_orphans_the_helper_kills_what_ignores_term() {
  _verify_orphans_need_proc
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_PROJECT=$PWD
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/runenv.sh"
    RUNENV_EXEC="env"; RUNENV_WHERE="the test"
    h=$JIG_VERIFY_RUN_HOST
    env JIG_VERIFY_RUN=$h-333-444 sh -c "trap \"\" TERM; sleep 120; sleep 120" & a=$!
    sleep 1
    runenv_end_token_v n $h-333-444 1
    echo "ended=$n"
    runenv_list_tokens_v listed
    case "$listed" in *-333-444*) echo still-listed ;; *) echo not-listed ;; esac
    kill -9 "$a" 2>/dev/null; wait 2>/dev/null; true'
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "ended=0"
  assert_contains "$OUT" "not-listed"
}

# --- the record's ttl is its holder's; a run releases only its own ------------

test_verify_busy_claim_records_the_holders_ttl() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    JIG_PROJECT=me; _verify_busy_claim "$PWD/rt" 7200 || exit 3'
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains rt/busy/run "ttl: 7200"
}

test_verify_own_release_leaves_a_record_of_another_pid() {
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /other\npid: 999999\nttl: 60\n' > .ai/runtime/verify/busy/run
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_file_exists .ai/runtime/verify/busy/run
  # Taking over a dead or expired record passes no `own`, and still removes it.
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify"'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
  # A record of this very process is given back by its own release.
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai; JIG_PROJECT=me
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_claim "$PWD/.ai/runtime/verify" 60 || exit 3
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
}


# --- the run record under a GNU-shaped stat: bash's alone ----------------------
# A live holder of the run record the run waits for, beside the call, which a replay cannot hold (_PVT_UNREPLAYABLE in
# tests/parity-verify-ts.t.sh). Its subject is how the bash library reads a record's age through `stat`, which tests/run.sh
# still takes the record with; the port's waiting is held by next/ts/test/verify-runenv.test.ts and verify-processes.test.ts.

test_verify_sees_a_live_record_when_the_first_stat_answers_like_gnu() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  jig config set verify.busy_ttl 5m --local >/dev/null
  _fixture_probe_profile probe ""

  mkdir -p stub
  cat > stub/stat <<'STUB'
#!/bin/sh
if [ "$1" = "-f" ]; then
  shift
  for a in "$@"; do
    [ -e "$a" ] && printf '  File: "%s"\n    ID: 0 Namelen: 255\n' "$a"
  done
  exit 1
fi
if [ "$1" = "-c" ]; then
  printf '%s\n' "${JIG_TEST_FAKE_MTIME:-}"
  exit 0
fi
exit 1
STUB
  chmod +x stub/stat

  sleep 120 &
  local holder_pid=$!
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /elsewhere\npid: %s\n' "$holder_pid" > .ai/runtime/verify/busy/run

  PATH="$PWD/stub:$PATH" JIG_TEST_FAKE_MTIME="$(date +%s)" \
    "$JIG_BIN" verify --profile probe > gnu-out.log 2>&1 &
  local verify_pid=$!
  local start=$SECONDS
  until grep -q "waiting for it" gnu-out.log 2>/dev/null; do
    if ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      fail "the run never saw the record under a GNU-shaped stat: $(cat gnu-out.log); record now: $(cat .ai/runtime/verify/busy/run 2>&1)"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" 2>/dev/null || true
      kill "$verify_pid" 2>/dev/null || true
      fail "no waiting line within 60s under a GNU-shaped stat: $(cat gnu-out.log)"
    fi
    sleep 1
  done

  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$verify_pid" || rc=$?
  assert_eq 0 "$rc"
  assert_file_contains gnu-out.log "verify: waited"
  wait 2>/dev/null || true
}

