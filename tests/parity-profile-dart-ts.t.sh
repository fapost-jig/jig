# Tests that the TypeScript module of the dart profile (next/ts/src/core/verify/profiles/dart.ts, task port-profile-dart)
# answers every call the baseline's bash tests of profiles/dart/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The module's own tests are next/ts/test/profile-dart.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call: they stay in tests/profile-dart.t.sh.
_PPD_KEPT="test_profile_dart_detect_pubspec_yaml_is_dart"

test_ts_profile_dart_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check dart "$_PPD_KEPT"
}
