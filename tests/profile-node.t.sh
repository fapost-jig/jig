# Tests for the node profile's detection (profiles/node/profile.yaml). The tests of profiles/node/verify.sh itself left
# this file with the profile's TypeScript module (task port-profile-node): tests/parity-profile-node-ts.t.sh replays them
# from the baseline v0.51.2 on the module.
# shellcheck shell=bash

# _node_fixture — a fixture repository, and the check table of the node
# profile in JIG_VERIFY_CHECKS the way `jig verify` hands it down: these tests
# run verify.sh directly.
_node_fixture() {
  fixture_repo
  profile_checks_env "$JIG_HOME/profiles/node"
}

# profiles_harness <script> — profiles_detect the way tests/profiles.t.sh
# tests it: sourced with its own dependencies, against the real framework's
# profiles directory. Duplicated locally: tests/run.sh sources one *.t.sh
# file at a time, so tests/profiles.t.sh's own copy is not in scope here.
profiles_harness() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
  '"$1"
}

# --- detect ------------------------------------------------------------------

test_profile_node_detected_by_package_json() {
  _node_fixture
  printf '{}\n' > package.json
  # shellcheck disable=SC2016
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "node"
}
