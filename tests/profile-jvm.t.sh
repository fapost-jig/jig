# Tests for the jvm profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify) that go
# through `jig verify` or make no profile call. The tests that ran profiles/jvm/verify.sh directly left this file with the
# profile's TypeScript module (task port-profile-jvm), whose own tests are next/ts/test/profile-jvm.test.ts.
# shellcheck shell=bash

# --- detect ------------------------------------------------------------------

_jvm_detect() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_HOME/profiles"
  '
}

test_profile_jvm_detected_for_build_gradle() {
  fixture_repo
  : > build.gradle
  _jvm_detect
  assert_eq 0 "$RC"
  assert_contains "$OUT" "jvm"
}

test_profile_jvm_detected_for_build_gradle_kts() {
  fixture_repo
  : > build.gradle.kts
  _jvm_detect
  assert_contains "$OUT" "jvm"
}

test_profile_jvm_detected_for_settings_gradle() {
  fixture_repo
  : > settings.gradle
  _jvm_detect
  assert_contains "$OUT" "jvm"
}

test_profile_jvm_detected_for_pom_xml() {
  fixture_repo
  : > pom.xml
  _jvm_detect
  assert_contains "$OUT" "jvm"
}
