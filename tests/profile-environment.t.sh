# What stayed of the tests of the stack profiles that run where the project runs
# (adr-20261001-checks-run-where-the-project-runs): one test of go, which runs profiles/go/verify.sh directly through a
# stub `docker`. It leaves with the bash profile scripts at task delete-bash; the port's tests of every stack through
# the environment's prefix are next/ts/test/runenv-profiles.test.ts.
# shellcheck shell=bash
#
# No test needs docker. A `docker` stub on PATH logs each call to docker.log
# and runs the command after `compose exec <options> <service>` with an
# extra directory, env-bin/, on PATH. The stack's tools live only there, so a
# profile that asks the host (`command -v`, a host path) finds nothing and
# skips, while one that goes through the prefix finds them. Every test clears
# CI: with CI set, `run.exec` is not consulted.

# _pe_docker_stub — the `docker` on PATH, and an empty env-bin/ it exposes.
_pe_docker_stub() {
  mkdir -p stub-bin env-bin
  cat > stub-bin/docker <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/docker.log"
shift 2
while [ \$# -gt 0 ]; do
  case "\$1" in
    -u|-w) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
PATH="$PWD/env-bin:\${PE_ENV_PATH:-\$PATH}"
exec "\$@"
STUB
  chmod +x stub-bin/docker
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# _pe_log — docker.log with the run token jp_exec puts before every command
# (`env JIG_VERIFY_RUN=<token>`, adr-20261125-verify-ends-the-processes-it-started)
# taken out, so an assertion reads the command the profile asked for.
_pe_log() {
  sed 's/ env JIG_VERIFY_RUN=[^ ]* / /' docker.log
}

# _pe_assert_ran <tool>... — each tool ran through the prefix, never beside it.
_pe_assert_ran() {
  local t
  for t in "$@"; do
    assert_contains "$(_pe_log)" "compose exec -T -w /app app $t"
  done
}

test_profile_environment_go_narrows_to_importers_using_the_environments_paths() {
  unset CI
  fixture_repo
  _pe_docker_stub
  mkdir sub
  printf 'module x\n' > go.mod
  printf 'package sub\n' > sub/a.go
  printf 'package main\n' > main.go
  cat > env-bin/go <<STUB
#!/bin/sh
printf 'go %s\n' "\$*" >> "$PWD/tool.log"
case "\$*" in
  version) printf 'go version go1.22\n' ;;
  *'{{.ImportPath}} {{.Dir}}'*) printf 'x %s\nx/sub %s/sub\n' "$PWD" "$PWD" ;;
  *'{{.Dir}} {{join'*) printf '%s x/sub\n%s/sub \n' "$PWD" "$PWD" ;;
esac
exit 0
STUB
  chmod +x env-bin/go
  printf 'sub/a.go\n' > changed-files
  JIG_RUN_EXEC="docker compose exec -T -w /app app"
  JIG_VERIFY_SCOPE=changed
  JIG_VERIFY_FILES="$PWD/changed-files"
  export JIG_RUN_EXEC JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  profile_checks_env "$JIG_HOME/profiles/go"
  run bash "$JIG_HOME/profiles/go/verify.sh"
  unset JIG_RUN_EXEC JIG_VERIFY_SCOPE JIG_VERIFY_FILES
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "go: static (go vet): pass (go version go1.22, scope: 1 packages)"
  assert_contains "$OUT" "go: tests (go test): pass (go version go1.22, scope: 2 packages)"
  _pe_assert_ran "go list"
}
