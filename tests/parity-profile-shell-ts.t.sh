# Tests that the TypeScript module of the shell profile (next/ts/src/core/verify/profiles/shell.ts, task port-profile-shell)
# answers every call the baseline's bash tests of profiles/shell/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The shell profile has no test file of its own: its tests are in the baseline's
# tests/verify.t.sh, whose other tests stay in tests/verify-bash.t.sh, so the tests that call the profile are named here and
# only they are recorded. The module's own tests are next/ts/test/profile-shell.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests of tests/verify.t.sh that run profiles/shell/verify.sh themselves.
_PPS_TESTS="test_verify_shell_all_scripts_find_fallback_outside_git_repo
test_verify_explain_shell_common_code_widens_to_full_tests
test_verify_explain_shell_plan_agrees_with_actual_checks
test_verify_explain_empty_changed_scope_names_each_skipped_check
test_verify_shell_check_table_keeps_every_command_line
test_verify_shell_check_table_missing_fails_loudly
test_verify_shell_every_role_can_be_covered"

test_ts_profile_shell_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check shell "" verify tests/verify-bash.t.sh "$_PPS_TESTS"
}
