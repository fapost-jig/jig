# Tests that the TypeScript module of the php profile (next/ts/src/core/verify/profiles/php.ts, task port-profile-php)
# answers every call the baseline's bash tests of profiles/php/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh).
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call — each runs `jig verify --profile php` (tests/parity-verify-ts.t.sh replays
# those calls), or makes no call at all: they stay in tests/profile-php.t.sh.
_PPP_KEPT="test_profile_php_detected_for_composer_json
test_profile_php_full_mode_skips_every_check_without_toolchain
test_profile_php_phpunit_pass_and_fail_report_version
test_profile_php_pest_fallback_when_phpunit_absent
test_profile_php_phpstan_pass_and_fail_report_version
test_profile_php_pint_pass_and_fail_report_version
test_profile_php_composer_validate_pass_and_fail_report_version
test_profile_php_composer_validate_always_runs_in_full_mode
test_profile_php_source_names_no_profile_above_it"

test_ts_profile_php_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check php "$_PPP_KEPT"
}
