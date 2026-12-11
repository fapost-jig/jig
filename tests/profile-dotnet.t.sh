# Tests for the dotnet profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify) that go
# through `jig verify` or make no profile call. The tests that ran profiles/dotnet/verify.sh directly left this file with the
# profile's TypeScript module (task port-profile-dotnet), whose own tests are next/ts/test/profile-dotnet.test.ts.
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
