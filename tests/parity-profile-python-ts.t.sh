# Tests that the TypeScript module of the python profile (next/ts/src/core/verify/profiles/python.ts, task port-profile-python)
# answers every call the baseline's bash tests of profiles/python/verify.sh make as the bash profile did
# (tests/lib/parity-profile.sh). The module's own tests are next/ts/test/profile-python.test.ts, run by tests/next-ts.t.sh.
# shellcheck shell=bash

# shellcheck source=lib/parity-profile.sh
. "$JIG_HOME/tests/lib/parity-profile.sh"

# The baseline tests that make no profile call (detection): they stay in tests/profile-python.t.sh.
_PPY_KEPT="test_profile_python_detect_absent_without_any_manifest
test_profile_python_detect_pipfile
test_profile_python_detect_pyproject_toml
test_profile_python_detect_requirements_txt
test_profile_python_detect_setup_cfg
test_profile_python_detect_setup_py"

test_ts_profile_python_matches_the_recordings_of_its_bash_tests() {
  parity_profile_check python "$_PPY_KEPT"
}
