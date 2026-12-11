# Tests for the php profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify) that go
# through `jig verify` or make no profile call. The tests that ran profiles/php/verify.sh directly left this file with the
# profile's TypeScript module (task port-profile-php), whose own tests are next/ts/test/profile-php.test.ts.
# shellcheck shell=bash

# --- detect ------------------------------------------------------------------

test_profile_php_detected_for_composer_json() {
  fixture_repo
  printf '{}\n' > composer.json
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
  assert_contains "$OUT" "php"
}

# --- the profile names nobody above it ------------------------------------------

test_profile_php_source_names_no_profile_above_it() {
  # php names its own check; the profile that covers it is declared there,
  # in that profile's `covers`, never here.
  run grep -n -i -e laravel -e artisan "$JIG_HOME/profiles/php/verify.sh"
  assert_eq 1 "$RC" "$OUT"
}
