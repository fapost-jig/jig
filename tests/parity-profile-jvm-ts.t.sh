# Tests that the TypeScript module of the jvm profile (next/ts/src/core/verify/profiles/jvm.ts, task port-profile-jvm)
# answers every call the baseline's bash tests of profiles/jvm/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh).
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call — each runs `jig verify --profile jvm` (tests/parity-verify-ts.t.sh replays
# those calls), or makes no call at all: they stay in tests/profile-jvm.t.sh.
_PPJ_KEPT="test_profile_jvm_detected_for_build_gradle
test_profile_jvm_detected_for_build_gradle_kts
test_profile_jvm_detected_for_settings_gradle
test_profile_jvm_detected_for_pom_xml
test_profile_jvm_skips_both_checks_with_neither_build_file_at_root
test_profile_jvm_skips_every_check_without_toolchain
test_profile_jvm_gradle_pass_and_fail_report_version
test_profile_jvm_gradlew_preferred_over_path_gradle
test_profile_jvm_maven_pass_and_fail_report_version
test_profile_jvm_mvnw_preferred_over_path_mvn"

test_ts_profile_jvm_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check jvm "$_PPJ_KEPT"
}
