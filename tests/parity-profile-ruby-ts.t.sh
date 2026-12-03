# Tests that the TypeScript module of the ruby profile (next/ts/src/core/verify/profiles/ruby.ts, task port-profile-ruby)
# answers every call the baseline's bash tests of profiles/ruby/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The module's own tests are next/ts/test/profile-ruby.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call (detection): they stay in tests/profile-ruby.t.sh.
_PPRB_KEPT="test_profile_ruby_detect_gemfile_is_ruby"

test_ts_profile_ruby_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check ruby "$_PPRB_KEPT"
}
