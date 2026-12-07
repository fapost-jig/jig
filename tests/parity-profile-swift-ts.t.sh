# Tests that the TypeScript module of the swift profile (next/ts/src/core/verify/profiles/swift.ts, task port-profile-swift)
# answers every call the baseline's bash tests of profiles/swift/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The module's own tests are next/ts/test/profile-swift.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call of their own: detection, which stays in tests/profile-swift.t.sh, and the one
# that runs `jig verify --changed` against a stub beside the test's own, held by next/ts/test/verify-installed.test.ts.
_PPSWIFT_KEPT="test_profile_swift_detected_by_package_swift
test_profile_swift_not_detected_without_package_swift
test_profile_swift_real_verify_changed_reads_project_map"

test_ts_profile_swift_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check swift "$_PPSWIFT_KEPT"
}
