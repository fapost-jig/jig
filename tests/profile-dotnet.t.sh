# Tests for the dotnet profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify) that go
# through `jig verify` or make no profile call. The tests that ran profiles/dotnet/verify.sh directly left this file with the
# profile's TypeScript module (task port-profile-dotnet): tests/parity-profile-dotnet-ts.t.sh replays them from the baseline
# v0.51.2 on the module, and tests/parity-verify-ts.t.sh replays the `jig verify` calls of the ones here.
# shellcheck shell=bash

# _dotnet_install — a fixture repository with the dotnet profile installed
# and one project + one test project (so `detect` would also find it).
_dotnet_install() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles dotnet >/dev/null
  profile_checks_env .ai/profiles/dotnet
  mkdir -p src/App tests/App.Tests
  cat > App.sln <<'EOF'
Microsoft Visual Studio Solution File, Format Version 12.00
EOF
  cat > src/App/App.csproj <<'EOF'
<Project Sdk="Microsoft.NET.Sdk" />
EOF
  : > src/App/Program.cs
  cat > tests/App.Tests/App.Tests.csproj <<'EOF'
<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.8.0" />
    <PackageReference Include="xunit" Version="2.6.0" />
  </ItemGroup>
</Project>
EOF
  : > tests/App.Tests/FooTests.cs
  git add -A
  git commit -q -m "dotnet fixture"
}

# _dotnet_stub — a `dotnet` on PATH (stack toolchain, adr-20260918-profiles-narrow-per-check-with-project-tools) that answers
# --version, logs `format`/`test` invocations (one line, space-joined
# arguments) to <log>, and exits <rc> for that subcommand.
#
# _dotnet_stub <version> <format-rc> <test-rc> <log>
_dotnet_stub() {
  local version="$1" format_rc="$2" test_rc="$3" log="$4"
  mkdir -p stub-bin
  cat > stub-bin/dotnet <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf '%s\n' "$version"
  exit 0
fi
printf '%s\n' "\$*" >> "$PWD/$log"
case "\$1" in
  format) exit $format_rc ;;
  test) exit $test_rc ;;
esac
exit 0
STUB
  chmod +x stub-bin/dotnet
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# _dotnet_no_tools_bin — a fresh directory of wrapper scripts for exactly
# the tools a profile run needs to reach git/bash/coreutils, resolved
# through `env -i` so an aliased `grep` on the developer's shell cannot
# leak in (conventions/shell.md). Not cached across tests (unlike
# verify.t.sh's run_no_tools, which every test file that runs in isolation
# would need its own copy of): each test using this builds its own
# directory, and there is no shared state to race on.
_dotnet_no_tools_bin() {
  local dir t p esc
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-dotnet-no-tools.XXXXXX")
  for t in bash sh git sed awk grep find mktemp cat cp mv rm mkdir sort \
           tr head tail wc chmod ls date dirname basename cmp paste stat \
           readlink diff env; do
    p=$(env -i PATH="$PATH" /bin/sh -c "command -v $t" 2>/dev/null) || continue
    case "$p" in
      /*)
        esc=$(printf '%s' "$p" | sed "s/'/'\\\\''/g")
        {
          printf '#!/bin/sh\n'
          printf "exec '%s' \"\$@\"\n" "$esc"
        } > "$dir/$t"
        chmod +x "$dir/$t"
        ;;
    esac
  done
  printf '%s\n' "$dir"
}

# _dotnet_no_tools <cmd...> — like run, but with PATH stripped to exactly
# the tools above, so `dotnet` is deterministically unreachable regardless
# of what the machine running the tests happens to have installed.
_dotnet_no_tools() {
  local bin
  bin=$(_dotnet_no_tools_bin)
  PATH="$bin" run "$@"
}

# --- detect ------------------------------------------------------------------

test_profile_dotnet_detected_for_csproj() {
  fixture_repo
  : > App.csproj
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_HOME/profiles"
  '
  assert_eq 0 "$RC"
  assert_contains "$OUT" "dotnet"
}

test_profile_dotnet_detected_for_sln() {
  fixture_repo
  : > App.sln
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_HOME/profiles"
  '
  assert_contains "$OUT" "dotnet"
}

test_profile_dotnet_detected_for_fsproj() {
  fixture_repo
  : > App.fsproj
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_HOME/profiles"
  '
  assert_contains "$OUT" "dotnet"
}

# --- skip without toolchain ---------------------------------------------------

test_profile_dotnet_skips_every_check_without_toolchain() {
  _dotnet_install
  _dotnet_no_tools jig verify --profile dotnet
  # Every check skipped, so the run checked nothing and says so, exit 3
  # (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "dotnet: style (dotnet format): skip (not found on PATH)"
  assert_contains "$OUT" "dotnet: tests (dotnet test): skip (not found on PATH)"
  assert_contains "$OUT" "RESULT dotnet: skip"
}

# --- pass / fail / version per check ------------------------------------------

test_profile_dotnet_format_pass_and_fail_report_version() {
  _dotnet_install
  _dotnet_stub 8.0.100 0 0 dotnet.log
  run jig verify --profile dotnet
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "dotnet: style (dotnet format): pass (8.0.100)"

  _dotnet_stub 8.0.100 1 0 dotnet.log
  run jig verify --profile dotnet
  assert_eq 1 "$RC"
  assert_contains "$OUT" "dotnet: style (dotnet format): fail (8.0.100)"
}

test_profile_dotnet_test_pass_and_fail_report_version() {
  _dotnet_install
  _dotnet_stub 8.0.100 0 0 dotnet.log
  run jig verify --profile dotnet
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "dotnet: tests (dotnet test): pass (8.0.100)"

  _dotnet_stub 8.0.100 0 1 dotnet.log
  run jig verify --profile dotnet
  assert_eq 1 "$RC"
  assert_contains "$OUT" "dotnet: tests (dotnet test): fail (8.0.100)"
}

test_profile_dotnet_full_mode_runs_plain_dotnet_test_no_project_guessed() {
  # "several .sln files at the root and no narrowing: run plain `dotnet
  # test`, let dotnet report" — the profile never picks among them itself.
  _dotnet_install
  : > Second.sln
  _dotnet_stub 8.0.100 0 0 dotnet.log
  run jig verify --profile dotnet
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains dotnet.log "^test$"
  assert_not_contains "$(cat dotnet.log)" ".sln"
}
