# Tests of bash verify code that stays until delete-bash (ARCHITECTURE.md, Scripts layout; domains/verify).
#
# What was tests/verify.t.sh. Its `jig verify` scenarios are the port's own tests now (next/ts/test/verify-*.test.ts,
# profile-*-scenarios.test.ts; task bash-tests-to-ts-6, after adr-20261210-parity-is-retired-after-its-last-run). What
# stays calls bash directly, never `jig`:
#   - the run record tests/run.sh itself takes through _verify_busy_acquire, and that record read through a `stat` that
#     answers like GNU's (the port reads a record's age from the file system: next/ts/test/verify-busy.test.ts);
#   - the stock profiles' verify.sh plans, _verify_profile_maps_v, jp_exec and the container sweep helper, which leave
#     with the bash libraries; each test's port counterpart is named in the task's ledger.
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

# --- one run per clone (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) ---
# The run record tests/run.sh itself takes through _verify_busy_acquire (scripts/lib/verify.sh): the runner keeps it
# until delete-bash, so its claim stays tested here. The port's record is next/ts/src/core/verify/busy.ts.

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
#
# A live holder of the run record the run waits for, beside the call, which the parity replay could not hold. Its
# subject is how the bash library reads a record's age through `stat`, which tests/run.sh still takes the record with;
# the port's waiting is held by next/ts/test/verify-runenv.test.ts and verify-processes.test.ts.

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
