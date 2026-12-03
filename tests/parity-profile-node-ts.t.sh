# Tests that the TypeScript module of the node profile (next/ts/src/core/verify/profiles/node.ts, task port-profile-node)
# answers every call the baseline's bash tests of profiles/node/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh).
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call: they stay in tests/profile-node.t.sh.
_PPN_KEPT="test_profile_node_detected_by_package_json"

test_ts_profile_node_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check node "$_PPN_KEPT"
}
