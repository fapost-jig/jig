# Tests for the go profile's detection (profiles/go/profile.yaml). The tests of profiles/go/verify.sh itself left this
# file with the profile's TypeScript module (task port-profile-go): tests/parity-profile-go-ts.t.sh replays them from the
# baseline v0.51.2 on the module.
# shellcheck shell=bash

# --- detect ----------------------------------------------------------------

test_profile_go_detect_by_go_mod() {
  fixture_repo
  printf 'module example.com/x\n' > go.mod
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
  assert_contains "$OUT" "go"
}
