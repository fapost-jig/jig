# Tests for the dart profile's detection (profiles/dart/profile.yaml). The tests of profiles/dart/verify.sh itself left
# this file with the profile's TypeScript module (task port-profile-dart): tests/parity-profile-dart-ts.t.sh replays them
# from the baseline v0.51.2 on the module, and next/ts/test/profile-dart.test.ts holds its own tests.
# shellcheck shell=bash

test_profile_dart_detect_pubspec_yaml_is_dart() {
  mkdir -p fx
  : > fx/pubspec.yaml
  run bash -c '
    JIG_LIB="$1/scripts/lib"
    JIG_PROJECT="$2"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_LIB/../../profiles"
  ' _ "$JIG_HOME" "$PWD/fx"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "generic"
  assert_contains "$OUT" "dart"
  assert_not_contains "$OUT" "ruby"
  assert_not_contains "$OUT" "go"
}
