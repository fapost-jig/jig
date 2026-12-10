# Tests for the python profile (profiles/python/verify.sh + profile.yaml),
# the reference profile for profiles-scope-and-languages design.md D1/D2/D4/D5.
# shellcheck shell=bash
# Its tests of profiles/python/verify.sh itself were replayed on the module and left
# (next/ts/test/profile-python.test.ts holds the module); detection stays here. Every
# `profiles_harness` call below intentionally passes a single-quoted script whose
# $VAR references expand inside the inner `bash -c`, not at this call site (same
# pattern as profiles_harness in tests/profiles.t.sh).
# shellcheck disable=SC2016

# --- detect (profiles_detect, same harness as tests/profiles.t.sh) ---------

# profiles_harness <script> — run <script> with profiles.sh (and its
# dependencies common.sh/config.sh) sourced. JIG_LIB points at the real
# framework checkout ($JIG_HOME); JIG_PROJECT is the current directory (a
# fixture repository set up by the caller).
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

test_profile_python_detect_pyproject_toml() {
  fixture_repo
  printf '[project]\nname = "x"\n' > pyproject.toml
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "python"
}

test_profile_python_detect_requirements_txt() {
  fixture_repo
  printf 'requests\n' > requirements.txt
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "python"
}

test_profile_python_detect_setup_py() {
  fixture_repo
  printf 'from setuptools import setup\nsetup()\n' > setup.py
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "python"
}

test_profile_python_detect_setup_cfg() {
  fixture_repo
  printf '[metadata]\nname = x\n' > setup.cfg
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "python"
}

test_profile_python_detect_pipfile() {
  fixture_repo
  printf '[packages]\n' > Pipfile
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "python"
}

test_profile_python_detect_absent_without_any_manifest() {
  fixture_repo
  profiles_harness 'profiles_detect "$JIG_HOME/profiles"'
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "python"
}
