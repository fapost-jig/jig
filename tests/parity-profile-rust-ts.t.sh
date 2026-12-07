# Tests that the TypeScript module of the rust profile (next/ts/src/core/verify/profiles/rust.ts, task port-profile-rust)
# answers every call the baseline's bash tests of profiles/rust/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The module's own tests are next/ts/test/profile-rust.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call of their own: detection, which stays in tests/profile-rust.t.sh, and the one
# that runs `jig verify --changed` against a stub beside the test's own, held by next/ts/test/verify-installed.test.ts.
_PPRUST_KEPT="test_profile_rust_detected_by_cargo_toml
test_profile_rust_not_detected_without_cargo_toml
test_profile_rust_real_verify_changed_reads_project_map"

test_ts_profile_rust_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check rust "$_PPRUST_KEPT"
}
