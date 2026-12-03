# Tests that the TypeScript module of the go profile (next/ts/src/core/verify/profiles/go.ts, task port-profile-go)
# answers every call the baseline's bash tests of profiles/go/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh).
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call: they stay in tests/profile-go.t.sh.
_PPG_KEPT="test_profile_go_detect_by_go_mod"

test_ts_profile_go_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check go "$_PPG_KEPT"
}
