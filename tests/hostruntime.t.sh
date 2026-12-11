# Tests for the host runtime check: scripts/lib/hostruntime.sh, and its two
# readers, `jig doctor` and `jig verify --explain`
# (adr-20261001-checks-run-where-the-project-runs; domains/verify).
# shellcheck shell=bash
#
# No test needs PHP, node or Python: stubs on PATH answer for the host's
# runtime. Every test clears CI: with CI set the host is where the checks run
# anyway, but a runner's own variables must not steer a detector.
# Snippets run by `bash -c` expand their variables inside, not here.
# shellcheck disable=SC2016

# _hr_check <host> <constraint> <mode> — the exit code of the comparison, 0
# meets, 1 does not, 2 cannot compare.
_hr_check() {
  local rc=0
  bash -c '
    JIG_LIB="$1/scripts/lib"; . "$JIG_LIB/version.sh"; . "$JIG_LIB/hostruntime.sh"
    _hr_satisfies "$2" "$3" "$4"' _ "$JIG_HOME" "$1" "$2" "$3" || rc=$?
  printf '%s\n' "$rc"
}

_hr_expect() {
  local got
  got=$(_hr_check "$2" "$3" "$4")
  assert_eq "$1" "$got" "$2 against '$3' ($4)"
}

test_hostruntime_caret_and_ranges_for_composer() {
  _hr_expect 1 8.2.12 '^8.4' composer
  _hr_expect 0 8.4.1 '^8.4' composer
  _hr_expect 1 9.0.0 '^8.4' composer
  _hr_expect 0 8.3.0 '>=8.2 <8.5' composer
  _hr_expect 1 8.5.0 '>=8.2 <8.5' composer
  _hr_expect 1 8.5.0 '>=8.2,<8.5' composer
  _hr_expect 0 8.2.0 '^8.4 || ^8.2' composer
  _hr_expect 1 7.4.0 '^8.4 | ^8.2' composer
  _hr_expect 0 8.2.9 '8.2.*' composer
  _hr_expect 1 8.3.0 '8.2.*' composer
  _hr_expect 0 0.2.5 '^0.2.3' composer
  _hr_expect 1 0.3.0 '^0.2.3' composer
}

test_hostruntime_tilde_differs_between_composer_and_npm() {
  _hr_expect 0 3.12.0 '~3.11' composer
  _hr_expect 1 3.12.0 '~3.11' npm
  _hr_expect 0 3.11.9 '~3.11' npm
  _hr_expect 1 3.12.0 '~3.11.2' composer
}

test_hostruntime_engines_node_and_python_version_forms() {
  _hr_expect 0 20.1.0 '>=20' npm
  _hr_expect 1 18.0.0 '>=20' npm
  _hr_expect 1 18.0.0 '>= 20' npm
  _hr_expect 0 20.0.0 '*' npm
  _hr_expect 0 3.12.3 3.12 prefix
  _hr_expect 1 3.11.3 3.12 prefix
  _hr_expect 0 3.12.3 3.12.3 prefix
  _hr_expect 1 3.12.4 3.12.3 prefix
}

test_hostruntime_forms_it_cannot_judge_are_never_ok() {
  _hr_expect 2 8.4.0 '8.1 - 8.5' composer
  _hr_expect 2 8.4.0 '^8.4@dev' composer
  _hr_expect 2 8.4.0 'dev-main' composer
  _hr_expect 2 20.0.0 '>20' npm
  _hr_expect 2 8.4.0 '' composer
  # One alternative it can read and meets is enough; one it cannot read does
  # not turn a definite "no" into "ok".
  _hr_expect 0 8.4.0 '^8.4 || dev-main' composer
  _hr_expect 2 8.1.0 '^8.4 || dev-main' composer
}

