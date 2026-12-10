# Tests for the ruby profile (profiles/ruby/verify.sh; design.md D2/D4/D5).
# Its tests of profiles/ruby/verify.sh itself were replayed on the TypeScript module and left
# (next/ts/test/profile-ruby.test.ts holds the module); detection stays here.
# shellcheck shell=bash

# --- detect ------------------------------------------------------------------

test_profile_ruby_detect_gemfile_is_ruby() {
  mkdir -p fx
  : > fx/Gemfile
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
  assert_contains "$OUT" "ruby"
  assert_not_contains "$OUT" "node"
  assert_not_contains "$OUT" "dart"
}
