# Tests that the TypeScript module of the dotnet profile (next/ts/src/core/verify/profiles/dotnet.ts, task port-profile-dotnet)
# answers every call the baseline's bash tests of profiles/dotnet/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh).
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call — each runs `jig verify --profile dotnet` (tests/parity-verify-ts.t.sh replays
# those calls), or makes no call at all: they stay in tests/profile-dotnet.t.sh.
_PPD_KEPT="test_profile_dotnet_detected_for_csproj
test_profile_dotnet_detected_for_sln
test_profile_dotnet_detected_for_fsproj
test_profile_dotnet_skips_every_check_without_toolchain
test_profile_dotnet_format_pass_and_fail_report_version
test_profile_dotnet_test_pass_and_fail_report_version
test_profile_dotnet_full_mode_runs_plain_dotnet_test_no_project_guessed"

test_ts_profile_dotnet_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check dotnet "$_PPD_KEPT"
}
