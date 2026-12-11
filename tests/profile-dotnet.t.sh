# What stayed of the tests of the dotnet profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools;
# domains/verify): calls of the bash `profiles_detect` through a `bash -c` harness. They leave
# with the bash libraries at task delete-bash. Everything else moved to TypeScript: the module's tests are
# next/ts/test/profile-dotnet.test.ts and profile-dotnet-scenarios.test.ts.
# shellcheck shell=bash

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
